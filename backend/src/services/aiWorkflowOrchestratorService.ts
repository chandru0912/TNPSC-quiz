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
  validateMcqCompletenessAndConsistency,
  ExistingDbQuestionRecord,
} from './questionValidator';
import { auditMcqQuality } from './mcqQualityAuditor';
import { AIProviderConfigService } from './ai/ai-provider-config.service';
import { AIProviderName } from './ai/ai-provider.interface';
import { invalidateCachePrefix } from '../utils/cache';
import { cacheService } from './cacheService';
import {
  buildLessonKey,
  classifyFailureCategory,
  ensureQuestionIntegritySchema,
  loadLessonQuestionFingerprints,
  recordLessonQuestionFingerprints,
} from './conceptCoverageAndFingerprintService';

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
  /** When true (used by 4x25 multi-batch automation), preserves valid unique partial subsets (e.g. 23/25) so recovery generates only the missing 2. */
  allowPartialStaging?: boolean;
}

export interface WorkflowEventRecord {
  eventId: number;
  workflowId: string;
  eventType: WorkflowEventType;
  stageKey: WorkflowStageKey | null;
  timestamp: string;
  payload: Record<string, unknown>;
}

export type PublishingExecutionStatus =
  | 'WAITING_FOR_APPROVAL'
  | 'APPROVED'
  | 'PUBLISHING'
  | 'PUBLISHED'
  | 'PUBLISH_FAILED';

export interface BatchApprovalSummary {
  batchId: string;
  workflowId: string;
  requestedQuestions: number;
  totalGenerated: number;
  qualityVerified: number;
  duplicateRejected: number;
  rejectedQuestions: number;
  pendingApproval: number;
  alreadyApproved: number;
  adminApproved: number;
  successfullyPublished: number;
  failedPublishing: number;
  publishingStatus: PublishingExecutionStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  publishingStartedAt: string | null;
  publishingCompletedAt: string | null;
  failedQuestionIds: number[];
  lastError: string | null;
}

export interface BatchQuestionReviewItem {
  id: number;
  question: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
  category: string;
  subject: string;
  standard: number;
  unitId: number;
  lessonTitle: string;
  topic: string | null;
  difficulty: string;
  language: string;
  status: string;
  eligibleForApproval: boolean;
  ineligibleReasons: string[];
}

export interface WorkflowRunSnapshot {
  workflowId: string;
  batchId?: string;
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
  approvalSummary?: BatchApprovalSummary;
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
    requestedCount?: number;
    attempt?: number;
    existingQuestions?: ExistingDbQuestionRecord[];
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
  abortController: AbortController;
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
  generationStats?: {
    requestedCount: number;
    generatedCount: number;
    validCount: number;
    duplicateRejectedCount: number;
    invalidRejectedCount: number;
    additionalGeneratedCount: number;
    finalUniqueCount: number;
    stagedCount: number;
    regenerationRounds: number;
  };
  hooks?: WorkflowExecutionHooks;
}

class AiWorkflowOrchestratorService {
  private readonly bus = new EventEmitter();
  private readonly runtimes = new Map<string, WorkflowRuntimeContext>();
  private readonly persistQueues = new Map<string, Promise<unknown>>();
  private readonly seenIdempotencyKeys = new Map<string, Map<string, WorkflowEventRecord>>();
  private readonly deletedWorkflowIds = new Set<string>();
  private schemaEnsured = false;

  /**
   * Marks a workflow ID as permanently deleted so stale background workers
   * cannot recreate or overwrite its database records.
   */
  markWorkflowDeleted(workflowId: string): void {
    this.deletedWorkflowIds.add(workflowId);
    const rt = this.runtimes.get(workflowId);
    if (rt) {
      rt.stopped = true;
      rt.abortController.abort();
      this.runtimes.delete(workflowId);
    }
    this.seenIdempotencyKeys.delete(workflowId);
  }

  /**
   * Stops all actively running in-memory workflows safely.
   */
  async stopAllActiveWorkflows(reason = 'Stopped by Admin Run Management'): Promise<string[]> {
    const activeIds = Array.from(this.runtimes.keys());
    const stopped: string[] = [];
    for (const wfId of activeIds) {
      try {
        await this.stopWorkflow(wfId, reason);
        stopped.push(wfId);
      } catch {
        // already terminal
      }
    }
    return stopped;
  }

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
  subscribeAll(listener: (event: WorkflowEventRecord) => void): () => void {
    this.bus.on('workflow:*', listener);
    return () => {
      this.bus.off('workflow:*', listener);
    };
  }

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

  private formatBatchId(workflowId: string, startedAtIso?: string): string {
    const year = startedAtIso ? new Date(startedAtIso).getUTCFullYear() : new Date().getUTCFullYear();
    const safeYear = Number.isFinite(year) ? year : new Date().getUTCFullYear();
    const suffix = String(workflowId || '')
      .replace(/^wf_/i, '')
      .replace(/[^a-z0-9]/gi, '')
      .slice(-6)
      .toUpperCase() || '000001';
    return `BATCH-${safeYear}-${suffix}`;
  }

  private deriveApprovalSummary(
    workflowId: string,
    status: WorkflowRunStatus,
    config: WorkflowStartConfig,
    stages: WorkflowStageState[],
    stagedQuestionIds: number[],
    publishedQuestionIds: number[],
    startedAtIso: string
  ): BatchApprovalSummary {
    const genStage = stages.find((s) => s.key === 'gemini_mcq_generator');
    const verStage = stages.find((s) => s.key === 'quality_verifier');
    const dupStage = stages.find((s) => s.key === 'duplicate_detector');
    const reviewStage = stages.find((s) => s.key === 'admin_review');
    const pubStage = stages.find((s) => s.key === 'publishing_agent');

    const reviewOut = (reviewStage?.outputSummary || {}) as Record<string, any>;
    const pubOut = (pubStage?.outputSummary || {}) as Record<string, any>;

    const stagedCount = stagedQuestionIds.length;
    const publishedCount = publishedQuestionIds.length;
    const totalGenerated = Number(genStage?.outputCount || stagedCount);
    const qualityVerified = Number(verStage?.outputCount || stagedCount);
    const dupIn = Number(dupStage?.inputCount || qualityVerified);
    const dupOut = Number(dupStage?.outputCount || stagedCount);
    const duplicateRejected = Math.max(0, dupIn - dupOut);
    const invalidRejected = Math.max(0, totalGenerated - qualityVerified);
    const rejectedQuestions = duplicateRejected + invalidRejected;

    const failedQuestionIds: number[] = Array.isArray(pubOut.failedQuestionIds)
      ? pubOut.failedQuestionIds.map(Number).filter(Number.isFinite)
      : [];
    const failedPublishing = Number(pubOut.failedPublishing ?? failedQuestionIds.length);

    let publishingStatus: PublishingExecutionStatus = 'WAITING_FOR_APPROVAL';
    if (pubOut.publishingStatus) {
      publishingStatus = pubOut.publishingStatus as PublishingExecutionStatus;
    } else if (status === 'publishing' || pubStage?.status === 'RUNNING') {
      publishingStatus = 'PUBLISHING';
    } else if (pubStage?.status === 'FAILED') {
      publishingStatus = 'PUBLISH_FAILED';
    } else if (status === 'completed' && publishedCount > 0) {
      publishingStatus = 'PUBLISHED';
    } else if (reviewStage?.status === 'COMPLETED') {
      publishingStatus = 'APPROVED';
    }

    const adminApproved = Number(
      reviewOut.approvedCount ?? (reviewStage?.status === 'COMPLETED' ? stagedCount : 0)
    );
    const pendingApproval =
      status === 'awaiting_approval' ? Math.max(0, stagedCount - publishedCount) : 0;

    return {
      batchId: this.formatBatchId(workflowId, startedAtIso),
      workflowId,
      requestedQuestions: Number(config?.questionCount || stagedCount),
      totalGenerated,
      qualityVerified: Math.max(qualityVerified, stagedCount),
      duplicateRejected,
      rejectedQuestions,
      pendingApproval,
      alreadyApproved: adminApproved,
      adminApproved,
      successfullyPublished: publishedCount,
      failedPublishing,
      publishingStatus,
      approvedBy: reviewOut.approvedBy ? String(reviewOut.approvedBy) : null,
      approvedAt: reviewStage?.completedAt || null,
      publishingStartedAt: pubStage?.startedAt || null,
      publishingCompletedAt: pubStage?.completedAt || null,
      failedQuestionIds,
      lastError: pubStage?.errorMessage || null,
    };
  }

  private rowToSnapshot(row: any): WorkflowRunSnapshot {
    const stages: WorkflowStageState[] = Array.isArray(row.stages_state) ? row.stages_state : [];
    const packets: WorkflowDataPacket[] = Array.isArray(row.packets) ? row.packets : [];
    const status = row.status as WorkflowRunStatus;
    const stagedIds: number[] = Array.isArray(row.staged_question_ids) ? row.staged_question_ids : [];
    const publishedIds: number[] = Array.isArray(row.published_question_ids) ? row.published_question_ids : [];
    const startedAtIso = new Date(row.started_at).toISOString();
    const approvalSummary = this.deriveApprovalSummary(
      row.workflow_id,
      status,
      row.config,
      stages,
      stagedIds,
      publishedIds,
      startedAtIso
    );
    return {
      workflowId: row.workflow_id,
      batchId: approvalSummary.batchId,
      adminUser: row.admin_user,
      status,
      currentStageKey: row.current_stage_key,
      overallProgress: Number(row.overall_progress || 0),
      estimatedRemainingMs: this.computeEstimatedRemainingMs(stages, status),
      config: row.config,
      stages,
      packets,
      stagedQuestionIds: stagedIds,
      publishedQuestionIds: publishedIds,
      approvalSummary,
      rejectionReason: row.rejection_reason || null,
      lastEventId: Number(row.last_event_id || 0),
      startedAt: startedAtIso,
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
      // Race-condition guard: once stopped, never allow stale in-flight stage writes to overwrite status back to 'running'
      const activeCtx = this.runtimes.get(snapshot.workflowId);
      if (activeCtx?.stopped && eventType !== 'workflow.stopped') {
        return {
          eventId: snapshot.lastEventId,
          workflowId: snapshot.workflowId,
          eventType,
          stageKey,
          timestamp: new Date().toISOString(),
          payload: extraPayload,
        };
      }

      // Idempotency guard: if the exact same logical event (same idempotencyKey) is redelivered,
      // log and return the original event without inserting a duplicate row.
      if (this.deletedWorkflowIds.has(snapshot.workflowId)) {
        return {
          eventId: snapshot.lastEventId,
          workflowId: snapshot.workflowId,
          eventType,
          stageKey,
          timestamp: new Date().toISOString(),
          payload: {},
        };
      }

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

      if (this.deletedWorkflowIds.has(snapshot.workflowId)) {
        return {
          eventId: snapshot.lastEventId,
          workflowId: snapshot.workflowId,
          eventType,
          stageKey,
          timestamp: new Date().toISOString(),
          payload: {},
        };
      }

      if (idempotencyKey) {
        this.seenIdempotencyKeys.get(snapshot.workflowId)?.set(idempotencyKey, eventRecord);
      }

      this.bus.emit(`workflow:${snapshot.workflowId}`, eventRecord);
      this.bus.emit('workflow:*', eventRecord);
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
    if (!Number.isFinite(rawCount) || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > 200) {
      throw new Error('questionCount must be an integer between 1 and 200. Maximum allowed is 200 MCQs per task.');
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
      allowPartialStaging: Boolean(config.allowPartialStaging),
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
      abortController: new AbortController(),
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
        const ctx = this.runtimes.get(snapshot.workflowId);
        const signal = ctx?.abortController.signal;
        if (signal?.aborted || ctx?.stopped) return;

        // Race stage execution against AbortSignal so administrator cancellation interrupts immediately
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            const abortErr = new Error('Workflow cancelled by administrator.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          };
          if (signal) {
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });
          }
          this.executeStage(snapshot, stageKey)
            .then(() => {
              signal?.removeEventListener('abort', onAbort);
              resolve();
            })
            .catch((e) => {
              signal?.removeEventListener('abort', onAbort);
              reject(e);
            });
        });
      } catch (err) {
        const ctx = this.runtimes.get(snapshot.workflowId);
        // Never overwrite a cancelled/stopped workflow with FAILED due to AbortError
        if (ctx?.stopped || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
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
        const stats = this.ensureGenerationStats(ctx, cfg.questionCount);
        if (ctx.hooks?.mcqGenerator) {
          generated = await ctx.hooks.mcqGenerator({
            config: cfg,
            textbookContent: ctx.textbookContent,
            topics: ctx.parsedTopics,
            requestedCount: cfg.questionCount,
            attempt: 1,
          });
          stats.generatedCount += Array.isArray(generated) ? generated.length : 0;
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
              signal: ctx.abortController.signal,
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
          stats.generatedCount += Number(genResult.totalAttemptedGenerated || generated.length);
          stats.duplicateRejectedCount += Number(genResult.duplicateCount || 0);
          stats.invalidRejectedCount += Number(genResult.invalidCount || 0);
          ctx.generatedMcqs = generated;
          await this.saveCheckpointMcqs(snapshot.workflowId, generated);
          stage.progress = 95;
          stage.currentOperation = `Validated ${generated.length}/${cfg.questionCount} MCQs — persisting stage output`;
          stage.outputSummary = {
            ...(stage.outputSummary || {}),
            provider: providerName,
            model: providerStatus.model,
            requestedCount: cfg.questionCount,
            generatedCount: stats.generatedCount,
            validCount: generated.length,
            duplicateRejectedCount: stats.duplicateRejectedCount,
            invalidRejectedCount: stats.invalidRejectedCount,
            additionalGeneratedCount: stats.additionalGeneratedCount,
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
          requestedCount: cfg.questionCount,
          generatedCount: generated.length,
          totalAttemptedGenerated: stats.generatedCount,
        });

        await completeStage(
          generated.length,
          `Generated ${generated.length} candidate MCQ(s) (target: ${cfg.questionCount})`,
          {
            provider: providerName,
            requestedCount: cfg.questionCount,
            generatedCount: stats.generatedCount,
            candidateCount: generated.length,
            duplicateRejectedCount: stats.duplicateRejectedCount,
            invalidRejectedCount: stats.invalidRejectedCount,
            additionalGeneratedCount: stats.additionalGeneratedCount,
          },
          {
            destStageKey: 'quality_verifier',
            dataType: 'Generated MCQ Data',
            recordCount: generated.length,
            summary: `${generated.length} generated MCQs ready for strict quality verification (target ${cfg.questionCount})`,
          }
        );
        break;
      }

      case 'quality_verifier': {
        const stats = this.ensureGenerationStats(ctx, cfg.questionCount);
        const candidates = ctx.generatedMcqs;
        stage.inputCount = candidates.length;
        stage.currentOperation = `Auditing ${candidates.length} MCQ(s) for TNPSC quality, completeness & answer consistency`;
        stage.inputSummary = { candidateCount: candidates.length, requestedCount: cfg.questionCount };
        this.pushStageLog(
          stage,
          'info',
          `Starting strict quality & completeness validation on ${candidates.length} MCQ(s) (exact target: ${cfg.questionCount})...`
        );
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const verified: GeneratedMcqItem[] = [];
        const seenExplanationHashes = new Set<string>();
        const rejectedQualityItems: Array<{ question: string; reasons: string[] }> = [];
        let stageRejectedCount = 0;

        for (let idx = 0; idx < candidates.length; idx++) {
          const item = candidates[idx];
          const check = this.validateSingleMcqForStage(item, cfg, ctx, verified);
          const expHash = check.valid && check.normalized
            ? computeNormalizedQuestionHash(check.normalized.explanation || '')
            : '';
          if (check.valid && check.normalized && expHash && !seenExplanationHashes.has(expHash)) {
            seenExplanationHashes.add(expHash);
            verified.push(check.normalized);
          } else {
            stageRejectedCount += 1;
            stats.invalidRejectedCount += 1;
            const reasons =
              check.valid && expHash && seenExplanationHashes.has(expHash)
                ? ['Reused/duplicate explanation detected across unrelated questions.']
                : check.reasons;
            const qPreview = String(item?.question || '').trim().slice(0, 110) || `(Candidate #${idx + 1})`;
            rejectedQualityItems.push({ question: qPreview, reasons });
            this.pushStageLog(
              stage,
              'warn',
              `Rejected MCQ #${idx + 1}: "${qPreview}" — Reason: ${reasons.join('; ')}`
            );
          }

          if ((idx + 1) % Math.max(1, Math.ceil(candidates.length / 4)) === 0) {
            stage.progress = Math.min(75, Math.round(((idx + 1) / Math.max(1, candidates.length)) * 75));
            stage.currentOperation = `Validating: ${verified.length}/${cfg.questionCount} valid (${stageRejectedCount} rejected)`;
            await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
              progress: stage.progress,
              operation: stage.currentOperation,
              phaseStatus: 'Validating',
              requestedQuestions: cfg.questionCount,
              generatedCandidates: stats.generatedCount,
              validQuestions: verified.length,
              rejectedQuestions: stageRejectedCount,
              replacementQuestions: stats.additionalGeneratedCount,
              remainingQuestions: Math.max(0, cfg.questionCount - verified.length),
              retryCount: stats.regenerationRounds,
            });
          }
        }

        // Intelligent Question Top-Up loop with controlled surplus & configurable safety limits
        const configuredMaxTopUpRounds = Number(process.env.MCQ_MAX_TOPUP_ROUNDS);
        const MAX_QUALITY_REGEN_ROUNDS =
          Number.isFinite(configuredMaxTopUpRounds) && configuredMaxTopUpRounds >= 1
            ? Math.min(10, Math.floor(configuredMaxTopUpRounds))
            : 5;
        const configuredMaxMultiplier = Number(process.env.MCQ_MAX_CANDIDATE_MULTIPLIER);
        const maxCandidateBudget = Math.max(
          cfg.questionCount + 12,
          Math.ceil(
            cfg.questionCount *
              (Number.isFinite(configuredMaxMultiplier) && configuredMaxMultiplier >= 1.5
                ? Math.min(4, configuredMaxMultiplier)
                : 2.5)
          )
        );
        const topUpSurplusRatio = Math.max(
          0.15,
          Math.min(0.6, Number(process.env.MCQ_TOPUP_SURPLUS_RATIO) || 0.4)
        );

        let regenRound = 0;
        let replacementAcceptedCount = 0;
        while (verified.length < cfg.questionCount && regenRound < MAX_QUALITY_REGEN_ROUNDS) {
          if (ctx.stopped) throw new Error('Workflow stopped by administrator.');
          const remainingBudget = maxCandidateBudget - stats.generatedCount;
          if (remainingBudget <= 0) {
            this.pushStageLog(
              stage,
              'warn',
              `Candidate safety limit reached (${stats.generatedCount}/${maxCandidateBudget}). Stopping top-up loop to prevent infinite generation.`
            );
            break;
          }
          regenRound += 1;
          stats.regenerationRounds += 1;
          const missing = cfg.questionCount - verified.length;
          // Request controlled surplus so validation rejections in replacement batch do not stall completion
          const controlledSurplus = Math.min(6, Math.max(2, Math.ceil(missing * topUpSurplusRatio)));
          const requestCount = Math.max(1, Math.min(remainingBudget, missing + controlledSurplus));

          stage.progress = Math.min(92, 75 + regenRound * 3);
          stage.currentOperation = `Top-up Required: generating ${requestCount} replacement candidate(s) for ${missing} missing MCQ(s) (round ${regenRound}/${MAX_QUALITY_REGEN_ROUNDS})`;
          this.pushStageLog(
            stage,
            'warn',
            `Top-up Required (${verified.length}/${cfg.questionCount} valid, ${stageRejectedCount} rejected). Requesting ${requestCount} replacement candidates (needed ${missing} + surplus ${requestCount - missing}, round ${regenRound}/${MAX_QUALITY_REGEN_ROUNDS})...`
          );
          await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
            progress: stage.progress,
            operation: stage.currentOperation,
            phaseStatus: 'Top-up Required',
            requestedQuestions: cfg.questionCount,
            generatedCandidates: stats.generatedCount,
            validQuestions: verified.length,
            rejectedQuestions: stageRejectedCount,
            replacementQuestions: stats.additionalGeneratedCount,
            remainingQuestions: missing,
            retryCount: stats.regenerationRounds,
            missingCount: missing,
            regenerationRound: regenRound,
          });

          const existingForPrompt: ExistingDbQuestionRecord[] = [
            ...verified.map((q) => ({
              question: q.question,
              correctAnswerText: q.correctAnswerText,
            })),
            ...rejectedQualityItems.slice(-15).map((r) => ({
              question: r.question,
            })),
          ];
          const replacements = await this.generateShortfallMcqs(
            snapshot,
            ctx,
            requestCount,
            stats.regenerationRounds + 1,
            existingForPrompt
          );
          stats.additionalGeneratedCount += replacements.length;
          stats.generatedCount += replacements.length;

          if (replacements.length === 0) {
            this.pushStageLog(
              stage,
              'warn',
              `Top-up round ${regenRound}/${MAX_QUALITY_REGEN_ROUNDS} returned 0 candidates; stopping top-up loop.`
            );
            break;
          }

          for (const rep of replacements) {
            if (verified.length >= cfg.questionCount) break;
            const check = this.validateSingleMcqForStage(rep, cfg, ctx, verified);
            const repExpHash = check.valid && check.normalized
              ? computeNormalizedQuestionHash(check.normalized.explanation || '')
              : '';
            if (check.valid && check.normalized && repExpHash && !seenExplanationHashes.has(repExpHash)) {
              seenExplanationHashes.add(repExpHash);
              verified.push(check.normalized);
              replacementAcceptedCount += 1;
            } else {
              stageRejectedCount += 1;
              stats.invalidRejectedCount += 1;
              const repReasons =
                check.valid && repExpHash && seenExplanationHashes.has(repExpHash)
                  ? ['Reused/duplicate explanation detected across unrelated questions.']
                  : check.reasons;
              const repPreview = String(rep?.question || '').trim().slice(0, 110) || '(Replacement candidate)';
              rejectedQualityItems.push({ question: repPreview, reasons: repReasons });
              this.pushStageLog(
                stage,
                'warn',
                `Rejected replacement MCQ (round ${regenRound}): "${repPreview}" — Reason: ${repReasons.join('; ')}`
              );
            }
          }
        }

        if (verified.length < cfg.questionCount) {
          const topReasons = Array.from(
            new Set(rejectedQualityItems.flatMap((r) => r.reasons))
          ).slice(0, 4);
          if (cfg.allowPartialStaging && verified.length > 0) {
            this.pushStageLog(
              stage,
              'warn',
              `Quality Verification preserving ${verified.length}/${cfg.questionCount} valid MCQ(s) after ${regenRound} top-up round(s) (${stats.invalidRejectedCount} rejected). Missing ${cfg.questionCount - verified.length} will be recovered in targeted follow-up pass.`
            );
          } else {
            throw new Error(
              `Exact question count enforcement failed in Quality Verification: requested ${cfg.questionCount}, obtained ${verified.length} valid MCQ(s) after ${regenRound} top-up round(s) (${stats.generatedCount} candidates generated, ${stats.invalidRejectedCount} invalid rejected, ${stats.additionalGeneratedCount} replacement candidates generated${topReasons.length > 0 ? `; top rejection reasons: ${topReasons.join(' | ')}` : ''}). Batch aborted without staging.`
            );
          }
        }

        // Preserve any extra valid candidates if present, or slice cleanly only after deduplication
        ctx.verifiedMcqs = verified;
        stats.validCount = verified.length;

        await completeStage(
          verified.length,
          `Verified ${verified.length} valid MCQ(s) for target ${cfg.questionCount} (${stageRejectedCount} rejected, ${replacementAcceptedCount} replaced across ${regenRound} top-up round(s))`,
          {
            requestedCount: cfg.questionCount,
            requestedQuestions: cfg.questionCount,
            generatedCount: stats.generatedCount,
            generatedCandidates: stats.generatedCount,
            validCount: verified.length,
            validQuestions: verified.length,
            verifiedCount: verified.length,
            rejectedCount: stageRejectedCount,
            rejectedQuestions: stageRejectedCount,
            invalidRejectedCount: stats.invalidRejectedCount,
            additionalGeneratedCount: stats.additionalGeneratedCount,
            replacementQuestions: replacementAcceptedCount,
            remainingQuestions: Math.max(0, cfg.questionCount - verified.length),
            retryCount: stats.regenerationRounds,
            topUpRounds: regenRound,
            rejectionReasons: rejectedQualityItems.slice(-20),
            averageQualityScore: Math.round(
              verified.reduce((acc, q) => acc + (q.qualityScore || 0), 0) / Math.max(1, verified.length)
            ),
          },
          {
            destStageKey: 'duplicate_detector',
            dataType: 'Verified Questions',
            recordCount: verified.length,
            summary: `${verified.length} quality-verified MCQs forwarded for strict multi-level deduplication`,
          }
        );
        break;
      }

      case 'duplicate_detector': {
        const stats = this.ensureGenerationStats(ctx, cfg.questionCount);
        const verified = ctx.verifiedMcqs;
        stage.inputCount = verified.length;
        stage.currentOperation = 'Checking exact, semantic, reverse & cross-language duplicates against PostgreSQL (staging + published)';
        stage.inputSummary = { verifiedCount: verified.length, requestedCount: cfg.questionCount };
        this.pushStageLog(
          stage,
          'info',
          `Loading existing staging & published questions for "${cfg.lessonTitle}" / "${cfg.subject}" Unit ${cfg.unitId} from PostgreSQL...`
        );
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const existingDbRecords = await this.loadExistingDbQuestionsForDedup(cfg, ctx);
        const lessonKey = buildLessonKey({
          category: cfg.category,
          subject: cfg.subject,
          standard: cfg.standard,
          unitId: cfg.unitId,
          lessonId: cfg.lessonId,
          lessonTitle: cfg.lessonTitle,
          language: cfg.language,
        });
        const lessonFingerprints = await loadLessonQuestionFingerprints(lessonKey);

        // Also check global normalized_question_hash collisions across all staging/published rows
        // (catches exact duplicates stored under a different unit, group, or lesson)
        const candidateHashes = verified.map((q) => computeNormalizedQuestionHash(q.question));
        const globalHashCollisions = new Set<string>();
        if (candidateHashes.length > 0) {
          const hashRes = await pool.query(
            `SELECT normalized_question_hash
             FROM questions
             WHERE normalized_question_hash = ANY($1::text[])
               AND status IN ('staging', 'published')`,
            [candidateHashes]
          );
          for (const row of hashRes.rows) {
            if (row.normalized_question_hash) {
              globalHashCollisions.add(String(row.normalized_question_hash));
            }
          }
        }

        stage.progress = 35;
        stage.currentOperation = `Comparing against ${existingDbRecords.length} existing database questions`;
        await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
          progress: 35,
          operation: stage.currentOperation,
        });

        const uniqueBatch: GeneratedMcqItem[] = [];
        const seenHashes = new Set<string>([
          ...existingDbRecords.map((r) => computeNormalizedQuestionHash(r.question)),
          ...globalHashCollisions,
          ...lessonFingerprints.hashes,
        ]);
        const rejectedDuplicateRecords: ExistingDbQuestionRecord[] = [];
        let stageDuplicatesRemoved = 0;
        let exactDuplicatesRejected = 0;
        let semanticDuplicatesRejected = 0;

        const tryAcceptUnique = (q: GeneratedMcqItem): boolean => {
          const hash = computeNormalizedQuestionHash(q.question);
          if (seenHashes.has(hash)) {
            stageDuplicatesRemoved += 1;
            exactDuplicatesRejected += 1;
            stats.duplicateRejectedCount += 1;
            rejectedDuplicateRecords.push({
              question: q.question,
              correctAnswerText: q.correctAnswerText,
            });
            this.pushStageLog(
              stage,
              'warn',
              `Rejected duplicate MCQ (EXACT_HASH): "${String(q.question || '').slice(0, 100)}"`
            );
            return false;
          }
          const dupCheck = checkQuestionDuplicate(
            q.question,
            uniqueBatch,
            existingDbRecords,
            q.correctAnswerText,
            q.options
          );
          if (dupCheck.isDuplicate) {
            stageDuplicatesRemoved += 1;
            if (dupCheck.reason === 'EXACT') exactDuplicatesRejected += 1;
            else semanticDuplicatesRejected += 1;
            stats.duplicateRejectedCount += 1;
            rejectedDuplicateRecords.push({
              question: q.question,
              correctAnswerText: q.correctAnswerText,
            });
            this.pushStageLog(
              stage,
              'warn',
              `Rejected duplicate MCQ (${dupCheck.reason || 'DUPLICATE'}): "${String(q.question || '').slice(0, 90)}" matched "${String(dupCheck.matchedQuestion || '').slice(0, 70)}"`
            );
            return false;
          }
          seenHashes.add(hash);
          uniqueBatch.push({
            ...q,
            normalizedQuestionHash: hash,
            conceptFingerprint: computeConceptFingerprint(q.question, q.correctAnswerText),
            duplicateCheckStatus: 'passed',
          });
          return true;
        };

        for (const q of verified) {
          if (uniqueBatch.length >= cfg.questionCount) break;
          tryAcceptUnique(q);
        }

        // Intelligent Top-Up loop for duplicates removed (controlled surplus + candidate budget cap)
        const configuredMaxDedupRounds = Number(process.env.MCQ_MAX_TOPUP_ROUNDS);
        const MAX_DEDUP_REGEN_ROUNDS =
          Number.isFinite(configuredMaxDedupRounds) && configuredMaxDedupRounds >= 1
            ? Math.min(10, Math.floor(configuredMaxDedupRounds))
            : 5;
        const configuredMaxDedupMultiplier = Number(process.env.MCQ_MAX_CANDIDATE_MULTIPLIER);
        const maxDedupCandidateBudget = Math.max(
          cfg.questionCount + 15,
          Math.ceil(
            cfg.questionCount *
              (Number.isFinite(configuredMaxDedupMultiplier) && configuredMaxDedupMultiplier >= 1.5
                ? Math.min(4, configuredMaxDedupMultiplier)
                : 2.5)
          )
        );
        const dedupSurplusRatio = Math.max(
          0.15,
          Math.min(0.6, Number(process.env.MCQ_TOPUP_SURPLUS_RATIO) || 0.4)
        );
        let dedupRegenRound = 0;
        while (uniqueBatch.length < cfg.questionCount && dedupRegenRound < MAX_DEDUP_REGEN_ROUNDS) {
          if (ctx.stopped) throw new Error('Workflow stopped by administrator.');
          const remainingBudget = maxDedupCandidateBudget - stats.generatedCount;
          if (remainingBudget <= 0) {
            this.pushStageLog(
              stage,
              'warn',
              `Candidate safety limit reached (${stats.generatedCount}/${maxDedupCandidateBudget}) during deduplication top-up.`
            );
            break;
          }
          dedupRegenRound += 1;
          stats.regenerationRounds += 1;
          const missing = cfg.questionCount - uniqueBatch.length;
          const controlledSurplus = Math.min(6, Math.max(2, Math.ceil(missing * dedupSurplusRatio)));
          const requestCount = Math.max(1, Math.min(remainingBudget, missing + controlledSurplus));
          stage.progress = Math.min(92, 45 + dedupRegenRound * 9);
          stage.currentOperation = `Top-up Required: regenerating ${requestCount} unique replacement candidate(s) for ${missing} missing MCQ(s) (round ${dedupRegenRound}/${MAX_DEDUP_REGEN_ROUNDS})`;
          this.pushStageLog(
            stage,
            'warn',
            `Duplicate removal left ${uniqueBatch.length}/${cfg.questionCount} unique MCQs (${stageDuplicatesRemoved} duplicates rejected). Requesting ${requestCount} replacement candidates (needed ${missing} + surplus ${requestCount - missing}, round ${dedupRegenRound}/${MAX_DEDUP_REGEN_ROUNDS})...`
          );
          await this.persistAndEmit(snapshot, 'agent.progress', stageKey, {
            progress: stage.progress,
            operation: stage.currentOperation,
            phaseStatus: 'Top-up Required',
            requestedQuestions: cfg.questionCount,
            generatedCandidates: stats.generatedCount,
            validQuestions: uniqueBatch.length,
            rejectedQuestions: stats.invalidRejectedCount + stageDuplicatesRemoved,
            replacementQuestions: stats.additionalGeneratedCount,
            remainingQuestions: missing,
            retryCount: stats.regenerationRounds,
            uniqueSoFar: uniqueBatch.length,
            missingCount: missing,
            regenerationRound: dedupRegenRound,
          });

          const existingForPrompt: ExistingDbQuestionRecord[] = [
            ...existingDbRecords,
            ...uniqueBatch.map((q) => ({ question: q.question, correctAnswerText: q.correctAnswerText })),
            ...rejectedDuplicateRecords,
          ];
          const replacements = await this.generateShortfallMcqs(
            snapshot,
            ctx,
            requestCount,
            stats.regenerationRounds + 1,
            existingForPrompt
          );
          stats.additionalGeneratedCount += replacements.length;
          stats.generatedCount += replacements.length;

          if (replacements.length === 0) {
            break;
          }

          for (const rep of replacements) {
            if (uniqueBatch.length >= cfg.questionCount) break;
            const check = this.validateSingleMcqForStage(rep, cfg, ctx, uniqueBatch);
            if (!check.valid || !check.normalized) {
              stats.invalidRejectedCount += 1;
              this.pushStageLog(
                stage,
                'warn',
                `Rejected dedup replacement MCQ: "${String(rep?.question || '').slice(0, 100)}" — Reason: ${check.reasons.join('; ')}`
              );
              continue;
            }
            tryAcceptUnique(check.normalized);
          }
        }

        // Strict exact-count trim & partial-preservation gate
        const finalUniqueBatch = uniqueBatch.slice(0, cfg.questionCount);
        stats.finalUniqueCount = finalUniqueBatch.length;
        stats.validCount = Math.max(stats.validCount, finalUniqueBatch.length);
        const missingAfterDedup = Math.max(0, cfg.questionCount - finalUniqueBatch.length);

        if (finalUniqueBatch.length !== cfg.questionCount) {
          if (cfg.allowPartialStaging && finalUniqueBatch.length > 0) {
            this.pushStageLog(
              stage,
              'warn',
              `Preserving ${finalUniqueBatch.length}/${cfg.questionCount} verified unique MCQ(s) after ${dedupRegenRound} top-up round(s) (${exactDuplicatesRejected} exact dupes, ${semanticDuplicatesRejected} semantic dupes). Remaining ${missingAfterDedup} will be generated via targeted recovery without losing accepted questions.`
            );
          } else {
            throw new Error(
              `Exact question count enforcement failed after deduplication: requested ${cfg.questionCount}, obtained ${finalUniqueBatch.length} unique valid MCQ(s) after ${dedupRegenRound} regeneration round(s) (generated: ${stats.generatedCount}, exact duplicates: ${exactDuplicatesRejected}, semantic duplicates: ${semanticDuplicatesRejected}, invalid rejected: ${stats.invalidRejectedCount}, additional generated: ${stats.additionalGeneratedCount}). Batch failed safely with 0 questions staged.`
            );
          }
        }

        ctx.deduplicatedMcqs = finalUniqueBatch;

        await completeStage(
          finalUniqueBatch.length,
          `Confirmed ${finalUniqueBatch.length}/${cfg.questionCount} unique MCQs (${exactDuplicatesRejected} exact dupes, ${semanticDuplicatesRejected} semantic dupes, ${stats.additionalGeneratedCount} regenerated)`,
          {
            requestedCount: cfg.questionCount,
            generatedCount: stats.generatedCount,
            validCount: stats.validCount,
            duplicateRejectedCount: stats.duplicateRejectedCount,
            exactDuplicatesRejected,
            semanticDuplicatesRejected,
            invalidRejectedCount: stats.invalidRejectedCount,
            additionalGeneratedCount: stats.additionalGeneratedCount,
            finalUniqueCount: finalUniqueBatch.length,
            uniqueCount: finalUniqueBatch.length,
            missingCount: missingAfterDedup,
            partialPreserved: missingAfterDedup > 0,
            duplicatesRemoved: stageDuplicatesRemoved,
            comparedAgainstDbCount: existingDbRecords.length,
          },
          {
            destStageKey: 'database_uploader',
            dataType: 'Deduplicated Questions',
            recordCount: finalUniqueBatch.length,
            summary: `Exactly ${finalUniqueBatch.length}/${cfg.questionCount} unique valid MCQs ready for staging insertion`,
          }
        );
        break;
      }

      case 'database_uploader': {
        const stats = this.ensureGenerationStats(ctx, cfg.questionCount);
        const toInsert = ctx.deduplicatedMcqs;
        stage.inputCount = toInsert.length;
        stage.currentOperation = `Running pre-staging verification & inserting ${toInsert.length} MCQ(s) into PostgreSQL staging`;
        stage.inputSummary = {
          requestedCount: cfg.questionCount,
          uniqueCount: toInsert.length,
          targetStatus: 'staging',
        };
        this.pushStageLog(
          stage,
          'info',
          `Running final pre-staging gate (exact count ${cfg.questionCount}, 0 duplicates, valid options/answers/metadata)...`
        );
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        // PRE-STAGING FINAL VERIFICATION GATE (MANDATORY)
        const expectedStageTarget = cfg.allowPartialStaging ? toInsert?.length ?? 0 : cfg.questionCount;
        if (
          !Array.isArray(toInsert) ||
          toInsert.length === 0 ||
          toInsert.length > cfg.questionCount ||
          (!cfg.allowPartialStaging && toInsert.length !== cfg.questionCount)
        ) {
          throw new Error(
            `Pre-staging exact count gate failed: requested ${cfg.questionCount} questions, received ${toInsert?.length ?? 0}. Aborting staging write (0 staged).`
          );
        }
        await ensureQuestionIntegritySchema();

        const preStageHashSet = new Set<string>();
        const preStageHashes: string[] = [];
        const preStageChecked: GeneratedMcqItem[] = [];
        for (let i = 0; i < toInsert.length; i++) {
          const q = toInsert[i];
          const strictRes = validateMcqCompletenessAndConsistency({
            question: q.question,
            options: q.options,
            correctAnswer: q.correctAnswer,
            explanation: q.explanation,
            language: cfg.language,
          });
          if (!strictRes.valid) {
            throw new Error(
              `Pre-staging quality gate failed at question #${i + 1}: ${strictRes.reasons.join('; ')}. Aborting staging write (0 staged).`
            );
          }
          const qHash = q.normalizedQuestionHash || computeNormalizedQuestionHash(q.question);
          if (preStageHashSet.has(qHash)) {
            throw new Error(
              `Pre-staging duplicate gate failed: intra-batch duplicate hash detected at question #${i + 1}. Aborting staging write (0 staged).`
            );
          }
          const intraDup = checkQuestionDuplicate(q.question, preStageChecked, [], q.correctAnswerText, q.options);
          if (intraDup.isDuplicate) {
            throw new Error(
              `Pre-staging duplicate gate failed (${intraDup.reason || 'DUPLICATE'}) at question #${i + 1}. Aborting staging write (0 staged).`
            );
          }
          preStageHashSet.add(qHash);
          preStageHashes.push(qHash);
          preStageChecked.push(q);
        }

        const insertedIds: number[] = [];
        const client = await pool.connect();
        try {
          await client.query('BEGIN');

          // Serialize concurrent staging runs for the same lesson/unit without destructive DDL
          const lockKey = `tnpsc_qb_stage:${String(cfg.subject || '').toLowerCase()}:${cfg.unitId}:${String(cfg.lessonTitle || '').toLowerCase()}`;
          await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);

          // Transactional DB uniqueness guard against concurrent runs
          const collisionRes = await client.query(
            `SELECT normalized_question_hash
             FROM questions
             WHERE normalized_question_hash = ANY($1::text[])
               AND status IN ('staging', 'published')
             LIMIT 1`,
            [preStageHashes]
          );
          if (collisionRes.rows.length > 0) {
            throw new Error(
              `Transactional uniqueness guard blocked staging: duplicate normalized_question_hash already exists in PostgreSQL (staging/published). Rolled back cleanly with 0 staged.`
            );
          }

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

          if (insertedIds.length !== expectedStageTarget) {
            throw new Error(
              `Transactional insert count mismatch: expected ${expectedStageTarget}, inserted ${insertedIds.length}. Rolling back.`
            );
          }

          const fpLessonKey = buildLessonKey({
            category: cfg.category,
            subject: cfg.subject,
            standard: cfg.standard,
            unitId: cfg.unitId,
            lessonId: cfg.lessonId,
            lessonTitle: cfg.lessonTitle,
            language: cfg.language,
          });
          await recordLessonQuestionFingerprints(
            fpLessonKey,
            cfg.lessonTitle,
            cfg.language,
            preStageChecked.map((q, idx) => ({
              questionId: insertedIds[idx] ?? null,
              question: q.question,
              correctAnswerText: q.correctAnswerText,
              topic: q.topic,
              normalizedQuestionHash: q.normalizedQuestionHash,
              conceptFingerprint: q.conceptFingerprint,
            })),
            client
          );

          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }

        stats.stagedCount = insertedIds.length;
        snapshot.stagedQuestionIds = insertedIds;
        invalidateCachePrefix('metrics:questions:');

        await this.persistAndEmit(snapshot, 'staging.uploaded', stageKey, {
          requestedCount: cfg.questionCount,
          generatedCount: stats.generatedCount,
          validCount: stats.validCount,
          duplicateRejectedCount: stats.duplicateRejectedCount,
          invalidRejectedCount: stats.invalidRejectedCount,
          additionalGeneratedCount: stats.additionalGeneratedCount,
          finalUniqueCount: stats.finalUniqueCount,
          stagedCount: insertedIds.length,
          stagedQuestionIds: insertedIds,
        });

        await completeStage(
          insertedIds.length,
          `Committed exactly ${insertedIds.length}/${cfg.questionCount} unique MCQ record(s) with status='staging'`,
          {
            requestedCount: cfg.questionCount,
            generatedCount: stats.generatedCount,
            validCount: stats.validCount,
            duplicateRejectedCount: stats.duplicateRejectedCount,
            invalidRejectedCount: stats.invalidRejectedCount,
            additionalGeneratedCount: stats.additionalGeneratedCount,
            finalUniqueCount: stats.finalUniqueCount,
            stagedCount: insertedIds.length,
            stagedQuestionIds: insertedIds,
          },
          {
            destStageKey: 'postgresql_staging',
            dataType: 'Database Records',
            recordCount: insertedIds.length,
            summary: `Exactly ${insertedIds.length}/${cfg.questionCount} unique records committed to PostgreSQL questions (staging)`,
          }
        );
        break;
      }

      case 'postgresql_staging': {
        const stats = this.ensureGenerationStats(ctx, cfg.questionCount);
        const ids = snapshot.stagedQuestionIds;
        stage.inputCount = ids.length;
        stage.currentOperation = 'Verifying committed staging records in PostgreSQL';
        stage.inputSummary = { expectedStagedCount: cfg.questionCount, submittedIdsCount: ids.length };
        this.pushStageLog(
          stage,
          'info',
          `Verifying exactly ${cfg.questionCount} committed staging row(s) in PostgreSQL...`
        );
        await this.persistAndEmit(snapshot, 'agent.started', stageKey, {
          operation: stage.currentOperation,
        });

        const expectedConfirmCount = cfg.allowPartialStaging
          ? Math.max(1, ctx.deduplicatedMcqs.length)
          : cfg.questionCount;
        const verifyRes = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'staging'`,
          [ids]
        );
        const confirmedCount = Number(verifyRes.rows[0]?.cnt || 0);
        if (confirmedCount !== expectedConfirmCount) {
          throw new Error(
            `PostgreSQL staging exact-count verification failed: expected ${expectedConfirmCount}, confirmed ${confirmedCount} staged row(s).`
          );
        }

        stats.stagedCount = confirmedCount;

        await completeStage(
          confirmedCount,
          `Confirmed exactly ${confirmedCount}/${cfg.questionCount} staged MCQ(s) safely isolated from live website`,
          {
            requestedCount: cfg.questionCount,
            generatedCount: stats.generatedCount,
            validCount: stats.validCount,
            duplicateRejectedCount: stats.duplicateRejectedCount,
            invalidRejectedCount: stats.invalidRejectedCount,
            additionalGeneratedCount: stats.additionalGeneratedCount,
            finalUniqueCount: stats.finalUniqueCount,
            stagedCount: confirmedCount,
            confirmedStagingCount: confirmedCount,
            questionIds: ids,
          },
          {
            destStageKey: 'admin_review',
            dataType: 'Staging Review Batch',
            recordCount: confirmedCount,
            summary: `Exactly ${confirmedCount}/${cfg.questionCount} staged MCQs queued for mandatory Admin Review & Approval`,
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
   * Stop a workflow permanently (idempotent; propagates AbortSignal immediately).
   */
  async stopWorkflow(workflowId: string, reason = 'Stopped by administrator'): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');
    // Never turn an already completed workflow into stopped
    if (snapshot.status === 'completed' || snapshot.status === 'stopped') {
      return snapshot;
    }
    const ctx = this.runtimes.get(workflowId);
    if (ctx) {
      ctx.stopped = true;
      ctx.paused = false;
      try {
        if (!ctx.abortController.signal.aborted) {
          ctx.abortController.abort(new Error(reason));
        }
      } catch {
        // ignore abort error
      }
      const waiters = ctx.resumeWaiters.splice(0);
      waiters.forEach((fn) => fn());
    }
    const stage = this.getStage(snapshot, snapshot.currentStageKey);
    if (stage.status === 'RUNNING' || stage.status === 'PAUSED') {
      stage.status = 'IDLE';
      stage.currentOperation = reason;
      stage.completedAt = new Date().toISOString();
      if (stage.startedAt) {
        stage.durationMs = Math.max(1, Date.now() - new Date(stage.startedAt).getTime());
      }
      this.pushStageLog(stage, 'warn', reason);
    }
    snapshot.status = 'stopped';
    snapshot.completedAt = new Date().toISOString();
    await this.persistAndEmit(snapshot, 'workflow.stopped', snapshot.currentStageKey, {
      reason,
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
        (failedStage.key === 'gemini_mcq_generator' ||
          failedStage.key === 'quality_verifier' ||
          failedStage.key === 'duplicate_detector' ||
          failedStage.key === 'database_uploader' ||
          failedStage.key === 'postgresql_staging') &&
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
        abortController: new AbortController(),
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
        verifiedMcqs:
          failedStage.key === 'duplicate_detector' ||
          failedStage.key === 'database_uploader' ||
          failedStage.key === 'postgresql_staging'
            ? checkpointMcqs
            : [],
        deduplicatedMcqs:
          failedStage.key === 'database_uploader' || failedStage.key === 'postgresql_staging'
            ? checkpointMcqs
            : [],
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
        (failedStage.key === 'gemini_mcq_generator' && Boolean(reconstructedTextbook && reconstructedSyllabus && reconstructedLesson && ctx.textbookContent.length >= 40)) ||
        (failedStage.key === 'quality_verifier' && checkpointMcqs.length > 0) ||
        (failedStage.key === 'duplicate_detector' && checkpointMcqs.length > 0) ||
        ((failedStage.key === 'database_uploader' || failedStage.key === 'postgresql_staging') && checkpointMcqs.length > 0);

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
      ctx.abortController = new AbortController();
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
   * Evaluates a single DB question row for Stage 12 approval & Stage 13 publishing eligibility.
   * Rejects any question missing text, 4 non-empty options, valid correct answer (0..3),
   * mandatory explanation, or already marked rejected.
   */
  private evaluateQuestionEligibility(row: any): {
    eligible: boolean;
    reasons: string[];
    options: string[];
    correctAnswer: number;
    explanation: string;
  } {
    const reasons: string[] = [];
    const status = String(row.status || '').toLowerCase();
    const qText = String(row.question_text ?? row.question ?? '').trim();
    const rawOpts = Array.isArray(row.options)
      ? row.options
      : typeof row.options === 'string'
      ? (() => {
          try {
            const p = JSON.parse(row.options);
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })()
      : [];
    const options = rawOpts.map((o: any) => String(o ?? '').trim());
    const correctAnswer = Number(row.correct_answer);
    const explanation = String(row.explanation || '').trim();

    if (status === 'rejected') reasons.push('Question was already rejected.');
    if (!qText || qText.length < 5) reasons.push('Question text is missing or too short.');
    if (options.length !== 4 || options.some((o: string) => !o)) {
      reasons.push('Question must have 4 non-empty options (A, B, C, D).');
    }
    if (!Number.isInteger(correctAnswer) || correctAnswer < 0 || correctAnswer > 3) {
      reasons.push('Valid correct answer index (0–3) is missing.');
    }
    if (!explanation || explanation.length < 5) {
      reasons.push('Mandatory explanation is missing.');
    }

    return {
      eligible: reasons.length === 0,
      reasons,
      options,
      correctAnswer: Number.isInteger(correctAnswer) ? correctAnswer : -1,
      explanation,
    };
  }

  /**
   * Lists workflows currently awaiting Admin approval or with PUBLISH_FAILED status.
   */
  async getPendingApprovalBatches(limit = 20): Promise<BatchApprovalSummary[]> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT * FROM ai_workflow_runs
       WHERE status IN ('awaiting_approval', 'publishing', 'failed')
       ORDER BY updated_at DESC
       LIMIT $1`,
      [Math.min(50, Math.max(1, limit))]
    );
    const summaries: BatchApprovalSummary[] = [];
    for (const row of res.rows) {
      const snap = this.rowToSnapshot(row);
      if (
        snap.stagedQuestionIds.length > 0 &&
        (snap.status === 'awaiting_approval' ||
          snap.approvalSummary?.publishingStatus === 'PUBLISH_FAILED' ||
          snap.approvalSummary?.publishingStatus === 'APPROVED')
      ) {
        if (snap.approvalSummary) summaries.push(snap.approvalSummary);
      }
    }
    return summaries;
  }

  /**
   * Retrieves all generated/staged questions for a specific workflow batch,
   * with full answers, explanations, and per-question approval eligibility checks.
   */
  async getBatchQuestionsForReview(workflowId: string): Promise<{
    batchId: string;
    workflowId: string;
    approvalSummary: BatchApprovalSummary;
    questions: BatchQuestionReviewItem[];
  }> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow batch not found.');
    const ids = Array.from(
      new Set([...(snapshot.stagedQuestionIds || []), ...(snapshot.publishedQuestionIds || [])])
    ).filter((n) => Number.isInteger(Number(n)));

    let questions: BatchQuestionReviewItem[] = [];
    if (ids.length > 0) {
      const res = await pool.query(
        `SELECT id, question_text, options, correct_answer, explanation,
                category, subject, standard_id, unit_id, lesson_title,
                topic, difficulty, language, status
         FROM questions
         WHERE id = ANY($1::int[])
         ORDER BY id ASC`,
        [ids]
      );
      questions = res.rows.map((r: any) => {
        const check = this.evaluateQuestionEligibility(r);
        return {
          id: Number(r.id),
          question: String(r.question_text || ''),
          options: check.options,
          correctAnswer: check.correctAnswer,
          explanation: check.explanation,
          category: String(r.category || snapshot.config.category || ''),
          subject: String(r.subject || snapshot.config.subject || ''),
          standard: Number(r.standard_id || snapshot.config.standard || 6),
          unitId: Number(r.unit_id || snapshot.config.unitId || 1),
          lessonTitle: String(r.lesson_title || snapshot.config.lessonTitle || ''),
          topic: r.topic ? String(r.topic) : null,
          difficulty: String(r.difficulty || 'Moderate'),
          language: String(r.language || snapshot.config.language || 'english'),
          status: String(r.status || 'staging'),
          eligibleForApproval: check.eligible,
          ineligibleReasons: check.reasons,
        };
      });
    }

    const summary =
      snapshot.approvalSummary ||
      this.deriveApprovalSummary(
        snapshot.workflowId,
        snapshot.status,
        snapshot.config,
        snapshot.stages,
        snapshot.stagedQuestionIds,
        snapshot.publishedQuestionIds,
        snapshot.startedAt
      );

    return {
      batchId: summary.batchId,
      workflowId: snapshot.workflowId,
      approvalSummary: summary,
      questions,
    };
  }

  /**
   * Returns live Stage 13 publishing status, batch summary, and execution logs.
   */
  async getPublishingStatusAndLogs(workflowId: string): Promise<{
    batchId: string;
    workflowId: string;
    status: WorkflowRunStatus;
    approvalSummary: BatchApprovalSummary;
    reviewLogs: StageLogEntry[];
    publishingLogs: StageLogEntry[];
    liveWebsiteLogs: StageLogEntry[];
  }> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow batch not found.');
    const reviewStage = this.getStage(snapshot, 'admin_review');
    const pubStage = this.getStage(snapshot, 'publishing_agent');
    const liveStage = this.getStage(snapshot, 'live_website');
    const summary =
      snapshot.approvalSummary ||
      this.deriveApprovalSummary(
        snapshot.workflowId,
        snapshot.status,
        snapshot.config,
        snapshot.stages,
        snapshot.stagedQuestionIds,
        snapshot.publishedQuestionIds,
        snapshot.startedAt
      );
    return {
      batchId: summary.batchId,
      workflowId: snapshot.workflowId,
      status: snapshot.status,
      approvalSummary: summary,
      reviewLogs: reviewStage.logs || [],
      publishingLogs: pubStage.logs || [],
      liveWebsiteLogs: liveStage.logs || [],
    };
  }

  /**
   * Explicit Admin Approval & Idempotent Automatic Publishing Gate:
   * - Validates every question in this batch (text, 4 options, answer, mandatory explanation, not rejected).
   * - Only this Admin-authorized method can transition Stage 12 -> Stage 13 (Publishing Agent) -> Stage 14 (Live Website).
   * - Idempotent: retries after partial/DB failures preserve already-published questions and NEVER duplicate records.
   */
  async approveAndPublish(
    workflowId: string,
    adminUser: string,
    options?: {
      autoPublish?: boolean;
      retryPublishOnly?: boolean;
      /** Test-only hook to simulate a mid-publishing failure safely without affecting production behavior */
      simulatePublishFailure?: boolean;
    }
  ): Promise<WorkflowRunSnapshot> {
    const snapshot = await this.getWorkflow(workflowId);
    if (!snapshot) throw new Error('Workflow not found.');

    const pubStageExisting = this.getStage(snapshot, 'publishing_agent');
    const reviewStageExisting = this.getStage(snapshot, 'admin_review');
    const isRetryAfterFailure =
      pubStageExisting.status === 'FAILED' ||
      (reviewStageExisting.status === 'COMPLETED' && snapshot.status !== 'completed');

    if (snapshot.status === 'completed' && !options?.retryPublishOnly) {
      // Idempotent guard: already completely published — return current snapshot without duplicating
      return snapshot;
    }

    if (snapshot.status !== 'awaiting_approval' && !isRetryAfterFailure && !options?.retryPublishOnly) {
      throw new Error(`Workflow is not awaiting approval (current state: "${snapshot.status}").`);
    }

    const batchId = snapshot.batchId || this.formatBatchId(snapshot.workflowId, snapshot.startedAt);
    const stagedIds = Array.from(new Set((snapshot.stagedQuestionIds || []).map(Number))).filter(Number.isFinite);
    if (stagedIds.length === 0) {
      throw new Error('No staged questions exist in this batch to approve or publish.');
    }

    // Fetch exact questions belonging ONLY to this batch and strictly verify eligibility
    const qRes = await pool.query(
      `SELECT id, question_text, options, correct_answer, explanation, status
       FROM questions
       WHERE id = ANY($1::int[])
       ORDER BY id ASC`,
      [stagedIds]
    );

    const alreadyPublishedIds: number[] = [];
    const eligibleToPublishIds: number[] = [];
    const ineligibleIds: number[] = [];

    for (const row of qRes.rows) {
      const id = Number(row.id);
      const st = String(row.status || '').toLowerCase();
      if (st === 'published') {
        alreadyPublishedIds.push(id);
        continue;
      }
      const check = this.evaluateQuestionEligibility(row);
      if (check.eligible && (st === 'staging' || st === 'approved')) {
        eligibleToPublishIds.push(id);
      } else {
        ineligibleIds.push(id);
      }
    }

    const totalEligibleApproved = alreadyPublishedIds.length + eligibleToPublishIds.length;
    if (totalEligibleApproved === 0) {
      throw new Error(
        `No eligible verified questions with valid answers and explanations found in batch ${batchId} (${ineligibleIds.length} excluded).`
      );
    }

    // Complete Stage 12: Admin Review & Approval (if not already approved)
    const reviewStage = this.getStage(snapshot, 'admin_review');
    const nowIso = new Date().toISOString();
    reviewStage.status = 'COMPLETED';
    reviewStage.progress = 100;
    reviewStage.outputCount = totalEligibleApproved;
    reviewStage.completedAt = reviewStage.completedAt || nowIso;
    reviewStage.durationMs = reviewStage.startedAt
      ? Math.max(1, Date.now() - new Date(reviewStage.startedAt).getTime())
      : 1;
    reviewStage.lastTask = `Approved by ${adminUser} (${totalEligibleApproved} verified MCQs in ${batchId})`;
    reviewStage.currentOperation = reviewStage.lastTask;
    reviewStage.outputSummary = {
      batchId,
      approvedBy: adminUser,
      approvedCount: totalEligibleApproved,
      ineligibleExcludedCount: ineligibleIds.length,
      publishingStatus: 'APPROVED' as PublishingExecutionStatus,
    };
    this.pushStageLog(
      reviewStage,
      'success',
      `Admin ${adminUser} approved ${totalEligibleApproved} verified MCQ(s) in ${batchId}${
        ineligibleIds.length > 0 ? ` (${ineligibleIds.length} ineligible excluded)` : ''
      }.`
    );

    this.upsertPacket(snapshot, {
      sourceStageKey: 'admin_review',
      destStageKey: 'publishing_agent',
      dataType: 'Approval Signal',
      recordCount: totalEligibleApproved,
      status: 'delivered',
      summary: `${batchId} approved by ${adminUser} — releasing ${totalEligibleApproved} verified MCQs to Publishing Agent`,
    });

    snapshot.status = 'publishing';
    snapshot.currentStageKey = 'publishing_agent';
    snapshot.approvalSummary = this.deriveApprovalSummary(
      snapshot.workflowId,
      snapshot.status,
      snapshot.config,
      snapshot.stages,
      snapshot.stagedQuestionIds,
      snapshot.publishedQuestionIds,
      snapshot.startedAt
    );
    await this.persistAndEmit(snapshot, 'agent.completed', 'admin_review', {
      batchId,
      approvedBy: adminUser,
      approvedCount: totalEligibleApproved,
      publishingStatus: 'APPROVED',
    });

    if (options?.autoPublish === false) {
      return snapshot;
    }

    // Execute Stage 13: Publishing Agent (Transaction-safe & idempotent bulk publish)
    const pubStage = this.getStage(snapshot, 'publishing_agent');
    const pubStartMs = Date.now();
    pubStage.status = 'RUNNING';
    pubStage.progress = 20;
    pubStage.inputCount = totalEligibleApproved;
    pubStage.errorMessage = null;
    pubStage.startedAt = new Date(pubStartMs).toISOString();
    pubStage.currentOperation = `Publishing ${eligibleToPublishIds.length} approved MCQ(s) from ${batchId} (${alreadyPublishedIds.length} already published)`;
    pubStage.inputSummary = { batchId, questionIds: eligibleToPublishIds, alreadyPublishedIds };
    pubStage.outputSummary = {
      ...(pubStage.outputSummary || {}),
      batchId,
      publishingStatus: 'PUBLISHING' as PublishingExecutionStatus,
      approvedCount: totalEligibleApproved,
    };
    this.pushStageLog(
      pubStage,
      'info',
      `Stage 13 Publishing Agent started for ${batchId}: publishing ${eligibleToPublishIds.length} newly approved MCQ(s) (${alreadyPublishedIds.length} already published).`
    );
    await this.persistAndEmit(snapshot, 'agent.started', 'publishing_agent', {
      batchId,
      operation: pubStage.currentOperation,
      publishingStatus: 'PUBLISHING',
    });

    let newlyPublishedIds: number[] = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (options?.simulatePublishFailure) {
        throw new Error('Simulated Stage 13 database publishing failure (preserves prior published rows).');
      }
      if (eligibleToPublishIds.length > 0) {
        const updateRes = await client.query(
          `UPDATE questions
           SET status = 'published', updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($1::int[]) AND status IN ('staging', 'approved')
           RETURNING id`,
          [eligibleToPublishIds]
        );
        newlyPublishedIds = updateRes.rows.map((r: any) => Number(r.id));
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const safeErr = this.sanitizeErrorMessage(err);
      const preservedPublished = Array.from(new Set([...(snapshot.publishedQuestionIds || []), ...alreadyPublishedIds]));
      const failedIds = eligibleToPublishIds.filter((id) => !preservedPublished.includes(id));

      snapshot.publishedQuestionIds = preservedPublished;
      pubStage.status = 'FAILED';
      pubStage.errorMessage = safeErr;
      pubStage.completedAt = new Date().toISOString();
      pubStage.durationMs = Math.max(1, Date.now() - pubStartMs);
      pubStage.outputCount = preservedPublished.length;
      pubStage.outputSummary = {
        batchId,
        publishingStatus: 'PUBLISH_FAILED' as PublishingExecutionStatus,
        publishedCount: preservedPublished.length,
        publishedQuestionIds: preservedPublished,
        failedPublishing: failedIds.length,
        failedQuestionIds: failedIds,
      };
      this.pushStageLog(
        pubStage,
        'error',
        `Publishing failed for ${batchId}: ${safeErr}. Preserved ${preservedPublished.length} published MCQ(s); ${failedIds.length} remaining can be safely retried without duplicates.`
      );
      snapshot.status = 'failed';
      snapshot.approvalSummary = this.deriveApprovalSummary(
        snapshot.workflowId,
        snapshot.status,
        snapshot.config,
        snapshot.stages,
        snapshot.stagedQuestionIds,
        snapshot.publishedQuestionIds,
        snapshot.startedAt
      );
      await this.persistAndEmit(snapshot, 'agent.failed', 'publishing_agent', {
        batchId,
        error: safeErr,
        publishingStatus: 'PUBLISH_FAILED',
        failedQuestionIds: failedIds,
      });
      throw err;
    } finally {
      client.release();
    }

    const allPublishedIds = Array.from(
      new Set([...(snapshot.publishedQuestionIds || []), ...alreadyPublishedIds, ...newlyPublishedIds])
    );

    // Immediately invalidate all student-facing & admin question caches so published MCQs appear live
    invalidateCachePrefix('metrics:questions:');
    cacheService.invalidatePrefix('mcq:');
    cacheService.invalidatePrefix('metrics:questions:');

    snapshot.publishedQuestionIds = allPublishedIds;
    pubStage.status = 'COMPLETED';
    pubStage.progress = 100;
    pubStage.outputCount = allPublishedIds.length;
    pubStage.completedAt = new Date().toISOString();
    pubStage.durationMs = Math.max(1, Date.now() - pubStartMs);
    pubStage.lastTask = `Published ${allPublishedIds.length} approved MCQ(s) from ${batchId} to live student catalog`;
    pubStage.currentOperation = pubStage.lastTask;
    pubStage.outputSummary = {
      batchId,
      publishingStatus: 'PUBLISHED' as PublishingExecutionStatus,
      publishedCount: allPublishedIds.length,
      newlyPublishedCount: newlyPublishedIds.length,
      publishedQuestionIds: allPublishedIds,
      failedPublishing: ineligibleIds.length,
      failedQuestionIds: ineligibleIds,
    };
    this.pushStageLog(pubStage, 'success', pubStage.lastTask);

    this.upsertPacket(snapshot, {
      sourceStageKey: 'publishing_agent',
      destStageKey: 'live_website',
      dataType: 'Published MCQs',
      recordCount: allPublishedIds.length,
      status: 'delivered',
      summary: `${allPublishedIds.length} MCQs (${batchId}) live on TNPSC Student Dashboard`,
    });

    await this.persistAndEmit(snapshot, 'agent.completed', 'publishing_agent', {
      batchId,
      publishingStatus: 'PUBLISHED',
      publishedCount: allPublishedIds.length,
      publishedQuestionIds: allPublishedIds,
    });

    // Execute Stage 14: Live Website verification
    const liveStage = this.getStage(snapshot, 'live_website');
    const liveStartMs = Date.now();
    snapshot.currentStageKey = 'live_website';
    liveStage.status = 'RUNNING';
    liveStage.progress = 50;
    liveStage.inputCount = allPublishedIds.length;
    liveStage.startedAt = new Date(liveStartMs).toISOString();
    liveStage.currentOperation = 'Confirming live published visibility in Student Dashboard';
    await this.persistAndEmit(snapshot, 'agent.started', 'live_website', {
      batchId,
      operation: liveStage.currentOperation,
    });

    const liveCheck = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'published'`,
      [allPublishedIds]
    );
    const liveCount = Number(liveCheck.rows[0]?.cnt || 0);

    liveStage.status = 'COMPLETED';
    liveStage.progress = 100;
    liveStage.outputCount = liveCount;
    liveStage.completedAt = new Date().toISOString();
    liveStage.durationMs = Math.max(1, Date.now() - liveStartMs);
    liveStage.lastTask = `${liveCount} MCQ(s) (${batchId}) live on TNPSC Student Portal`;
    liveStage.currentOperation = liveStage.lastTask;
    liveStage.outputSummary = {
      batchId,
      livePublishedCount: liveCount,
      publishedQuestionIds: allPublishedIds,
    };
    this.pushStageLog(liveStage, 'success', liveStage.lastTask);

    snapshot.status = 'completed';
    snapshot.completedAt = new Date().toISOString();
    snapshot.approvalSummary = this.deriveApprovalSummary(
      snapshot.workflowId,
      snapshot.status,
      snapshot.config,
      snapshot.stages,
      snapshot.stagedQuestionIds,
      snapshot.publishedQuestionIds,
      snapshot.startedAt
    );
    await this.persistAndEmit(snapshot, 'publishing.completed', 'live_website', {
      batchId,
      publishingStatus: 'PUBLISHED',
      publishedCount: liveCount,
      publishedQuestionIds: allPublishedIds,
      approvedBy: adminUser,
      approvalSummary: snapshot.approvalSummary,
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

  private ensureGenerationStats(ctx: WorkflowRuntimeContext, requestedCount: number) {
    if (!ctx.generationStats) {
      ctx.generationStats = {
        requestedCount,
        generatedCount: 0,
        validCount: 0,
        duplicateRejectedCount: 0,
        invalidRejectedCount: 0,
        additionalGeneratedCount: 0,
        finalUniqueCount: 0,
        stagedCount: 0,
        regenerationRounds: 0,
      };
    } else {
      ctx.generationStats.requestedCount = requestedCount;
    }
    return ctx.generationStats;
  }

  private async loadExistingDbQuestionsForDedup(
    cfg: WorkflowStartConfig,
    ctx: WorkflowRuntimeContext
  ): Promise<ExistingDbQuestionRecord[]> {
    const existingRes = await pool.query(
      `SELECT question_text, options, correct_answer, option_a, option_b, option_c, option_d
       FROM questions
       WHERE status IN ('staging', 'published')
         AND (
           LOWER(TRIM(lesson_title)) = LOWER(TRIM($1))
           OR (LOWER(TRIM(category)) = LOWER(TRIM($2)) AND LOWER(TRIM(subject)) = LOWER(TRIM($3)) AND unit_id = $4)
           OR (LOWER(TRIM(subject)) = LOWER(TRIM($3)) AND unit_id = $4)
           OR ($5::int IS NOT NULL AND textbook_id = $5)
           OR ($6::text IS NOT NULL AND LOWER(TRIM(topic)) = LOWER(TRIM($6)))
         )
       ORDER BY id DESC
       LIMIT 2000`,
      [
        cfg.lessonTitle,
        cfg.category,
        cfg.subject,
        cfg.unitId,
        ctx.textbookId ?? null,
        cfg.topic ? String(cfg.topic).trim() : null,
      ]
    );

    return existingRes.rows.map((r: any) => {
      let opts: string[] = [];
      if (Array.isArray(r.options)) {
        opts = r.options.map((o: unknown) => String(o || ''));
      } else if (typeof r.options === 'string') {
        try {
          const parsed = JSON.parse(r.options);
          if (Array.isArray(parsed)) opts = parsed.map((o: unknown) => String(o || ''));
        } catch {
          opts = [];
        }
      }
      if (opts.length < 4) {
        opts = [r.option_a, r.option_b, r.option_c, r.option_d].map((o) => String(o || ''));
      }
      const ansIdx = Number(r.correct_answer);
      return {
        question: String(r.question_text || ''),
        correctAnswerText: Number.isInteger(ansIdx) && opts[ansIdx] ? String(opts[ansIdx]) : undefined,
      };
    });
  }

  private validateSingleMcqForStage(
    item: GeneratedMcqItem,
    cfg: WorkflowStartConfig,
    ctx: WorkflowRuntimeContext,
    verifiedBatch: GeneratedMcqItem[]
  ): { valid: boolean; normalized?: GeneratedMcqItem; reasons: string[] } {
    const options = Array.isArray(item.options) ? item.options.map((o) => String(o || '').trim()) : [];
    const resolvedAns = resolveCorrectAnswerIndex(item.correctAnswer, options);
    const strictCheck = validateMcqCompletenessAndConsistency({
      question: item.question,
      options,
      correctAnswer: resolvedAns,
      explanation: item.explanation,
      language: cfg.language,
    });
    if (!strictCheck.valid) {
      return { valid: false, reasons: strictCheck.reasons };
    }

    const validStem = isValidQuestionText(item.question || '');
    if (!validStem.valid) {
      return { valid: false, reasons: [validStem.reason || 'Invalid question stem.'] };
    }

    const audit = auditMcqQuality({
      question: validStem.normalizedQuestion,
      options,
      correctAnswer: resolvedAns,
      explanation: String(item.explanation || '').trim(),
      difficulty: item.difficulty || 'Medium',
      category: cfg.category,
      subject: cfg.subject,
      lessonTitle: cfg.lessonTitle,
      passages: [{ pageNumber: ctx.textbookPages[0] || 1, content: ctx.textbookContent }],
      existingBatch: verifiedBatch.map((q) => ({
        question: q.question,
        options: q.options,
        correctAnswer: q.correctAnswer,
        correctAnswerText: q.correctAnswerText,
      })),
      existingDbQuestions: [],
      minAcceptanceScore: 55,
      language: cfg.language,
    });

    if (audit.totalScore < 50) {
      return {
        valid: false,
        reasons: audit.rejectionReasons.length > 0 ? audit.rejectionReasons : [`Quality score too low (${audit.totalScore}/100).`],
      };
    }

    return {
      valid: true,
      reasons: [],
      normalized: {
        ...item,
        question: validStem.normalizedQuestion,
        options,
        optionA: options[0],
        optionB: options[1],
        optionC: options[2],
        optionD: options[3],
        correctAnswer: resolvedAns,
        correctAnswerText: options[resolvedAns],
        explanation: String(item.explanation || '').trim(),
        qualityScore: audit.totalScore,
        qualityBreakdown: audit.breakdown,
        validationStatus: 'verified',
      },
    };
  }

  private async generateShortfallMcqs(
    snapshot: WorkflowRunSnapshot,
    ctx: WorkflowRuntimeContext,
    missingCount: number,
    roundNumber: number,
    existingForDedup: ExistingDbQuestionRecord[]
  ): Promise<GeneratedMcqItem[]> {
    const cfg = snapshot.config;
    const countToRequest = Math.max(1, missingCount);

    if (ctx.hooks?.mcqGenerator) {
      return await ctx.hooks.mcqGenerator({
        config: { ...cfg, questionCount: countToRequest },
        textbookContent: ctx.textbookContent,
        topics: ctx.parsedTopics,
        requestedCount: countToRequest,
        attempt: roundNumber,
        existingQuestions: existingForDedup,
      });
    }

    const providerName: AIProviderName = cfg.provider || 'gemini';
    const regenResult = await generateMcqs(
      {
        category: cfg.category,
        standard: cfg.standard,
        subject: cfg.subject,
        unitId: cfg.unitId,
        lessonTitle: cfg.lessonTitle,
        lessonId: cfg.lessonId,
        topic: cfg.topic || cfg.lessonTitle,
        language: cfg.language,
        difficulty: cfg.difficulty,
        count: countToRequest,
        textbookContent: ctx.textbookContent,
        textbookId: ctx.textbookId ?? undefined,
        textbookName: ctx.textbookName ?? undefined,
        sourcePages: ctx.textbookPages,
        selectedTopics: ctx.parsedTopics,
        provider: providerName,
        term: ctx.resolvedTextbook?.term ?? undefined,
        volume: ctx.resolvedTextbook?.volume ?? undefined,
        sourcePdf: ctx.textbookName ?? undefined,
      },
      undefined,
      {
        strictExactCount: false,
        extraExistingQuestions: existingForDedup,
        shouldCancel: () => ctx.stopped,
        signal: ctx.abortController.signal,
        maxTotalDurationMs: Math.min(240_000, Math.max(75_000, countToRequest * 12_000)),
      }
    );

    return regenResult.questions || [];
  }
}

export const aiWorkflowOrchestratorService = new AiWorkflowOrchestratorService();
