/**
 * aiAutoPublishAgentService.ts
 *
 * Dedicated Question Bank Orchestrator: AI AUTO PUBLISH AGENT
 * Coordinates existing TNPSC Study Hub syllabus mapping, quality validation,
 * 3-layer duplicate detection, Stage 12 approval policy, and Stage 13 transactional publishing.
 *
 * Internal 5-Agent Pipeline:
 *   - Agent A1: Syllabus Mapping Agent (strict Group / Subject / Standard / Unit / Lesson / Language / TargetSystem)
 *   - Agent A2: Question Validation Agent (complete stem, 4 distinct options, valid answer, mandatory explanation, language)
 *   - Agent A3: Duplicate Detection Agent (exact, normalized hash, semantic, reverse vs published & in-batch)
 *   - Agent A4: Publishing Eligibility Agent (VERIFIED / READY_TO_PUBLISH / ALREADY_PUBLISHED / REJECTED / NEEDS_REVIEW)
 *   - Agent A5: Auto Publishing Agent (transactional FOR UPDATE publish, cache invalidation, audit trail, failed-only retry)
 */

import crypto from 'crypto';
import type { PoolClient } from 'pg';
import dbMod from '../db';
import {
  checkQuestionDuplicate,
  computeNormalizedQuestionHash,
  validateMcqCompletenessAndConsistency,
  type ExistingDbQuestionRecord,
} from './questionValidator';
import { invalidateCachePrefix } from '../utils/cache';
import { cacheService } from './cacheService';
import { invalidateQuestionCountCaches } from './questionCountService';

const pool = (dbMod as any).default || dbMod;

export type AutoPublishScope = 'all_matching' | 'selected_only' | 'visible_only';
export type AutoPublishTargetSystem = 'study_materials' | 'main_practice';
export type EligibilityClassification =
  | 'VERIFIED'
  | 'READY_TO_PUBLISH'
  | 'ALREADY_PUBLISHED'
  | 'REJECTED'
  | 'NEEDS_REVIEW';

export interface AutoPublishFilterInput {
  targetSystem: AutoPublishTargetSystem;
  tnpscGroup: string; // e.g. 'group1' | 'group2' | 'group2a' | 'group4'
  subject?: string;   // display name or slug or 'all'
  standard?: number | string; // 6..12 or 'all'
  unitId?: number | string;   // 1..N or 'all'
  lessonId?: string;
  lessonTitle?: string;
  language?: 'english' | 'tamil' | 'all' | string;
  difficulty?: string; // 'Easy' | 'Medium' | 'Hard' | 'Moderate' | 'all'
  scope: AutoPublishScope;
  selectedIds?: number[];
  visibleIds?: number[];
  idempotencyKey?: string;
}

export interface AutoPublishItemDiagnostic {
  id: number;
  questionPreview: string;
  classification: EligibilityClassification;
  agent: 'A1_SYLLABUS' | 'A2_VALIDATION' | 'A3_DUPLICATE' | 'A4_ELIGIBILITY' | 'A5_PUBLISHING';
  reasons: string[];
}

export interface AutoPublishLogEntry {
  ts: string;
  agent: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface AutoPublishPreviewResult {
  filters: AutoPublishFilterInput;
  totalMatching: number;
  validatedCount: number;
  verifiedCount: number;
  readyToPublishCount: number;
  alreadyPublishedCount: number;
  duplicatesRejectedCount: number;
  invalidRejectedCount: number;
  needsReviewCount: number;
  eligibleIds: number[];
  alreadyPublishedIds: number[];
  rejectedItems: AutoPublishItemDiagnostic[];
  needsReviewItems: AutoPublishItemDiagnostic[];
  logs: AutoPublishLogEntry[];
}

export interface AutoPublishExecutionRecord {
  executionId: string;
  batchId: string;
  adminId: string;
  targetSystem: AutoPublishTargetSystem;
  tnpscGroup: string;
  subject: string | null;
  standard: number | null;
  unitId: number | null;
  lessonId: string | null;
  lessonTitle: string | null;
  language: string;
  difficulty: string;
  requestedScope: AutoPublishScope;
  totalMatching: number;
  validatedCount: number;
  eligibleCount: number;
  alreadyPublishedCount: number;
  duplicatesRejectedCount: number;
  invalidRejectedCount: number;
  needsReviewCount: number;
  publishedCount: number;
  failedCount: number;
  status: 'running' | 'completed' | 'partial' | 'failed';
  publishedIds: number[];
  failedIds: number[];
  rejectedItems: AutoPublishItemDiagnostic[];
  logs: AutoPublishLogEntry[];
  startedAt: string;
  completedAt: string | null;
}

export interface AutoPublishExecutionOptions {
  /** Test-only hook to simulate publishing failure on specific question IDs without touching production logic */
  simulateFailureIds?: number[];
}

function normSlug(v: unknown): string {
  return String(v || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
}

function normalizeGroup(v: unknown): string {
  const s = normSlug(v);
  if (s === 'group-1' || s === 'group1' || s === 'tnpsc-group-1') return 'group1';
  if (s === 'group-2a' || s === 'group2a' || s === 'tnpsc-group-2a') return 'group2a';
  if (s === 'group-2' || s === 'group2' || s === 'tnpsc-group-2') return 'group2';
  if (s === 'group-4' || s === 'group4' || s === 'tnpsc-group-4') return 'group4';
  return s;
}

function parseOptionalInt(v: unknown): number | null {
  if (v === undefined || v === null || v === '' || String(v).toLowerCase() === 'all') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseOptionsArray(raw: any, row: any): string[] {
  if (Array.isArray(raw) && raw.length > 0) {
    return raw.map((o) => String(o ?? '').trim());
  }
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map((o) => String(o ?? '').trim());
    } catch {
      // fall through
    }
  }
  const fallback = [row?.option_a, row?.option_b, row?.option_c, row?.option_d]
    .filter((x) => x !== undefined && x !== null)
    .map((x) => String(x).trim());
  return fallback;
}

class AiAutoPublishAgentService {
  private schemaEnsured = false;

  async ensureSchema(): Promise<void> {
    if (this.schemaEnsured) return;
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ai_auto_publish_executions (
        execution_id VARCHAR(80) PRIMARY KEY,
        batch_id VARCHAR(80) NOT NULL,
        admin_id VARCHAR(120) NOT NULL,
        target_system VARCHAR(40) NOT NULL DEFAULT 'study_materials',
        tnpsc_group VARCHAR(40) NOT NULL,
        subject VARCHAR(160),
        standard INT,
        unit_id INT,
        lesson_id VARCHAR(160),
        lesson_title VARCHAR(255),
        language VARCHAR(24) NOT NULL DEFAULT 'all',
        difficulty VARCHAR(40) NOT NULL DEFAULT 'all',
        requested_scope VARCHAR(32) NOT NULL DEFAULT 'all_matching',
        matching_count INT NOT NULL DEFAULT 0,
        validated_count INT NOT NULL DEFAULT 0,
        eligible_count INT NOT NULL DEFAULT 0,
        already_published_count INT NOT NULL DEFAULT 0,
        duplicates_rejected_count INT NOT NULL DEFAULT 0,
        invalid_rejected_count INT NOT NULL DEFAULT 0,
        needs_review_count INT NOT NULL DEFAULT 0,
        published_count INT NOT NULL DEFAULT 0,
        failed_count INT NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL DEFAULT 'running',
        published_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        failed_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        rejected_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        logs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        idempotency_key VARCHAR(120),
        started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_aap_exec_started
        ON ai_auto_publish_executions (started_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_aap_exec_idempotency
        ON ai_auto_publish_executions (idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
    this.schemaEnsured = true;
  }

  /**
   * Builds parameterized SQL WHERE clause strictly enforcing target_system, Group,
   * Subject, Standard, Unit, Lesson, Language, Difficulty, and requested Scope.
   */
  private buildFilterQuery(filters: AutoPublishFilterInput): { whereSql: string; params: any[] } {
    const clauses: string[] = [];
    const params: any[] = [];

    const targetSystem: AutoPublishTargetSystem =
      filters.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials';
    params.push(targetSystem);
    clauses.push(`COALESCE(target_system, 'main_practice') = $${params.length}`);

    // Exclude archived/deleted rows
    clauses.push(`deleted_at IS NULL`);
    clauses.push(`status IN ('staging', 'published')`);

    const group = normalizeGroup(filters.tnpscGroup);
    if (group && group !== 'all') {
      params.push(group);
      clauses.push(`LOWER(REPLACE(COALESCE(exam_group_id, category, ''), ' ', '')) = $${params.length}`);
    }

    const subj = String(filters.subject || '').trim();
    if (subj && subj.toLowerCase() !== 'all') {
      const subjSlug = normSlug(subj);
      params.push(subjSlug, subj.toLowerCase());
      clauses.push(
        `(LOWER(REPLACE(COALESCE(subject_id, subject, ''), ' ', '-')) = $${params.length - 1} OR LOWER(COALESCE(subject, '')) = $${params.length})`
      );
    }

    const std = parseOptionalInt(filters.standard);
    if (std !== null) {
      params.push(std);
      clauses.push(`COALESCE(standard_id, class_id) = $${params.length}`);
    }

    const unitId = parseOptionalInt(filters.unitId);
    if (unitId !== null) {
      params.push(unitId);
      clauses.push(`unit_id = $${params.length}`);
    }

    const lessonId = String(filters.lessonId || '').trim();
    const lessonTitle = String(filters.lessonTitle || '').trim();
    if (lessonId && lessonId.toLowerCase() !== 'all' && lessonTitle && lessonTitle.toLowerCase() !== 'all') {
      params.push(lessonId, lessonTitle);
      clauses.push(`(lesson_id = $${params.length - 1} OR LOWER(TRIM(COALESCE(lesson_title, ''))) = LOWER(TRIM($${params.length})))`);
    } else if (lessonId && lessonId.toLowerCase() !== 'all') {
      params.push(lessonId);
      clauses.push(`lesson_id = $${params.length}`);
    } else if (lessonTitle && lessonTitle.toLowerCase() !== 'all') {
      params.push(lessonTitle);
      clauses.push(`LOWER(TRIM(COALESCE(lesson_title, ''))) = LOWER(TRIM($${params.length}))`);
    }

    const lang = String(filters.language || 'all').trim().toLowerCase();
    if (lang && lang !== 'all') {
      params.push(lang);
      clauses.push(`LOWER(COALESCE(language, 'english')) = $${params.length}`);
    }

    const diff = String(filters.difficulty || 'all').trim().toLowerCase();
    if (diff && diff !== 'all') {
      params.push(diff);
      clauses.push(`LOWER(COALESCE(difficulty, '')) = $${params.length}`);
    }

    // Scope restriction
    if (filters.scope === 'selected_only') {
      const ids = Array.isArray(filters.selectedIds)
        ? filters.selectedIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      params.push(ids);
      clauses.push(`id = ANY($${params.length}::int[])`);
    } else if (filters.scope === 'visible_only') {
      const ids = Array.isArray(filters.visibleIds)
        ? filters.visibleIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      params.push(ids);
      clauses.push(`id = ANY($${params.length}::int[])`);
    }

    return {
      whereSql: clauses.join(' AND '),
      params,
    };
  }

  /**
   * Runs Agents A1 -> A2 -> A3 -> A4 (Dry-run Preview & Eligibility Analysis)
   * using actual live PostgreSQL records. Never mutates database state.
   */
  async previewAutoPublish(filters: AutoPublishFilterInput): Promise<AutoPublishPreviewResult> {
    await this.ensureSchema();
    const logs: AutoPublishLogEntry[] = [];
    const log = (agent: string, level: AutoPublishLogEntry['level'], message: string) => {
      logs.push({ ts: new Date().toISOString(), agent, level, message });
    };

    const group = normalizeGroup(filters.tnpscGroup);
    if (!group || group === 'all') {
      throw new Error('Strict syllabus-wise publishing requires selecting a specific TNPSC Group (Group 1, Group 2, Group 2A, or Group 4).');
    }

    const targetSystem: AutoPublishTargetSystem =
      filters.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials';
    const { whereSql, params } = this.buildFilterQuery({ ...filters, tnpscGroup: group, targetSystem });

    const res = await pool.query(
      `SELECT id, category, exam_group_id, subject, subject_id, class_id, standard_id,
              unit_id, lesson_id, lesson_title, topic, difficulty, question_text,
              options, option_a, option_b, option_c, option_d, correct_answer,
              explanation, source_reference, status, verification_status,
              language, target_system, normalized_question_hash
       FROM questions
       WHERE ${whereSql}
       ORDER BY id ASC`,
      params
    );

    const rows: any[] = res.rows || [];
    log('A1_SYLLABUS', 'info', `Loaded ${rows.length} matching question(s) for ${group.toUpperCase()} (${targetSystem}, scope=${filters.scope}).`);

    // Load existing published questions for this Group + TargetSystem so A3 catches duplicates against already published bank
    const pubRes = await pool.query(
      `SELECT id, question_text, options, option_a, option_b, option_c, option_d, correct_answer, normalized_question_hash
       FROM questions
       WHERE deleted_at IS NULL
         AND status = 'published'
         AND COALESCE(target_system, 'main_practice') = $1
         AND LOWER(REPLACE(COALESCE(exam_group_id, category, ''), ' ', '')) = $2`,
      [targetSystem, group]
    );
    const existingPublishedRecords: ExistingDbQuestionRecord[] = [];
    const publishedHashes = new Set<string>();
    for (const p of pubRes.rows || []) {
      const pOpts = parseOptionsArray(p.options, p);
      const pAns = pOpts[Number(p.correct_answer)] || '';
      existingPublishedRecords.push({
        question: String(p.question_text || ''),
        correctAnswerText: pAns,
      });
      const h = p.normalized_question_hash || computeNormalizedQuestionHash(String(p.question_text || ''));
      if (h) publishedHashes.add(h);
    }

    const eligibleIds: number[] = [];
    const alreadyPublishedIds: number[] = [];
    const rejectedItems: AutoPublishItemDiagnostic[] = [];
    const needsReviewItems: AutoPublishItemDiagnostic[] = [];
    const acceptedForBatchDedup: Array<{ question: string; options: string[]; correctAnswer: number; correctAnswerText: string }> = [];
    const batchSeenHashes = new Set<string>();

    let duplicatesRejectedCount = 0;
    let invalidRejectedCount = 0;

    for (const row of rows) {
      const qid = Number(row.id);
      const qText = String(row.question_text || '').trim();
      const qPreview = qText.slice(0, 110) || `Question #${qid}`;

      // Already published -> idempotent skip (never duplicate-publish)
      if (row.status === 'published') {
        alreadyPublishedIds.push(qid);
        continue;
      }

      // Stage 12 policy: never auto-publish questions explicitly marked rejected by Admin
      if (String(row.verification_status || '').toLowerCase() === 'rejected') {
        invalidRejectedCount += 1;
        rejectedItems.push({
          id: qid,
          questionPreview: qPreview,
          classification: 'REJECTED',
          agent: 'A4_ELIGIBILITY',
          reasons: ['Question was previously rejected during Admin Review (Stage 12).'],
        });
        continue;
      }

      // ------------------------------------------------------------------
      // Agent A1 – Syllabus Mapping Agent (strict Group/Subject/Standard/Unit/Lesson/Language/Target)
      // ------------------------------------------------------------------
      const rowGroup = normalizeGroup(row.exam_group_id || row.category);
      const rowStd = Number(row.standard_id ?? row.class_id ?? 0);
      const rowUnit = Number(row.unit_id ?? 0);
      const hasLesson = Boolean(
        (row.lesson_id && String(row.lesson_id).trim()) ||
          (row.lesson_title && String(row.lesson_title).trim())
      );
      const rowTarget = String(row.target_system || 'main_practice');
      const a1Issues: string[] = [];

      if (rowGroup !== group) {
        a1Issues.push(`Group mismatch: question belongs to "${rowGroup || 'unknown'}", selected "${group}".`);
      }
      if (rowTarget !== targetSystem) {
        a1Issues.push(`Target system mismatch: question belongs to "${rowTarget}", selected "${targetSystem}".`);
      }
      if (!row.subject || !String(row.subject).trim()) {
        a1Issues.push('Missing subject metadata.');
      }
      if (!Number.isInteger(rowStd) || rowStd < 6 || rowStd > 12) {
        a1Issues.push('Missing or invalid Standard (must be 6–12).');
      }
      if (!Number.isInteger(rowUnit) || rowUnit < 1) {
        a1Issues.push('Missing or invalid Unit ID.');
      }
      if (targetSystem === 'study_materials' && !hasLesson) {
        a1Issues.push('Missing Lesson metadata required for Study Materials lesson-wise publishing.');
      }

      if (a1Issues.length > 0) {
        needsReviewItems.push({
          id: qid,
          questionPreview: qPreview,
          classification: 'NEEDS_REVIEW',
          agent: 'A1_SYLLABUS',
          reasons: a1Issues,
        });
        continue;
      }

      // ------------------------------------------------------------------
      // Agent A2 – Question Validation Agent (complete stem, 4 options, valid answer, mandatory explanation, language)
      // ------------------------------------------------------------------
      const options = parseOptionsArray(row.options, row);
      const rowLang = String(row.language || (filters.language && filters.language !== 'all' ? filters.language : 'english')).toLowerCase();
      const validation = validateMcqCompletenessAndConsistency({
        question: qText,
        options,
        correctAnswer: row.correct_answer,
        explanation: row.explanation,
        language: rowLang,
      });

      if (!validation.valid) {
        invalidRejectedCount += 1;
        rejectedItems.push({
          id: qid,
          questionPreview: qPreview,
          classification: 'REJECTED',
          agent: 'A2_VALIDATION',
          reasons: validation.reasons,
        });
        continue;
      }

      // ------------------------------------------------------------------
      // Agent A3 – Duplicate Detection Agent (exact, normalized, semantic, reverse vs published & current batch)
      // ------------------------------------------------------------------
      const normHash = row.normalized_question_hash || computeNormalizedQuestionHash(qText);
      const ansText = options[Number(row.correct_answer)] || '';

      if (publishedHashes.has(normHash) || batchSeenHashes.has(normHash)) {
        duplicatesRejectedCount += 1;
        rejectedItems.push({
          id: qid,
          questionPreview: qPreview,
          classification: 'REJECTED',
          agent: 'A3_DUPLICATE',
          reasons: [
            publishedHashes.has(normHash)
              ? 'Exact/normalized duplicate of an already published question.'
              : 'Exact/normalized duplicate within the current auto-publish batch.',
          ],
        });
        continue;
      }

      const dupCheck = checkQuestionDuplicate(
        qText,
        acceptedForBatchDedup,
        existingPublishedRecords,
        ansText,
        options
      );
      if (dupCheck.isDuplicate) {
        duplicatesRejectedCount += 1;
        rejectedItems.push({
          id: qid,
          questionPreview: qPreview,
          classification: 'REJECTED',
          agent: 'A3_DUPLICATE',
          reasons: [
            `${dupCheck.reason || 'SEMANTIC'} duplicate detected against "${String(dupCheck.matchedQuestion || '').slice(0, 75)}"`,
          ],
        });
        continue;
      }

      // ------------------------------------------------------------------
      // Agent A4 – Publishing Eligibility Agent -> READY_TO_PUBLISH
      // ------------------------------------------------------------------
      batchSeenHashes.add(normHash);
      acceptedForBatchDedup.push({
        question: qText,
        options,
        correctAnswer: Number(row.correct_answer),
        correctAnswerText: ansText,
      });
      eligibleIds.push(qid);
    }

    log(
      'A4_ELIGIBILITY',
      'success',
      `Classification complete: ${eligibleIds.length} Ready to Publish, ${alreadyPublishedIds.length} Already Published, ${duplicatesRejectedCount} Duplicates Rejected, ${invalidRejectedCount} Invalid Rejected, ${needsReviewItems.length} Needs Review.`
    );

    return {
      filters: { ...filters, tnpscGroup: group, targetSystem },
      totalMatching: rows.length,
      validatedCount: rows.length,
      verifiedCount: eligibleIds.length,
      readyToPublishCount: eligibleIds.length,
      alreadyPublishedCount: alreadyPublishedIds.length,
      duplicatesRejectedCount,
      invalidRejectedCount,
      needsReviewCount: needsReviewItems.length,
      eligibleIds,
      alreadyPublishedIds,
      rejectedItems,
      needsReviewItems,
      logs,
    };
  }

  /**
   * Executes the full 5-Agent Auto Publish pipeline (A1 -> A2 -> A3 -> A4 -> A5)
   * after Admin confirmation, with idempotency protection, transactional publishing,
   * cache invalidation, and full execution history logging.
   */
  async executeAutoPublish(
    filters: AutoPublishFilterInput,
    adminId: string,
    options?: AutoPublishExecutionOptions
  ): Promise<AutoPublishExecutionRecord> {
    await this.ensureSchema();

    // Idempotency guard: if the same idempotencyKey already completed, return the recorded execution
    if (filters.idempotencyKey) {
      const existing = await pool.query(
        `SELECT * FROM ai_auto_publish_executions WHERE idempotency_key = $1`,
        [filters.idempotencyKey]
      );
      if (existing.rows.length > 0) {
        return this.mapExecutionRow(existing.rows[0]);
      }
    }

    const preview = await this.previewAutoPublish(filters);
    const executionId = `aap_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const batchId = `aap_batch_${Date.now().toString(36)}`;
    const startedAt = new Date().toISOString();
    const logs: AutoPublishLogEntry[] = [...preview.logs];
    const log = (agent: string, level: AutoPublishLogEntry['level'], message: string) => {
      logs.push({ ts: new Date().toISOString(), agent, level, message });
    };

    const std = parseOptionalInt(filters.standard);
    const unitId = parseOptionalInt(filters.unitId);

    // Record initial execution row
    await pool.query(
      `INSERT INTO ai_auto_publish_executions (
        execution_id, batch_id, admin_id, target_system, tnpsc_group, subject,
        standard, unit_id, lesson_id, lesson_title, language, difficulty,
        requested_scope, matching_count, validated_count, eligible_count,
        already_published_count, duplicates_rejected_count, invalid_rejected_count,
        needs_review_count, status, rejected_items_json, logs_json, idempotency_key, started_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'running',$21::jsonb,$22::jsonb,$23,$24)`,
      [
        executionId,
        batchId,
        adminId || 'admin',
        preview.filters.targetSystem,
        preview.filters.tnpscGroup,
        filters.subject && filters.subject !== 'all' ? filters.subject : null,
        std,
        unitId,
        filters.lessonId && filters.lessonId !== 'all' ? filters.lessonId : null,
        filters.lessonTitle && filters.lessonTitle !== 'all' ? filters.lessonTitle : null,
        String(filters.language || 'all'),
        String(filters.difficulty || 'all'),
        filters.scope,
        preview.totalMatching,
        preview.validatedCount,
        preview.readyToPublishCount,
        preview.alreadyPublishedCount,
        preview.duplicatesRejectedCount,
        preview.invalidRejectedCount,
        preview.needsReviewCount,
        JSON.stringify([...preview.rejectedItems, ...preview.needsReviewItems]),
        JSON.stringify(logs),
        filters.idempotencyKey || null,
        startedAt,
      ]
    );

    // Mark NEEDS_REVIEW items in DB so they stay isolated in staging for manual syllabus correction
    if (preview.needsReviewItems.length > 0) {
      const nrIds = preview.needsReviewItems.map((i) => i.id);
      await pool.query(
        `UPDATE questions SET verification_status = 'needs_review', updated_at = CURRENT_TIMESTAMP
         WHERE id = ANY($1::int[]) AND status = 'staging'`,
        [nrIds]
      );
    }

    // ------------------------------------------------------------------
    // Agent A5 – Auto Publishing Agent (transactional publishing by chunks)
    // ------------------------------------------------------------------
    const { publishedIds, failedIds, publishLogs } = await this.publishQuestionIdsSafely(
      preview.eligibleIds,
      preview.filters.targetSystem,
      preview.filters.tnpscGroup,
      options?.simulateFailureIds
    );
    logs.push(...publishLogs);

    if (publishedIds.length > 0) {
      invalidateQuestionCountCaches();
      void cacheService.invalidatePrefix('questions:').catch(() => {});
      log(
        'A5_PUBLISHING',
        'success',
        `Published ${publishedIds.length} verified MCQ(s) to ${preview.filters.targetSystem} (${preview.filters.tnpscGroup.toUpperCase()}) and invalidated student caches.`
      );
    } else if (preview.readyToPublishCount === 0) {
      log('A5_PUBLISHING', 'info', 'No new eligible staging questions required publishing.');
    }

    const finalStatus: AutoPublishExecutionRecord['status'] =
      failedIds.length > 0
        ? publishedIds.length > 0
          ? 'partial'
          : 'failed'
        : 'completed';
    const completedAt = new Date().toISOString();

    await pool.query(
      `UPDATE ai_auto_publish_executions
       SET published_count = $2,
           failed_count = $3,
           status = $4,
           published_ids_json = $5::jsonb,
           failed_ids_json = $6::jsonb,
           logs_json = $7::jsonb,
           completed_at = $8,
           updated_at = CURRENT_TIMESTAMP
       WHERE execution_id = $1`,
      [
        executionId,
        publishedIds.length,
        failedIds.length,
        finalStatus,
        JSON.stringify(publishedIds),
        JSON.stringify(failedIds),
        JSON.stringify(logs),
        completedAt,
      ]
    );

    const updated = await pool.query(
      `SELECT * FROM ai_auto_publish_executions WHERE execution_id = $1`,
      [executionId]
    );
    return this.mapExecutionRow(updated.rows[0]);
  }

  /**
   * Transaction-safe chunked publisher (reuses Stage 13 publishing invariants).
   * Only publishes rows still in `status = 'staging'` matching the exact `target_system` & `tnpscGroup`.
   */
  private async publishQuestionIdsSafely(
    ids: number[],
    targetSystem: AutoPublishTargetSystem,
    tnpscGroup: string,
    simulateFailureIds?: number[]
  ): Promise<{ publishedIds: number[]; failedIds: number[]; publishLogs: AutoPublishLogEntry[] }> {
    const publishedIds: number[] = [];
    const failedIds: number[] = [];
    const publishLogs: AutoPublishLogEntry[] = [];
    const simSet = new Set((simulateFailureIds || []).map(Number));

    if (ids.length === 0) {
      return { publishedIds, failedIds, publishLogs };
    }

    // Publish in isolated per-question/chunk transactions so a single failure never corrupts successful items
    const CHUNK_SIZE = simSet.size > 0 ? 1 : 25;
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      let client: PoolClient | undefined;
      try {
        if (chunk.some((id) => simSet.has(id))) {
          throw new Error(`Simulated publishing transaction failure for question ID(s): ${chunk.join(', ')}`);
        }
        const txClient = await pool.connect();
        client = txClient;
        await txClient.query('BEGIN');

        const lockRes = await txClient.query(
          `SELECT id, status, target_system, exam_group_id, category
           FROM questions
           WHERE id = ANY($1::int[])
           FOR UPDATE`,
          [chunk]
        );

        const validStagingIds = lockRes.rows
          .filter(
            (r: any) =>
              r.status === 'staging' &&
              String(r.target_system || 'main_practice') === targetSystem &&
              normalizeGroup(r.exam_group_id || r.category) === tnpscGroup
          )
          .map((r: any) => Number(r.id));

        if (validStagingIds.length > 0) {
          const upd = await txClient.query(
            `UPDATE questions
             SET status = 'published',
                 verification_status = 'verified',
                 exam_group_id = COALESCE(exam_group_id, category),
                 subject_id = COALESCE(subject_id, LOWER(REPLACE(subject, ' ', '-'))),
                 standard_id = COALESCE(standard_id, class_id),
                 option_a = COALESCE(option_a, options->>0),
                 option_b = COALESCE(option_b, options->>1),
                 option_c = COALESCE(option_c, options->>2),
                 option_d = COALESCE(option_d, options->>3),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ANY($1::int[]) AND status = 'staging'
             RETURNING id`,
            [validStagingIds]
          );
          for (const row of upd.rows) {
            publishedIds.push(Number(row.id));
          }
        }

        await txClient.query('COMMIT');
      } catch (err: any) {
        if (client) {
          await client.query('ROLLBACK').catch(() => {});
        }
        failedIds.push(...chunk);
        publishLogs.push({
          ts: new Date().toISOString(),
          agent: 'A5_PUBLISHING',
          level: 'error',
          message: `Failed publishing chunk [${chunk.join(', ')}]: ${err?.message || err}`,
        });
      } finally {
        client?.release();
      }
    }

    return { publishedIds, failedIds, publishLogs };
  }

  /**
   * Retries ONLY previously failed question IDs for an execution.
   * Never re-publishes or duplicates already published questions.
   */
  async retryFailedQuestions(
    executionId: string,
    adminId: string
  ): Promise<AutoPublishExecutionRecord> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT * FROM ai_auto_publish_executions WHERE execution_id = $1`,
      [executionId]
    );
    if (res.rows.length === 0) {
      throw new Error(`Auto Publish execution "${executionId}" not found.`);
    }
    const row = res.rows[0];
    const existingPublished: number[] = Array.isArray(row.published_ids_json)
      ? row.published_ids_json.map(Number)
      : [];
    const existingFailed: number[] = Array.isArray(row.failed_ids_json)
      ? row.failed_ids_json.map(Number)
      : [];
    const logs: AutoPublishLogEntry[] = Array.isArray(row.logs_json) ? [...row.logs_json] : [];

    // Filter out any ID already published (strict idempotency)
    const publishedSet = new Set(existingPublished);
    const toRetry = existingFailed.filter((id) => !publishedSet.has(id));

    if (toRetry.length === 0) {
      return this.mapExecutionRow(row);
    }

    logs.push({
      ts: new Date().toISOString(),
      agent: 'A5_PUBLISHING',
      level: 'info',
      message: `Admin "${adminId}" initiated failed-only retry for ${toRetry.length} question(s): [${toRetry.join(', ')}].`,
    });

    const { publishedIds: newlyPublished, failedIds: stillFailed, publishLogs } =
      await this.publishQuestionIdsSafely(
        toRetry,
        row.target_system as AutoPublishTargetSystem,
        String(row.tnpsc_group)
      );
    logs.push(...publishLogs);

    const mergedPublished = Array.from(new Set([...existingPublished, ...newlyPublished]));
    if (newlyPublished.length > 0) {
      invalidateQuestionCountCaches();
      void cacheService.invalidatePrefix('questions:').catch(() => {});
      logs.push({
        ts: new Date().toISOString(),
        agent: 'A5_PUBLISHING',
        level: 'success',
        message: `Retry published ${newlyPublished.length} previously failed question(s). Total published: ${mergedPublished.length}.`,
      });
    }

    const newStatus: AutoPublishExecutionRecord['status'] =
      stillFailed.length === 0 ? 'completed' : mergedPublished.length > 0 ? 'partial' : 'failed';

    await pool.query(
      `UPDATE ai_auto_publish_executions
       SET published_count = $2,
           failed_count = $3,
           status = $4,
           published_ids_json = $5::jsonb,
           failed_ids_json = $6::jsonb,
           logs_json = $7::jsonb,
           completed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE execution_id = $1`,
      [
        executionId,
        mergedPublished.length,
        stillFailed.length,
        newStatus,
        JSON.stringify(mergedPublished),
        JSON.stringify(stillFailed),
        JSON.stringify(logs),
      ]
    );

    const updated = await pool.query(
      `SELECT * FROM ai_auto_publish_executions WHERE execution_id = $1`,
      [executionId]
    );
    return this.mapExecutionRow(updated.rows[0]);
  }

  async listHistory(limit = 20): Promise<AutoPublishExecutionRecord[]> {
    await this.ensureSchema();
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const res = await pool.query(
      `SELECT * FROM ai_auto_publish_executions ORDER BY started_at DESC LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r: any) => this.mapExecutionRow(r));
  }

  async getExecution(executionId: string): Promise<AutoPublishExecutionRecord | null> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT * FROM ai_auto_publish_executions WHERE execution_id = $1`,
      [executionId]
    );
    return res.rows.length > 0 ? this.mapExecutionRow(res.rows[0]) : null;
  }

  async getPublishedQuestionsForExecution(executionId: string): Promise<any[]> {
    const exec = await this.getExecution(executionId);
    if (!exec || exec.publishedIds.length === 0) return [];
    const res = await pool.query(
      `SELECT id, category, subject, COALESCE(standard_id, class_id) AS standard,
              unit_id, lesson_id, lesson_title, language, difficulty,
              question_text, options, correct_answer, explanation, status, target_system
       FROM questions
       WHERE id = ANY($1::int[])
       ORDER BY id ASC`,
      [exec.publishedIds]
    );
    return res.rows;
  }

  private mapExecutionRow(r: any): AutoPublishExecutionRecord {
    return {
      executionId: String(r.execution_id),
      batchId: String(r.batch_id),
      adminId: String(r.admin_id),
      targetSystem: r.target_system === 'main_practice' ? 'main_practice' : 'study_materials',
      tnpscGroup: String(r.tnpsc_group),
      subject: r.subject ? String(r.subject) : null,
      standard: r.standard != null ? Number(r.standard) : null,
      unitId: r.unit_id != null ? Number(r.unit_id) : null,
      lessonId: r.lesson_id ? String(r.lesson_id) : null,
      lessonTitle: r.lesson_title ? String(r.lesson_title) : null,
      language: String(r.language || 'all'),
      difficulty: String(r.difficulty || 'all'),
      requestedScope: (r.requested_scope || 'all_matching') as AutoPublishScope,
      totalMatching: Number(r.matching_count || 0),
      validatedCount: Number(r.validated_count || 0),
      eligibleCount: Number(r.eligible_count || 0),
      alreadyPublishedCount: Number(r.already_published_count || 0),
      duplicatesRejectedCount: Number(r.duplicates_rejected_count || 0),
      invalidRejectedCount: Number(r.invalid_rejected_count || 0),
      needsReviewCount: Number(r.needs_review_count || 0),
      publishedCount: Number(r.published_count || 0),
      failedCount: Number(r.failed_count || 0),
      status: r.status || 'completed',
      publishedIds: Array.isArray(r.published_ids_json) ? r.published_ids_json.map(Number) : [],
      failedIds: Array.isArray(r.failed_ids_json) ? r.failed_ids_json.map(Number) : [],
      rejectedItems: Array.isArray(r.rejected_items_json) ? r.rejected_items_json : [],
      logs: Array.isArray(r.logs_json) ? r.logs_json : [],
      startedAt: r.started_at ? new Date(r.started_at).toISOString() : new Date().toISOString(),
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    };
  }
}

export const aiAutoPublishAgentService = new AiAutoPublishAgentService();
