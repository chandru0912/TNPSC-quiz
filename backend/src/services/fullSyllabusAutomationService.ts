/**
 * Sequential Full Syllabus Automation Orchestrator Service
 *
 * Processes an entire TNPSC Examination Group + Subject syllabus from 6th to 12th Standard,
 * strictly ONE lesson at a time (6th Std Unit 1 Lesson 1..N -> Unit 2 -> ... -> 12th Std),
 * reusing the existing 14-stage `aiWorkflowOrchestratorService` for every lesson.
 *
 * Guarantees:
 * - Reads ONLY real mapped units, lessons, and topics from PostgreSQL syllabus tables (no invented entries).
 * - Never auto-publishes; every generated MCQ enters PostgreSQL with status = 'staging' for Admin Review.
 * - Persistent PostgreSQL state (`automation_jobs`, `automation_job_progress`, `automation_lesson_tasks`, `automation_execution_logs`).
 * - Idempotent pause/resume/stop/retry and server-restart recovery.
 * - Prevents duplicate concurrent jobs for the same (tnpsc_group, subject_slug).
 * - Supports subject-by-subject independent jobs.
 */

import { EventEmitter } from 'events';
import crypto from 'crypto';
import os from 'os';
import pool from '../db';
import {
  aiWorkflowOrchestratorService,
  WorkflowExecutionHooks,
  WorkflowRunSnapshot,
  WorkflowStartConfig,
} from './aiWorkflowOrchestratorService';
import { AIProviderConfigService } from './ai/ai-provider-config.service';
import { AIProviderName } from './ai/ai-provider.interface';
import { getOllamaModel, isLocalOllamaEnvironmentAllowed } from './ai/providers/ollama/ollama.config';
import { getNvidiaModel } from './ai/providers/nemotron/nemotron.config';
import { normalizeExamId, getExamFamilyIds } from './studyManagementService';

export type AutomationJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'completed_with_errors'
  | 'stopped'
  | 'failed';

export type AutomationTaskStatus =
  | 'pending'
  | 'recovering'
  | 'resuming'
  | 'processing'
  | 'verifying'
  | 'retrying'
  | 'waiting'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'source_content_missing'
  | 'skipped';

import {
  AutomationErrorType,
  classifyAutomationError,
  classifyFailureCategory,
  ensureQuestionIntegritySchema,
  FailureCategory,
} from './conceptCoverageAndFingerprintService';
import { GeminiRetryService } from './ai/providers/gemini/geminiRetryService';

export const AUTOMATION_BATCH_SIZE = 25;
export const ALLOWED_QUESTIONS_PER_LESSON = [20, 30, 50, 80, 100] as const;
export type AllowedQuestionsPerLesson = (typeof ALLOWED_QUESTIONS_PER_LESSON)[number];

export const ALLOWED_GROUP_SUBJECTS: Record<string, readonly string[]> = {
  group1: ['general-studies', 'aptitude'],
  group2: ['general-studies', 'aptitude', 'general-english', 'general-tamil'],
  group2a: ['general-studies', 'aptitude', 'general-english', 'general-tamil'],
  group4: ['general-studies', 'aptitude', 'general-tamil', 'general-english'],
};

export type BatchCheckpointState =
  | 'BATCH_CREATED'
  | 'GENERATION_STARTED'
  | 'GEMINI_REQUEST_SENT'
  | 'RESPONSE_RECEIVED'
  | 'QUESTIONS_PARSED'
  | 'QUESTIONS_VALIDATED'
  | 'QUESTIONS_SAVED'
  | 'BATCH_COMPLETED';

export interface AutomationBatchCheckpoint {
  batchNumber: number;
  targetCount: number;
  generatedCount: number;
  verifiedCount: number;
  stagedCount: number;
  rejectedCount?: number;
  exactDuplicatesRejected?: number;
  semanticDuplicatesRejected?: number;
  replacementCount?: number;
  topUpRounds?: number;
  pendingCount?: number;
  phaseStatus?: string | null;
  checkpointState?: BatchCheckpointState | null;
  workerId?: string | null;
  leaseExpiresAt?: string | null;
  failureCategory?: FailureCategory | null;
  errorType?: AutomationErrorType | null;
  errorSummary?: string | null;
  recoveryAvailable?: boolean;
  stagedQuestionIds: number[];
  workflowId: string | null;
  batchExecutionId?: string | null;
  idempotencyKey?: string | null;
  status: 'pending' | 'running' | 'validating' | 'top_up_required' | 'retrying' | 'partial' | 'completed' | 'failed';
  retryCount: number;
  retryAttempt?: number;
  maxRetryAttempts?: number;
  lastHttpStatus?: number | null;
  retryDelayMs?: number | null;
  apiResponseStatus?: string | null;
  finishReason?: string | null;
  activeModel?: string | null;
  provider?: AIProviderName | string | null;
  executionStageKey?: string | null;
  endpoint?: string | null;
  requestId?: string | null;
  fallbackProvider?: string | null;
  durationMs?: number | null;
  nextRetryStatus?: string | null;
  nextRetryAt?: string | null;
  lastCheckpointAt?: string | null;
  lastHeartbeatAt?: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

export function buildBatchCheckpoints(
  targetQuestionCount: number,
  batchSize = AUTOMATION_BATCH_SIZE
): AutomationBatchCheckpoint[] {
  const safeTarget = Math.max(1, Math.min(100, Math.floor(targetQuestionCount)));
  const safeBatchSize = Math.max(1, Math.min(25, Math.floor(batchSize)));
  const now = new Date().toISOString();
  const batches: AutomationBatchCheckpoint[] = [];
  let remaining = safeTarget;
  let batchNumber = 1;
  while (remaining > 0) {
    const count = Math.min(safeBatchSize, remaining);
    batches.push({
      batchNumber,
      targetCount: count,
      generatedCount: 0,
      verifiedCount: 0,
      stagedCount: 0,
      rejectedCount: 0,
      pendingCount: count,
      stagedQuestionIds: [],
      workflowId: null,
      status: 'pending',
      retryCount: 0,
      retryAttempt: 0,
      apiResponseStatus: null,
      finishReason: null,
      lastCheckpointAt: null,
      errorMessage: null,
      updatedAt: now,
    });
    remaining -= count;
    batchNumber += 1;
  }
  return batches;
}

export interface AutomationLessonTaskRecord {
  taskId: string;
  jobId: string;
  sequenceOrder: number;
  tnpscGroup: string;
  subjectSlug: string;
  subjectName: string;
  standardNumber: number;
  unitNumber: number;
  unitTitle: string;
  lessonId: string | null;
  lessonNumber: string;
  lessonTitle: string;
  topics: string[];
  workflowId: string | null;
  currentAgent: string | null;
  currentStage: string | null;
  status: AutomationTaskStatus;
  generationStatus: string;
  verificationStatus: string;
  stagingStatus: string;
  targetQuestionCount: number;
  totalBatches: number;
  completedBatches: number;
  currentBatch: number;
  batchCheckpoints: AutomationBatchCheckpoint[];
  shortfallCount: number;
  shortfallReason: string | null;
  mcqsGenerated: number;
  mcqsVerified: number;
  mcqsStaged: number;
  stagedQuestionIds: number[];
  retryCount: number;
  workerId?: string | null;
  leaseExpiresAt?: string | null;
  lastHeartbeatAt?: string | null;
  lastCheckpointState?: BatchCheckpointState | null;
  startedAt: string | null;
  completedAt: string | null;
  errorDetails: string | null;
  updatedAt: string;
}

export interface AutomationStandardProgressRecord {
  standardNumber: number;
  status: AutomationTaskStatus;
  totalUnits: number;
  completedUnits: number;
  totalLessons: number;
  completedLessons: number;
  failedLessons: number;
  pendingLessons: number;
  processingLessons: number;
  mcqsGenerated: number;
  mcqsVerified: number;
  mcqsStaged: number;
  completionPercent: number;
}

export interface AutomationExecutionLogRecord {
  id: number;
  jobId: string;
  taskId: string | null;
  level: 'info' | 'success' | 'warn' | 'error';
  standardNumber: number | null;
  unitNumber: number | null;
  lessonTitle: string | null;
  agentName: string | null;
  stageKey: string | null;
  message: string;
  createdAt: string;
}

export interface AutomationJobSnapshot {
  jobId: string;
  tnpscGroup: string;
  tnpscGroupLabel: string;
  subjectSlug: string;
  subjectName: string;
  selectedStandard: number | null;
  questionsPerLesson: number;
  totalQuestionsTargeted: number;
  currentBatch: number;
  totalBatchesInLesson: number;
  status: AutomationJobStatus;
  currentStandard: number | null;
  currentUnit: number | null;
  currentUnitTitle: string | null;
  currentLesson: string | null;
  currentTaskId: string | null;
  currentWorkflowId: string | null;
  currentAgent: string | null;
  currentStage: string | null;
  totalStandards: number;
  totalUnits: number;
  totalLessons: number;
  completedLessons: number;
  pendingLessons: number;
  failedLessons: number;
  totalMcqsGenerated: number;
  totalMcqsVerified: number;
  totalMcqsStaged: number;
  progress: {
    overallPercent: number;
    standardPercent: number;
    unitPercent: number;
    lessonPercent: number;
    generationPercent: number;
    verificationPercent: number;
    stagingPercent: number;
  };
  defaults: {
    questionCount: number;
    language: 'tamil' | 'english';
    difficulty: WorkflowStartConfig['difficulty'];
    provider: AIProviderName;
    model?: string;
  };
  standards: AutomationStandardProgressRecord[];
  tasks: AutomationLessonTaskRecord[];
  logs: AutomationExecutionLogRecord[];
  createdBy: string;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
  errorDetails: string | null;
}

export interface AutomationJobSummary {
  jobId: string;
  tnpscGroup: string;
  tnpscGroupLabel: string;
  subjectSlug: string;
  subjectName: string;
  selectedStandard: number | null;
  questionsPerLesson: number;
  totalQuestionsTargeted: number;
  status: AutomationJobStatus;
  totalStandards: number;
  totalUnits: number;
  totalLessons: number;
  completedLessons: number;
  failedLessons: number;
  totalMcqsStaged: number;
  overallPercent: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ResolvedSyllabusLessonItem {
  standardNumber: number;
  unitNumber: number;
  unitTitle: string;
  lessonId: string | null;
  lessonNumber: string;
  lessonTitle: string;
  topics: string[];
  textbookId: number | null;
}

export interface FullSyllabusExecutionHooks {
  workflowHooks?: WorkflowExecutionHooks;
  /** Optional custom lesson resolver for deterministic automated testing */
  syllabusResolver?: (
    tnpscGroup: string,
    subjectSlug: string,
    standardNumber?: number
  ) => Promise<ResolvedSyllabusLessonItem[]>;
  /** Optional per-lesson delay override in ms (defaults to 400ms pacing between lessons) */
  interLessonDelayMs?: number;
  /** Optional per-batch delay override in ms (defaults to 250ms pacing between batches) */
  interBatchDelayMs?: number;
  /** Optional batch size override (defaults to 25) */
  batchSize?: number;
}

const GROUP_LABELS: Record<string, string> = {
  group1: 'TNPSC Group 1',
  group2: 'TNPSC Group 2A',
  group2a: 'TNPSC Group 2A',
  group4: 'TNPSC Group 4',
};

const SUBJECT_LABELS: Record<string, string> = {
  'general-studies': 'General Studies',
  'general-tamil': 'General Tamil',
  'general-english': 'General English',
  aptitude: 'Aptitude & Mental Ability',
};

const STAGE_TO_AGENT_LABEL: Record<string, string> = {
  admin_input: 'Admin Input',
  syllabus_parser: 'Syllabus Parser Agent',
  textbook_lookup: 'Textbook Management Lookup Agent',
  ai_syllabus_mapping: 'AI Syllabus Mapping Agent',
  lesson_mapping: 'Lesson Mapping Agent',
  textbook_reader: 'Textbook Reading & PDF Extraction Agent',
  gemini_mcq_generator: 'MCQ Generation Agent',
  nvidia_nemotron_mcq_generator: 'NVIDIA Nemotron 3 Ultra MCQ Generation Agent',
  ollama_mcq_generator: 'Ollama MCQ Generation Agent',
  claude_mcq_generator: 'Claude MCQ Generation Agent',
  openai_mcq_generator: 'OpenAI MCQ Generation Agent',
  quality_verifier: 'Answer Verification Agent',
  duplicate_detector: 'Duplicate Detection Agent',
  database_uploader: 'Database Upload Agent',
  postgresql_staging: 'PostgreSQL Staging Review',
  admin_review: 'Admin Review & Approval',
  publishing_agent: 'Publishing Agent',
  live_website: 'Live Website',
};

function getAutomationProviderMeta(provider?: AIProviderName | string | null): {
  provider: AIProviderName;
  stageKey: string;
  agentName: string;
  model: string;
  endpoint?: string;
} {
  const clean = String(provider || 'gemini').trim().toLowerCase();
  if (clean === 'nemotron' || clean === 'nvidia') {
    return {
      provider: 'nemotron',
      stageKey: 'nvidia_nemotron_mcq_generator',
      agentName: 'NVIDIA Nemotron 3 Ultra MCQ Generation Agent',
      model: getNvidiaModel(),
      endpoint: `${String(process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, '')}/chat/completions`,
    };
  }
  if (clean === 'ollama') {
    return {
      provider: 'ollama',
      stageKey: 'ollama_mcq_generator',
      agentName: 'Ollama MCQ Generation Agent',
      model: getOllamaModel(),
      endpoint: `${String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '')}/api/chat`,
    };
  }
  if (clean === 'claude') {
    return {
      provider: 'claude',
      stageKey: 'claude_mcq_generator',
      agentName: 'Claude MCQ Generation Agent',
      model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-20241022',
    };
  }
  if (clean === 'openai') {
    return {
      provider: 'openai',
      stageKey: 'openai_mcq_generator',
      agentName: 'OpenAI MCQ Generation Agent',
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    };
  }
  return {
    provider: 'gemini',
    stageKey: 'gemini_mcq_generator',
    agentName: 'Gemini MCQ Generation Agent',
    model: 'gemini-3.5-flash',
    endpoint: 'https://generativelanguage.googleapis.com',
  };
}

interface ActiveJobController {
  jobId: string;
  pauseRequested: boolean;
  stopRequested: boolean;
  activeWorkflowId: string | null;
  hooks?: FullSyllabusExecutionHooks;
  runningPromise?: Promise<void>;
}

class FullSyllabusAutomationService {
  readonly workerId: string = `worker_${os.hostname().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 14) || 'node'}_${process.pid}_${Math.random().toString(36).slice(2, 6)}`;
  private readonly bus = new EventEmitter();
  private readonly activeControllers = new Map<string, ActiveJobController>();
  private readonly activeLessonLocks = new Set<string>();
  private readonly activeBatchLocks = new Set<string>();
  private readonly leasedTaskIds = new Set<string>();
  private readonly deletedJobIds = new Set<string>();
  private schemaEnsured = false;
  private shutdownHookRegistered = false;

  /**
   * Atomically acquires a PostgreSQL execution lease for a lesson task.
   * Succeeds ONLY if no active unexpired lease is held by another worker.
   */
  async acquireTaskLease(
    taskId: string,
    workerId = this.workerId,
    leaseDurationMs = 90_000
  ): Promise<boolean> {
    await this.ensureSchema();
    const safeMs = Math.max(5_000, Math.min(300_000, Math.round(leaseDurationMs)));
    const res = await pool.query(
      `UPDATE automation_lesson_tasks
       SET worker_id = $2,
           lease_expires_at = CURRENT_TIMESTAMP + ($3 || ' milliseconds')::interval,
           last_heartbeat_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE task_id = $1
         AND (
           worker_id IS NULL
           OR worker_id = $2
           OR lease_expires_at IS NULL
           OR lease_expires_at < CURRENT_TIMESTAMP
         )
       RETURNING task_id`,
      [taskId, workerId, String(safeMs)]
    );
    const acquired = res.rows.length > 0;
    if (acquired && workerId === this.workerId) {
      this.leasedTaskIds.add(taskId);
      this.registerGracefulShutdownOnce();
    }
    return acquired;
  }

  /**
   * Renews an active worker lease & heartbeat in PostgreSQL.
   */
  async renewTaskLease(
    taskId: string,
    workerId = this.workerId,
    leaseDurationMs = 90_000
  ): Promise<boolean> {
    const safeMs = Math.max(5_000, Math.min(300_000, Math.round(leaseDurationMs)));
    const res = await pool.query(
      `UPDATE automation_lesson_tasks
       SET lease_expires_at = CURRENT_TIMESTAMP + ($3 || ' milliseconds')::interval,
           last_heartbeat_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE task_id = $1 AND (worker_id = $2 OR worker_id IS NULL)
       RETURNING task_id`,
      [taskId, workerId, String(safeMs)]
    );
    return res.rows.length > 0;
  }

  /**
   * Releases a worker lease cleanly when a batch finishes or shuts down.
   */
  async releaseTaskLease(taskId: string, workerId = this.workerId): Promise<void> {
    if (workerId === this.workerId) {
      this.leasedTaskIds.delete(taskId);
    }
    await pool
      .query(
        `UPDATE automation_lesson_tasks
         SET worker_id = NULL,
             lease_expires_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE task_id = $1 AND worker_id = $2`,
        [taskId, workerId]
      )
      .catch(() => {});
  }

  /**
   * Detects tasks whose worker lease has genuinely expired (verified crash/termination signal).
   */
  async detectExpiredLeases(jobId?: string): Promise<string[]> {
    await this.ensureSchema();
    const res = jobId
      ? await pool.query(
          `SELECT task_id FROM automation_lesson_tasks
           WHERE job_id = $1
             AND status IN ('processing', 'recovering', 'resuming', 'retrying')
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at < CURRENT_TIMESTAMP`,
          [jobId]
        )
      : await pool.query(
          `SELECT task_id FROM automation_lesson_tasks
           WHERE status IN ('processing', 'recovering', 'resuming', 'retrying')
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at < CURRENT_TIMESTAMP`
        );
    return res.rows.map((r: any) => String(r.task_id));
  }

  /**
   * Graceful shutdown: releases active worker leases while preserving all checkpoints.
   */
  async shutdownGracefully(reason = 'Backend graceful shutdown'): Promise<void> {
    const taskIds = Array.from(this.leasedTaskIds);
    for (const taskId of taskIds) {
      await this.releaseTaskLease(taskId, this.workerId);
    }
    if (taskIds.length > 0) {
      console.info(`[FullSyllabusAutomation] [${this.workerId}] ${reason}: released ${taskIds.length} active lease(s) cleanly.`);
    }
  }

  private registerGracefulShutdownOnce(): void {
    if (this.shutdownHookRegistered) return;
    this.shutdownHookRegistered = true;
    const onSignal = (sig: string) => {
      void this.shutdownGracefully(`Received ${sig}`);
    };
    process.once('SIGTERM', () => onSignal('SIGTERM'));
    process.once('SIGINT', () => onSignal('SIGINT'));
  }

  /**
   * Marks a Full Syllabus Automation job as deleted so no background loop can recreate it.
   */
  markJobDeleted(jobId: string): void {
    this.deletedJobIds.add(jobId);
    const ctrl = this.activeControllers.get(jobId);
    if (ctrl) {
      ctrl.stopRequested = true;
      if (ctrl.activeWorkflowId) {
        aiWorkflowOrchestratorService.markWorkflowDeleted(ctrl.activeWorkflowId);
      }
      this.activeControllers.delete(jobId);
    }
  }

  /**
   * Checks whether a job is currently executing in memory.
   */
  isJobActive(jobId: string): boolean {
    return this.activeControllers.has(jobId);
  }

  /**
   * Stops all currently running Full Syllabus Automation jobs safely and waits for cancellation.
   */
  async stopAllActiveJobs(): Promise<string[]> {
    const activeIds = Array.from(this.activeControllers.keys());
    const stopped: string[] = [];
    for (const jid of activeIds) {
      const ctrl = this.activeControllers.get(jid);
      try {
        await this.stopJob(jid);
        if (ctrl?.runningPromise) {
          await Promise.race([
            ctrl.runningPromise.catch(() => {}),
            new Promise((r) => setTimeout(r, 4000)),
          ]);
        }
        stopped.push(jid);
      } catch {
        // ignore already stopped
      }
    }
    return stopped;
  }

  constructor() {
    this.bus.setMaxListeners(200);
  }

  /**
   * Additive PostgreSQL schema initialization for Sequential Full Syllabus Automation.
   * Never drops or alters existing production tables.
   */
  async ensureSchema(): Promise<void> {
    if (this.schemaEnsured) return;
    await ensureQuestionIntegritySchema();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_jobs (
        job_id VARCHAR(80) PRIMARY KEY,
        tnpsc_group VARCHAR(40) NOT NULL,
        tnpsc_group_label VARCHAR(80) NOT NULL,
        subject_slug VARCHAR(80) NOT NULL,
        subject_name VARCHAR(120) NOT NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'queued',
        current_standard INT,
        current_unit INT,
        current_unit_title TEXT,
        current_lesson TEXT,
        current_task_id VARCHAR(100),
        current_workflow_id VARCHAR(80),
        current_agent VARCHAR(120),
        current_stage VARCHAR(80),
        total_standards INT NOT NULL DEFAULT 0,
        total_units INT NOT NULL DEFAULT 0,
        total_lessons INT NOT NULL DEFAULT 0,
        completed_lessons INT NOT NULL DEFAULT 0,
        pending_lessons INT NOT NULL DEFAULT 0,
        failed_lessons INT NOT NULL DEFAULT 0,
        total_mcqs_generated INT NOT NULL DEFAULT 0,
        total_mcqs_verified INT NOT NULL DEFAULT 0,
        total_mcqs_staged INT NOT NULL DEFAULT 0,
        defaults_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by VARCHAR(120) NOT NULL DEFAULT 'admin',
        error_details TEXT,
        started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_automation_jobs_group_subject_status
        ON automation_jobs (tnpsc_group, subject_slug, status);
      CREATE INDEX IF NOT EXISTS idx_automation_jobs_updated
        ON automation_jobs (updated_at DESC);

      CREATE TABLE IF NOT EXISTS automation_job_progress (
        id SERIAL PRIMARY KEY,
        job_id VARCHAR(80) NOT NULL REFERENCES automation_jobs(job_id) ON DELETE CASCADE,
        standard_number INT NOT NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'pending',
        total_units INT NOT NULL DEFAULT 0,
        completed_units INT NOT NULL DEFAULT 0,
        total_lessons INT NOT NULL DEFAULT 0,
        completed_lessons INT NOT NULL DEFAULT 0,
        failed_lessons INT NOT NULL DEFAULT 0,
        mcqs_generated INT NOT NULL DEFAULT 0,
        mcqs_verified INT NOT NULL DEFAULT 0,
        mcqs_staged INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (job_id, standard_number)
      );
      CREATE INDEX IF NOT EXISTS idx_automation_job_progress_job
        ON automation_job_progress (job_id, standard_number);

      CREATE TABLE IF NOT EXISTS automation_lesson_tasks (
        task_id VARCHAR(100) PRIMARY KEY,
        job_id VARCHAR(80) NOT NULL REFERENCES automation_jobs(job_id) ON DELETE CASCADE,
        sequence_order INT NOT NULL,
        tnpsc_group VARCHAR(40) NOT NULL,
        subject_slug VARCHAR(80) NOT NULL,
        subject_name VARCHAR(120) NOT NULL,
        standard_number INT NOT NULL,
        unit_number INT NOT NULL,
        unit_title TEXT NOT NULL,
        lesson_id VARCHAR(120),
        lesson_number VARCHAR(50) NOT NULL DEFAULT '',
        lesson_title TEXT NOT NULL,
        topics_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        textbook_id INT,
        workflow_id VARCHAR(80),
        current_agent VARCHAR(120),
        current_stage VARCHAR(80),
        status VARCHAR(30) NOT NULL DEFAULT 'pending',
        generation_status VARCHAR(30) NOT NULL DEFAULT 'pending',
        verification_status VARCHAR(30) NOT NULL DEFAULT 'pending',
        staging_status VARCHAR(30) NOT NULL DEFAULT 'pending',
        mcqs_generated INT NOT NULL DEFAULT 0,
        mcqs_verified INT NOT NULL DEFAULT 0,
        mcqs_staged INT NOT NULL DEFAULT 0,
        staged_question_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        retry_count INT NOT NULL DEFAULT 0,
        started_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        error_details TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (job_id, sequence_order)
      );
      CREATE INDEX IF NOT EXISTS idx_automation_lesson_tasks_job_seq
        ON automation_lesson_tasks (job_id, sequence_order);
      CREATE INDEX IF NOT EXISTS idx_automation_lesson_tasks_job_status
        ON automation_lesson_tasks (job_id, status);

      CREATE TABLE IF NOT EXISTS automation_execution_logs (
        id BIGSERIAL PRIMARY KEY,
        job_id VARCHAR(80) NOT NULL REFERENCES automation_jobs(job_id) ON DELETE CASCADE,
        task_id VARCHAR(100),
        level VARCHAR(20) NOT NULL DEFAULT 'info',
        standard_number INT,
        unit_number INT,
        lesson_title TEXT,
        agent_name VARCHAR(120),
        stage_key VARCHAR(80),
        message TEXT NOT NULL,
        metadata_json JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_automation_execution_logs_job_id
        ON automation_execution_logs (job_id, id DESC);

      -- Additive Standard-wise & Batch-Checkpoint Upgrade Columns (safe on existing databases)
      ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS selected_standard INT;
      ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS questions_per_lesson INT NOT NULL DEFAULT 50;
      ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS total_questions_targeted INT NOT NULL DEFAULT 0;
      ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS current_batch INT NOT NULL DEFAULT 0;
      ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS total_batches_in_lesson INT NOT NULL DEFAULT 0;

      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS target_question_count INT NOT NULL DEFAULT 50;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS total_batches INT NOT NULL DEFAULT 2;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS completed_batches INT NOT NULL DEFAULT 0;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS current_batch INT NOT NULL DEFAULT 0;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS batch_checkpoints_json JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS shortfall_count INT NOT NULL DEFAULT 0;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS shortfall_reason TEXT;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS worker_id VARCHAR(120);
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
      ALTER TABLE automation_lesson_tasks ADD COLUMN IF NOT EXISTS last_checkpoint_state VARCHAR(60);
    `);
    this.schemaEnsured = true;
  }

  /**
   * Server restart recovery: resets any interrupted `running` jobs/processing tasks
   * safely to `paused`/`pending` so Admin can resume without losing completed lessons.
   */
  async recoverUnfinishedJobs(): Promise<number> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT job_id FROM automation_jobs WHERE status IN ('running', 'queued')`
    );
    let recovered = 0;
    for (const row of res.rows) {
      const jobId = String(row.job_id);
      if (this.activeControllers.has(jobId)) continue;
      // Multi-instance / serverless safety: if any processing task has a fresh heartbeat (< 3 min),
      // another live worker instance is actively executing it — NEVER interrupt it!
      const freshHbRes = await pool.query(
        `SELECT 1 FROM automation_lesson_tasks
         WHERE job_id = $1
           AND status IN ('processing', 'recovering', 'resuming', 'retrying')
           AND COALESCE(last_heartbeat_at, updated_at) > NOW() - INTERVAL '3 minutes'
         LIMIT 1`,
        [jobId]
      );
      if (freshHbRes.rows.length > 0) {
        continue;
      }
      // Reset any stale/orphaned 'running' or 'retrying' batch checkpoints to 'pending' while preserving 'completed' & 'partial' batches
      const procTasks = await pool.query(
        `SELECT task_id, batch_checkpoints_json
         FROM automation_lesson_tasks
         WHERE job_id = $1 AND status IN ('processing', 'retrying')`,
        [jobId]
      );
      for (const row of procTasks.rows) {
        const checkpoints: AutomationBatchCheckpoint[] = Array.isArray(row.batch_checkpoints_json)
          ? row.batch_checkpoints_json.map((cp: AutomationBatchCheckpoint) =>
              cp.status === 'running' || cp.status === 'retrying'
                ? {
                    ...cp,
                    status: Number(cp.stagedCount || 0) > 0 ? ('partial' as const) : ('pending' as const),
                    updatedAt: new Date().toISOString(),
                  }
                : cp
            )
          : [];
        await pool.query(
          `UPDATE automation_lesson_tasks
           SET status = 'pending',
               current_agent = NULL,
               current_stage = NULL,
               batch_checkpoints_json = $2::jsonb,
               updated_at = CURRENT_TIMESTAMP
           WHERE task_id = $1`,
          [row.task_id, JSON.stringify(checkpoints)]
        );
      }
      await pool.query(
        `UPDATE automation_jobs
         SET status = 'paused',
             error_details = COALESCE(error_details, 'Paused automatically after server restart. Click Resume to continue from the exact saved batch checkpoint.'),
             updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1`,
        [jobId]
      );
      await this.appendLog(
        jobId,
        null,
        'warn',
        'Server restarted while job was active. Completed lessons and batches preserved; job paused safely for Resume.',
        {}
      );
      recovered++;
    }
    return recovered;
  }

  /**
   * Resolves the real mapped syllabus hierarchy (6th -> 12th Standard, Unit -> Lesson -> Topics)
   * directly from PostgreSQL `syllabus_units`, `syllabus_lessons`, and `syllabus_topics`.
   * Never invents missing standards, units, or lessons.
   */
  async resolveSyllabusLessonsFromDb(
    tnpscGroup: string,
    subjectSlug: string,
    standardNumber?: number
  ): Promise<ResolvedSyllabusLessonItem[]> {
    const cleanGroup = normalizeExamId(tnpscGroup);
    const examFamily = getExamFamilyIds(cleanGroup);
    const cleanSubj = String(subjectSlug || 'general-studies').trim().toLowerCase();
    const filterStd =
      standardNumber != null && Number.isInteger(Number(standardNumber))
        ? Number(standardNumber)
        : null;

    const queryParams: unknown[] = [examFamily, cleanSubj];
    const stdClause = filterStd != null ? `AND l.standard_number = $3` : `AND l.standard_number BETWEEN 6 AND 12`;
    if (filterStd != null) {
      queryParams.push(filterStd);
    }

    const lessonsRes = await pool.query(
      `SELECT
         l.id AS lesson_id,
         l.standard_number,
         u.unit_number,
         u.title AS unit_title,
         COALESCE(l.lesson_number, '') AS lesson_number,
         l.title AS lesson_title,
         l.textbook_id,
         l.display_order AS lesson_order,
         u.display_order AS unit_order,
         COALESCE(
           (
             SELECT json_agg(t.topic_name ORDER BY t.display_order ASC, t.id ASC)
             FROM syllabus_topics t
             WHERE t.lesson_id = l.id AND t.is_active = true
           ),
           '[]'::json
         ) AS topics_json
       FROM syllabus_lessons l
       INNER JOIN syllabus_units u ON u.id = l.unit_id
       WHERE l.is_active = true
         AND u.is_active = true
         AND LOWER(l.exam_id) = ANY($1::text[])
         AND (
           LOWER(l.subject_id) = $2
           OR LOWER(u.subject_id) = $2
           OR LOWER(l.subject_id) LIKE '%' || $2
         )
         ${stdClause}
       ORDER BY
         l.standard_number ASC,
         u.unit_number ASC,
         u.display_order ASC,
         l.display_order ASC,
         l.lesson_number ASC,
         l.id ASC`,
      queryParams
    );

    // Deduplicate across examFamily (e.g. group2 + group2a) by (standard, unit, normalized lesson title)
    const seen = new Set<string>();
    const items: ResolvedSyllabusLessonItem[] = [];

    for (const r of lessonsRes.rows) {
      const std = Number(r.standard_number);
      const unitNum = Number(r.unit_number);
      const title = String(r.lesson_title || '').trim();
      if (!title || std < 6 || std > 12) continue;
      const dedupKey = `${std}::${unitNum}::${title.toLowerCase()}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const rawTopics = Array.isArray(r.topics_json) ? r.topics_json : [];
      const topics = rawTopics
        .map((t: unknown) => String(t || '').trim())
        .filter(Boolean);

      items.push({
        standardNumber: std,
        unitNumber: unitNum,
        unitTitle: String(r.unit_title || `Unit ${unitNum}`),
        lessonId: r.lesson_id ? String(r.lesson_id) : null,
        lessonNumber: String(r.lesson_number || ''),
        lessonTitle: title,
        topics: topics.length > 0 ? topics : [title],
        textbookId: r.textbook_id != null ? Number(r.textbook_id) : null,
      });
    }

    return items;
  }

  /**
   * Resolves existing Admin default generation settings (configured AI provider + sensible defaults)
   * without requiring the Admin to manually configure 8 extra fields.
   */
  private async resolveDefaultGenerationSettings(
    subjectSlug: string
  ): Promise<AutomationJobSnapshot['defaults']> {
    let provider: AIProviderName = 'gemini';
    let model: string | undefined;
    try {
      const active = await AIProviderConfigService.getActiveProvider();
      if (active?.provider === 'ollama' && isLocalOllamaEnvironmentAllowed()) {
        provider = 'ollama';
        model = active.model || getOllamaModel();
      } else if (active?.provider && active.configured) {
        provider = active.provider;
        model = active.model;
      } else {
        const geminiStatus = await AIProviderConfigService.getProviderStatus('gemini');
        if (geminiStatus.configured) {
          provider = 'gemini';
          model = geminiStatus.model;
        } else {
          const claudeStatus = await AIProviderConfigService.getProviderStatus('claude');
          if (claudeStatus.configured) {
            provider = 'claude';
            model = claudeStatus.model;
          }
        }
      }
    } catch {
      provider = 'gemini';
    }

    const meta = getAutomationProviderMeta(provider);
    const language: 'tamil' | 'english' =
      subjectSlug.toLowerCase().includes('tamil') ? 'tamil' : 'english';

    return {
      questionCount: 15,
      language,
      difficulty: 'Mixed',
      provider,
      model: model || meta.model,
    };
  }

  /**
   * Starts a new Sequential Full Syllabus Automation job.
   * Supports Standard-wise mode (`standardNumber`: 6..12, `questionsPerLesson`: 20 | 30 | 50 | 80 | 100)
   * as well as backward-compatible 6th-12th mode when `standardNumber` is omitted.
   * Prevents duplicate active jobs for the same (tnpscGroup, subjectSlug, selectedStandard).
   */
  async startAutomationJob(
    params: {
      tnpscGroup: string;
      subjectSlug: string;
      subjectName?: string;
      standardNumber?: number | null;
      questionsPerLesson?: number;
      questionCount?: number;
      strictStandardMode?: boolean;
      language?: 'tamil' | 'english';
      difficulty?: WorkflowStartConfig['difficulty'];
      provider?: AIProviderName;
    },
    adminUser: string,
    hooks?: FullSyllabusExecutionHooks
  ): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();

    const cleanGroup = normalizeExamId(params.tnpscGroup);
    if (!['group1', 'group2', 'group2a', 'group4'].includes(cleanGroup)) {
      throw new Error(`Unsupported TNPSC Examination Group "${params.tnpscGroup}".`);
    }
    const cleanSubjectSlug = String(params.subjectSlug || '').trim().toLowerCase();
    if (!cleanSubjectSlug) {
      throw new Error('Subject selection is required to start Full Syllabus Automation.');
    }

    // Validate subject against allowed subjects for the selected TNPSC Group
    const allowedSubjects = ALLOWED_GROUP_SUBJECTS[cleanGroup] || ALLOWED_GROUP_SUBJECTS.group1;
    if (!hooks?.syllabusResolver && !allowedSubjects.includes(cleanSubjectSlug)) {
      throw new Error(
        `Subject "${params.subjectName || cleanSubjectSlug}" is not supported for ${GROUP_LABELS[cleanGroup] || cleanGroup}.`
      );
    }

    // Validate Standard selection (6th - 12th Standard) when provided or in strict Standard-wise mode
    let selectedStandard: number | null = null;
    if (params.standardNumber !== undefined && params.standardNumber !== null && String(params.standardNumber) !== '') {
      const parsedStd = Number(params.standardNumber);
      if (!Number.isInteger(parsedStd) || parsedStd < 6 || parsedStd > 12) {
        throw new Error('Standard selection must be an integer between 6 and 12 (6th Standard – 12th Standard).');
      }
      selectedStandard = parsedStd;
    } else if (params.strictStandardMode) {
      throw new Error('Standard selection (6th – 12th Standard) is required.');
    }

    // Validate Questions Count Per Lesson (20 / 30 / 50 / 80 / 100 in Standard-wise mode; 1..100 for legacy/tests)
    const rawPerLesson = params.questionsPerLesson ?? params.questionCount;
    let questionsPerLesson: number;
    if (params.strictStandardMode || params.questionsPerLesson !== undefined) {
      const parsedQ = Number(rawPerLesson);
      if (!ALLOWED_QUESTIONS_PER_LESSON.includes(parsedQ as AllowedQuestionsPerLesson)) {
        throw new Error('Questions Count Per Lesson must be 20, 30, 50, 80, or 100.');
      }
      questionsPerLesson = parsedQ;
    } else if (rawPerLesson !== undefined) {
      const parsedQ = Number(rawPerLesson);
      if (!Number.isInteger(parsedQ) || parsedQ < 1 || parsedQ > 100) {
        throw new Error('questionCount must be an integer between 1 and 100.');
      }
      questionsPerLesson = parsedQ;
    } else {
      questionsPerLesson = 100;
    }

    // Prevent duplicate running/queued job for the same (tnpsc_group, subject_slug, selected_standard)
    const dupCheck =
      selectedStandard != null
        ? await pool.query(
            `SELECT job_id, status FROM automation_jobs
             WHERE tnpsc_group = $1 AND subject_slug = $2 AND selected_standard = $3 AND status IN ('queued', 'running')
             LIMIT 1`,
            [cleanGroup, cleanSubjectSlug, selectedStandard]
          )
        : await pool.query(
            `SELECT job_id, status FROM automation_jobs
             WHERE tnpsc_group = $1 AND subject_slug = $2 AND selected_standard IS NULL AND status IN ('queued', 'running')
             LIMIT 1`,
            [cleanGroup, cleanSubjectSlug]
          );

    if (dupCheck.rows.length > 0) {
      const stdText = selectedStandard != null ? ` (${selectedStandard}th Standard)` : '';
      throw new Error(
        `An automation job (${dupCheck.rows[0].job_id}) is already ${dupCheck.rows[0].status} for ${GROUP_LABELS[cleanGroup] || cleanGroup} — ${params.subjectName || SUBJECT_LABELS[cleanSubjectSlug] || cleanSubjectSlug}${stdText}. Pause or stop it before starting a duplicate run.`
      );
    }

    // Resolve actual syllabus lessons from PostgreSQL (filtered strictly to selectedStandard when set)
    const rawLessons = hooks?.syllabusResolver
      ? await hooks.syllabusResolver(cleanGroup, cleanSubjectSlug, selectedStandard ?? undefined)
      : await this.resolveSyllabusLessonsFromDb(cleanGroup, cleanSubjectSlug, selectedStandard ?? undefined);

    const lessons =
      selectedStandard != null
        ? rawLessons.filter((l) => l.standardNumber === selectedStandard)
        : rawLessons;

    if (lessons.length === 0) {
      const scopeLabel = selectedStandard != null ? `${selectedStandard}th Standard` : '6th–12th Standard';
      throw new Error(
        `No mapped syllabus lessons found in PostgreSQL for ${GROUP_LABELS[cleanGroup] || cleanGroup} — ${params.subjectName || SUBJECT_LABELS[cleanSubjectSlug] || cleanSubjectSlug} (${scopeLabel}).`
      );
    }

    // Strictly sort Standard ascending, Unit ascending, preserving original lesson sequence
    lessons.sort((a, b) => {
      if (a.standardNumber !== b.standardNumber) return a.standardNumber - b.standardNumber;
      if (a.unitNumber !== b.unitNumber) return a.unitNumber - b.unitNumber;
      return 0;
    });

    const baseDefaults = await this.resolveDefaultGenerationSettings(cleanSubjectSlug);
    const chosenProvider = params.provider || baseDefaults.provider;
    if (chosenProvider === 'ollama' && !hooks?.workflowHooks?.mcqGenerator) {
      if (!isLocalOllamaEnvironmentAllowed()) {
        throw new Error(
          'Ollama Local AI is restricted strictly to localhost environments and cannot be used in cloud/Vercel mode.'
        );
      }
      const ollamaStatus = await AIProviderConfigService.getProviderStatus('ollama');
      if (!ollamaStatus.connected) {
        throw new Error(
          ollamaStatus.status === 'MODEL_NOT_AVAILABLE'
            ? `Ollama Local AI model "${ollamaStatus.model}" is missing at ${ollamaStatus.endpoint || 'http://127.0.0.1:11434'}. Run "ollama pull ${ollamaStatus.model}" before starting automation.`
            : `Ollama Local AI is unreachable at ${ollamaStatus.endpoint || 'http://127.0.0.1:11434'}. Start Ollama locally before starting automation (silent provider fallback is disabled).`
        );
      }
    } else if (chosenProvider === 'nemotron' && !hooks?.workflowHooks?.mcqGenerator) {
      const nemotronStatus = await AIProviderConfigService.getProviderStatus('nemotron');
      if (!nemotronStatus.configured) {
        throw new Error(
          'NVIDIA Nemotron 3 Ultra API key is missing. Set NVIDIA_API_KEY in backend environment variables or Admin Panel before starting automation (silent fallback is disabled).'
        );
      }
    }
    const chosenProviderMeta = getAutomationProviderMeta(chosenProvider);
    const resolvedDefaultsModel =
      chosenProvider === baseDefaults.provider && baseDefaults.model
        ? baseDefaults.model
        : chosenProviderMeta.model;
    const defaults: AutomationJobSnapshot['defaults'] = {
      questionCount: questionsPerLesson,
      language: params.language || baseDefaults.language,
      difficulty: params.difficulty || baseDefaults.difficulty,
      provider: chosenProvider,
      model: resolvedDefaultsModel,
    };

    const batchSize = hooks?.batchSize ?? AUTOMATION_BATCH_SIZE;
    const sampleBatches = buildBatchCheckpoints(questionsPerLesson, batchSize);
    const totalBatchesPerLesson = sampleBatches.length;
    const totalQuestionsTargeted = lessons.length * questionsPerLesson;

    const jobId = `fsa_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const groupLabel = GROUP_LABELS[cleanGroup] || cleanGroup.toUpperCase();
    const subjectName = params.subjectName?.trim() || SUBJECT_LABELS[cleanSubjectSlug] || cleanSubjectSlug;

    // Group stats by standard & unit
    const stdMap = new Map<number, { units: Set<number>; lessonCount: number }>();
    const allUnitsSet = new Set<string>();
    for (const l of lessons) {
      allUnitsSet.add(`${l.standardNumber}::${l.unitNumber}`);
      const entry = stdMap.get(l.standardNumber) || { units: new Set<number>(), lessonCount: 0 };
      entry.units.add(l.unitNumber);
      entry.lessonCount += 1;
      stdMap.set(l.standardNumber, entry);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO automation_jobs (
           job_id, tnpsc_group, tnpsc_group_label, subject_slug, subject_name,
           selected_standard, questions_per_lesson, total_questions_targeted,
           current_batch, total_batches_in_lesson, status,
           current_standard, current_unit, current_unit_title, current_lesson,
           total_standards, total_units, total_lessons,
           completed_lessons, pending_lessons, failed_lessons,
           defaults_json, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, 'running', $10, $11, $12, $13, $14, $15, $16, 0, $16, 0, $17::jsonb, $18)`,
        [
          jobId,
          cleanGroup,
          groupLabel,
          cleanSubjectSlug,
          subjectName,
          selectedStandard,
          questionsPerLesson,
          totalQuestionsTargeted,
          totalBatchesPerLesson,
          lessons[0].standardNumber,
          lessons[0].unitNumber,
          lessons[0].unitTitle,
          lessons[0].lessonTitle,
          stdMap.size,
          allUnitsSet.size,
          lessons.length,
          JSON.stringify(defaults),
          adminUser,
        ]
      );

      // Bulk insert per-standard progress rows in a single round-trip (prevents 30s timeout on remote Neon)
      const sortedStandards = Array.from(stdMap.entries()).sort((a, b) => a[0] - b[0]);
      if (sortedStandards.length > 0) {
        const stdNums = sortedStandards.map(([stdNum]) => stdNum);
        const stdUnitCounts = sortedStandards.map(([, info]) => info.units.size);
        const stdLessonCounts = sortedStandards.map(([, info]) => info.lessonCount);
        await client.query(
          `INSERT INTO automation_job_progress (
             job_id, standard_number, status, total_units, completed_units,
             total_lessons, completed_lessons, failed_lessons
           )
           SELECT $1, std_num, 'pending', unit_cnt, 0, lesson_cnt, 0, 0
           FROM UNNEST($2::int[], $3::int[], $4::int[]) AS t(std_num, unit_cnt, lesson_cnt)`,
          [jobId, stdNums, stdUnitCounts, stdLessonCounts]
        );
      }

      // Bulk insert all ordered lesson tasks with initialized per-batch checkpoints
      const taskIds: string[] = [];
      const seqOrders: number[] = [];
      const stdArr: number[] = [];
      const unitNums: number[] = [];
      const unitTitles: string[] = [];
      const lessonIds: Array<string | null> = [];
      const lessonNumbers: string[] = [];
      const lessonTitles: string[] = [];
      const topicsJsons: string[] = [];
      const textbookIds: Array<number | null> = [];
      const batchCheckpointsJsons: string[] = [];

      for (let i = 0; i < lessons.length; i++) {
        const l = lessons[i];
        taskIds.push(`${jobId}_t${String(i + 1).padStart(4, '0')}`);
        seqOrders.push(i + 1);
        stdArr.push(l.standardNumber);
        unitNums.push(l.unitNumber);
        unitTitles.push(l.unitTitle);
        lessonIds.push(l.lessonId);
        lessonNumbers.push(l.lessonNumber);
        lessonTitles.push(l.lessonTitle);
        topicsJsons.push(JSON.stringify(l.topics));
        textbookIds.push(l.textbookId);
        batchCheckpointsJsons.push(JSON.stringify(buildBatchCheckpoints(questionsPerLesson, batchSize)));
      }

      await client.query(
        `INSERT INTO automation_lesson_tasks (
           task_id, job_id, sequence_order, tnpsc_group, subject_slug, subject_name,
           standard_number, unit_number, unit_title, lesson_id, lesson_number, lesson_title,
           topics_json, textbook_id, target_question_count, total_batches, completed_batches,
           current_batch, batch_checkpoints_json, status
         )
         SELECT
           t.task_id, $1, t.seq_order, $2, $3, $4,
           t.std_num, t.unit_num, t.unit_title, t.lesson_id, t.lesson_num, t.lesson_title,
           t.topics_txt::jsonb, t.textbook_id, $15, $16, 0, 0, t.batches_txt::jsonb, 'pending'
         FROM UNNEST(
           $5::text[], $6::int[], $7::int[], $8::int[], $9::text[],
           $10::text[], $11::text[], $12::text[], $13::text[], $14::int[], $17::text[]
         ) AS t(task_id, seq_order, std_num, unit_num, unit_title, lesson_id, lesson_num, lesson_title, topics_txt, textbook_id, batches_txt)`,
        [
          jobId,
          cleanGroup,
          cleanSubjectSlug,
          subjectName,
          taskIds,
          seqOrders,
          stdArr,
          unitNums,
          unitTitles,
          lessonIds,
          lessonNumbers,
          lessonTitles,
          topicsJsons,
          textbookIds,
          questionsPerLesson,
          totalBatchesPerLesson,
          batchCheckpointsJsons,
        ]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const scopeText =
      selectedStandard != null
        ? `${selectedStandard}th Standard`
        : `${stdMap.size} standard(s)`;
    await this.appendLog(
      jobId,
      null,
      'info',
      `Initialized Standard-Wise Automation for ${groupLabel} — ${subjectName} (${scopeText}): ${allUnitsSet.size} unit(s), ${lessons.length} lesson(s), ${questionsPerLesson} MCQs/lesson (${totalBatchesPerLesson} batch(es) × up to ${batchSize}), ${totalQuestionsTargeted} total MCQs targeted.`,
      { standardNumber: lessons[0].standardNumber, unitNumber: lessons[0].unitNumber }
    );

    const ctrl: ActiveJobController = {
      jobId,
      pauseRequested: false,
      stopRequested: false,
      activeWorkflowId: null,
      hooks,
    };
    this.activeControllers.set(jobId, ctrl);
    // Start sequential background worker asynchronously on next tick so HTTP 201 returns immediately
    setImmediate(() => {
      ctrl.runningPromise = this.runSequentialQueue(ctrl, adminUser).catch((err) => {
        console.error(`[FullSyllabusAutomation ${jobId}] Queue error:`, err);
      });
    });

    const snapshot = await this.getJobSnapshot(jobId);
    if (!snapshot) throw new Error('Failed to load newly created automation job.');
    this.emitJobUpdate(jobId, 'job.started', snapshot);
    return snapshot;
  }

  /**
   * Core Sequential Queue Runner: executes strictly ONE pending lesson at a time
   * in exact (standard ASC, unit ASC, sequence_order ASC) order.
   */
  private async runSequentialQueue(ctrl: ActiveJobController, adminUser: string): Promise<void> {
    const { jobId } = ctrl;
    try {
      while (true) {
        if (ctrl.stopRequested) {
          await pool.query(
            `UPDATE automation_jobs SET status = 'stopped', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1`,
            [jobId]
          );
          await this.appendLog(jobId, null, 'warn', 'Automation stopped safely by Administrator. All completed lessons preserved.', {});
          await this.broadcastLatest(jobId, 'job.stopped');
          return;
        }

        if (ctrl.pauseRequested) {
          await pool.query(
            `UPDATE automation_jobs SET status = 'paused', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1`,
            [jobId]
          );
          await this.appendLog(jobId, null, 'info', 'Automation paused safely before next lesson. Click Resume to continue.', {});
          await this.broadcastLatest(jobId, 'job.paused');
          return;
        }

        // Fetch next pending lesson strictly in sequential order
        const nextRes = await pool.query(
          `SELECT * FROM automation_lesson_tasks
           WHERE job_id = $1 AND status = 'pending'
           ORDER BY sequence_order ASC
           LIMIT 1`,
          [jobId]
        );

        if (nextRes.rows.length === 0) {
          // All pending lessons processed — compute final job status
          await this.finalizeJobIfSettled(jobId);
          return;
        }

        const taskRow = nextRes.rows[0];
        await this.executeSingleLessonTask(ctrl, taskRow, adminUser);

        // Gentle pacing delay between lessons to protect API rate limits & DB load
        const delayMs = ctrl.hooks?.interLessonDelayMs ?? 400;
        if (delayMs > 0 && !ctrl.stopRequested && !ctrl.pauseRequested) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    } finally {
      this.activeControllers.delete(jobId);
    }
  }

  /**
   * Executes one lesson task in controlled batches (max 25 MCQs per batch) with per-batch
   * PostgreSQL checkpoints. Skips already-completed batches on resume/retry so verified
   * questions are never regenerated. Stops at `awaiting_approval` (PostgreSQL staging) — NEVER auto-publishes.
   */
  private async executeSingleLessonTask(
    ctrl: ActiveJobController,
    taskRow: any,
    adminUser: string
  ): Promise<void> {
    const jobId = ctrl.jobId;
    const taskId = String(taskRow.task_id);
    const stdNum = Number(taskRow.standard_number);
    const unitNum = Number(taskRow.unit_number);
    const unitTitle = String(taskRow.unit_title || `Unit ${unitNum}`);
    const lessonTitle = String(taskRow.lesson_title);

    // Idempotency guard: if this task already has completed status, skip regeneration
    if (taskRow.status === 'completed') {
      return;
    }

    // Per-lesson execution lock: prevent two workers from processing the same lesson or batch simultaneously
    const lessonLockKey = `${jobId}:${taskId}`;
    if (this.activeLessonLocks.has(lessonLockKey)) {
      console.warn(`[FullSyllabusAutomation] Skipping duplicate concurrent execution for locked lesson ${lessonLockKey}`);
      return;
    }
    this.activeLessonLocks.add(lessonLockKey);

    try {
      await this.executeLessonTaskLocked(jobId, taskRow, adminUser, ctrl);
    } finally {
      this.activeLessonLocks.delete(lessonLockKey);
    }
  }

  private async executeLessonTaskLocked(
    jobId: string,
    taskRow: any,
    adminUser: string,
    ctrl: ActiveJobController
  ): Promise<void> {
    const taskId = String(taskRow.task_id);
    const stdNum = Number(taskRow.standard_number);
    const unitNum = Number(taskRow.unit_number);
    const unitTitle = String(taskRow.unit_title || `Unit ${unitNum}`);
    const lessonTitle = String(taskRow.lesson_title);

    const jobRes = await pool.query(
      `SELECT defaults_json, questions_per_lesson FROM automation_jobs WHERE job_id = $1`,
      [jobId]
    );
    const defaults = (jobRes.rows[0]?.defaults_json || {}) as AutomationJobSnapshot['defaults'];
    const targetQuestionCount = Math.max(
      1,
      Number(taskRow.target_question_count || jobRes.rows[0]?.questions_per_lesson || defaults.questionCount || 50)
    );
    const batchSize = ctrl.hooks?.batchSize ?? AUTOMATION_BATCH_SIZE;

    // Load persisted batch checkpoints or initialize them for legacy rows
    let checkpoints: AutomationBatchCheckpoint[] =
      Array.isArray(taskRow.batch_checkpoints_json) && taskRow.batch_checkpoints_json.length > 0
        ? taskRow.batch_checkpoints_json.map((cp: any) => ({
            batchNumber: Number(cp.batchNumber),
            targetCount: Number(cp.targetCount),
            generatedCount: Number(cp.generatedCount || 0),
            verifiedCount: Number(cp.verifiedCount || 0),
            stagedCount: Number(cp.stagedCount || 0),
            rejectedCount: Number(cp.rejectedCount || 0),
            pendingCount: Math.max(0, Number(cp.targetCount) - Number(cp.stagedCount || 0)),
            stagedQuestionIds: Array.isArray(cp.stagedQuestionIds) ? cp.stagedQuestionIds.map(Number) : [],
            workflowId: cp.workflowId ? String(cp.workflowId) : null,
            status: cp.status || 'pending',
            retryCount: Number(cp.retryCount || 0),
            retryAttempt: Number(cp.retryAttempt || 0),
            apiResponseStatus: cp.apiResponseStatus ? String(cp.apiResponseStatus) : null,
            finishReason: cp.finishReason ? String(cp.finishReason) : null,
            lastCheckpointAt: cp.lastCheckpointAt ? String(cp.lastCheckpointAt) : null,
            errorMessage: cp.errorMessage ? String(cp.errorMessage) : null,
            updatedAt: cp.updatedAt ? String(cp.updatedAt) : new Date().toISOString(),
          }))
        : buildBatchCheckpoints(targetQuestionCount, batchSize);

    const totalBatches = checkpoints.length;

    const aggregateFromCheckpoints = () => {
      let gen = 0;
      let ver = 0;
      let stg = 0;
      let doneBatches = 0;
      const allStagedIds: number[] = [];
      for (const c of checkpoints) {
        gen += Number(c.generatedCount || 0);
        ver += Number(c.verifiedCount || 0);
        stg += Number(c.stagedCount || 0);
        if (c.status === 'completed') doneBatches += 1;
        for (const id of c.stagedQuestionIds || []) {
          if (Number.isFinite(id) && !allStagedIds.includes(id)) {
            allStagedIds.push(id);
          }
        }
      }
      return { gen, ver, stg, doneBatches, allStagedIds };
    };

    await pool.query(
      `UPDATE automation_lesson_tasks
       SET status = 'processing',
           current_agent = 'Syllabus Parser Agent',
           current_stage = 'syllabus_parser',
           generation_status = 'running',
           verification_status = 'pending',
           staging_status = 'pending',
           total_batches = $2,
           batch_checkpoints_json = $3::jsonb,
           error_details = NULL,
           started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE task_id = $1`,
      [taskId, totalBatches, JSON.stringify(checkpoints)]
    );

    await pool.query(
      `UPDATE automation_jobs
       SET current_standard = $2,
           current_unit = $3,
           current_unit_title = $4,
           current_lesson = $5,
           current_task_id = $6,
           total_batches_in_lesson = $7,
           current_agent = 'Syllabus Parser Agent',
           current_stage = 'syllabus_parser',
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1`,
      [jobId, stdNum, unitNum, unitTitle, lessonTitle, taskId, totalBatches]
    );

    await this.recomputeJobAggregates(jobId);
    await this.appendLog(
      jobId,
      taskId,
      'info',
      `Starting Std ${stdNum} • Unit ${unitNum} • Lesson: "${lessonTitle}" (Target: ${targetQuestionCount} MCQs across ${totalBatches} batch(es))`,
      { standardNumber: stdNum, unitNumber: unitNum, lessonTitle, agentName: 'Syllabus Parser Agent', stageKey: 'syllabus_parser' }
    );
    await this.broadcastLatest(jobId, 'task.started');

    const topicsArr: string[] = Array.isArray(taskRow.topics_json) ? taskRow.topics_json : [];
    const interBatchDelayMs = ctrl.hooks?.interBatchDelayMs ?? 250;

    for (let i = 0; i < checkpoints.length; i++) {
      const cp = checkpoints[i];

      // Idempotency: skip already completed batches (resume / retry never regenerates verified batches)
      if (cp.status === 'completed') {
        continue;
      }

      // Check Stop / Pause safely BEFORE starting the next atomic batch
      if (ctrl.stopRequested || ctrl.pauseRequested) {
        const agg = aggregateFromCheckpoints();
        await pool.query(
          `UPDATE automation_lesson_tasks
           SET status = 'pending',
               current_agent = NULL,
               current_stage = NULL,
               completed_batches = $2,
               mcqs_generated = $3,
               mcqs_verified = $4,
               mcqs_staged = $5,
               staged_question_ids_json = $6::jsonb,
               batch_checkpoints_json = $7::jsonb,
               updated_at = CURRENT_TIMESTAMP
           WHERE task_id = $1`,
          [taskId, agg.doneBatches, agg.gen, agg.ver, agg.stg, JSON.stringify(agg.allStagedIds), JSON.stringify(checkpoints)]
        );
        await this.recomputeJobAggregates(jobId);
        return;
      }

      cp.status = 'running';
      cp.errorMessage = null;
      cp.batchExecutionId = cp.batchExecutionId || `bex_${taskId}_b${cp.batchNumber}_${Date.now().toString(36)}`;
      cp.idempotencyKey = `${taskId}:b${cp.batchNumber}:r${Number(cp.retryCount || 0) + 1}`;
      cp.workerId = this.workerId;
      cp.checkpointState = cp.stagedCount > 0 ? 'QUESTIONS_SAVED' : 'BATCH_CREATED';
      cp.lastCheckpointAt = new Date().toISOString();
      cp.updatedAt = cp.lastCheckpointAt;

      // Batch-level worker mutex + atomic PostgreSQL execution lease:
      // prevents two workers (same process OR different server instances) from executing the same batch simultaneously.
      const batchLockKey = `${jobId}:${taskId}:b${cp.batchNumber}`;
      if (this.activeBatchLocks.has(batchLockKey)) {
        await this.appendLog(
          jobId,
          taskId,
          'warn',
          `Skipped duplicate concurrent worker for Batch ${cp.batchNumber}/${totalBatches} (already active in-process).`,
          { standardNumber: stdNum, unitNumber: unitNum, lessonTitle }
        );
        return;
      }
      const leaseAcquired = await this.acquireTaskLease(taskId, this.workerId, 90_000);
      if (!leaseAcquired) {
        await this.appendLog(
          jobId,
          taskId,
          'warn',
          `Skipped duplicate worker for Batch ${cp.batchNumber}/${totalBatches} — active PostgreSQL lease held by another worker.`,
          { standardNumber: stdNum, unitNumber: unitNum, lessonTitle }
        );
        return;
      }
      this.activeBatchLocks.add(batchLockKey);

      const persistCheckpointState = async (state: BatchCheckpointState): Promise<void> => {
        const nowIso = new Date().toISOString();
        cp.checkpointState = state;
        cp.lastCheckpointAt = nowIso;
        cp.updatedAt = nowIso;
        cp.workerId = this.workerId;
        await pool
          .query(
            `UPDATE automation_lesson_tasks
             SET last_checkpoint_state = $2,
                 batch_checkpoints_json = $3::jsonb,
                 last_heartbeat_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE task_id = $1`,
            [taskId, state, JSON.stringify(checkpoints)]
          )
          .catch(() => {});
      };

      const reconcileBatchStagedFromDb = async (): Promise<number> => {
        if (!cp.workflowId) return Number(cp.stagedCount || 0);
        try {
          const priorStaged = await pool.query(
            `SELECT id FROM questions WHERE generation_batch_id = $1 AND status IN ('staging', 'published') ORDER BY id ASC`,
            [cp.workflowId]
          );
          if (priorStaged.rows.length > 0) {
            const merged = Array.from(
              new Set([...(cp.stagedQuestionIds || []), ...priorStaged.rows.map((r: any) => Number(r.id))])
            );
            cp.stagedQuestionIds = merged;
            cp.stagedCount = merged.length;
            cp.pendingCount = Math.max(0, cp.targetCount - cp.stagedCount);
          }
        } catch {
          // non-fatal reconciliation
        }
        return Number(cp.stagedCount || 0);
      };

      try {
      // Reconcile any PostgreSQL staging rows already committed for this batch's prior workflowId
      // before starting a retry, so a prior commit right before timeout/crash is never regenerated or duplicated.
      await reconcileBatchStagedFromDb();

      await pool.query(
        `UPDATE automation_lesson_tasks
         SET current_batch = $2,
             batch_checkpoints_json = $3::jsonb,
             updated_at = CURRENT_TIMESTAMP
         WHERE task_id = $1`,
        [taskId, cp.batchNumber, JSON.stringify(checkpoints)]
      );
      await pool.query(
        `UPDATE automation_jobs
         SET current_batch = $2,
             total_batches_in_lesson = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1`,
        [jobId, cp.batchNumber, totalBatches]
      );

      const providerMeta = getAutomationProviderMeta(defaults.provider || 'gemini');
      cp.provider = providerMeta.provider;
      cp.executionStageKey = providerMeta.stageKey;
      cp.activeModel = cp.activeModel || (defaults as any)?.model || providerMeta.model;
      cp.endpoint = cp.endpoint || providerMeta.endpoint || null;
      cp.fallbackProvider = null;

      await this.appendLog(
        jobId,
        taskId,
        'info',
        `Std ${stdNum} • Unit ${unitNum} • "${lessonTitle}" — Starting Batch ${cp.batchNumber}/${totalBatches} (${cp.targetCount} MCQs via ${providerMeta.agentName}, model=${cp.activeModel})`,
        { standardNumber: stdNum, unitNumber: unitNum, lessonTitle, agentName: providerMeta.agentName, stageKey: providerMeta.stageKey }
      );
      await this.broadcastLatest(jobId, 'task.batch_started');

      const wfConfig: WorkflowStartConfig = {
        category: String(taskRow.tnpsc_group),
        examGroupId: String(taskRow.tnpsc_group),
        subjectId: String(taskRow.subject_slug),
        standard: stdNum,
        standardId: stdNum,
        subject: String(taskRow.subject_name),
        unitId: unitNum,
        unitTitle,
        lessonId: taskRow.lesson_id ? String(taskRow.lesson_id) : undefined,
        lessonTitle,
        topic: topicsArr.slice(0, 5).join(', ') || lessonTitle,
        language: defaults.language || 'english',
        questionCount: cp.targetCount,
        difficulty: defaults.difficulty || 'Mixed',
        provider: defaults.provider || 'gemini',
        textbookId: taskRow.textbook_id != null ? Number(taskRow.textbook_id) : undefined,
        targetSystem: 'study_materials',
      };

      const configuredBatchRetries = Number(process.env.AUTOMATION_MAX_RETRY_ATTEMPTS);
      const defaultBatchRetries =
        Number.isFinite(configuredBatchRetries) && configuredBatchRetries >= 1
          ? Math.min(8, Math.floor(configuredBatchRetries))
          : 5;
      const maxTransientAttempts = interBatchDelayMs === 0 ? 1 : defaultBatchRetries;
      const configuredRetryDuration = Number(process.env.AUTOMATION_MAX_RETRY_DURATION_MS);
      const maxRetryDurationMs =
        Number.isFinite(configuredRetryDuration) && configuredRetryDuration >= 10_000
          ? Math.min(600_000, Math.floor(configuredRetryDuration))
          : 300_000;
      const batchRetryScheduleMs = [2000, 5000, 10000, 20000, 40000];
      const batchRetryWindowStartedAt = Date.now();
      const maxMissingRecoveryPasses = 2; // Regenerate ONLY missing count if a batch returns partial (e.g. 15/25 -> request 10)
      let batchSucceeded = false;
      let lastBatchErr = '';
      let isSourceContentMissing = false;

      for (let recoveryPass = 0; recoveryPass <= maxMissingRecoveryPasses; recoveryPass++) {
        const currentStagedInBatch = await reconcileBatchStagedFromDb();
        const missingForBatch = Math.max(0, cp.targetCount - currentStagedInBatch);
        if (missingForBatch === 0) {
          cp.status = 'completed';
          cp.pendingCount = 0;
          cp.nextRetryStatus = null;
          cp.nextRetryAt = null;
          cp.errorMessage = null;
          batchSucceeded = true;
          break;
        }

        // Request ONLY the missing questions for this batch (never regenerate already-saved questions)
        // Enable allowPartialStaging so if a batch yields e.g. 23/25 valid unique MCQs, all 23 are
        // safely staged & checkpointed and the targeted recovery pass generates ONLY the missing 2.
        const passConfig: WorkflowStartConfig = {
          ...wfConfig,
          questionCount: missingForBatch,
          allowPartialStaging: true,
        };

        let passSucceeded = false;
        const maxAttemptsThisPass = recoveryPass === 0 ? maxTransientAttempts : Math.min(2, maxTransientAttempts);

        for (let attempt = 1; attempt <= maxAttemptsThisPass; attempt++) {
          // Pre-retry DB verification: before every retry attempt, verify whether the previous
          // request already saved questions into PostgreSQL so we never generate duplicates.
          if (attempt > 1) {
            const stagedBeforeRetry = await reconcileBatchStagedFromDb();
            const remainingBeforeRetry = Math.max(0, cp.targetCount - stagedBeforeRetry);
            if (remainingBeforeRetry === 0) {
              cp.status = 'completed';
              cp.pendingCount = 0;
              cp.nextRetryStatus = null;
              cp.nextRetryAt = null;
              cp.errorMessage = null;
              passSucceeded = true;
              batchSucceeded = true;
              break;
            }
            passConfig.questionCount = remainingBeforeRetry;
          }

          const attemptStartMs = Date.now();
          cp.retryAttempt = recoveryPass > 0 ? recoveryPass + attempt : attempt;
          cp.maxRetryAttempts = maxAttemptsThisPass;
          cp.nextRetryStatus = null;
          cp.nextRetryAt = null;
          cp.retryDelayMs = null;
          await persistCheckpointState('GENERATION_STARTED');
          try {
            const wf = await aiWorkflowOrchestratorService.startWorkflow(
              passConfig,
              adminUser,
              ctrl.hooks?.workflowHooks
            );
            ctrl.activeWorkflowId = wf.workflowId;
            cp.workflowId = wf.workflowId;

            await pool.query(
              `UPDATE automation_lesson_tasks SET workflow_id = $2, updated_at = CURRENT_TIMESTAMP WHERE task_id = $1`,
              [taskId, wf.workflowId]
            );
            await pool.query(
              `UPDATE automation_jobs SET current_workflow_id = $2, updated_at = CURRENT_TIMESTAMP WHERE job_id = $1`,
              [jobId, wf.workflowId]
            );

            const unsub = aiWorkflowOrchestratorService.subscribe(wf.workflowId, (evt) => {
              if (!evt.stageKey) return;
              const effectiveStageKey =
                evt.stageKey === 'gemini_mcq_generator' ? providerMeta.stageKey : evt.stageKey;
              const agentName =
                evt.payload?.agentName
                  ? String(evt.payload.agentName)
                  : STAGE_TO_AGENT_LABEL[effectiveStageKey] || effectiveStageKey;
              if (evt.stageKey === 'gemini_mcq_generator' && evt.payload) {
                if (evt.payload.model) cp.activeModel = String(evt.payload.model);
                if (evt.payload.endpoint) cp.endpoint = String(evt.payload.endpoint);
                if (evt.payload.requestId) cp.requestId = String(evt.payload.requestId);
                if (evt.payload.provider) cp.provider = String(evt.payload.provider);
                cp.executionStageKey = String(evt.payload.stageExecutionId || providerMeta.stageKey);
              }
              let nextCpState: BatchCheckpointState | null = null;
              if (evt.stageKey === 'gemini_mcq_generator') {
                if (evt.eventType === 'generator.started' || evt.eventType === 'agent.started') nextCpState = 'GEMINI_REQUEST_SENT';
                else if (evt.eventType === 'agent.progress') nextCpState = 'RESPONSE_RECEIVED';
                else if (evt.eventType === 'generator.completed' || evt.eventType === 'agent.completed') nextCpState = 'QUESTIONS_PARSED';
              } else if (
                (evt.stageKey === 'quality_verifier' || evt.stageKey === 'duplicate_detector') &&
                evt.eventType === 'agent.completed'
              ) {
                nextCpState = 'QUESTIONS_VALIDATED';
              } else if (
                (evt.stageKey === 'database_uploader' || evt.stageKey === 'postgresql_staging') &&
                (evt.eventType === 'agent.completed' || evt.eventType === 'staging.uploaded')
              ) {
                nextCpState = 'QUESTIONS_SAVED';
              }
              if (nextCpState && nextCpState !== cp.checkpointState) {
                void persistCheckpointState(nextCpState);
              }
              void pool
                .query(
                  `UPDATE automation_lesson_tasks
                   SET current_agent = $2, current_stage = $3, last_heartbeat_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                   WHERE task_id = $1`,
                  [taskId, agentName, effectiveStageKey]
                )
                .catch(() => {});
              void pool
                .query(
                  `UPDATE automation_jobs
                   SET current_agent = $2, current_stage = $3, updated_at = CURRENT_TIMESTAMP
                   WHERE job_id = $1`,
                  [jobId, agentName, effectiveStageKey]
                )
                .catch(() => {});
              this.bus.emit(`job:${jobId}`, {
                eventType: 'task.stage_progress',
                jobId,
                taskId,
                workflowId: wf.workflowId,
                batchNumber: cp.batchNumber,
                totalBatches,
                stageKey: effectiveStageKey,
                agentName,
                timestamp: new Date().toISOString(),
              });
            });

            let finalSnap: WorkflowRunSnapshot | null = null;
            try {
              finalSnap = await this.waitForChildWorkflowTerminal(wf.workflowId, ctrl, {
                taskId,
                batchCheckpoint: cp,
                checkpoints,
              });
            } finally {
              unsub();
              ctrl.activeWorkflowId = null;
            }

            if (!finalSnap) {
              throw new Error(`Child workflow ${wf.workflowId} did not return a terminal state.`);
            }

            if (finalSnap.status === 'stopped' && ctrl.stopRequested) {
              cp.status = Number(cp.stagedCount || 0) > 0 ? 'partial' : 'pending';
              cp.updatedAt = new Date().toISOString();
              const agg = aggregateFromCheckpoints();
              await pool.query(
                `UPDATE automation_lesson_tasks
                 SET status = 'pending',
                     current_agent = NULL,
                     current_stage = NULL,
                     completed_batches = $2,
                     mcqs_generated = $3,
                     mcqs_verified = $4,
                     mcqs_staged = $5,
                     staged_question_ids_json = $6::jsonb,
                     batch_checkpoints_json = $7::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE task_id = $1`,
                [taskId, agg.doneBatches, agg.gen, agg.ver, agg.stg, JSON.stringify(agg.allStagedIds), JSON.stringify(checkpoints)]
              );
              await this.recomputeJobAggregates(jobId);
              return;
            }

            if (finalSnap.status === 'awaiting_approval' || finalSnap.status === 'completed') {
              const genStage = finalSnap.stages.find((s) => s.key === 'gemini_mcq_generator');
              const verStage = finalSnap.stages.find((s) => s.key === 'quality_verifier');
              const dedupStage = finalSnap.stages.find((s) => s.key === 'duplicate_detector');
              const pgStage = finalSnap.stages.find((s) => s.key === 'postgresql_staging');

              const passGen = Number((genStage?.outputSummary as any)?.generatedCount || genStage?.outputCount || 0);
              const passVer = Number(dedupStage?.outputCount || verStage?.outputCount || 0);
              const passRej =
                Number((verStage?.outputSummary as any)?.rejectedQuestions ?? (verStage?.outputSummary as any)?.rejectedCount ?? 0) +
                Number((dedupStage?.outputSummary as any)?.duplicatesRemoved ?? 0);
              const passRep = Number(
                (verStage?.outputSummary as any)?.replacementQuestions ??
                  (dedupStage?.outputSummary as any)?.additionalGeneratedCount ??
                  0
              );
              const passTopUpRounds = Number((verStage?.outputSummary as any)?.topUpRounds ?? 0);
              const passStagedIds = Array.isArray(finalSnap.stagedQuestionIds) ? finalSnap.stagedQuestionIds.map(Number) : [];
              const passStaged = Number(pgStage?.outputCount || passStagedIds.length || 0);

              // Accumulate deduplicated staged IDs & counts across missing-question recovery passes
              const mergedIds = Array.from(new Set([...(cp.stagedQuestionIds || []), ...passStagedIds]));
              cp.stagedQuestionIds = mergedIds;
              cp.generatedCount = Number(cp.generatedCount || 0) + passGen;
              cp.verifiedCount = Number(cp.verifiedCount || 0) + passVer;
              cp.stagedCount = mergedIds.length > 0 ? mergedIds.length : Number(cp.stagedCount || 0) + passStaged;
              cp.rejectedCount = Number(cp.rejectedCount || 0) + Math.max(passRej, Math.max(0, passGen - passStaged));
              cp.exactDuplicatesRejected =
                Number(cp.exactDuplicatesRejected || 0) +
                Number((dedupStage?.outputSummary as any)?.exactDuplicatesRejected ?? 0);
              cp.semanticDuplicatesRejected =
                Number(cp.semanticDuplicatesRejected || 0) +
                Number((dedupStage?.outputSummary as any)?.semanticDuplicatesRejected ?? 0);
              cp.replacementCount = Number(cp.replacementCount || 0) + passRep;
              cp.topUpRounds = Number(cp.topUpRounds || 0) + passTopUpRounds;
              cp.failureCategory = null;
              cp.errorType = null;
              cp.errorSummary = null;
              cp.recoveryAvailable = false;
              cp.pendingCount = Math.max(0, cp.targetCount - cp.stagedCount);
              cp.apiResponseStatus = '200 OK';
              cp.durationMs = Date.now() - attemptStartMs;
              cp.activeModel = String(
                (genStage?.outputSummary as any)?.model ||
                  (defaults as any)?.model ||
                  providerMeta.model
              );
              cp.provider = String((genStage?.outputSummary as any)?.executingProvider || providerMeta.provider);
              cp.executionStageKey = String((genStage?.outputSummary as any)?.stageExecutionId || providerMeta.stageKey);
              cp.endpoint = (genStage?.outputSummary as any)?.endpoint || providerMeta.endpoint || null;
              cp.requestId = (genStage?.outputSummary as any)?.requestId || cp.requestId || null;
              cp.fallbackProvider = (genStage?.outputSummary as any)?.fallbackProvider ?? null;
              cp.nextRetryStatus = null;
              cp.lastCheckpointAt = new Date().toISOString();
              cp.updatedAt = cp.lastCheckpointAt;
              cp.errorMessage = null;

              const batchFullyFilled = cp.stagedCount >= cp.targetCount;
              cp.status = batchFullyFilled ? 'completed' : 'partial';
              cp.phaseStatus = batchFullyFilled ? 'Completed' : 'Partially Completed';
              cp.checkpointState = batchFullyFilled ? 'BATCH_COMPLETED' : 'QUESTIONS_SAVED';
              passSucceeded = true;

              const agg = aggregateFromCheckpoints();
              await pool.query(
                `UPDATE automation_lesson_tasks
                 SET completed_batches = $2,
                     mcqs_generated = $3,
                     mcqs_verified = $4,
                     mcqs_staged = $5,
                     staged_question_ids_json = $6::jsonb,
                     batch_checkpoints_json = $7::jsonb,
                     last_checkpoint_state = $8,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE task_id = $1`,
                [
                  taskId,
                  agg.doneBatches,
                  agg.gen,
                  agg.ver,
                  agg.stg,
                  JSON.stringify(agg.allStagedIds),
                  JSON.stringify(checkpoints),
                  cp.checkpointState,
                ]
              );
              await this.recomputeJobAggregates(jobId);

              if (batchFullyFilled) {
                batchSucceeded = true;
                await this.appendLog(
                  jobId,
                  taskId,
                  'success',
                  `Completed Batch ${cp.batchNumber}/${totalBatches} for Std ${stdNum} • Unit ${unitNum} • "${lessonTitle}" — ${cp.stagedCount}/${cp.targetCount} staged (${agg.stg}/${targetQuestionCount} total).`,
                  { standardNumber: stdNum, unitNumber: unitNum, lessonTitle, agentName: 'PostgreSQL Staging Review', stageKey: 'postgresql_staging' }
                );
                await this.broadcastLatest(jobId, 'task.batch_completed');
              } else {
                const stillMissing = Math.max(0, cp.targetCount - cp.stagedCount);
                await this.appendLog(
                  jobId,
                  taskId,
                  'warn',
                  `Batch ${cp.batchNumber}/${totalBatches} checkpoint saved: ${cp.stagedCount}/${cp.targetCount} staged (${stillMissing} missing). ${
                    recoveryPass < maxMissingRecoveryPasses
                      ? `Regenerating ONLY the missing ${stillMissing} question(s)...`
                      : 'Preserving partial batch checkpoint.'
                  }`,
                  { standardNumber: stdNum, unitNumber: unitNum, lessonTitle, agentName: providerMeta.agentName, stageKey: providerMeta.stageKey }
                );
                await this.broadcastLatest(jobId, 'task.batch_partial');
              }
              break;
            } else {
              const failedStage = finalSnap.stages.find((s) => s.status === 'FAILED');
              const timedOutStage = finalSnap.stages.find(
                (s) =>
                  /timed?\s*out|504|execution ceiling|idle timeout/i.test(String(s.currentOperation || '')) ||
                  (Array.isArray(s.logs) &&
                    s.logs.some((l) => /timed?\s*out|504|execution ceiling|idle timeout/i.test(String(l.message || ''))))
              );
              const overloadedStage = finalSnap.stages.find(
                (s) =>
                  /\b503\b|overloaded|high demand|\b429\b|rate.?limit/i.test(String(s.currentOperation || '')) ||
                  (Array.isArray(s.logs) &&
                    s.logs.some((l) => /\b503\b|overloaded|high demand|\b429\b|rate.?limit/i.test(String(l.message || ''))))
              );
              const rawReason = failedStage?.errorMessage || finalSnap.rejectionReason || '';
              const isTimeoutOrCeiling =
                /timed?\s*out|504|execution ceiling|idle timeout/i.test(rawReason) || Boolean(timedOutStage);
              const errMsg =
                rawReason ||
                (overloadedStage
                  ? `Batch ${cp.batchNumber} encountered ${providerMeta.agentName} overload/rate-limit during ${overloadedStage.name || overloadedStage.key} — checkpoint preserved, safe to retry`
                  : isTimeoutOrCeiling
                  ? `Batch ${cp.batchNumber} timed out (504) during ${providerMeta.stageKey} (${providerMeta.model}) — checkpoint preserved, safe to resume`
                  : finalSnap.status === 'stopped'
                  ? `Batch ${cp.batchNumber} execution lease expired or worker process terminated — checkpoint preserved, safe to resume`
                  : `Batch ${cp.batchNumber} workflow ended with status "${finalSnap.status}"`);
              const rawErrStageKey = failedStage?.key || timedOutStage?.key || overloadedStage?.key || providerMeta.stageKey;
              const effectiveErrStageKey = rawErrStageKey === 'gemini_mcq_generator' ? providerMeta.stageKey : rawErrStageKey;
              const classifiedStageErr = classifyAutomationError(new Error(errMsg), {
                workflowStatus: finalSnap.status,
                stageKey: effectiveErrStageKey,
                provider: providerMeta.provider,
                workerTerminated: finalSnap.status === 'stopped' && !isTimeoutOrCeiling && !overloadedStage && !ctrl.stopRequested,
                adminStopped: ctrl.stopRequested,
              });
              const wrappedErr: any = new Error(errMsg);
              wrappedErr.errorType = classifiedStageErr.errorType;
              wrappedErr.stageKey = effectiveErrStageKey;
              wrappedErr.provider = providerMeta.provider;
              wrappedErr.modelUsed =
                (failedStage?.outputSummary as any)?.model ||
                cp.activeModel ||
                providerMeta.model;
              wrappedErr.workflowStatus = finalSnap.status;
              throw wrappedErr;
            }
          } catch (err: any) {
            lastBatchErr = err?.message || String(err);
            cp.durationMs = Date.now() - attemptStartMs;
            cp.provider = providerMeta.provider;
            cp.executionStageKey = providerMeta.stageKey;
            cp.failureCategory = classifyFailureCategory(err, err?.stageKey || providerMeta.stageKey, providerMeta.provider);
            const classifiedErr = classifyAutomationError(err, {
              workflowStatus: err?.workflowStatus,
              stageKey: err?.stageKey || providerMeta.stageKey,
              provider: providerMeta.provider,
            });
            cp.errorType = classifiedErr.errorType;
            cp.errorSummary = classifiedErr.userMessage;
            cp.recoveryAvailable = classifiedErr.recoveryAvailable;
            // Check timeout/504 BEFORE 500 and use word boundaries so "45000ms" never misclassifies as 500
            cp.apiResponseStatus = /timed out|timeout|ETIMEDOUT|\b504\b/i.test(lastBatchErr)
              ? '504 TIMEOUT'
              : /\b429\b|rate.?limit|quota/i.test(lastBatchErr)
              ? '429 RATE_LIMITED'
              : /\b503\b|overloaded|high demand/i.test(lastBatchErr)
              ? '503 OVERLOADED'
              : /\b502\b|bad gateway/i.test(lastBatchErr)
              ? '502 BAD_GATEWAY'
              : /\b500\b|internal server error/i.test(lastBatchErr)
              ? '500 SERVER_ERROR'
              : classifiedErr.errorType === 'WORKER_STOPPED'
              ? 'WORKER_STOPPED'
              : classifiedErr.errorType === 'DATABASE_SAVE_FAILED'
              ? 'DB_ERROR'
              : 'ERROR';

            if (
              /SOURCE_CONTENT_MISSING|Source textbook content is missing|No verified lesson PDF content|DRIVE_AUTH_EXPIRED|Google Drive authorization expired|Google Drive is disconnected|Google Drive is not connected|Textbook PDF unavailable/i.test(
                lastBatchErr
              )
            ) {
              isSourceContentMissing = true;
              break;
            }

            const isPermanentNonRetryable =
              err?.retryable === false ||
              /invalid api key|api key not valid|missing.*api key|safety|prohibited_content|permission_denied|invalid_argument|bad request|malformed request|unsupported model|invalid gemini model|invalid model name|\b400\b|\b401\b|\b403\b/i.test(
                lastBatchErr
              );
            const isRecoverable =
              !isPermanentNonRetryable &&
              /\b429\b|rate.?limit|timeout|timed out|ECONNRESET|ETIMEDOUT|\b504\b|\b503\b|\b502\b|\b500\b|overloaded|high demand|service unavailable|deadlock|serialization failure|empty content|invalid json|truncated|0 valid questions|did not return any valid questions/i.test(
                lastBatchErr
              );

            const extractedHttpStatus =
              Number(err?.statusCode || err?.status || 0) ||
              (/\b503\b|overloaded|high demand/i.test(lastBatchErr)
                ? 503
                : /\b429\b|rate.?limit|quota/i.test(lastBatchErr)
                ? 429
                : /\b504\b|timed?\s*out/i.test(lastBatchErr)
                ? 504
                : /\b502\b/i.test(lastBatchErr)
                ? 502
                : /\b500\b/i.test(lastBatchErr)
                ? 500
                : /\b401\b/i.test(lastBatchErr)
                ? 401
                : /\b403\b/i.test(lastBatchErr)
                ? 403
                : /\b400\b/i.test(lastBatchErr)
                ? 400
                : null);
            const retryAfterSecMatch = lastBatchErr.match(/retry[- ]after[:\s=]+(\d+(?:\.\d+)?)/i);
            const retryAfterSeconds =
              typeof err?.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
                ? err.retryAfterSeconds
                : retryAfterSecMatch
                ? Math.ceil(Number(retryAfterSecMatch[1]))
                : undefined;
            const modelForLog = String(
              err?.modelUsed ||
                (cp.activeModel && !/^gemini/i.test(cp.activeModel) ? cp.activeModel : null) ||
                (providerMeta.provider === 'gemini' ? cp.activeModel : null) ||
                (defaults as any)?.model ||
                providerMeta.model
            );
            cp.lastHttpStatus = extractedHttpStatus;
            cp.activeModel = modelForLog;

            const remainingRetryBudgetMs = maxRetryDurationMs - (Date.now() - batchRetryWindowStartedAt);

            if (
              isRecoverable &&
              attempt < maxAttemptsThisPass &&
              remainingRetryBudgetMs > 500 &&
              !ctrl.stopRequested
            ) {
              const baseBackoffMs =
                batchRetryScheduleMs[attempt - 1] ?? batchRetryScheduleMs[batchRetryScheduleMs.length - 1] ?? 40_000;
              const backoffMs = GeminiRetryService.computeRetryDelayMs(
                baseBackoffMs,
                retryAfterSeconds,
                remainingRetryBudgetMs
              );
              const nextRetryAtIso = new Date(Date.now() + backoffMs).toISOString();
              cp.status = 'retrying';
              cp.retryDelayMs = backoffMs;
              cp.nextRetryAt = nextRetryAtIso;
              cp.maxRetryAttempts = maxAttemptsThisPass;
              cp.nextRetryStatus = `Retrying attempt ${attempt + 1}/${maxAttemptsThisPass} in ${Math.max(1, Math.ceil(backoffMs / 1000))}s (HTTP ${extractedHttpStatus || 'ERR'} • ${modelForLog})`;
              cp.errorMessage = lastBatchErr.slice(0, 500);
              cp.updatedAt = new Date().toISOString();
              await pool
                .query(
                  `UPDATE automation_lesson_tasks
                   SET status = 'retrying',
                       batch_checkpoints_json = $2::jsonb,
                       error_details = $3,
                       updated_at = CURRENT_TIMESTAMP
                   WHERE task_id = $1`,
                  [taskId, JSON.stringify(checkpoints), `Retrying Batch ${cp.batchNumber}/${totalBatches} (HTTP ${extractedHttpStatus || 'ERR'}, model ${modelForLog}, delay ${Math.round(backoffMs / 1000)}s): ${lastBatchErr}`.slice(0, 1000)]
                )
                .catch(() => {});
              await this.appendLog(
                jobId,
                taskId,
                'warn',
                `Transient HTTP ${extractedHttpStatus || 'ERR'} on Batch ${cp.batchNumber}/${totalBatches} (model="${modelForLog}", attempt ${attempt}/${maxAttemptsThisPass}, retryDelay=${backoffMs}ms${retryAfterSeconds ? `, Retry-After=${retryAfterSeconds}s` : ''}): ${lastBatchErr.slice(0, 180)}`,
                {
                  standardNumber: stdNum,
                  unitNumber: unitNum,
                  lessonTitle,
                  metadata: {
                    httpStatus: extractedHttpStatus,
                    model: modelForLog,
                    retryDelayMs: backoffMs,
                    retryAfterSeconds: retryAfterSeconds ?? null,
                    attempt,
                    maxAttempts: maxAttemptsThisPass,
                    nextRetryAt: nextRetryAtIso,
                  },
                }
              );
              await this.broadcastLatest(jobId, 'task.batch_retrying');
              await new Promise((r) => setTimeout(r, backoffMs));
              continue;
            }
            console.error(
              `[FullSyllabusAutomation] Batch ${cp.batchNumber}/${totalBatches} exhausted/non-retryable: HTTP=${extractedHttpStatus || 'ERR'} Model="${modelForLog}" Attempt=${attempt}/${maxAttemptsThisPass} Error="${lastBatchErr.slice(0, 260)}"`
            );
            break;
          }
        }

        if (isSourceContentMissing || batchSucceeded || !passSucceeded) {
          break;
        }
        // If pass succeeded partially with 0 new progress on a recovery pass, stop looping
        if (Number(cp.stagedCount || 0) <= currentStagedInBatch) {
          break;
        }
      }

      // If batch achieved partial progress (>0 staged) even though < targetCount, mark as partial (not failed)
      if (!batchSucceeded && Number(cp.stagedCount || 0) > 0) {
        cp.status = 'partial';
        cp.pendingCount = Math.max(0, cp.targetCount - cp.stagedCount);
        cp.updatedAt = new Date().toISOString();
      }

      if (!batchSucceeded && Number(cp.stagedCount || 0) === 0) {
        cp.status = 'failed';
        cp.retryCount += 1;
        cp.pendingCount = cp.targetCount;
        cp.errorMessage = lastBatchErr.slice(0, 500);
        cp.updatedAt = new Date().toISOString();

        const agg = aggregateFromCheckpoints();
        const taskFailureStatus: AutomationTaskStatus = isSourceContentMissing
          ? 'source_content_missing'
          : agg.stg > 0
          ? 'partially_completed'
          : 'failed';
        await pool.query(
          `UPDATE automation_lesson_tasks
           SET status = $9,
               generation_status = CASE WHEN $2 > 0 THEN 'partial' ELSE 'failed' END,
               completed_batches = $2,
               mcqs_generated = $3,
               mcqs_verified = $4,
               mcqs_staged = $5,
               staged_question_ids_json = $6::jsonb,
               batch_checkpoints_json = $7::jsonb,
               shortfall_count = GREATEST(0, target_question_count - $5),
               error_details = $8,
               updated_at = CURRENT_TIMESTAMP
           WHERE task_id = $1`,
          [
            taskId,
            agg.doneBatches,
            agg.gen,
            agg.ver,
            agg.stg,
            JSON.stringify(agg.allStagedIds),
            JSON.stringify(checkpoints),
            `Batch ${cp.batchNumber}/${totalBatches} failed: ${lastBatchErr}`.slice(0, 1000),
            taskFailureStatus,
          ]
        );
        await this.recomputeJobAggregates(jobId);
        await this.appendLog(
          jobId,
          taskId,
          'error',
          `Failed Batch ${cp.batchNumber}/${totalBatches} for Std ${stdNum} • Unit ${unitNum} • "${lessonTitle}": ${lastBatchErr.slice(0, 220)}. Preserved ${agg.doneBatches} completed batch(es) (${agg.stg} staged MCQs).`,
          { standardNumber: stdNum, unitNumber: unitNum, lessonTitle }
        );
        await this.broadcastLatest(jobId, 'task.failed');
        return;
      }

      if (interBatchDelayMs > 0 && i < checkpoints.length - 1 && !ctrl.stopRequested && !ctrl.pauseRequested) {
        await new Promise((r) => setTimeout(r, interBatchDelayMs));
      }
      } finally {
        this.activeBatchLocks.delete(batchLockKey);
        await this.releaseTaskLease(taskId, this.workerId);
      }
    }

    // All batches processed — mark 'completed' ONLY when target is reached; otherwise 'partially_completed'
    const finalAgg = aggregateFromCheckpoints();
    const shortfallCount = Math.max(0, targetQuestionCount - finalAgg.stg);
    const hasIncompleteBatch = checkpoints.some((c) => c.status !== 'completed');
    const finalTaskStatus: AutomationTaskStatus =
      shortfallCount > 0 || hasIncompleteBatch ? 'partially_completed' : 'completed';
    const shortfallReason =
      shortfallCount > 0
        ? `Generated ${finalAgg.stg}/${targetQuestionCount} unique verified MCQs (${shortfallCount} missing). Use Retry Failed Batch or Resume Lesson to recover missing questions.`
        : null;

    await pool.query(
      `UPDATE automation_lesson_tasks
       SET status = $10::varchar,
           current_agent = 'Admin Review & Approval',
           current_stage = 'admin_review',
           generation_status = CASE WHEN $8 > 0 THEN 'partial' ELSE 'completed' END,
           verification_status = 'completed',
           staging_status = 'staged',
           completed_batches = $2,
           mcqs_generated = $3,
           mcqs_verified = $4,
           mcqs_staged = $5,
           staged_question_ids_json = $6::jsonb,
           batch_checkpoints_json = $7::jsonb,
           shortfall_count = $8,
           shortfall_reason = $9,
           completed_at = CASE WHEN $10::varchar = 'completed' THEN CURRENT_TIMESTAMP ELSE completed_at END,
           error_details = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE task_id = $1`,
      [
        taskId,
        finalAgg.doneBatches,
        finalAgg.gen,
        finalAgg.ver,
        finalAgg.stg,
        JSON.stringify(finalAgg.allStagedIds),
        JSON.stringify(checkpoints),
        shortfallCount,
        shortfallReason,
        finalTaskStatus,
      ]
    );

    await this.recomputeJobAggregates(jobId);
    await this.appendLog(
      jobId,
      taskId,
      shortfallCount > 0 ? 'warn' : 'success',
      shortfallCount > 0
        ? `Partially Completed Std ${stdNum} • Unit ${unitNum} • "${lessonTitle}": ${finalAgg.stg}/${targetQuestionCount} verified unique MCQs staged (${shortfallCount} missing).`
        : `Completed Std ${stdNum} • Unit ${unitNum} • "${lessonTitle}" — ${finalAgg.stg}/${targetQuestionCount} verified unique MCQs staged in PostgreSQL across ${totalBatches} batch(es).`,
      { standardNumber: stdNum, unitNumber: unitNum, lessonTitle, agentName: 'PostgreSQL Staging Review', stageKey: 'postgresql_staging' }
    );
    await this.broadcastLatest(jobId, finalTaskStatus === 'completed' ? 'task.completed' : 'task.partial');
  }

  private async waitForChildWorkflowTerminal(
    workflowId: string,
    ctrl: ActiveJobController,
    options?: {
      taskId?: string;
      batchCheckpoint?: AutomationBatchCheckpoint;
      checkpoints?: AutomationBatchCheckpoint[];
      idleTimeoutMs?: number;
      maxDurationMs?: number;
    }
  ): Promise<WorkflowRunSnapshot | null> {
    const envIdle = Number(process.env.AUTOMATION_WORKFLOW_IDLE_TIMEOUT_MS);
    const envMax = Number(process.env.AUTOMATION_WORKFLOW_MAX_DURATION_MS);
    const idleTimeoutMs =
      options?.idleTimeoutMs ??
      (Number.isFinite(envIdle) && envIdle >= 10_000 ? envIdle : 5 * 60 * 1000);
    const maxDurationMs =
      options?.maxDurationMs ??
      (Number.isFinite(envMax) && envMax >= 30_000 ? envMax : 20 * 60 * 1000);

    const start = Date.now();
    let lastActivityMs = start;
    let lastObservedUpdatedAt = '';
    let lastHeartbeatDbWriteMs = 0;

    while (Date.now() - start < maxDurationMs) {
      if (ctrl.stopRequested) {
        await aiWorkflowOrchestratorService.stopWorkflow(workflowId, 'Stopped by Full Syllabus Automation').catch(() => {});
      }
      const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
      if (snap && ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(snap.status)) {
        return snap;
      }

      const now = Date.now();
      const observedUpdatedAt = String(snap?.updatedAt || '');
      if (observedUpdatedAt && observedUpdatedAt !== lastObservedUpdatedAt) {
        lastObservedUpdatedAt = observedUpdatedAt;
        lastActivityMs = now;
      }

      // Refresh worker heartbeat & renew PostgreSQL execution lease every 15s while child workflow is progressing
      if (options?.taskId && now - lastHeartbeatDbWriteMs >= 15_000) {
        lastHeartbeatDbWriteMs = now;
        const hbIso = new Date(now).toISOString();
        if (options.batchCheckpoint) {
          options.batchCheckpoint.lastHeartbeatAt = hbIso;
          options.batchCheckpoint.workerId = this.workerId;
          options.batchCheckpoint.leaseExpiresAt = new Date(now + 90_000).toISOString();
        }
        await this.renewTaskLease(options.taskId, this.workerId, 90_000).catch(() => {});
      }

      if (now - lastActivityMs >= idleTimeoutMs) {
        await aiWorkflowOrchestratorService
          .stopWorkflow(
            workflowId,
            `Lesson workflow idle timeout: no worker heartbeat for ${Math.round(idleTimeoutMs / 1000)}s`
          )
          .catch(() => {});
        return await aiWorkflowOrchestratorService.getWorkflow(workflowId);
      }

      await new Promise((r) => setTimeout(r, 250));
    }

    await aiWorkflowOrchestratorService
      .stopWorkflow(
        workflowId,
        `Lesson workflow exceeded max execution ceiling (${Math.round(maxDurationMs / 1000)}s)`
      )
      .catch(() => {});
    return await aiWorkflowOrchestratorService.getWorkflow(workflowId);
  }

  /**
   * Recomputes `automation_job_progress` (per-standard) and `automation_jobs` totals
   * directly from authoritative `automation_lesson_tasks` rows in PostgreSQL.
   */
  async recomputeJobAggregates(jobId: string): Promise<void> {
    const tasksRes = await pool.query(
      `SELECT standard_number, unit_number, status, mcqs_generated, mcqs_verified, mcqs_staged
       FROM automation_lesson_tasks
       WHERE job_id = $1`,
      [jobId]
    );

    const stdGroups = new Map<
      number,
      {
        unitLessons: Map<number, { total: number; completed: number }>;
        totalLessons: number;
        completedLessons: number;
        failedLessons: number;
        processingLessons: number;
        mcqsGenerated: number;
        mcqsVerified: number;
        mcqsStaged: number;
      }
    >();

    let totalCompleted = 0;
    let totalPending = 0;
    let totalFailed = 0;
    let totalGen = 0;
    let totalVer = 0;
    let totalStaged = 0;

    for (const r of tasksRes.rows) {
      const std = Number(r.standard_number);
      const unit = Number(r.unit_number);
      const st = String(r.status);
      const gen = Number(r.mcqs_generated || 0);
      const ver = Number(r.mcqs_verified || 0);
      const stg = Number(r.mcqs_staged || 0);

      totalGen += gen;
      totalVer += ver;
      totalStaged += stg;
      if (st === 'completed') totalCompleted++;
      else if (st === 'failed') totalFailed++;
      else totalPending++;

      const entry = stdGroups.get(std) || {
        unitLessons: new Map(),
        totalLessons: 0,
        completedLessons: 0,
        failedLessons: 0,
        processingLessons: 0,
        mcqsGenerated: 0,
        mcqsVerified: 0,
        mcqsStaged: 0,
      };
      entry.totalLessons++;
      if (st === 'completed') entry.completedLessons++;
      else if (st === 'failed') entry.failedLessons++;
      else if (st === 'processing') entry.processingLessons++;
      entry.mcqsGenerated += gen;
      entry.mcqsVerified += ver;
      entry.mcqsStaged += stg;

      const uEntry = entry.unitLessons.get(unit) || { total: 0, completed: 0 };
      uEntry.total++;
      if (st === 'completed') uEntry.completed++;
      entry.unitLessons.set(unit, uEntry);

      stdGroups.set(std, entry);
    }

    for (const [stdNum, g] of stdGroups.entries()) {
      let completedUnits = 0;
      for (const u of g.unitLessons.values()) {
        if (u.total > 0 && u.completed === u.total) completedUnits++;
      }
      let stdStatus: AutomationTaskStatus = 'pending';
      if (g.processingLessons > 0) stdStatus = 'processing';
      else if (g.completedLessons === g.totalLessons && g.totalLessons > 0) stdStatus = 'completed';
      else if (g.failedLessons > 0 && g.completedLessons + g.failedLessons === g.totalLessons) stdStatus = 'failed';
      else if (g.completedLessons > 0) stdStatus = 'waiting';

      await pool.query(
        `UPDATE automation_job_progress
         SET status = $3,
             total_units = $4,
             completed_units = $5,
             total_lessons = $6,
             completed_lessons = $7,
             failed_lessons = $8,
             mcqs_generated = $9,
             mcqs_verified = $10,
             mcqs_staged = $11,
             updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1 AND standard_number = $2`,
        [
          jobId,
          stdNum,
          stdStatus,
          g.unitLessons.size,
          completedUnits,
          g.totalLessons,
          g.completedLessons,
          g.failedLessons,
          g.mcqsGenerated,
          g.mcqsVerified,
          g.mcqsStaged,
        ]
      );
    }

    await pool.query(
      `UPDATE automation_jobs
       SET completed_lessons = $2,
           pending_lessons = $3,
           failed_lessons = $4,
           total_mcqs_generated = $5,
           total_mcqs_verified = $6,
           total_mcqs_staged = $7,
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1`,
      [jobId, totalCompleted, totalPending, totalFailed, totalGen, totalVer, totalStaged]
    );
  }

  /**
   * Sets the terminal job status once every lesson task has finished (completed, partially
   * completed, failed, or skipped). Shared by the sequential runner and isolated lesson recovery
   * so a retry never leaves the job stuck in `running`. Never overrides paused/stopped.
   */
  private async finalizeJobIfSettled(jobId: string): Promise<boolean> {
    const openRes = await pool.query(
      `SELECT COUNT(*)::int AS open_count
       FROM automation_lesson_tasks
       WHERE job_id = $1
         AND status IN ('pending', 'recovering', 'resuming', 'processing', 'verifying', 'retrying', 'waiting')`,
      [jobId]
    );
    if (Number(openRes.rows[0]?.open_count || 0) > 0) return false;

    await this.recomputeJobAggregates(jobId);
    const countsRes = await pool.query(
      `SELECT failed_lessons FROM automation_jobs WHERE job_id = $1`,
      [jobId]
    );
    const failedCnt = Number(countsRes.rows[0]?.failed_lessons || 0);
    const finalStatus: AutomationJobStatus = failedCnt > 0 ? 'completed_with_errors' : 'completed';
    const updated = await pool.query(
      `UPDATE automation_jobs
       SET status = $2,
           current_agent = 'Admin Review & Approval',
           current_stage = 'admin_review',
           completed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1 AND status = 'running'
       RETURNING job_id`,
      [jobId, finalStatus]
    );
    if (updated.rows.length === 0) return false; // paused/stopped/queued — leave untouched

    await this.appendLog(
      jobId,
      null,
      failedCnt > 0 ? 'warn' : 'success',
      failedCnt > 0
        ? `Full Syllabus Automation finished with ${failedCnt} failed lesson(s). Retry failed lessons or review staged MCQs.`
        : `Full Syllabus Automation completed! All lessons generated, verified, deduplicated, and staged in PostgreSQL for Admin Review (0 auto-published).`,
      {}
    );
    await this.broadcastLatest(jobId, 'job.completed');
    return true;
  }

  /**
   * Pause: finishes the currently executing safe operation and pauses before starting the next lesson.
   */
  async pauseJob(jobId: string): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();
    const ctrl = this.activeControllers.get(jobId);
    if (ctrl) {
      ctrl.pauseRequested = true;
      await this.appendLog(
        jobId,
        null,
        'info',
        'Pause requested — will finish current lesson safely and pause before starting the next lesson.',
        {}
      );
    } else {
      await pool.query(
        `UPDATE automation_jobs SET status = 'paused', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('running', 'queued')`,
        [jobId]
      );
    }
    const snap = await this.getJobSnapshot(jobId);
    if (!snap) throw new Error('Automation job not found.');
    this.emitJobUpdate(jobId, 'job.pause_requested', snap);
    return snap;
  }

  /**
   * Resume: continues from the exact next pending lesson without regenerating completed lessons.
   */
  async resumeJob(
    jobId: string,
    adminUser: string,
    hooks?: FullSyllabusExecutionHooks
  ): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();
    const jobRes = await pool.query(`SELECT status FROM automation_jobs WHERE job_id = $1`, [jobId]);
    if (jobRes.rows.length === 0) throw new Error('Automation job not found.');

    const existingCtrl = this.activeControllers.get(jobId);
    if (existingCtrl) {
      existingCtrl.pauseRequested = false;
      existingCtrl.stopRequested = false;
      const snap = await this.getJobSnapshot(jobId);
      return snap!;
    }

    await pool.query(
      `UPDATE automation_jobs SET status = 'running', error_details = NULL, updated_at = CURRENT_TIMESTAMP WHERE job_id = $1`,
      [jobId]
    );
    await this.appendLog(
      jobId,
      null,
      'info',
      'Resuming Full Syllabus Automation from the next pending lesson (completed lessons preserved).',
      {}
    );

    const ctrl: ActiveJobController = {
      jobId,
      pauseRequested: false,
      stopRequested: false,
      activeWorkflowId: null,
      hooks,
    };
    this.activeControllers.set(jobId, ctrl);
    ctrl.runningPromise = this.runSequentialQueue(ctrl, adminUser).catch((err) => {
      console.error(`[FullSyllabusAutomation ${jobId}] Resume error:`, err);
    });

    const snap = await this.getJobSnapshot(jobId);
    this.emitJobUpdate(jobId, 'job.resumed', snap!);
    return snap!;
  }

  /**
   * Stop: safely stops the queue and preserves all completed staged work.
   */
  async stopJob(jobId: string): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();
    const ctrl = this.activeControllers.get(jobId);
    if (ctrl) {
      ctrl.stopRequested = true;
      if (ctrl.activeWorkflowId) {
        await aiWorkflowOrchestratorService
          .stopWorkflow(ctrl.activeWorkflowId, 'Stopped by Full Syllabus Automation')
          .catch(() => {});
      }
    }
    await pool.query(
      `UPDATE automation_jobs SET status = 'stopped', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1`,
      [jobId]
    );
    await this.appendLog(jobId, null, 'warn', 'Stop signal received. Preserving all completed staged lessons.', {});
    const snap = await this.getJobSnapshot(jobId);
    if (!snap) throw new Error('Automation job not found.');
    this.emitJobUpdate(jobId, 'job.stopped', snap);
    return snap;
  }

  /**
   * Executes ONLY the specified single lesson task in complete isolation.
   * Never restarts completed lessons, Unit 1/2, or other pending lessons, and uses
   * `activeLessonLocks` to prevent duplicate concurrent executions on repeated clicks.
   */
  private async launchIsolatedSingleTaskRecovery(
    jobId: string,
    taskId: string,
    adminUser: string,
    hooks?: FullSyllabusExecutionHooks
  ): Promise<AutomationJobSnapshot> {
    const lockKey = `${jobId}:${taskId}`;
    if (this.activeLessonLocks.has(lockKey)) {
      throw new Error('Recovery is already running for this lesson. Please wait for it to finish.');
    }

    // Mark ONLY this task as recovering -> resuming (never altering other lessons)
    await pool.query(
      `UPDATE automation_lesson_tasks
       SET status = 'recovering',
           current_agent = 'Recovery Coordinator',
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1 AND task_id = $2`,
      [jobId, taskId]
    );
    // Retry re-opens a terminal job, so reflect RUNNING immediately instead of leaving it completed/completed_with_errors.
    await pool.query(
      `UPDATE automation_jobs
       SET status = 'running', updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1 AND status IN ('completed', 'completed_with_errors', 'failed')`,
      [jobId]
    );
    await this.recomputeJobAggregates(jobId);
    await this.broadcastLatest(jobId, 'task.recovering');

    const isolatedCtrl: ActiveJobController = {
      jobId,
      pauseRequested: false,
      stopRequested: false,
      activeWorkflowId: null,
      runningPromise: undefined,
      hooks,
    };

    const runPromise = (async () => {
      try {
        await pool.query(
          `UPDATE automation_lesson_tasks
           SET status = 'resuming',
               current_agent = 'Checkpoint Loader',
               updated_at = CURRENT_TIMESTAMP
           WHERE job_id = $1 AND task_id = $2`,
          [jobId, taskId]
        );
        await this.broadcastLatest(jobId, 'task.resuming');

        const freshTaskRes = await pool.query(
          `SELECT * FROM automation_lesson_tasks WHERE job_id = $1 AND task_id = $2`,
          [jobId, taskId]
        );
        if (freshTaskRes.rows.length === 0) return;
        await this.executeSingleLessonTask(isolatedCtrl, freshTaskRes.rows[0], adminUser);
      } catch (err: any) {
        console.error(`[FullSyllabusAutomation] Isolated recovery error for ${taskId}:`, err?.message || err);
        await this.appendLog(
          jobId,
          taskId,
          'error',
          `Isolated lesson recovery failed: ${err?.message || err}`,
          {}
        ).catch(() => {});
        // Keep the task terminal so the job can settle instead of staying stuck in `running`.
        await pool.query(
          `UPDATE automation_lesson_tasks
           SET status = CASE WHEN mcqs_staged > 0 THEN 'partially_completed' ELSE 'failed' END,
               error_details = $3,
               updated_at = CURRENT_TIMESTAMP
           WHERE job_id = $1 AND task_id = $2
             AND status IN ('pending', 'recovering', 'resuming', 'processing', 'verifying', 'retrying', 'waiting')`,
          [jobId, taskId, `Isolated lesson recovery failed: ${err?.message || err}`.slice(0, 1000)]
        ).catch(() => {});
      } finally {
        await this.recomputeJobAggregates(jobId).catch(() => {});
        await this.finalizeJobIfSettled(jobId).catch(() => {});
        await this.broadcastLatest(jobId, 'task.recovery_finished').catch(() => {});
      }
    })();

    isolatedCtrl.runningPromise = runPromise;
    // Allow tests to await completion cleanly while HTTP requests return immediately
    if ((hooks as any)?.awaitSingleTask) {
      await runPromise;
    }

    const snap = await this.getJobSnapshot(jobId);
    if (!snap) throw new Error(`Automation job "${jobId}" not found.`);
    return snap;
  }

  /**
   * Retry Failed Batch: retries ONLY failed batch(es) within the selected lesson task,
   * preserving all already-completed batches and never affecting any other lesson.
   */
  async retryFailedBatch(
    jobId: string,
    taskId: string,
    batchNumber: number | undefined,
    adminUser: string,
    hooks?: FullSyllabusExecutionHooks
  ): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT task_id, lesson_title, batch_checkpoints_json, status
       FROM automation_lesson_tasks
       WHERE job_id = $1 AND task_id = $2`,
      [jobId, taskId]
    );
    if (res.rows.length === 0) {
      throw new Error('Specified lesson task was not found in this automation job.');
    }
    const row = res.rows[0];
    if (row.status === 'completed') {
      throw new Error(`Lesson "${row.lesson_title}" is already completed and cannot be reset.`);
    }
    const checkpoints: AutomationBatchCheckpoint[] = Array.isArray(row.batch_checkpoints_json)
      ? row.batch_checkpoints_json
      : [];

    let resetCount = 0;
    const updatedCheckpoints = checkpoints.map((cp) => {
      const matchesBatch = batchNumber == null || Number(cp.batchNumber) === Number(batchNumber);
      if (matchesBatch && (cp.status === 'failed' || cp.status === 'partial' || cp.status === 'retrying')) {
        resetCount += 1;
        return {
          ...cp,
          status: 'pending' as const,
          nextRetryStatus: 'Recovering failed batch from last checkpoint',
          errorMessage: null,
          updatedAt: new Date().toISOString(),
        };
      }
      return cp;
    });

    if (resetCount === 0 && row.status !== 'failed' && row.status !== 'partially_completed' && row.status !== 'retrying') {
      throw new Error(
        batchNumber != null
          ? `Batch #${batchNumber} is not in failed, partial, or retrying state.`
          : 'No failed, partial, or retrying batches found for this lesson task.'
      );
    }

    await pool.query(
      `UPDATE automation_lesson_tasks
       SET status = 'recovering',
           retry_count = retry_count + 1,
           error_details = NULL,
           current_agent = 'Recovery Coordinator',
           current_stage = NULL,
           batch_checkpoints_json = $3::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1 AND task_id = $2`,
      [jobId, taskId, JSON.stringify(updatedCheckpoints)]
    );

    await this.appendLog(
      jobId,
      taskId,
      'info',
      batchNumber != null
        ? `Resuming ONLY Failed Batch #${batchNumber} of lesson "${row.lesson_title}" from saved checkpoint (other lessons & completed batches untouched).`
        : `Resuming ONLY failed batch(es) of lesson "${row.lesson_title}" from saved checkpoint (other lessons untouched).`,
      {}
    );

    return await this.launchIsolatedSingleTaskRecovery(jobId, taskId, adminUser, hooks);
  }

  /**
   * Resume Lesson Task: resumes ONLY the selected interrupted/failed/partial lesson
   * from its exact last saved batch checkpoint without touching any other lesson.
   */
  async resumeLessonTask(
    jobId: string,
    taskId: string,
    adminUser: string,
    hooks?: FullSyllabusExecutionHooks
  ): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT task_id, lesson_title, batch_checkpoints_json, status
       FROM automation_lesson_tasks
       WHERE job_id = $1 AND task_id = $2`,
      [jobId, taskId]
    );
    if (res.rows.length === 0) {
      throw new Error('Specified lesson task was not found in this automation job.');
    }
    const row = res.rows[0];
    if (row.status === 'completed') {
      throw new Error(`Lesson "${row.lesson_title}" is already completed.`);
    }
    const checkpoints: AutomationBatchCheckpoint[] = Array.isArray(row.batch_checkpoints_json)
      ? row.batch_checkpoints_json.map((cp: AutomationBatchCheckpoint) =>
          cp.status === 'completed'
            ? cp
            : {
                ...cp,
                status: 'pending' as const,
                errorMessage: null,
                updatedAt: new Date().toISOString(),
              }
        )
      : [];

    await pool.query(
      `UPDATE automation_lesson_tasks
       SET status = 'recovering',
           retry_count = retry_count + 1,
           error_details = NULL,
           current_agent = 'Recovery Coordinator',
           current_stage = NULL,
           batch_checkpoints_json = $3::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1 AND task_id = $2`,
      [jobId, taskId, JSON.stringify(checkpoints)]
    );

    await this.appendLog(
      jobId,
      taskId,
      'info',
      `Resuming ONLY lesson "${row.lesson_title}" from last saved checkpoint (completed batches & other lessons preserved).`,
      {}
    );

    return await this.launchIsolatedSingleTaskRecovery(jobId, taskId, adminUser, hooks);
  }

  /**
   * Retry Failed Lesson: when `taskId` is provided, retries ONLY that single failed/partial lesson
   * in complete isolation (never restarting other lessons). When `taskId` is omitted, queues all
   * failed lessons and resumes the job loop.
   */
  async retryFailedLesson(
    jobId: string,
    taskId: string | undefined,
    adminUser: string,
    hooks?: FullSyllabusExecutionHooks
  ): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();

    const targetRes = taskId
      ? await pool.query(
          `SELECT task_id, lesson_title, batch_checkpoints_json
           FROM automation_lesson_tasks
           WHERE job_id = $1 AND task_id = $2 AND status IN ('failed', 'partially_completed')`,
          [jobId, taskId]
        )
      : await pool.query(
          `SELECT task_id, lesson_title, batch_checkpoints_json
           FROM automation_lesson_tasks
           WHERE job_id = $1 AND status IN ('failed', 'partially_completed')`,
          [jobId]
        );

    if (targetRes.rows.length === 0) {
      throw new Error(
        taskId ? 'Specified lesson task is not in failed state.' : 'No failed lessons found in this automation job.'
      );
    }

    for (const row of targetRes.rows) {
      const checkpoints: AutomationBatchCheckpoint[] = Array.isArray(row.batch_checkpoints_json)
        ? row.batch_checkpoints_json.map((cp: AutomationBatchCheckpoint) =>
            cp.status === 'failed' || cp.status === 'running'
              ? { ...cp, status: 'pending' as const, errorMessage: null, updatedAt: new Date().toISOString() }
              : cp
          )
        : [];
      await pool.query(
        `UPDATE automation_lesson_tasks
         SET status = $4,
             retry_count = retry_count + 1,
             error_details = NULL,
             current_agent = NULL,
             current_stage = NULL,
             batch_checkpoints_json = $3::jsonb,
             updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1 AND task_id = $2`,
        [jobId, row.task_id, JSON.stringify(checkpoints), taskId ? 'recovering' : 'pending']
      );
    }

    await this.appendLog(
      jobId,
      taskId ?? null,
      'info',
      taskId
        ? `Retrying ONLY failed lesson "${targetRes.rows[0].lesson_title}" from last safe checkpoint (other lessons untouched).`
        : `Queued ${targetRes.rows.length} failed lesson(s) for independent retry (completed lessons & batches preserved).`,
      {}
    );

    if (taskId) {
      return await this.launchIsolatedSingleTaskRecovery(jobId, taskId, adminUser, hooks);
    }

    await this.recomputeJobAggregates(jobId);
    return await this.resumeJob(jobId, adminUser, hooks);
  }

  /**
   * Sync Database: refreshes actual PostgreSQL staging counts for every task in this job.
   */
  async syncDatabaseCounts(jobId: string): Promise<AutomationJobSnapshot> {
    await this.ensureSchema();
    const tasksRes = await pool.query(
      `SELECT task_id, workflow_id, staged_question_ids_json
       FROM automation_lesson_tasks
       WHERE job_id = $1`,
      [jobId]
    );

    for (const row of tasksRes.rows) {
      const ids: number[] = Array.isArray(row.staged_question_ids_json)
        ? row.staged_question_ids_json.map(Number).filter(Number.isFinite)
        : [];
      if (ids.length > 0) {
        const cntRes = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status IN ('staging', 'published')`,
          [ids]
        );
        const liveCnt = Number(cntRes.rows[0]?.cnt || 0);
        await pool.query(
          `UPDATE automation_lesson_tasks SET mcqs_staged = $2, updated_at = CURRENT_TIMESTAMP WHERE task_id = $1`,
          [row.task_id, liveCnt]
        );
      }
    }

    await this.recomputeJobAggregates(jobId);
    await this.appendLog(jobId, null, 'info', 'Synchronized live PostgreSQL staging counts and task statuses.', {});
    const snap = await this.getJobSnapshot(jobId);
    if (!snap) throw new Error('Automation job not found.');
    this.emitJobUpdate(jobId, 'job.synced', snap);
    return snap;
  }

  async getJobSnapshot(jobId: string): Promise<AutomationJobSnapshot | null> {
    await this.ensureSchema();
    const jobRes = await pool.query(`SELECT * FROM automation_jobs WHERE job_id = $1`, [jobId]);
    if (jobRes.rows.length === 0) return null;
    const j = jobRes.rows[0];

    const [progRes, tasksRes, logsRes] = await Promise.all([
      pool.query(
        `SELECT * FROM automation_job_progress WHERE job_id = $1 ORDER BY standard_number ASC`,
        [jobId]
      ),
      pool.query(
        `SELECT * FROM automation_lesson_tasks WHERE job_id = $1 ORDER BY sequence_order ASC`,
        [jobId]
      ),
      pool.query(
        `SELECT * FROM automation_execution_logs WHERE job_id = $1 ORDER BY id DESC LIMIT 120`,
        [jobId]
      ),
    ]);

    const tasks: AutomationLessonTaskRecord[] = tasksRes.rows.map((t: any) => {
      const targetQ = Number(t.target_question_count || j.questions_per_lesson || 50);
      const batchCps: AutomationBatchCheckpoint[] = Array.isArray(t.batch_checkpoints_json)
        ? t.batch_checkpoints_json
        : [];
      return {
        taskId: String(t.task_id),
        jobId: String(t.job_id),
        sequenceOrder: Number(t.sequence_order),
        tnpscGroup: String(t.tnpsc_group),
        subjectSlug: String(t.subject_slug),
        subjectName: String(t.subject_name),
        standardNumber: Number(t.standard_number),
        unitNumber: Number(t.unit_number),
        unitTitle: String(t.unit_title),
        lessonId: t.lesson_id ? String(t.lesson_id) : null,
        lessonNumber: String(t.lesson_number || ''),
        lessonTitle: String(t.lesson_title),
        topics: Array.isArray(t.topics_json) ? t.topics_json : [],
        workflowId: t.workflow_id ? String(t.workflow_id) : null,
        currentAgent: t.current_agent ? String(t.current_agent) : null,
        currentStage: t.current_stage ? String(t.current_stage) : null,
        status: t.status as AutomationTaskStatus,
        generationStatus: String(t.generation_status || 'pending'),
        verificationStatus: String(t.verification_status || 'pending'),
        stagingStatus: String(t.staging_status || 'pending'),
        targetQuestionCount: targetQ,
        totalBatches: Number(t.total_batches || batchCps.length || Math.max(1, Math.ceil(targetQ / AUTOMATION_BATCH_SIZE))),
        completedBatches: Number(t.completed_batches || batchCps.filter((b) => b.status === 'completed').length),
        currentBatch: Number(t.current_batch || 0),
        batchCheckpoints: batchCps,
        shortfallCount: Number(t.shortfall_count || 0),
        shortfallReason: t.shortfall_reason ? String(t.shortfall_reason) : null,
        mcqsGenerated: Number(t.mcqs_generated || 0),
        mcqsVerified: Number(t.mcqs_verified || 0),
        mcqsStaged: Number(t.mcqs_staged || 0),
        stagedQuestionIds: Array.isArray(t.staged_question_ids_json) ? t.staged_question_ids_json.map(Number) : [],
        retryCount: Number(t.retry_count || 0),
        workerId: t.worker_id ? String(t.worker_id) : null,
        leaseExpiresAt: t.lease_expires_at ? new Date(t.lease_expires_at).toISOString() : null,
        lastHeartbeatAt: t.last_heartbeat_at ? new Date(t.last_heartbeat_at).toISOString() : null,
        lastCheckpointState: t.last_checkpoint_state ? (String(t.last_checkpoint_state) as BatchCheckpointState) : null,
        startedAt: t.started_at ? new Date(t.started_at).toISOString() : null,
        completedAt: t.completed_at ? new Date(t.completed_at).toISOString() : null,
        errorDetails: t.error_details ? String(t.error_details) : null,
        updatedAt: new Date(t.updated_at).toISOString(),
      };
    });

    const standards: AutomationStandardProgressRecord[] = progRes.rows.map((p: any) => {
      const totalL = Number(p.total_lessons || 0);
      const compL = Number(p.completed_lessons || 0);
      const failL = Number(p.failed_lessons || 0);
      const procL = tasks.filter((t) => t.standardNumber === Number(p.standard_number) && t.status === 'processing').length;
      return {
        standardNumber: Number(p.standard_number),
        status: p.status as AutomationTaskStatus,
        totalUnits: Number(p.total_units || 0),
        completedUnits: Number(p.completed_units || 0),
        totalLessons: totalL,
        completedLessons: compL,
        failedLessons: failL,
        pendingLessons: Math.max(0, totalL - compL - failL - procL),
        processingLessons: procL,
        mcqsGenerated: Number(p.mcqs_generated || 0),
        mcqsVerified: Number(p.mcqs_verified || 0),
        mcqsStaged: Number(p.mcqs_staged || 0),
        completionPercent: totalL > 0 ? Math.round((compL / totalL) * 100) : 0,
      };
    });

    const totalLessons = Number(j.total_lessons || 0);
    const completedLessons = Number(j.completed_lessons || 0);
    const overallPercent = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

    // Current Standard / Unit / Lesson completion percentages
    const curStdObj = standards.find((s) => s.standardNumber === Number(j.current_standard));
    const standardPercent = curStdObj ? curStdObj.completionPercent : overallPercent;

    const curUnitTasks = tasks.filter(
      (t) => t.standardNumber === Number(j.current_standard) && t.unitNumber === Number(j.current_unit)
    );
    const unitPercent =
      curUnitTasks.length > 0
        ? Math.round((curUnitTasks.filter((t) => t.status === 'completed').length / curUnitTasks.length) * 100)
        : overallPercent;

    const curTask = tasks.find((t) => t.taskId === j.current_task_id);
    const lessonPercent =
      curTask?.status === 'completed'
        ? 100
        : curTask && curTask.totalBatches > 0 && curTask.completedBatches > 0
        ? Math.min(99, Math.round((curTask.completedBatches / curTask.totalBatches) * 100))
        : curTask?.status === 'processing'
        ? Math.max(10, Math.round((curTask.mcqsStaged / Math.max(1, curTask.targetQuestionCount)) * 100))
        : 0;

    const questionsPerLesson = Number(j.questions_per_lesson || j.defaults_json?.questionCount || 50);
    const totalQuestionsTargeted = Number(j.total_questions_targeted || totalLessons * questionsPerLesson);
    const totalGenNum = Number(j.total_mcqs_generated || 0);
    const totalVerNum = Number(j.total_mcqs_verified || 0);
    const totalStgNum = Number(j.total_mcqs_staged || 0);

    const genPercent =
      totalQuestionsTargeted > 0
        ? Math.min(100, Math.round((totalGenNum / totalQuestionsTargeted) * 100))
        : 0;
    const verPercent =
      totalQuestionsTargeted > 0
        ? Math.min(100, Math.round((totalVerNum / totalQuestionsTargeted) * 100))
        : 0;
    const stgPercent =
      totalQuestionsTargeted > 0
        ? Math.min(100, Math.round((totalStgNum / totalQuestionsTargeted) * 100))
        : 0;

    const logs: AutomationExecutionLogRecord[] = logsRes.rows.reverse().map((l: any) => ({
      id: Number(l.id),
      jobId: String(l.job_id),
      taskId: l.task_id ? String(l.task_id) : null,
      level: l.level as any,
      standardNumber: l.standard_number != null ? Number(l.standard_number) : null,
      unitNumber: l.unit_number != null ? Number(l.unit_number) : null,
      lessonTitle: l.lesson_title ? String(l.lesson_title) : null,
      agentName: l.agent_name ? String(l.agent_name) : null,
      stageKey: l.stage_key ? String(l.stage_key) : null,
      message: String(l.message),
      createdAt: new Date(l.created_at).toISOString(),
    }));

    return {
      jobId: String(j.job_id),
      tnpscGroup: String(j.tnpsc_group),
      tnpscGroupLabel: String(j.tnpsc_group_label),
      subjectSlug: String(j.subject_slug),
      subjectName: String(j.subject_name),
      selectedStandard: j.selected_standard != null ? Number(j.selected_standard) : null,
      questionsPerLesson,
      totalQuestionsTargeted,
      currentBatch: Number(j.current_batch || 0),
      totalBatchesInLesson: Number(j.total_batches_in_lesson || Math.max(1, Math.ceil(questionsPerLesson / AUTOMATION_BATCH_SIZE))),
      status: j.status as AutomationJobStatus,
      currentStandard: j.current_standard != null ? Number(j.current_standard) : null,
      currentUnit: j.current_unit != null ? Number(j.current_unit) : null,
      currentUnitTitle: j.current_unit_title ? String(j.current_unit_title) : null,
      currentLesson: j.current_lesson ? String(j.current_lesson) : null,
      currentTaskId: j.current_task_id ? String(j.current_task_id) : null,
      currentWorkflowId: j.current_workflow_id ? String(j.current_workflow_id) : null,
      currentAgent: j.current_agent ? String(j.current_agent) : null,
      currentStage: j.current_stage ? String(j.current_stage) : null,
      totalStandards: Number(j.total_standards || 0),
      totalUnits: Number(j.total_units || 0),
      totalLessons,
      completedLessons,
      pendingLessons: Number(j.pending_lessons || 0),
      failedLessons: Number(j.failed_lessons || 0),
      totalMcqsGenerated: totalGenNum,
      totalMcqsVerified: totalVerNum,
      totalMcqsStaged: totalStgNum,
      progress: {
        overallPercent,
        standardPercent,
        unitPercent,
        lessonPercent,
        generationPercent: genPercent,
        verificationPercent: verPercent,
        stagingPercent: stgPercent,
      },
      defaults: (j.defaults_json || {
        questionCount: questionsPerLesson,
        language: 'english',
        difficulty: 'Mixed',
        provider: 'gemini',
      }) as AutomationJobSnapshot['defaults'],
      standards,
      tasks,
      logs,
      createdBy: String(j.created_by || 'admin'),
      startedAt: new Date(j.started_at).toISOString(),
      completedAt: j.completed_at ? new Date(j.completed_at).toISOString() : null,
      updatedAt: new Date(j.updated_at).toISOString(),
      errorDetails: j.error_details ? String(j.error_details) : null,
    };
  }

  async listJobs(limit = 20): Promise<AutomationJobSummary[]> {
    await this.ensureSchema();
    const res = await pool.query(
      `SELECT * FROM automation_jobs ORDER BY updated_at DESC LIMIT $1`,
      [Math.min(50, Math.max(1, limit))]
    );
    return res.rows.map((j: any) => {
      const totalL = Number(j.total_lessons || 0);
      const compL = Number(j.completed_lessons || 0);
      const qPerLesson = Number(j.questions_per_lesson || j.defaults_json?.questionCount || 50);
      return {
        jobId: String(j.job_id),
        tnpscGroup: String(j.tnpsc_group),
        tnpscGroupLabel: String(j.tnpsc_group_label),
        subjectSlug: String(j.subject_slug),
        subjectName: String(j.subject_name),
        selectedStandard: j.selected_standard != null ? Number(j.selected_standard) : null,
        questionsPerLesson: qPerLesson,
        totalQuestionsTargeted: Number(j.total_questions_targeted || totalL * qPerLesson),
        status: j.status as AutomationJobStatus,
        totalStandards: Number(j.total_standards || 0),
        totalUnits: Number(j.total_units || 0),
        totalLessons: totalL,
        completedLessons: compL,
        failedLessons: Number(j.failed_lessons || 0),
        totalMcqsStaged: Number(j.total_mcqs_staged || 0),
        overallPercent: totalL > 0 ? Math.round((compL / totalL) * 100) : 0,
        startedAt: new Date(j.started_at).toISOString(),
        updatedAt: new Date(j.updated_at).toISOString(),
        completedAt: j.completed_at ? new Date(j.completed_at).toISOString() : null,
      };
    });
  }

  async getLatestJob(): Promise<AutomationJobSnapshot | null> {
    await this.ensureSchema();
    const res = await pool.query(`SELECT job_id FROM automation_jobs ORDER BY updated_at DESC LIMIT 1`);
    if (res.rows.length === 0) return null;
    return await this.getJobSnapshot(String(res.rows[0].job_id));
  }

  subscribe(jobId: string, listener: (evt: Record<string, unknown>) => void): () => void {
    const channel = `job:${jobId}`;
    this.bus.on(channel, listener);
    return () => {
      this.bus.off(channel, listener);
    };
  }

  subscribeAll(listener: (evt: Record<string, unknown>) => void): () => void {
    this.bus.on('job:*', listener);
    return () => {
      this.bus.off('job:*', listener);
    };
  }

  private async appendLog(
    jobId: string,
    taskId: string | null,
    level: 'info' | 'success' | 'warn' | 'error',
    message: string,
    meta: {
      standardNumber?: number | null;
      unitNumber?: number | null;
      lessonTitle?: string | null;
      agentName?: string | null;
      stageKey?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  ): Promise<void> {
    await pool
      .query(
        `INSERT INTO automation_execution_logs (
           job_id, task_id, level, standard_number, unit_number, lesson_title, agent_name, stage_key, message, metadata_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [
          jobId,
          taskId,
          level,
          meta.standardNumber ?? null,
          meta.unitNumber ?? null,
          meta.lessonTitle ?? null,
          meta.agentName ?? null,
          meta.stageKey ?? null,
          message,
          JSON.stringify(meta.metadata ?? {}),
        ]
      )
      .catch(() => {});
  }

  private async broadcastLatest(jobId: string, eventType: string): Promise<void> {
    const snap = await this.getJobSnapshot(jobId).catch(() => null);
    if (snap) {
      this.emitJobUpdate(jobId, eventType, snap);
    }
  }

  private emitJobUpdate(jobId: string, eventType: string, job: AutomationJobSnapshot): void {
    const payload = {
      eventType,
      jobId,
      job,
      timestamp: new Date().toISOString(),
    };
    this.bus.emit(`job:${jobId}`, payload);
    this.bus.emit('job:*', payload);
  }
}

export const fullSyllabusAutomationService = new FullSyllabusAutomationService();
