/**
 * Real-Time Multi-Agent AI Workflow Orchestrator Service
 *
 * Orchestrates the complete 11-stage TNPSC MCQ generation & publishing pipeline:
 *  1. Admin Input
 *  2. Syllabus Parser Agent
 *  3. Textbook Reading Agent
 *  4. Gemini MCQ Generator Agent
 *  5. Quality Verification Agent
 *  6. Duplicate Detection Agent
 *  7. Database Upload Agent
 *  8. PostgreSQL Staging
 *  9. Admin Review & Approval (Mandatory Human-in-the-Loop Gate)
 * 10. Publishing Agent
 * 11. Live Website
 *
 * Design guarantees:
 * - Zero fake progress or simulated database writes; every stage runs real services.
 * - Full PostgreSQL persistence (`ai_workflow_runs`, `ai_workflow_events`) for refresh recovery.
 * - Real-time Server-Sent Events (SSE) with monotonic event IDs and Last-Event-ID replay.
 * - Explicit Admin approval is mandatory before Publishing Agent can touch `status = 'published'`.
 * - Never exposes secrets, API keys, or tokens in logs, packets, or SSE payloads.
 */

import { EventEmitter } from 'events';
import crypto from 'crypto';
import pool from '../db';
import { generateMcqs, GeneratedMcqItem } from './mcqGenerator';
import {
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
  extractAndReadTextbookLesson,
  ResolvedTextbookRecord,
  ResolvedSyllabusMapping,
  ResolvedLessonMapping,
} from './aiWorkflowTextbookResolver';
import {
  checkQuestionDuplicate,
  computeConceptFingerprint,
  computeNormalizedQuestionHash,
  isValidQuestionText,
  resolveCorrectAnswerIndex,
  ExistingDbQuestionRecord,
} from './questionValidator';
import { auditMcqQuality } from './mcqQualityAuditor';
import { AIProviderConfigService } from './ai/ai-provider-config.service';
import { AIProviderName } from './ai/ai-provider.interface';
import { invalidateCachePrefix } from '../utils/cache';
import { cacheService } from './cacheService';

export type WorkflowStageKey =
  | 'admin_input'
  | 'syllabus_parser'
  | 'textbook_lookup'
  | 'ai_syllabus_mapping'
  | 'lesson_mapping'
  | 'textbook_reader'
  | 'gemini_mcq_generator'
  | 'quality_verifier'
  | 'duplicate_detector'
  | 'database_uploader'
  | 'postgresql_staging'
  | 'admin_review'
  | 'publishing_agent'
  | 'live_website';

export type AgentExecutionStatus = 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'PAUSED';

export type WorkflowRunStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'publishing'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'rejected';

export type WorkflowEventType =
  | 'workflow.started'
  | 'agent.started'
  | 'agent.progress'
  | 'agent.completed'
  | 'agent.failed'
  | 'agent.paused'
  | 'agent.resumed'
  | 'textbook.lookup.started'
  | 'textbook.lookup.completed'
  | 'syllabus.mapping.started'
  | 'syllabus.mapping.completed'
  | 'lesson.mapping.started'
  | 'lesson.mapping.completed'
  | 'textbook.extraction.started'
  | 'textbook.extraction.completed'
  | 'textbook.indexing.completed'
  | 'textbook.indexing.failed'
  | 'generator.started'
  | 'generator.completed'
  | 'staging.uploaded'
  | 'admin.approval.required'
  | 'publishing.completed'
  | 'admin.rejected'
  | 'workflow.stopped';

export interface StageLogEntry {
  ts: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface WorkflowStageState {
  index: number;
  key: WorkflowStageKey;
  name: string;
  shortName: string;
  category: 'input' | 'agent' | 'database' | 'approval' | 'live';
  status: AgentExecutionStatus;
  progress: number;
  currentOperation: string;
  inputCount: number;
  outputCount: number;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  lastTask: string | null;
  errorMessage: string | null;
  inputSummary: Record<string, unknown> | null;
  outputSummary: Record<string, unknown> | null;
  logs: StageLogEntry[];
}

export interface WorkflowDataPacket {
  packetId: string;
  taskId: string;
  sourceStageKey: WorkflowStageKey;
  sourceAgent: string;
  destStageKey: WorkflowStageKey;
  destAgent: string;
  dataType: string;
  recordCount: number;
  status: 'in_transit' | 'delivered' | 'rejected' | 'failed';
  timestamp: string;
  summary: string;
}

export interface WorkflowStartConfig {
  category: string;
  examGroupId?: string;
  subjectId?: string;
  standard: number;
  standardId?: number;
  subject: string;
  unitId: number;
  unitTitle?: string;
  lessonTitle: string;
  lessonId?: string;
  topic?: string;
  language: 'tamil' | 'english';
  questionCount: number;
  difficulty: 'Easy' | 'Medium' | 'Moderate' | 'Hard' | 'Difficult' | 'Advanced' | 'Mixed';
  provider?: AIProviderName;
  textbookId?: number;
  customText?: string;
  targetSystem?: 'study_materials' | 'main_practice';
}

export interface WorkflowEventRecord {
  eventId: number;
  workflowId: string;
  eventType: WorkflowEventType;
  stageKey: WorkflowStageKey | null;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface WorkflowRunSnapshot {
  workflowId: string;
  adminUser: string;
  status: WorkflowRunStatus;
  currentStageKey: WorkflowStageKey;
  overallProgress: number;
  estimatedRemainingMs: number | null;
  config: WorkflowStartConfig;
  stages: WorkflowStageState[];
  packets: WorkflowDataPacket[];
  stagedQuestionIds: number[];
  publishedQuestionIds: number[];
  rejectionReason: string | null;
  lastEventId: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/**
 * Optional dependency injection hooks used ONLY by automated integration tests
 * so CI can deterministically test every stage without requiring live external Gemini quotas.
 */
export interface WorkflowExecutionHooks {
  textbookReader?: (cfg: WorkflowStartConfig) => Promise<{
    textbookId: number | null;
    bookName: string;
    content: string;
    pages: number[];
  }>;
  mcqGenerator?: (params: {
    config: WorkflowStartConfig;
    textbookContent: string;
    topics: string[];
  }) => Promise<GeneratedMcqItem[]>;
}

interface StageDefinition {
  index: number;
  key: WorkflowStageKey;
  name: string;
  shortName: string;
  category: 'input' | 'agent' | 'database' | 'approval' | 'live';
}

export const WORKFLOW_STAGES: StageDefinition[] = [
  { index: 1, key: 'admin_input', name: 'Admin Input', shortName: 'Admin Input', category: 'input' },
  { index: 2, key: 'syllabus_parser', name: 'Syllabus Parser Agent', shortName: 'Syllabus Parser', category: 'agent' },
  { index: 3, key: 'textbook_lookup', name: 'Textbook Management Lookup Agent', shortName: 'Textbook Lookup', category: 'agent' },
  { index: 4, key: 'ai_syllabus_mapping', name: 'AI Syllabus Mapping Agent', shortName: 'AI Syllabus Map', category: 'agent' },
  { index: 5, key: 'lesson_mapping', name: 'Lesson Mapping Agent', shortName: 'Lesson Mapper', category: 'agent' },
  { index: 6, key: 'textbook_reader', name: 'Textbook Reading & PDF Extraction Agent', shortName: 'Textbook Reader', category: 'agent' },
  { index: 7, key: 'gemini_mcq_generator', name: 'Gemini MCQ Generator Agent', shortName: 'Gemini MCQ Gen', category: 'agent' },
  { index: 8, key: 'quality_verifier', name: 'Quality Verification Agent', shortName: 'Quality Verifier', category: 'agent' },
  { index: 9, key: 'duplicate_detector', name: 'Duplicate Detection Agent', shortName: 'Duplicate Detector', category: 'agent' },
  { index: 10, key: 'database_uploader', name: 'Database Upload Agent', shortName: 'DB Uploader', category: 'agent' },
  { index: 11, key: 'postgresql_staging', name: 'PostgreSQL Staging', shortName: 'PG Staging', category: 'database' },
  { index: 12, key: 'admin_review', name: 'Admin Review & Approval', shortName: 'Admin Approval', category: 'approval' },
  { index: 13, key: 'publishing_agent', name: 'Publishing Agent', shortName: 'Publishing Agent', category: 'agent' },
  { index: 14, key: 'live_website', name: 'Live Website', shortName: 'Live Website', category: 'live' },
];

const STAGE_NAME_MAP = new Map<WorkflowStageKey, string>(
  WORKFLOW_STAGES.map((s) => [s.key, s.name])
);

interface WorkflowRuntimeContext {
  paused: boolean;
  stopped: boolean;
  resumeWaiters: Array<() => void>;
  parsedTopics: string[];
  resolvedTextbook: ResolvedTextbookRecord | null;
  resolvedSyllabusMap: ResolvedSyllabusMapping | null;
  resolvedLessonMap: ResolvedLessonMapping | null;
  textbookId: number | null;
  textbookName: string | null;
  textbookPages: number[];
  textbookContent: string;
  extractedChunkCount: number;
  generatedMcqs: GeneratedMcqItem[];
  verifiedMcqs: GeneratedMcqItem[];
  deduplicatedMcqs: GeneratedMcqItem[];
  hooks?: WorkflowExecutionHooks;
}

class AiWorkflowOrchestratorService {
  private readonly bus = new EventEmitter();
  private readonly runtimes = new Map<string, WorkflowRuntimeContext>();
  private readonly persistQueues = new Map<string, Promise<unknown>>();
  private readonly seenIdempotencyKeys = new Map<string, Map<string, WorkflowEventRecord>>();
  private schemaEnsured = false;

  constructor() {
    this.bus.setMaxListeners(200);
  }

  /**
   * Additive PostgreSQL schema initialization (never modifies existing tables).
   */
  async ensureSchema(): Promise<void> {
    if (this.schemaEnsured) return;
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ai_workflow_runs (
        workflow_id VARCHAR(80) PRIMARY KEY,
        admin_user VARCHAR(120) NOT NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'idle',
        current_stage_key VARCHAR(60) NOT NULL DEFAULT 'admin_input',
        overall_progress INTEGER NOT NULL DEFAULT 0,
        config JSONB NOT NULL,
        stages_state JSONB NOT NULL,
        packets JSONB NOT NULL DEFAULT '[]'::jsonb,
        staged_question_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        published_question_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        rejection_reason TEXT,
        last_event_id INTEGER NOT NULL DEFAULT 0,
        started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS ai_workflow_events (
        id SERIAL PRIMARY KEY,
        workflow_id VARCHAR(80) NOT NULL REFERENCES ai_workflow_runs(workflow_id) ON DELETE CASCADE,
        event_id INTEGER NOT NULL,
        event_type VARCHAR(60) NOT NULL,
        stage_key VARCHAR(60),
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (workflow_id, event_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ai_workflow_runs_updated
        ON ai_workflow_runs (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ai_workflow_events_wf_eid
        ON ai_workflow_events (workflow_id, event_id ASC);

      ALTER TABLE ai_workflow_runs
        ADD COLUMN IF NOT EXISTS checkpoint_mcqs JSONB NOT NULL DEFAULT '[]'::jsonb;
    `);
    this.schemaEnsured = true;
  }

  /**
   * Subscribe to real-time workflow events for SSE streaming.
   */
  subscribe(workflowId: string, listener: (event: WorkflowEventRecord) => void): () => void {
    const channel = `workflow:${workflowId}`;
    this.bus.on(channel, listener);
    return () => {
      this.bus.off(channel, listener);
    };
  }

  private createInitialStages(): WorkflowStageState[] {
    return WORKFLOW_STAGES.map((def) => ({
      index: def.index,
      key: def.key,
      name: def.name,
      shortName: def.shortName,
      category: def.category,
      status: 'IDLE',
      progress: 0,
      currentOperation: 'Waiting for upstream stage',
      inputCount: 0,
      outputCount: 0,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      lastTask: null,
      errorMessage: null,
      inputSummary: null,
      outputSummary: null,
      logs: [],
    }));
  }

  private computeOverallProgress(stages: WorkflowStageState[]): number {
    const total = stages.reduce((sum, s) => {
      if (s.status === 'COMPLETED') return sum + 100;
      if (s.status === 'RUNNING' || s.status === 'PAUSED') return sum + Math.max(0, Math.min(99, s.progress));
      return sum;
    }, 0);
    return Math.round(total / stages.length);
  }

  private computeEstimatedRemainingMs(stages: WorkflowStageState[], status: WorkflowRunStatus): number | null {
    if (status !== 'running' && status !== 'publishing') return null;
    const completedAgents = stages.filter(
      (s) => s.status === 'COMPLETED' && typeof s.durationMs === 'number' && s.durationMs > 0 && s.key !== 'admin_review'
    );
    if (completedAgents.length < 2) return null;
    const avgMs = completedAgents.reduce((acc, s) => acc + (s.durationMs || 0), 0) / completedAgents.length;
    const remainingStages = stages.filter(
      (s) => s.status !== 'COMPLETED' && s.key !== 'admin_review'
    ).length;
    if (remainingStages <= 0) return null;
    return Math.round(avgMs * remainingStages);
  }

  private sanitizeErrorMessage(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err || 'Unknown workflow error');
    // Scrub anything that looks like an API key or bearer token
    return raw
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
      .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
      .slice(0, 600);
  }

  private rowToSnapshot(row: any): WorkflowRunSnapshot {
    const stages: WorkflowStageState[] = Array.isArray(row.stages_state) ? row.stages_state : [];
    const packets: WorkflowDataPacket[] = Array.isArray(row.packets) ? row.packets : [];
    const status = row.status as WorkflowRunStatus;
    return {
      workflowId: row.workflow_id,
      adminUser: row.admin_user,
      status,
      currentStageKey: row.current_stage_key,
      overallProgress: Number(row.overall_progress || 0),
      estimatedRemainingMs: this.computeEstimatedRemainingMs(stages, status),
      config: row.config,
      stages,
      packets,
      stagedQuestionIds: Array.isArray(row.staged_question_ids) ? row.staged_question_ids : [],
      publishedQuestionIds: Array.isArray(row.published_question_ids) ? row.published_question_ids : [],
      rejectionReason: row.rejection_reason || null,
      lastEventId: Number(row.last_event_id || 0),
      startedAt: new Date(row.started_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    };
  }

  /**
   * Watchdog: detects abandoned or stale `running` workflow runs in PostgreSQL
   * (no active in-memory runtime and no heartbeat for > staleThresholdMs) and transitions
   * them cleanly to `failed` so no workflow can remain stuck in RUNNING indefinitely.
   */
  async reconcileStaleRunningWorkflows(staleThresholdMs = 5 * 60 * 1000): Promise<number> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT * FROM ai_workflow_runs
       WHERE status = 'running'
         AND updated_at < NOW() - ($1::int * INTERVAL '1 millisecond')`,
      [Math.max(60_000, staleThresholdMs)]
    );

    let reconciled = 0;
    for (const row of res.rows) {
      const wfId = String(row.workflow_id);
      if (this.runtimes.has(wfId)) continue; // Actively executing in this process
      const snap = this.rowToSnapshot(row);
      const stuckStage = snap.stages.find((s) => s.key === snap.currentStageKey) || snap.stages.find((s) => s.status === 'RUNNING');
      if (stuckStage) {
        stuckStage.status = 'FAILED';
        stuckStage.errorMessage =
          'Execution timed out or server restarted while stage was running (no heartbeat received). Click "Retry Failed Stage" to resume.';
        stuckStage.currentOperation = 'Stale task terminated by watchdog — ready for retry';
        stuckStage.completedAt = new Date().toISOString();
        this.pushStageLog(stuckStage, 'error', stuckStage.errorMessage);
      }
      snap.status = 'failed';
      await this.persistAndEmit(snap, 'agent.failed', stuckStage?.key || snap.currentStageKey, {
        error: stuckStage?.errorMessage || 'Stale workflow task reconciled by watchdog.',
        watchdogReconciled: true,
      });
      reconciled++;
    }
    return reconciled;
  }

  async getWorkflow(workflowId: string): Promise<WorkflowRunSnapshot | null> {
    await this.ensureSchema();
    await this.reconcileStaleRunningWorkflows().catch(() => {});
    const res = await pool.query(`SELECT * FROM ai_workflow_runs WHERE workflow_id = $1`, [workflowId]);
    if (res.rows.length === 0) return null;
    return this.rowToSnapshot(res.rows[0]);
  }

  async getLatestWorkflow(): Promise<WorkflowRunSnapshot | null> {
    await this.ensureSchema();
    await this.reconcileStaleRunningWorkflows().catch(() => {});
    const res = await pool.query(`SELECT * FROM ai_workflow_runs ORDER BY updated_at DESC LIMIT 1`);
    if (res.rows.length === 0) return null;
    return this.rowToSnapshot(res.rows[0]);
  }

  async listRecentWorkflows(limit = 15): Promise<WorkflowRunSnapshot[]> {
    await this.ensureSchema();
    await this.reconcileStaleRunningWorkflows().catch(() => {});
    const safeLimit = Math.min(Math.max(1, limit), 50);
    const res = await pool.query(
      `SELECT * FROM ai_workflow_runs ORDER BY updated_at DESC LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r: any) => this.rowToSnapshot(r));
  }

  async getEventsSince(workflowId: string, afterEventId: number): Promise<WorkflowEventRecord[]> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT event_id, workflow_id, event_type, stage_key, payload, created_at
       FROM ai_workflow_events
       WHERE workflow_id = $1 AND event_id > $2
       ORDER BY event_id ASC`,
      [workflowId, Math.max(0, afterEventId)]
    );
    return res.rows.map((r: any) => ({
      eventId: Number(r.event_id),
      workflowId: r.workflow_id,
      eventType: r.event_type as WorkflowEventType,
      stageKey: (r.stage_key as WorkflowStageKey) || null,
      timestamp: new Date(r.created_at).toISOString(),
      payload: r.payload || {},
    }));
  }

  private enqueueWorkflowWrite<T>(workflowId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.persistQueues.get(workflowId) || Promise.resolve();
    const next = prev.then(fn, fn);
    this.persistQueues.set(
      workflowId,
      next.catch(() => {})
    );
    return next;
  }

  private async flushWorkflowWrites(workflowId: string): Promise<void> {
    const pending = this.persistQueues.get(workflowId);
    if (pending) {
      await pending.catch(() => {});
    }
  }

  private async saveCheckpointMcqs(workflowId: string, mcqs: GeneratedMcqItem[]): Promise<void> {
    await this.enqueueWorkflowWrite(workflowId, async () => {
      await pool.query(
        `UPDATE ai_workflow_runs
         SET checkpoint_mcqs = $2::jsonb, updated_at = CURRENT_TIMESTAMP
         WHERE workflow_id = $1`,
        [workflowId, JSON.stringify(mcqs)]
      );
    });
  }

  private async loadCheckpointMcqs(workflowId: string): Promise<GeneratedMcqItem[]> {
    const res = await pool.query(
      `SELECT checkpoint_mcqs FROM ai_workflow_runs WHERE workflow_id = $1`,
      [workflowId]
    );
    const raw = res.rows[0]?.checkpoint_mcqs;
    return Array.isArray(raw) ? (raw as GeneratedMcqItem[]) : [];
  }

  private async persistAndEmit(
    snapshot: WorkflowRunSnapshot,
    eventType: WorkflowEventType,
    stageKey: WorkflowStageKey | null,
    extraPayload: Record<string, unknown> = {},
    idempotencyKey?: string
  ): Promise<WorkflowEventRecord> {
    return this.enqueueWorkflowWrite(snapshot.workflowId, async () => {
      // Idempotency guard: if the exact same logical event (same idempotencyKey) is redelivered,
      // log and return the original event without inserting a duplicate row.
      if (idempotencyKey) {
        let wfKeys = this.seenIdempotencyKeys.get(snapshot.workflowId);
        if (!wfKeys) {
          wfKeys = new Map<string, WorkflowEventRecord>();
          this.seenIdempotencyKeys.set(snapshot.workflowId, wfKeys);
        }
        const existing = wfKeys.get(idempotencyKey);
        if (existing) {
          console.warn(
            `[AI Workflow] Idempotent replay ignored for workflow=${snapshot.workflowId} key=${idempotencyKey} (eventId=${existing.eventId})`
          );
          return existing;
        }
      }

      snapshot.overallProgress = this.computeOverallProgress(snapshot.stages);
      snapshot.estimatedRemainingMs = this.computeEstimatedRemainingMs(snapshot.stages, snapshot.status);
      snapshot.updatedAt = new Date().toISOString();

      const eventPayload: Record<string, unknown> = {
        ...extraPayload,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        workflowStatus: snapshot.status,
        currentStageKey: snapshot.currentStageKey,
        overallProgress: snapshot.overallProgress,
        estimatedRemainingMs: snapshot.estimatedRemainingMs,
        stage: stageKey ? snapshot.stages.find((s) => s.key === stageKey) || null : null,
        packets: snapshot.packets,
        stagedQuestionIds: snapshot.stagedQuestionIds,
        publishedQuestionIds: snapshot.publishedQuestionIds,
        rejectionReason: snapshot.rejectionReason,
      };

      const client = await pool.connect();
      let allocatedEventId = snapshot.lastEventId + 1;
      try {
        await client.query('BEGIN');

        // Atomic DB-locked monotonic event_id allocation (guarantees uniqueness across concurrent writes & restarts
        // while preserving the UNIQUE (workflow_id, event_id) constraint).
        const lockRes = await client.query(
          `SELECT last_event_id FROM ai_workflow_runs WHERE workflow_id = $1 FOR UPDATE`,
          [snapshot.workflowId]
        );
        const maxRes = await client.query(
          `SELECT COALESCE(MAX(event_id), 0)::int AS max_eid FROM ai_workflow_events WHERE workflow_id = $1`,
          [snapshot.workflowId]
        );
        const dbRunLast = Number(lockRes.rows[0]?.last_event_id || 0);
        const dbEventsMax = Number(maxRes.rows[0]?.max_eid || 0);
        allocatedEventId = Math.max(dbRunLast, dbEventsMax) + 1;
        snapshot.lastEventId = allocatedEventId;

        await client.query(
          `UPDATE ai_workflow_runs
           SET status = $2,
               current_stage_key = $3,
               overall_progress = $4,
               stages_state = $5::jsonb,
               packets = $6::jsonb,
               staged_question_ids = $7::jsonb,
               published_question_ids = $8::jsonb,
               rejection_reason = $9,
               last_event_id = $10,
               updated_at = $11,
               completed_at = $12
           WHERE workflow_id = $1`,
          [
            snapshot.workflowId,
            snapshot.status,
            snapshot.currentStageKey,
            snapshot.overallProgress,
            JSON.stringify(snapshot.stages),
            JSON.stringify(snapshot.packets),
            JSON.stringify(snapshot.stagedQuestionIds),
            JSON.stringify(snapshot.publishedQuestionIds),
            snapshot.rejectionReason,
            allocatedEventId,
            snapshot.updatedAt,
            snapshot.completedAt,
          ]
        );
        await client.query(
          `INSERT INTO ai_workflow_events (workflow_id, event_id, event_type, stage_key, payload)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [snapshot.workflowId, allocatedEventId, eventType, stageKey, JSON.stringify(eventPayload)]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      const eventRecord: WorkflowEventRecord = {
        eventId: allocatedEventId,
        workflowId: snapshot.workflowId,
        eventType,
        stageKey,
        timestamp: snapshot.updatedAt,
        payload: eventPayload,
      };

      if (idempotencyKey) {
        this.seenIdempotencyKeys.get(snapshot.workflowId)?.set(idempotencyKey, eventRecord);
      }

      this.bus.emit(`workflow:${snapshot.workflowId}`, eventRecord);
      return eventRecord;
    });
  }

  private getStage(snapshot: WorkflowRunSnapshot, key: WorkflowStageKey): WorkflowStageState {
    const found = snapshot.stages.find((s) => s.key === key);
    if (!found) {
      throw new Error(`Unknown workflow stage: ${key}`);
    }
    return found;
  }

  private pushStageLog(
    stage: WorkflowStageState,
    level: StageLogEntry['level'],
    message: string
  ): void {
    stage.logs.push({
      ts: new Date().toISOString(),
      level,
      message,
    });
    if (stage.logs.length > 60) {
      stage.logs = stage.logs.slice(-60);
    }
  }

  private upsertPacket(
    snapshot: WorkflowRunSnapshot,
    params: {
      sourceStageKey: WorkflowStageKey;
      destStageKey: WorkflowStageKey;
      dataType: string;
      recordCount: number;
      status: WorkflowDataPacket['status'];
      summary: string;
    }
  ): WorkflowDataPacket {
    const packetId = `pkt_${params.sourceStageKey}_to_${params.destStageKey}`;
    const packet: WorkflowDataPacket = {
      packetId,
      taskId: snapshot.workflowId,
      sourceStageKey: params.sourceStageKey,
      sourceAgent: STAGE_NAME_MAP.get(params.sourceStageKey) || params.sourceStageKey,
      destStageKey: params.destStageKey,
      destAgent: STAGE_NAME_MAP.get(params.destStageKey) || params.destStageKey,
      dataType: params.dataType,
      recordCount: params.recordCount,
      status: params.status,
      timestamp: new Date().toISOString(),
      summary: params.summary,
    };
    const idx = snapshot.packets.findIndex((p) => p.packetId === packetId);
    if (idx >= 0) {
      snapshot.packets[idx] = packet;
    } else {
      snapshot.packets.push(packet);
    }
    return packet;
  }

  private async checkPauseOrStop(snapshot: WorkflowRunSnapshot, stageKey: WorkflowStageKey): Promise<boolean> {
    const ctx = this.runtimes.get(snapshot.workflowId);
    if (!ctx) return false;
    if (ctx.stopped) return false;

    if (ctx.paused) {
      const stage = this.getStage(snapshot, stageKey);
      stage.status = 'PAUSED';
      stage.currentOperation = 'Paused by administrator';
      this.pushStageLog(stage, 'warn', 'Execution paused by administrator.');
      snapshot.status = 'paused';
      await this.persistAndEmit(snapshot, 'agent.paused', stageKey, {
        reason: 'Paused by administrator',
      });

      await new Promise<void>((resolve) => {
        ctx.resumeWaiters.push(resolve);
      });

      if (ctx.stopped) return false;

      stage.status = 'RUNNING';
      stage.currentOperation = 'Resumed execution';
      this.pushStageLog(stage, 'info', 'Execution resumed by administrator.');
      snapshot.status = 'running';
      await this.persistAndEmit(snapshot, 'agent.resumed', stageKey, {
        reason: 'Resumed by administrator',
      });
    }

    return !ctx.stopped;
  }

  /**
   * Starts a new real-time multi-agent workflow run and executes stages 1..9 asynchronously.
   * Stops at Stage 9 (Admin Review & Approval) awaiting explicit Admin Approve or Reject.
   */
  async startWorkflow(
    config: WorkflowStartConfig,
    adminUser: string,
    hooks?: WorkflowExecutionHooks
  ): Promise<WorkflowRunSnapshot> {
    await this.ensureSchema();

    const cleanLesson = String(config.lessonTitle || '').trim();
    if (!cleanLesson) {
      throw new Error('lessonTitle is required to start the AI Agent Workflow.');
    }
    const rawCount = config.questionCount === undefined ? 50 : Number(config.questionCount);
    if (!Number.isFinite(rawCount) || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > 100) {
      throw new Error('questionCount must be an integer between 1 and 100. Maximum allowed is 100 MCQs per task.');
    }
    const normalizedCategory = String(config.category || config.examGroupId || 'group1').trim().toLowerCase();
    const normalizedStandard = Math.min(Math.max(6, Number(config.standard ?? config.standardId ?? 6)), 12);
    const normalizedConfig: WorkflowStartConfig = {
      category: normalizedCategory,
      examGroupId: String(config.examGroupId || normalizedCategory).trim().toLowerCase(),
      subjectId: config.subjectId ? String(config.subjectId).trim() : undefined,
      standard: normalizedStandard,
      standardId: normalizedStandard,
      subject: String(config.subject || 'General Studies').trim(),
      unitId: Math.max(1, Number(config.unitId) || 1),
      unitTitle: config.unitTitle ? String(config.unitTitle).trim() : undefined,
      lessonTitle: cleanLesson,
      lessonId: config.lessonId ? String(config.lessonId).trim() : undefined,
      topic: config.topic ? String(config.topic).trim() : undefined,
      language: config.language === 'tamil' ? 'tamil' : 'english',
      questionCount: rawCount,
      difficulty: config.difficulty || 'Mixed',
      provider: config.provider || 'gemini',
      textbookId: config.textbookId ? Number(config.textbookId) : undefined,
      customText: config.customText ? String(config.customText).trim() : undefined,
      targetSystem: config.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials',
    };

    const workflowId = `wf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const initialStages = this.createInitialStages();

    await pool.query(
      `INSERT INTO ai_workflow_runs
        (workflow_id, admin_user, status, current_stage_key, overall_progress, config, stages_state, packets, staged_question_ids, published_question_ids, last_event_id, started_at, updated_at)
       VALUES ($1, $2, 'running', 'admin_input', 0, $3::jsonb, $4::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 0, $5, $5)`,
      [workflowId, adminUser, JSON.stringify(normalizedConfig), JSON.stringify(initialStages), now]
    );

    const snapshot: WorkflowRunSnapshot = {
      workflowId,
      adminUser,
      status: 'running',
      currentStageKey: 'admin_input',
      overallProgress: 0,
      estimatedRemainingMs: null,
      config: normalizedConfig,
      stages: initialStages,
      packets: [],
      stagedQuestionIds: [],
      publishedQuestionIds: [],
      rejectionReason: null,
      lastEventId: 0,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
    };

    this.runtimes.set(workflowId, {
      paused: false,
      stopped: false,
      resumeWaiters: [],
      parsedTopics: [],
      resolvedTextbook: null,
      resolvedSyllabusMap: null,
      resolvedLessonMap: null,
      textbookId: normalizedConfig.textbookId || null,
      textbookName: null,
      textbookPages: [],
      textbookContent: normalizedConfig.customText || '',
      extractedChunkCount: 0,
      generatedMcqs: [],
      verifiedMcqs: [],
      deduplicatedMcqs: [],
      hooks,
    });

    await this.persistAndEmit(snapshot, 'workflow.started', 'admin_input', {
      lessonTitle: normalizedConfig.lessonTitle,
      subject: normalizedConfig.subject,
      standard: normalizedConfig.standard,
      questionCount: normalizedConfig.questionCount,
      provider: normalizedConfig.provider,
    });

    // Launch real pipeline asynchronously without blocking the HTTP response
    setImmediate(() => {
      void this.runPipelineFromStage(snapshot, 'admin_input');
    });

    return snapshot;
  }

  private async runPipelineFromStage(
    snapshot: WorkflowRunSnapshot,
    startStage: WorkflowStageKey
  ): Promise<void> {
    const preApprovalOrder: WorkflowStageKey[] = [
      'admin_input',
      'syllabus_parser',
      'textbook_lookup',
      'ai_syllabus_mapping',
      'lesson_mapping',
      'textbook_reader',
      'gemini_mcq_generator',
      'quality_verifier',
      'duplicate_detector',
      'database_uploader',
      'postgresql_staging',
      'admin_review',
    ];

    const startIdx = preApprovalOrder.indexOf(startStage);
    if (startIdx < 0) return;

    for (let i = startIdx; i < preApprovalOrder.length; i++) {
      const stageKey = preApprovalOrder[i];
      const shouldContinue = await this.checkPauseOrStop(snapshot, stageKey);
      if (!shouldContinue) return;

      try {
        await this.executeStage(snapshot, stageKey);
      } catch (err) {
        const stage = this.getStage(snapshot, stageKey);
        const safeErr = this.sanitizeErrorMessage(err);
        stage.status = 'FAILED';
        stage.errorMessage = safeErr;
        stage.currentOperation = 'Stage failed — downstream execution halted';
        stage.completedAt = new Date().toISOString();
        if (stage.startedAt) {
          stage.durationMs = Math.max(1, Date.now() - new Date(stage.startedAt).getTime());
        }
        this.pushStageLog(stage, 'error', safeErr);
        snapshot.status = 'failed';
        snapshot.currentStageKey = stageKey;
        await this.persistAndEmit(snapshot, 'agent.failed', stageKey, {
          error: safeErr,
        });
        return;
      }

      // Stage 9 (Admin Review & Approval) intentionally pauses the workflow for human decision.
      if (stageKey === 'admin_review') {
        return;
      }
    }
  }

  private async executeStage(snapshot: WorkflowRunSnapshot, stageKey: WorkflowStageKey): Promise<void> {
    const ctx = this.runtimes.get(snapshot.workflowId);
    if (!ctx) {
      throw new Error('Workflow runtime context missing.');
    }

    const stage = this.getStage(snapshot, stageKey);
    const cfg = snapshot.config;
    const startedMs = Date.now();

    snapshot.currentStageKey = stageKey;
    stage.status = 'RUNNING';
    stage.progress = 10;
    stage.errorMessage = null;
    stage.startedAt = new Date(startedMs).toISOString();
    stage.completedAt = null;
    stage.durationMs = null;

    const completeStage = async (
      outputCount: number,
      lastTask: string,
      outputSummary: Record<string, unknown>,
      packetSpec?: {
        destStageKey: WorkflowStageKey;
        dataType: string;
        recordCount: number;
        summary: string;
      }
    ) => {
      stage.status = 'COMPLETED';
      stage.progress = 100;
      stage.outputCount = outputCount;
      stage.lastTask = lastTask;
      stage.currentOperation = lastTask;
      stage.completedAt = new Date().toISOString();
      stage.durationMs = Math.max(1, Date.now() - startedMs);
      stage.outputSummary = outputSummary;
      this.pushStageLog(stage, 'success', lastTask);

      if (packetSpec) {
        this.upsertPacket(snapshot, {
          sourceStageKey: stageKey,
          destStageKey: packetSpec.destStageKey,
          dataType: packetSpec.dataType,
          recordCount: packetSpec.recordCount,
          status: 'delivered',
          summary: packetSpec.summary,
        });
      }

      await this.persistAndEmit(snapshot, 'agent.completed', stageKey, {
        outputCount,
        durationMs: stage.durationMs,
        lastTask,
      });
    };

    switch (stageKey) {
      case 'admin_input': {
        stage.inputCount = 1;
        stage.currentOperation = 'Validating admin workflow parameters';
        stage.inputSummary = {
          examGroup: cfg.category,
          subject: cfg.subject,
          standard: cfg.standard,
          unitId: cfg.unitId,
          lessonTitle: cfg.lessonTitle,
          questionCount: cfg.questionCount,
          language: cfg.language,
          difficulty: cfg.difficulty,
        };
        this.pushStageLog(
          stage,
          'info',
          `Received workflow request for "${cfg.lessonTitle}" (Std ${cfg.standard}, ${cfg.subject}, target ${cfg.questionCount} MCQs).`
        );
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        await completeStage(
          1,
          `Validated task brief for ${cfg.lessonTitle} (${cfg.questionCount} MCQs)`,
          { validated: true, targetSystem: cfg.targetSystem || 'study_materials' },
          {
            destStageKey: 'syllabus_parser',
            dataType: 'Admin Task Brief',
            recordCount: 1,
            summary: `${cfg.category.toUpperCase()} • Std ${cfg.standard} • ${cfg.lessonTitle}`,
          }
        );
        break;
      }

      case 'syllabus_parser': {
        stage.inputCount = 1;
        stage.currentOperation = 'Querying PostgreSQL syllabus & lesson topics';
        stage.inputSummary = {
          category: cfg.category,
          subject: cfg.subject,
          standard: cfg.standard,
          lessonTitle: cfg.lessonTitle,
          lessonId: cfg.lessonId || null,
        };
        this.pushStageLog(stage, 'info', `Parsing syllabus metadata for "${cfg.lessonTitle}"...`);
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const topics = new Set<string>();
        if (cfg.topic) topics.add(cfg.topic);

        // Real DB lookup against study_topics / study_lessons if present
        try {
          const topicRows = await pool.query(
            `SELECT DISTINCT t.title
             FROM study_topics t
             JOIN study_lessons l ON l.id = t.lesson_id
             WHERE LOWER(TRIM(l.title)) = LOWER(TRIM($1))
                OR ($2::text IS NOT NULL AND l.id::text = $2::text)
             LIMIT 25`,
            [cfg.lessonTitle, cfg.lessonId || null]
          );
          for (const row of topicRows.rows) {
            if (row.title) topics.add(String(row.title).trim());
          }
        } catch {
          // Non-fatal if study_topics table is empty or differently keyed
        }

        stage.progress = 60;
        stage.currentOperation = 'Structuring TNPSC syllabus topic checklist';
        await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
          progress: 60,
          operation: stage.currentOperation,
        });

        if (topics.size === 0) {
          topics.add(cfg.lessonTitle);
        }
        ctx.parsedTopics = Array.from(topics);

        await completeStage(
          ctx.parsedTopics.length,
          `Extracted ${ctx.parsedTopics.length} syllabus topic(s) for Unit ${cfg.unitId}`,
          { topics: ctx.parsedTopics, unitId: cfg.unitId, standard: cfg.standard },
          {
            destStageKey: 'textbook_lookup',
            dataType: 'Syllabus Data Packet',
            recordCount: ctx.parsedTopics.length,
            summary: `${ctx.parsedTopics.length} syllabus topics mapped for "${cfg.lessonTitle}"`,
          }
        );
        break;
      }

      case 'textbook_lookup': {
        stage.inputCount = 1;
        stage.currentOperation = `Searching Textbook Management for Std ${cfg.standard} ${cfg.subject} (${cfg.language === 'tamil' ? 'Tamil' : 'English'} medium)`;
        stage.inputSummary = {
          standard: cfg.standard,
          subject: cfg.subject,
          unitId: cfg.unitId,
          lessonTitle: cfg.lessonTitle,
          medium: cfg.language === 'tamil' ? 'Tamil' : 'English',
        };
        this.pushStageLog(stage, 'info', stage.currentOperation);
        await this.persistAndEmit(snapshot, 'textbook.lookup.started', stageKey, {
          operation: stage.currentOperation,
        });

        if (ctx.hooks?.textbookReader) {
          const hooked = await ctx.hooks.textbookReader(cfg);
          ctx.resolvedTextbook = {
            textbookId: hooked.textbookId,
            materialId: null,
            googleDriveFileId: null,
            bookName: hooked.bookName,
            standard: cfg.standard,
            subject: cfg.subject,
            mappedSubjects: [cfg.subject],
            medium: cfg.language === 'tamil' ? 'Tamil' : 'English',
            term: 'Term 1',
            volume: null,
            status: 'completed',
            indexingStatus: 'COMPLETED',
            pageCount: hooked.pages.length,
            indexedPages: hooked.pages.length,
            contentRows: hooked.pages.length,
            needsExtraction: false,
            needsIndexing: false,
          };
        } else {
          ctx.resolvedTextbook = await lookupTextbookInManagement(cfg);
        }

        ctx.textbookId = ctx.resolvedTextbook.textbookId;
        ctx.textbookName = ctx.resolvedTextbook.bookName;

        await this.persistAndEmit(snapshot, 'textbook.lookup.completed', stageKey, {
          textbookId: ctx.resolvedTextbook.textbookId,
          bookName: ctx.resolvedTextbook.bookName,
          mappedSubjects: ctx.resolvedTextbook.mappedSubjects,
          medium: ctx.resolvedTextbook.medium,
          term: ctx.resolvedTextbook.term,
          needsExtraction: ctx.resolvedTextbook.needsExtraction,
        });

        await completeStage(
          1,
          `Located Textbook ${ctx.resolvedTextbook.textbookId ? `#${ctx.resolvedTextbook.textbookId}` : '(Source)'}: ${ctx.resolvedTextbook.bookName}`,
          {
            textbookId: ctx.resolvedTextbook.textbookId,
            bookName: ctx.resolvedTextbook.bookName,
            subject: ctx.resolvedTextbook.subject,
            mappedSubjects: ctx.resolvedTextbook.mappedSubjects,
            medium: ctx.resolvedTextbook.medium,
            term: ctx.resolvedTextbook.term,
            volume: ctx.resolvedTextbook.volume,
            indexingStatus: ctx.resolvedTextbook.indexingStatus,
            needsExtraction: ctx.resolvedTextbook.needsExtraction,
          },
          {
            destStageKey: 'ai_syllabus_mapping',
            dataType: 'Textbook Reference Packet',
            recordCount: 1,
            summary: `${ctx.resolvedTextbook.bookName} (${ctx.resolvedTextbook.medium}, ${ctx.resolvedTextbook.term || 'Full Year'})`,
          }
        );
        break;
      }

      case 'ai_syllabus_mapping': {
        if (!ctx.resolvedTextbook) {
          throw new Error('Textbook lookup record missing before AI Syllabus Mapping.');
        }
        stage.inputCount = 1;
        stage.currentOperation = `Resolving 9-level AI Syllabus Mapping (Group → Subject → Std ${cfg.standard} → Unit ${cfg.unitId} → Lesson)`;
        stage.inputSummary = {
          examGroupId: cfg.examGroupId || cfg.category,
          subject: cfg.subject,
          standard: cfg.standard,
          unitId: cfg.unitId,
          lessonTitle: cfg.lessonTitle,
          textbookId: ctx.resolvedTextbook.textbookId,
        };
        this.pushStageLog(stage, 'info', stage.currentOperation);
        await this.persistAndEmit(snapshot, 'syllabus.mapping.started', stageKey, {
          operation: stage.currentOperation,
        });

        const syllabusMap = await resolveAiSyllabusMapping(cfg, ctx.resolvedTextbook);
        ctx.resolvedSyllabusMap = syllabusMap;
        ctx.parsedTopics = Array.from(new Set([...ctx.parsedTopics, ...syllabusMap.topics]));

        await this.persistAndEmit(snapshot, 'syllabus.mapping.completed', stageKey, {
          unitTitle: syllabusMap.unitTitle,
          lessonId: syllabusMap.lessonId,
          topicsCount: syllabusMap.topics.length,
        });

        await completeStage(
          syllabusMap.topics.length,
          `Mapped ${syllabusMap.unitTitle} → "${syllabusMap.lessonTitle}" (${syllabusMap.topics.length} topic(s))`,
          {
            examGroupId: syllabusMap.examGroupId,
            subjectId: syllabusMap.subjectId,
            standard: syllabusMap.standard,
            medium: syllabusMap.medium,
            term: syllabusMap.term,
            volume: syllabusMap.volume,
            unitId: syllabusMap.unitId,
            unitTitle: syllabusMap.unitTitle,
            lessonId: syllabusMap.lessonId,
            lessonTitle: syllabusMap.lessonTitle,
            topics: syllabusMap.topics,
          },
          {
            destStageKey: 'lesson_mapping',
            dataType: 'AI Syllabus Mapping Packet',
            recordCount: syllabusMap.topics.length,
            summary: `${syllabusMap.unitTitle} • ${syllabusMap.lessonTitle} (${syllabusMap.topics.length} topics)`,
          }
        );
        break;
      }

      case 'lesson_mapping': {
        if (!ctx.resolvedTextbook || !ctx.resolvedSyllabusMap) {
          throw new Error('Textbook or AI Syllabus Mapping missing before Lesson Mapping.');
        }
        stage.inputCount = ctx.resolvedSyllabusMap.topics.length;
        stage.currentOperation = `Locating exact PDF pages for "${cfg.lessonTitle}" in ${ctx.resolvedTextbook.bookName}`;
        stage.inputSummary = {
          textbookId: ctx.resolvedTextbook.textbookId,
          lessonId: ctx.resolvedSyllabusMap.lessonId,
          lessonTitle: cfg.lessonTitle,
          unitId: cfg.unitId,
        };
        this.pushStageLog(stage, 'info', stage.currentOperation);
        await this.persistAndEmit(snapshot, 'lesson.mapping.started', stageKey, {
          operation: stage.currentOperation,
        });

        const lessonMap = ctx.hooks?.textbookReader
          ? {
              textbookId: ctx.resolvedTextbook.textbookId,
              lessonId: ctx.resolvedSyllabusMap.lessonId,
              lessonTitle: cfg.lessonTitle,
              unitId: cfg.unitId,
              matchedPageNumbers: [12, 13],
              matchedChunkCount: 2,
              requiresAutoExtraction: false,
              verificationMethod: 'lesson_title' as const,
              verified: true,
            }
          : await resolveLessonMapping(cfg, ctx.resolvedTextbook, ctx.resolvedSyllabusMap);

        ctx.resolvedLessonMap = lessonMap;

        await this.persistAndEmit(snapshot, 'lesson.mapping.completed', stageKey, {
          textbookId: lessonMap.textbookId,
          matchedPages: lessonMap.matchedPageNumbers,
          requiresAutoExtraction: lessonMap.requiresAutoExtraction,
          verificationMethod: lessonMap.verificationMethod,
        });

        await completeStage(
          Math.max(1, lessonMap.matchedPageNumbers.length),
          lessonMap.requiresAutoExtraction
            ? `Textbook #${lessonMap.textbookId} queued for automatic PDF extraction & lesson indexing`
            : `Verified ${lessonMap.matchedPageNumbers.length} page(s) via ${lessonMap.verificationMethod}`,
          {
            textbookId: lessonMap.textbookId,
            lessonId: lessonMap.lessonId,
            matchedPageNumbers: lessonMap.matchedPageNumbers,
            matchedChunkCount: lessonMap.matchedChunkCount,
            requiresAutoExtraction: lessonMap.requiresAutoExtraction,
            verificationMethod: lessonMap.verificationMethod,
          },
          {
            destStageKey: 'textbook_reader',
            dataType: 'Lesson Page Map Packet',
            recordCount: Math.max(1, lessonMap.matchedPageNumbers.length),
            summary: lessonMap.requiresAutoExtraction
              ? `Auto-extraction scheduled for Textbook #${lessonMap.textbookId}`
              : `Pages ${lessonMap.matchedPageNumbers.slice(0, 6).join(', ')} mapped for "${cfg.lessonTitle}"`,
          }
        );
        break;
      }

      case 'textbook_reader': {
        if (!ctx.resolvedTextbook || !ctx.resolvedSyllabusMap || !ctx.resolvedLessonMap) {
          throw new Error('Upstream textbook/lesson mapping missing before Textbook Reading & Extraction.');
        }
        stage.inputCount = Math.max(1, ctx.resolvedLessonMap.matchedPageNumbers.length);
        stage.currentOperation = 'Extracting & verifying grounded Samacheer Kalvi lesson content';
        stage.inputSummary = {
          textbookId: ctx.resolvedTextbook.textbookId,
          bookName: ctx.resolvedTextbook.bookName,
          lessonTitle: cfg.lessonTitle,
          requiresAutoExtraction: ctx.resolvedLessonMap.requiresAutoExtraction,
        };
        this.pushStageLog(stage, 'info', 'Starting Textbook Reading & PDF Extraction...');
        await this.persistAndEmit(snapshot, 'textbook.extraction.started', stageKey, {
          operation: stage.currentOperation,
          textbookId: ctx.resolvedTextbook.textbookId,
        });

        if (ctx.hooks?.textbookReader) {
          const hooked = await ctx.hooks.textbookReader(cfg);
          ctx.textbookId = hooked.textbookId;
          ctx.textbookName = hooked.bookName;
          ctx.textbookPages = hooked.pages;
          ctx.textbookContent = hooked.content;
          ctx.extractedChunkCount = hooked.pages.length;
        } else {
          const extracted = await extractAndReadTextbookLesson(
            cfg,
            ctx.resolvedTextbook,
            ctx.resolvedSyllabusMap,
            ctx.resolvedLessonMap,
            {
              onProgress: (pct, message) => {
                stage.progress = pct;
                stage.currentOperation = message;
                this.pushStageLog(stage, 'info', message);
                void this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
                  progress: pct,
                  operation: message,
                });
              },
              onIndexingCompleted: (info) => {
                this.pushStageLog(
                  stage,
                  'success',
                  `Indexed Textbook #${info.textbookId}: ${info.indexedPages} pages, ${info.distinctLessons} lessons.`
                );
                void this.persistAndEmit(snapshot, 'textbook.indexing.completed', stageKey, info);
              },
              onIndexingFailed: (errorMessage) => {
                this.pushStageLog(stage, 'error', errorMessage);
                void this.persistAndEmit(snapshot, 'textbook.indexing.failed', stageKey, {
                  error: errorMessage,
                  textbookId: ctx.resolvedTextbook?.textbookId,
                });
              },
            }
          );

          ctx.textbookId = extracted.textbookId;
          ctx.textbookName = extracted.bookName;
          ctx.textbookPages = extracted.pages;
          ctx.textbookContent = extracted.content;
          ctx.extractedChunkCount = extracted.chunkCount;
        }

        if (!ctx.textbookContent || ctx.textbookContent.trim().length < 40) {
          throw new Error(
            `No indexed textbook content found for Std ${cfg.standard} ${cfg.subject} — "${cfg.lessonTitle}".`
          );
        }

        const pageCount = Math.max(1, ctx.textbookPages.length);
        await this.persistAndEmit(snapshot, 'textbook.extraction.completed', stageKey, {
          textbookId: ctx.textbookId,
          bookName: ctx.textbookName,
          pages: ctx.textbookPages,
          chunkCount: ctx.extractedChunkCount,
          charCount: ctx.textbookContent.length,
        });

        await completeStage(
          pageCount,
          `Extracted ${pageCount} page(s) / ${ctx.extractedChunkCount} chunk(s) (${ctx.textbookContent.length.toLocaleString()} chars)`,
          {
            textbookId: ctx.textbookId,
            bookName: ctx.textbookName,
            pages: ctx.textbookPages,
            chunkCount: ctx.extractedChunkCount,
            charCount: ctx.textbookContent.length,
          },
          {
            destStageKey: 'gemini_mcq_generator',
            dataType: 'Extracted Lesson Data',
            recordCount: ctx.extractedChunkCount || pageCount,
            summary: `${ctx.textbookName} • ${pageCount} pages, ${ctx.extractedChunkCount} chunks`,
          }
        );
        break;
      }

      case 'gemini_mcq_generator': {
        stage.inputCount = Math.max(1, ctx.textbookPages.length);
        const providerName: AIProviderName = cfg.provider || 'gemini';
        stage.currentOperation = `Generating ${cfg.questionCount} TNPSC MCQs via ${providerName.toUpperCase()} AI`;
        stage.inputSummary = {
          provider: providerName,
          requestedCount: cfg.questionCount,
          difficulty: cfg.difficulty,
          language: cfg.language,
          sourceChars: ctx.textbookContent.length,
        };
        this.pushStageLog(
          stage,
          'info',
          `Invoking ${providerName.toUpperCase()} MCQ Generator for ${cfg.questionCount} questions...`
        );
        await this.persistAndEmit(snapshot, 'generator.started', stageKey, {
          operation: stage.currentOperation,
          provider: providerName,
          textbookId: ctx.textbookId,
        });

        let generated: GeneratedMcqItem[];
        if (ctx.hooks?.mcqGenerator) {
          generated = await ctx.hooks.mcqGenerator({
            config: cfg,
            textbookContent: ctx.textbookContent,
            topics: ctx.parsedTopics,
          });
        } else {
          const providerStatus = await AIProviderConfigService.getProviderStatus(providerName);
          if (!providerStatus.configured) {
            throw new Error(
              `${providerStatus.name} API key is not configured. Configure it in Admin Panel → AI Private Hub before running generation.`
            );
          }

          stage.progress = 20;
          stage.currentOperation = `Submitting request to ${providerStatus.name} (${providerStatus.model}) for ${cfg.questionCount} MCQs`;
          stage.outputSummary = {
            provider: providerName,
            model: providerStatus.model,
            requestedCount: cfg.questionCount,
            generatedCount: 0,
            currentBatch: 0,
            totalBatches: Math.max(1, Math.ceil(cfg.questionCount / 25)),
            apiRequestStatus: 'submitting',
            jsonValidationStatus: 'pending',
            persistenceStatus: 'pending',
            lastActivityAt: new Date().toISOString(),
          };
          await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
            progress: 20,
            operation: stage.currentOperation,
          });

          const genResult = await generateMcqs(
            {
              provider: providerName,
              modelId: providerStatus.model,
              category: cfg.category,
              standard: cfg.standard,
              subject: cfg.subject,
              unitId: cfg.unitId,
              unitTitle: cfg.unitTitle,
              lessonTitle: cfg.lessonTitle,
              lessonId: cfg.lessonId,
              topic: cfg.topic,
              selectedTopics: ctx.parsedTopics,
              language: cfg.language,
              count: cfg.questionCount,
              difficulty: cfg.difficulty,
              textbookContent: ctx.textbookContent,
              textbookId: ctx.textbookId || undefined,
              textbookName: ctx.textbookName || undefined,
              sourcePages: ctx.textbookPages,
            },
            undefined,
            {
              shouldCancel: () => Boolean(ctx.stopped),
              initialAcceptedQuestions: ctx.generatedMcqs.length > 0 ? ctx.generatedMcqs : undefined,
              onBatchCheckpoint: (acceptedSoFar) => {
                ctx.generatedMcqs = acceptedSoFar;
                void this.saveCheckpointMcqs(snapshot.workflowId, acceptedSoFar);
              },
              onBatchProgress: (info) => {
                stage.progress = info.progressPct;
                stage.outputCount = info.generatedCount;
                stage.currentOperation = info.milestone;
                stage.outputSummary = {
                  provider: providerName,
                  model: providerStatus.model,
                  requestedCount: info.requestedCount,
                  generatedCount: info.generatedCount,
                  currentBatch: info.batchNumber,
                  totalBatches: info.totalBatches,
                  apiRequestStatus: info.apiStatus,
                  jsonValidationStatus: info.jsonStatus,
                  persistenceStatus: 'checkpointed',
                  lastActivityAt: new Date().toISOString(),
                };
                this.pushStageLog(stage, info.apiStatus === 'failed' ? 'error' : 'info', info.milestone);
                void this.persistAndEmit(
                  snapshot,
                  'agent.progress',
                  stageKey,
                  {
                    progress: info.progressPct,
                    operation: info.milestone,
                    batchNumber: info.batchNumber,
                    totalBatches: info.totalBatches,
                    generatedCount: info.generatedCount,
                  },
                  `stage7:batch:${info.batchNumber}:${info.apiStatus}:${info.generatedCount}`
                );
              },
            }
          );

          await this.flushWorkflowWrites(snapshot.workflowId);
          generated = genResult.questions || [];
          ctx.generatedMcqs = generated;
          await this.saveCheckpointMcqs(snapshot.workflowId, generated);
          stage.progress = 95;
          stage.currentOperation = `Validated ${generated.length}/${cfg.questionCount} MCQs — persisting stage output`;
          stage.outputSummary = {
            ...(stage.outputSummary || {}),
            provider: providerName,
            model: providerStatus.model,
            requestedCount: cfg.questionCount,
            generatedCount: generated.length,
            apiRequestStatus: 'received',
            jsonValidationStatus: 'validated',
            persistenceStatus: 'persisted',
            lastActivityAt: new Date().toISOString(),
          };
        }

        if (!Array.isArray(generated) || generated.length === 0) {
          throw new Error('MCQ Generator returned 0 valid questions. Retry or provide richer textbook content.');
        }

        ctx.generatedMcqs = generated;

        await this.persistAndEmit(snapshot, 'generator.completed', stageKey, {
          provider: providerName,
          generatedCount: generated.length,
        });

        await completeStage(
          generated.length,
          `Generated ${generated.length} candidate MCQ(s)`,
          {
            provider: providerName,
            generatedCount: generated.length,
            requestedCount: cfg.questionCount,
          },
          {
            destStageKey: 'quality_verifier',
            dataType: 'Generated MCQ Data',
            recordCount: generated.length,
            summary: `${generated.length} generated MCQs ready for quality verification`,
          }
        );
        break;
      }

      case 'quality_verifier': {
        const candidates = ctx.generatedMcqs;
        stage.inputCount = candidates.length;
        stage.currentOperation = `Auditing ${candidates.length} MCQ(s) for TNPSC quality & accuracy`;
        stage.inputSummary = { candidateCount: candidates.length };
        this.pushStageLog(stage, 'info', `Starting deterministic quality audit on ${candidates.length} MCQ(s)...`);
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const verified: GeneratedMcqItem[] = [];
        let rejectedCount = 0;

        for (let idx = 0; idx < candidates.length; idx++) {
          const item = candidates[idx];
          const options = Array.isArray(item.options) ? item.options.map((o) => String(o || '').trim()) : [];
          const hasFourDistinctOptions =
            options.length === 4 &&
            options.every((o) => o.length > 0) &&
            new Set(options.map((o) => o.toLowerCase())).size === 4;

          const resolvedAns = resolveCorrectAnswerIndex(item.correctAnswer, options);
          const validStem = isValidQuestionText(item.question || '');

          const audit = auditMcqQuality({
            question: item.question || '',
            options,
            correctAnswer: resolvedAns >= 0 ? resolvedAns : 0,
            explanation: item.explanation || '',
            difficulty: item.difficulty || 'Medium',
            category: cfg.category,
            subject: cfg.subject,
            lessonTitle: cfg.lessonTitle,
            passages: [{ pageNumber: ctx.textbookPages[0] || 1, content: ctx.textbookContent }],
            existingBatch: verified,
            existingDbQuestions: [],
            minAcceptanceScore: 55,
          });

          if (validStem.valid && hasFourDistinctOptions && resolvedAns >= 0 && audit.totalScore >= 50) {
            verified.push({
              ...item,
              options,
              optionA: options[0],
              optionB: options[1],
              optionC: options[2],
              optionD: options[3],
              correctAnswer: resolvedAns,
              correctAnswerText: options[resolvedAns],
              qualityScore: audit.totalScore,
              qualityBreakdown: audit.breakdown,
              validationStatus: 'verified',
            });
          } else {
            rejectedCount += 1;
          }

          if ((idx + 1) % Math.max(1, Math.ceil(candidates.length / 4)) === 0) {
            stage.progress = Math.min(95, Math.round(((idx + 1) / candidates.length) * 90));
            stage.currentOperation = `Verified ${idx + 1}/${candidates.length} questions`;
            await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
              progress: stage.progress,
              operation: stage.currentOperation,
            });
          }
        }

        if (verified.length === 0) {
          throw new Error(
            `Quality Verification rejected all ${candidates.length} generated MCQs. Review source content and retry.`
          );
        }

        ctx.verifiedMcqs = verified;

        await completeStage(
          verified.length,
          `Verified ${verified.length}/${candidates.length} MCQs (${rejectedCount} filtered out)`,
          {
            verifiedCount: verified.length,
            rejectedCount,
            averageQualityScore: Math.round(
              verified.reduce((acc, q) => acc + (q.qualityScore || 0), 0) / verified.length
            ),
          },
          {
            destStageKey: 'duplicate_detector',
            dataType: 'Verified Questions',
            recordCount: verified.length,
            summary: `${verified.length} quality-verified MCQs forwarded for deduplication`,
          }
        );
        break;
      }

      case 'duplicate_detector': {
        const verified = ctx.verifiedMcqs;
        stage.inputCount = verified.length;
        stage.currentOperation = 'Checking semantic, hash & reverse-question duplicates against PostgreSQL';
        stage.inputSummary = { verifiedCount: verified.length };
        this.pushStageLog(
          stage,
          'info',
          `Loading existing questions for "${cfg.lessonTitle}" from PostgreSQL...`
        );
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const existingRes = await pool.query(
          `SELECT question_text, options, correct_answer
           FROM questions
           WHERE LOWER(TRIM(lesson_title)) = LOWER(TRIM($1))
              OR (category = $2 AND LOWER(TRIM(subject)) = LOWER(TRIM($3)) AND unit_id = $4)
           ORDER BY id DESC
           LIMIT 500`,
          [cfg.lessonTitle, cfg.category, cfg.subject, cfg.unitId]
        );

        const existingDbRecords: ExistingDbQuestionRecord[] = existingRes.rows.map((r: any) => {
          const opts = typeof r.options === 'string' ? JSON.parse(r.options) : (r.options || []);
          const ansIdx = Number(r.correct_answer);
          return {
            question: String(r.question_text || ''),
            correctAnswerText: Array.isArray(opts) && opts[ansIdx] ? String(opts[ansIdx]) : undefined,
          };
        });

        stage.progress = 45;
        stage.currentOperation = `Comparing against ${existingDbRecords.length} existing database questions`;
        await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
          progress: 45,
          operation: stage.currentOperation,
        });

        const uniqueBatch: GeneratedMcqItem[] = [];
        let duplicatesRemoved = 0;

        for (const q of verified) {
          const dupCheck = checkQuestionDuplicate(
            q.question,
            uniqueBatch,
            existingDbRecords,
            q.correctAnswerText
          );
          if (dupCheck.isDuplicate) {
            duplicatesRemoved += 1;
            continue;
          }
          uniqueBatch.push({
            ...q,
            normalizedQuestionHash: computeNormalizedQuestionHash(q.question),
            conceptFingerprint: computeConceptFingerprint(q.question, q.correctAnswerText),
            duplicateCheckStatus: 'passed',
          });
        }

        if (uniqueBatch.length === 0) {
          throw new Error(
            `All ${verified.length} verified MCQs matched existing questions in the database (100% duplicate).`
          );
        }

        ctx.deduplicatedMcqs = uniqueBatch;

        await completeStage(
          uniqueBatch.length,
          `Retained ${uniqueBatch.length} unique MCQs (${duplicatesRemoved} duplicates removed)`,
          {
            uniqueCount: uniqueBatch.length,
            duplicatesRemoved,
            comparedAgainstDbCount: existingDbRecords.length,
          },
          {
            destStageKey: 'database_uploader',
            dataType: 'Deduplicated Questions',
            recordCount: uniqueBatch.length,
            summary: `${uniqueBatch.length} unique MCQs ready for staging insertion`,
          }
        );
        break;
      }

      case 'database_uploader': {
        const toInsert = ctx.deduplicatedMcqs;
        stage.inputCount = toInsert.length;
        stage.currentOperation = `Inserting ${toInsert.length} MCQ(s) into PostgreSQL staging`;
        stage.inputSummary = { uniqueCount: toInsert.length, targetStatus: 'staging' };
        this.pushStageLog(stage, 'info', `Starting transactional insert of ${toInsert.length} staging MCQs...`);
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const insertedIds: number[] = [];
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          for (let i = 0; i < toInsert.length; i++) {
            const q = toInsert[i];
            const difficultyNorm =
              q.difficulty === 'Easy' ? 'Easy' : q.difficulty === 'Hard' || q.difficulty === 'Difficult' || q.difficulty === 'Advanced' ? 'Hard' : 'Medium';
            const tag = `${cfg.category.toUpperCase()} • Unit ${cfg.unitId}: ${cfg.subject}`;

            const ins = await client.query(
              `INSERT INTO questions (
                 category, exam_group_id, subject_id, standard_id, unit_id, class_id, subject, lesson_title, lesson_id, topic,
                 difficulty, tag, question_text, options, option_a, option_b, option_c, option_d,
                 correct_answer, explanation, source_reference, status, target_system, language,
                 textbook_id, source_page, verification_status, normalized_question_hash, concept_fingerprint,
                 quality_score, quality_breakdown, question_type, model_id, validation_status, ai_provider,
                 duplicate_check_status, generation_batch_id, term, volume, source_pdf
               )
               VALUES (
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14::jsonb, $15, $16, $17, $18,
                 $19, $20, $21, 'staging', $22, $23,
                 $24, $25, $26, $27, $28,
                 $29, $30::jsonb, $31, $32, $33, $34,
                 $35, $36, $37, $38, $39
               )
               RETURNING id`,
              [
                cfg.category,
                cfg.examGroupId || cfg.category,
                cfg.subjectId || null,
                cfg.standardId || cfg.standard,
                cfg.unitId,
                cfg.standard,
                cfg.subject,
                cfg.lessonTitle,
                cfg.lessonId || null,
                q.topic || cfg.topic || cfg.lessonTitle,
                difficultyNorm,
                tag,
                q.question,
                JSON.stringify(q.options),
                q.options[0],
                q.options[1],
                q.options[2],
                q.options[3],
                q.correctAnswer,
                q.explanation || '',
                ctx.textbookName ? `${ctx.textbookName} (AI Workflow ${snapshot.workflowId})` : `AI Workflow ${snapshot.workflowId}`,
                cfg.targetSystem || 'study_materials',
                cfg.language,
                ctx.textbookId,
                q.sourcePage || (ctx.textbookPages[0] ?? null),
                q.validationStatus === 'verified' ? 'verified' : 'needs_review',
                q.normalizedQuestionHash || computeNormalizedQuestionHash(q.question),
                q.conceptFingerprint || computeConceptFingerprint(q.question, q.correctAnswerText),
                q.qualityScore ?? null,
                q.qualityBreakdown ? JSON.stringify(q.qualityBreakdown) : null,
                q.questionType || 'Conceptual',
                q.modelId || null,
                q.validationStatus || 'verified',
                q.aiProvider || cfg.provider || 'gemini',
                q.duplicateCheckStatus || 'passed',
                snapshot.workflowId,
                ctx.resolvedTextbook?.term || q.term || null,
                ctx.resolvedTextbook?.volume || q.volume || null,
                ctx.textbookName || q.sourcePdf || null,
              ]
            );
            insertedIds.push(Number(ins.rows[0].id));
          }
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }

        snapshot.stagedQuestionIds = insertedIds;
        invalidateCachePrefix('metrics:questions:');

        await this.persistAndEmit(snapshot, 'staging.uploaded', stageKey, {
          stagedCount: insertedIds.length,
          stagedQuestionIds: insertedIds,
        });

        await completeStage(
          insertedIds.length,
          `Committed ${insertedIds.length} MCQ record(s) with status='staging'`,
          { stagedCount: insertedIds.length, stagedQuestionIds: insertedIds },
          {
            destStageKey: 'postgresql_staging',
            dataType: 'Database Records',
            recordCount: insertedIds.length,
            summary: `${insertedIds.length} records committed to PostgreSQL questions (staging)`,
          }
        );
        break;
      }

      case 'postgresql_staging': {
        const ids = snapshot.stagedQuestionIds;
        stage.inputCount = ids.length;
        stage.currentOperation = 'Verifying committed staging records in PostgreSQL';
        stage.inputSummary = { expectedStagedCount: ids.length };
        this.pushStageLog(stage, 'info', `Verifying ${ids.length} committed staging row(s) in PostgreSQL...`);
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const verifyRes = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'staging'`,
          [ids]
        );
        const confirmedCount = Number(verifyRes.rows[0]?.cnt || 0);
        if (confirmedCount <= 0) {
          throw new Error('PostgreSQL staging verification found 0 committed staging questions.');
        }

        await completeStage(
          confirmedCount,
          `Confirmed ${confirmedCount} staged MCQ(s) safely isolated from live website`,
          { confirmedStagingCount: confirmedCount, questionIds: ids },
          {
            destStageKey: 'admin_review',
            dataType: 'Staging Review Batch',
            recordCount: confirmedCount,
            summary: `${confirmedCount} staged MCQs queued for mandatory Admin Review & Approval`,
          }
        );
        break;
      }

      case 'admin_review': {
        const stagedCount = snapshot.stagedQuestionIds.length;
        stage.inputCount = stagedCount;
        stage.outputCount = 0;
        stage.status = 'PAUSED';
        stage.progress = 50;
        stage.currentOperation = `Waiting for explicit Admin approval (${stagedCount} staged MCQs)`;
        stage.lastTask = `Awaiting Admin Review (${stagedCount} staged MCQs)`;
        stage.inputSummary = {
          stagedCount,
          stagedQuestionIds: snapshot.stagedQuestionIds,
        };
        this.pushStageLog(
          stage,
          'warn',
          `Mandatory approval gate active: ${stagedCount} staged MCQ(s) require Admin Approve or Reject.`
        );
        snapshot.status = 'awaiting_approval';
        await this.persistAndEmit(snapshot, 'admin.approval.required', stageKey, {
          stagedCount,
          stagedQuestionIds: snapshot.stagedQuestionIds,
          message: 'Workflow paused at Admin Review & Approval. Explicit admin approval is required to publish.',
        });
        break;
      }

      default:
        break;
    }
  }

  /**
   * Pause a running workflow cleanly.
   */
  async pauseWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');
    if (snapshot.status !== 'running') {
      throw new Error(`Cannot pause workflow in state "${snapshot.status}".`);
    }
    const ctx = this.runtimes.get(workflowId);
    if (ctx) {
      ctx.paused = true;
    }
    const stage = this.getStage(snapshot, snapshot.currentStageKey);
    stage.status = 'PAUSED';
    stage.currentOperation = 'Pause requested by administrator';
    this.pushStageLog(stage, 'warn', 'Pause signal acknowledged.');
    snapshot.status = 'paused';
    await this.persistAndEmit(snapshot, 'agent.paused', snapshot.currentStageKey, {
      reason: 'Paused by administrator',
    });
    return snapshot;
  }

  /**
   * Resume a paused workflow.
   */
  async resumeWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');
    if (snapshot.status !== 'paused') {
      throw new Error(`Cannot resume workflow in state "${snapshot.status}".`);
    }
    const ctx = this.runtimes.get(workflowId);
    if (ctx) {
      ctx.paused = false;
      const waiters = ctx.resumeWaiters.splice(0);
      waiters.forEach((fn) => fn());
    }
    const stage = this.getStage(snapshot, snapshot.currentStageKey);
    stage.status = 'RUNNING';
    stage.currentOperation = 'Resumed by administrator';
    this.pushStageLog(stage, 'info', 'Resume signal acknowledged.');
    snapshot.status = 'running';
    await this.persistAndEmit(snapshot, 'agent.resumed', snapshot.currentStageKey, {
      reason: 'Resumed by administrator',
    });
    return snapshot;
  }

  /**
   * Stop a workflow permanently.
   */
  async stopWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');
    const ctx = this.runtimes.get(workflowId);
    if (ctx) {
      ctx.stopped = true;
      ctx.paused = false;
      const waiters = ctx.resumeWaiters.splice(0);
      waiters.forEach((fn) => fn());
    }
    const stage = this.getStage(snapshot, snapshot.currentStageKey);
    if (stage.status === 'RUNNING' || stage.status === 'PAUSED') {
      stage.status = 'IDLE';
      stage.currentOperation = 'Stopped by administrator';
      this.pushStageLog(stage, 'warn', 'Workflow stopped by administrator.');
    }
    snapshot.status = 'stopped';
    snapshot.completedAt = new Date().toISOString();
    await this.persistAndEmit(snapshot, 'workflow.stopped', snapshot.currentStageKey, {
      reason: 'Stopped by administrator',
    });
    return snapshot;
  }

  /**
   * Retry from the failed stage (resets failed & downstream stages).
   */
  async retryFailedStage(
    workflowId: string,
    hooks?: WorkflowExecutionHooks
  ): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');

    const failedStage = snapshot.stages.find((s) => s.status === 'FAILED');
    if (!failedStage) {
      throw new Error('No failed stage found to retry.');
    }
    if (failedStage.key === 'admin_review' || failedStage.key === 'publishing_agent' || failedStage.key === 'live_website') {
      throw new Error(`Stage "${failedStage.name}" cannot be retried via generation retry; use Approve/Reject.`);
    }

    // Reset failed stage and all downstream stages
    for (const st of snapshot.stages) {
      if (st.index >= failedStage.index) {
        st.status = 'IDLE';
        st.progress = 0;
        st.errorMessage = null;
        st.startedAt = null;
        st.completedAt = null;
        st.durationMs = null;
        st.currentOperation = 'Queued for retry';
      }
    }

    // Ensure runtime context exists — if server restarted, reconstruct upstream outputs
    // from persisted stage snapshots so Retry Failed Stage resumes directly at the failed stage!
    let startStageKey: WorkflowStageKey = failedStage.key;
    let ctx = this.runtimes.get(workflowId);
    if (!ctx) {
      const lookupOut = (snapshot.stages.find((s) => s.key === 'textbook_lookup')?.outputSummary || null) as any;
      const syllabusOut = (snapshot.stages.find((s) => s.key === 'ai_syllabus_mapping')?.outputSummary || null) as any;
      const lessonOut = (snapshot.stages.find((s) => s.key === 'lesson_mapping')?.outputSummary || null) as any;
      const readerOut = (snapshot.stages.find((s) => s.key === 'textbook_reader')?.outputSummary || null) as any;

      const reconstructedTextbook: ResolvedTextbookRecord | null = lookupOut
        ? {
            textbookId: lookupOut.textbookId ?? null,
            materialId: null,
            googleDriveFileId: null,
            bookName: String(lookupOut.bookName || snapshot.config.lessonTitle),
            standard: snapshot.config.standard,
            subject: String(lookupOut.subject || snapshot.config.subject),
            mappedSubjects: Array.isArray(lookupOut.mappedSubjects) ? lookupOut.mappedSubjects : [snapshot.config.subject],
            medium: String(lookupOut.medium || (snapshot.config.language === 'tamil' ? 'Tamil' : 'English')),
            term: lookupOut.term || null,
            volume: lookupOut.volume || null,
            status: 'uploaded',
            indexingStatus: String(lookupOut.indexingStatus || 'PENDING'),
            pageCount: 0,
            indexedPages: 0,
            contentRows: 0,
            needsExtraction: Boolean(lookupOut.needsExtraction),
            needsIndexing: false,
          }
        : null;

      const reconstructedSyllabus: ResolvedSyllabusMapping | null = syllabusOut
        ? {
            examGroupId: String(syllabusOut.examGroupId || snapshot.config.category),
            subjectId: String(syllabusOut.subjectId || snapshot.config.subjectId || 'general-studies'),
            subjectName: snapshot.config.subject,
            standard: snapshot.config.standard,
            medium: String(syllabusOut.medium || (snapshot.config.language === 'tamil' ? 'Tamil' : 'English')),
            term: syllabusOut.term || null,
            volume: syllabusOut.volume || null,
            unitId: Number(syllabusOut.unitId || snapshot.config.unitId),
            unitTitle: String(syllabusOut.unitTitle || snapshot.config.unitTitle || `Unit ${snapshot.config.unitId}`),
            lessonId: syllabusOut.lessonId ? String(syllabusOut.lessonId) : snapshot.config.lessonId || null,
            lessonTitle: String(syllabusOut.lessonTitle || snapshot.config.lessonTitle),
            topics: Array.isArray(syllabusOut.topics) ? syllabusOut.topics : [snapshot.config.lessonTitle],
            mappedSubjects: reconstructedTextbook?.mappedSubjects || [snapshot.config.subject],
            dbUnitMatched: true,
            dbLessonMatched: Boolean(syllabusOut.lessonId),
          }
        : null;

      const reconstructedLesson: ResolvedLessonMapping | null = lessonOut
        ? {
            textbookId: lessonOut.textbookId ?? reconstructedTextbook?.textbookId ?? null,
            lessonId: lessonOut.lessonId ? String(lessonOut.lessonId) : reconstructedSyllabus?.lessonId || null,
            lessonTitle: snapshot.config.lessonTitle,
            unitId: snapshot.config.unitId,
            matchedPageNumbers: Array.isArray(lessonOut.matchedPageNumbers) ? lessonOut.matchedPageNumbers : [],
            matchedChunkCount: Number(lessonOut.matchedChunkCount || 0),
            requiresAutoExtraction: Boolean(lessonOut.requiresAutoExtraction),
            verificationMethod: lessonOut.verificationMethod || 'pending_extraction',
            verified: !lessonOut.requiresAutoExtraction,
          }
        : null;

      const checkpointMcqs = await this.loadCheckpointMcqs(workflowId).catch(() => []);
      let restoredTextbookContent = snapshot.config.customText || '';
      const restoredPages: number[] = Array.isArray(readerOut?.pages) ? readerOut.pages : [];
      if (
        failedStage.key === 'gemini_mcq_generator' &&
        restoredTextbookContent.length < 40 &&
        reconstructedTextbook?.textbookId &&
        restoredPages.length > 0
      ) {
        const pageRows = await pool
          .query(
            `SELECT page_number, content FROM textbook_content
             WHERE textbook_id = $1 AND page_number = ANY($2::int[])
             ORDER BY page_number ASC`,
            [reconstructedTextbook.textbookId, restoredPages]
          )
          .catch(() => ({ rows: [] }));
        if (pageRows.rows.length > 0) {
          restoredTextbookContent = pageRows.rows
            .map((r: any) => `[PDF Page ${r.page_number}]\n${String(r.content || '')}`)
            .join('\n\n')
            .trim();
        }
      }
      ctx = {
        paused: false,
        stopped: false,
        resumeWaiters: [],
        parsedTopics: reconstructedSyllabus?.topics || [snapshot.config.lessonTitle],
        resolvedTextbook: reconstructedTextbook,
        resolvedSyllabusMap: reconstructedSyllabus,
        resolvedLessonMap: reconstructedLesson,
        textbookId: reconstructedTextbook?.textbookId ?? snapshot.config.textbookId ?? null,
        textbookName: reconstructedTextbook?.bookName || null,
        textbookPages: restoredPages,
        textbookContent: restoredTextbookContent,
        extractedChunkCount: Number(readerOut?.chunkCount || restoredPages.length || 0),
        generatedMcqs: checkpointMcqs,
        verifiedMcqs: [],
        deduplicatedMcqs: [],
        hooks,
      };
      this.runtimes.set(workflowId, ctx);

      // Only fall back to admin_input if required upstream context for the failed stage could not be reconstructed
      const canResumeDirectly =
        failedStage.key === 'admin_input' ||
        failedStage.key === 'syllabus_parser' ||
        failedStage.key === 'textbook_lookup' ||
        (failedStage.key === 'ai_syllabus_mapping' && Boolean(reconstructedTextbook)) ||
        (failedStage.key === 'lesson_mapping' && Boolean(reconstructedTextbook && reconstructedSyllabus)) ||
        (failedStage.key === 'textbook_reader' && Boolean(reconstructedTextbook && reconstructedSyllabus && reconstructedLesson)) ||
        (failedStage.key === 'gemini_mcq_generator' && Boolean(reconstructedTextbook && reconstructedSyllabus && reconstructedLesson && ctx.textbookContent.length >= 40));

      if (!canResumeDirectly) {
        startStageKey = 'admin_input';
        for (const st of snapshot.stages) {
          st.status = 'IDLE';
          st.progress = 0;
          st.errorMessage = null;
        }
      }
    } else {
      ctx.stopped = false;
      ctx.paused = false;
      if (hooks) ctx.hooks = hooks;
    }

    snapshot.status = 'running';
    snapshot.currentStageKey = startStageKey;
    snapshot.completedAt = null;
    await this.persistAndEmit(snapshot, 'agent.resumed', startStageKey, {
      reason: `Retrying failed stage: ${failedStage.name}`,
    });

    setImmediate(() => {
      void this.runPipelineFromStage(snapshot, startStageKey);
    });

    return snapshot;
  }

  /**
   * Explicit Admin Approval Gate:
   * Only this method can trigger Stage 10 (Publishing Agent) and Stage 11 (Live Website).
   */
  async approveAndPublish(workflowId: string, adminUser: string): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');
    if (snapshot.status !== 'awaiting_approval') {
      throw new Error(`Workflow is not awaiting approval (current state: "${snapshot.status}").`);
    }
    const stagedIds = snapshot.stagedQuestionIds;
    if (!Array.isArray(stagedIds) || stagedIds.length === 0) {
      throw new Error('No staged questions exist to publish.');
    }

    // Complete Stage 9: Admin Review & Approval
    const reviewStage = this.getStage(snapshot, 'admin_review');
    reviewStage.status = 'COMPLETED';
    reviewStage.progress = 100;
    reviewStage.outputCount = stagedIds.length;
    reviewStage.completedAt = new Date().toISOString();
    reviewStage.durationMs = reviewStage.startedAt
      ? Math.max(1, Date.now() - new Date(reviewStage.startedAt).getTime())
      : 1;
    reviewStage.lastTask = `Approved by ${adminUser} (${stagedIds.length} MCQs)`;
    reviewStage.currentOperation = reviewStage.lastTask;
    reviewStage.outputSummary = { approvedBy: adminUser, approvedCount: stagedIds.length };
    this.pushStageLog(reviewStage, 'success', `Admin ${adminUser} approved ${stagedIds.length} staged MCQ(s).`);

    this.upsertPacket(snapshot, {
      sourceStageKey: 'admin_review',
      destStageKey: 'publishing_agent',
      dataType: 'Approval Signal',
      recordCount: stagedIds.length,
      status: 'delivered',
      summary: `Approved by ${adminUser} — releasing ${stagedIds.length} MCQs to Publishing Agent`,
    });

    snapshot.status = 'publishing';
    snapshot.currentStageKey = 'publishing_agent';
    await this.persistAndEmit(snapshot, 'agent.completed', 'admin_review', {
      approvedBy: adminUser,
      approvedCount: stagedIds.length,
    });

    // Execute Stage 10: Publishing Agent (real PostgreSQL transaction matching PATCH /api/questions/publish)
    const pubStage = this.getStage(snapshot, 'publishing_agent');
    const pubStartMs = Date.now();
    pubStage.status = 'RUNNING';
    pubStage.progress = 20;
    pubStage.inputCount = stagedIds.length;
    pubStage.startedAt = new Date(pubStartMs).toISOString();
    pubStage.currentOperation = `Publishing ${stagedIds.length} approved MCQ(s) to live PostgreSQL catalog`;
    pubStage.inputSummary = { questionIds: stagedIds };
    this.pushStageLog(pubStage, 'info', `Publishing ${stagedIds.length} approved staging MCQ(s)...`);
    await this.persistAndEmit(snapshot, 'agent.started', 'publishing_agent', {
      operation: pubStage.currentOperation,
    });

    let publishedIds: number[] = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updateRes = await client.query(
        `UPDATE questions
         SET status = 'published', updated_at = CURRENT_TIMESTAMP
         WHERE id = ANY($1::int[]) AND status = 'staging'
         RETURNING id`,
        [stagedIds]
      );
      publishedIds = updateRes.rows.map((r: any) => Number(r.id));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      const safeErr = this.sanitizeErrorMessage(err);
      pubStage.status = 'FAILED';
      pubStage.errorMessage = safeErr;
      pubStage.completedAt = new Date().toISOString();
      pubStage.durationMs = Math.max(1, Date.now() - pubStartMs);
      this.pushStageLog(pubStage, 'error', safeErr);
      snapshot.status = 'failed';
      await this.persistAndEmit(snapshot, 'agent.failed', 'publishing_agent', { error: safeErr });
      throw err;
    } finally {
      client.release();
    }

    invalidateCachePrefix('metrics:questions:');
    cacheService.invalidatePrefix('mcq:');
    cacheService.invalidatePrefix('metrics:questions:');

    snapshot.publishedQuestionIds = publishedIds;
    pubStage.status = 'COMPLETED';
    pubStage.progress = 100;
    pubStage.outputCount = publishedIds.length;
    pubStage.completedAt = new Date().toISOString();
    pubStage.durationMs = Math.max(1, Date.now() - pubStartMs);
    pubStage.lastTask = `Published ${publishedIds.length} MCQ(s) to live student catalog`;
    pubStage.currentOperation = pubStage.lastTask;
    pubStage.outputSummary = { publishedCount: publishedIds.length, publishedQuestionIds: publishedIds };
    this.pushStageLog(pubStage, 'success', pubStage.lastTask);

    this.upsertPacket(snapshot, {
      sourceStageKey: 'publishing_agent',
      destStageKey: 'live_website',
      dataType: 'Published MCQs',
      recordCount: publishedIds.length,
      status: 'delivered',
      summary: `${publishedIds.length} MCQs live on TNPSC Aspirant Orbit`,
    });

    await this.persistAndEmit(snapshot, 'agent.completed', 'publishing_agent', {
      publishedCount: publishedIds.length,
      publishedQuestionIds: publishedIds,
    });

    // Execute Stage 11: Live Website verification
    const liveStage = this.getStage(snapshot, 'live_website');
    const liveStartMs = Date.now();
    snapshot.currentStageKey = 'live_website';
    liveStage.status = 'RUNNING';
    liveStage.progress = 50;
    liveStage.inputCount = publishedIds.length;
    liveStage.startedAt = new Date(liveStartMs).toISOString();
    liveStage.currentOperation = 'Confirming live published visibility';
    await this.persistAndEmit(snapshot, 'agent.started', 'live_website', {
      operation: liveStage.currentOperation,
    });

    const liveCheck = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'published'`,
      [publishedIds]
    );
    const liveCount = Number(liveCheck.rows[0]?.cnt || 0);

    liveStage.status = 'COMPLETED';
    liveStage.progress = 100;
    liveStage.outputCount = liveCount;
    liveStage.completedAt = new Date().toISOString();
    liveStage.durationMs = Math.max(1, Date.now() - liveStartMs);
    liveStage.lastTask = `${liveCount} MCQ(s) live on TNPSC Student Portal`;
    liveStage.currentOperation = liveStage.lastTask;
    liveStage.outputSummary = { livePublishedCount: liveCount, publishedQuestionIds: publishedIds };
    this.pushStageLog(liveStage, 'success', liveStage.lastTask);

    snapshot.status = 'completed';
    snapshot.completedAt = new Date().toISOString();
    await this.persistAndEmit(snapshot, 'publishing.completed', 'live_website', {
      publishedCount: liveCount,
      publishedQuestionIds: publishedIds,
      approvedBy: adminUser,
    });

    return snapshot;
  }

  /**
   * Explicit Admin Rejection Gate:
   * Never publishes rejected questions; routes them back to revision workflow.
   */
  async rejectStagingBatch(
    workflowId: string,
    adminUser: string,
    reason?: string
  ): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');
    if (snapshot.status !== 'awaiting_approval') {
      throw new Error(`Workflow is not awaiting approval (current state: "${snapshot.status}").`);
    }

    const cleanReason = String(reason || 'Rejected during Admin Review — returned for revision').trim();
    const reviewStage = this.getStage(snapshot, 'admin_review');
    reviewStage.status = 'FAILED';
    reviewStage.progress = 100;
    reviewStage.errorMessage = cleanReason;
    reviewStage.completedAt = new Date().toISOString();
    reviewStage.durationMs = reviewStage.startedAt
      ? Math.max(1, Date.now() - new Date(reviewStage.startedAt).getTime())
      : 1;
    reviewStage.lastTask = `Rejected by ${adminUser} — returned for revision`;
    reviewStage.currentOperation = cleanReason;
    reviewStage.outputSummary = {
      rejectedBy: adminUser,
      reason: cleanReason,
      retainedInStagingCount: snapshot.stagedQuestionIds.length,
    };
    this.pushStageLog(
      reviewStage,
      'warn',
      `Admin ${adminUser} rejected batch: "${cleanReason}". Questions remain in staging and were NOT published.`
    );

    // Emit revision-return data packet (animated reverse/revision path in UI)
    this.upsertPacket(snapshot, {
      sourceStageKey: 'admin_review',
      destStageKey: 'gemini_mcq_generator',
      dataType: 'Revision Return Packet',
      recordCount: snapshot.stagedQuestionIds.length,
      status: 'rejected',
      summary: `Rejected by ${adminUser}: ${cleanReason}`,
    });

    snapshot.status = 'rejected';
    snapshot.rejectionReason = cleanReason;
    snapshot.completedAt = new Date().toISOString();
    await this.persistAndEmit(snapshot, 'admin.rejected', 'admin_review', {
      rejectedBy: adminUser,
      reason: cleanReason,
      stagedQuestionIds: snapshot.stagedQuestionIds,
      publishedCount: 0,
    });

    return snapshot;
  }
}

export const aiWorkflowOrchestratorService = new AiWorkflowOrchestratorService();
