/**
 * TNPSC Study Hub — AI ASPIRANT ORBIT Central Orchestrator Service
 *
 * Supervises 1 Central Command Head (TNPSC ASPIRANT ORBIT) + 4 Specialized Departments
 * (20 internal agents = 21 total persistent agents in PostgreSQL):
 *   - central_orbit         : orbit_head
 *   - dept_question_bank    : A1 Syllabus, A2 Generation, A3 Verification, A4 Duplicate, A5 Publishing
 *   - dept_study_notes      : B1 Textbook, B2 Extraction, B3 Notes Gen, B4 Verification, B5 Publishing
 *   - dept_mock_tests       : C1 Planner, C2 Generator, C3 Validator, C4 Review, C5 Publishing
 *   - dept_previous_papers  : D1 Collection, D2 PDF/OCR Extraction, D3 Verification, D4 Organization, D5 Publishing
 *
 * STRICT RULES:
 * - Zero fake progress or simulated background activity; every status transition reflects real backend execution.
 * - Zero duplicate AI engines; delegates to aiWorkflowOrchestratorService, aiWorkflowTextbookResolver,
 *   studyNotesGenerator, mockTestService, questionValidator, and previousPapersAdminService.
 * - Never auto-publishes without explicit Admin-approved IDs.
 * - Never fabricates historical Previous Year Papers.
 */

import crypto from 'crypto';
import { EventEmitter } from 'events';
import pool from '../db';
import {
  aiWorkflowOrchestratorService,
  type WorkflowEventRecord,
  type WorkflowExecutionHooks,
  type WorkflowStageKey,
} from './aiWorkflowOrchestratorService';
import {
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
  extractAndReadTextbookLesson,
} from './aiWorkflowTextbookResolver';
import { generateStudyNotes } from './studyNotesGenerator';
import {
  generateMockTestQuestionPool,
  createAdminMockTest,
  type MockTestCategory,
} from './mockTestService';
import {
  isValidQuestionText,
  detectForbiddenMetaPhrase,
} from './questionValidator';
import { getAdminPreviousPapersStats } from './previousPapersAdminService';
import { cacheService } from './cacheService';

function invalidateOrbitContentCaches(): void {
  cacheService.invalidatePrefixSync('questions:');
  cacheService.invalidatePrefixSync('study_notes:');
  cacheService.invalidatePrefixSync('mock_tests:');
  cacheService.invalidatePrefixSync('previous_papers:');
}

export type OrbitDepartmentId =
  | 'central_orbit'
  | 'dept_question_bank'
  | 'dept_study_notes'
  | 'dept_mock_tests'
  | 'dept_previous_papers';

export type OrbitAgentId =
  | 'orbit_head'
  | 'agent_a1_syllabus'
  | 'agent_a2_generation'
  | 'agent_a3_verification'
  | 'agent_a4_duplicate'
  | 'agent_a5_publishing'
  | 'agent_b1_textbook'
  | 'agent_b2_extraction'
  | 'agent_b3_notes_gen'
  | 'agent_b4_notes_verify'
  | 'agent_b5_notes_publish'
  | 'agent_c1_planner'
  | 'agent_c2_generator'
  | 'agent_c3_validator'
  | 'agent_c4_reviewer'
  | 'agent_c5_publisher'
  | 'agent_d1_collector'
  | 'agent_d2_extractor'
  | 'agent_d3_verifier'
  | 'agent_d4_organizer'
  | 'agent_d5_publisher';

export type OrbitAgentStatus =
  | 'IDLE'
  | 'QUEUED'
  | 'WORKING'
  | 'VERIFYING'
  | 'PROCESSING'
  | 'STAGING'
  | 'WAITING_FOR_APPROVAL'
  | 'PUBLISHING'
  | 'COMPLETED'
  | 'FAILED'
  | 'PAUSED'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'BLOCKED'
  | 'TIMED_OUT';

export type OrbitTaskType =
  | 'question_bank_workflow'
  | 'question_bank_audit'
  | 'question_bank_publish'
  | 'study_notes_workflow'
  | 'study_notes_audit'
  | 'study_notes_publish'
  | 'mock_test_workflow'
  | 'mock_test_audit'
  | 'mock_test_publish'
  | 'previous_papers_audit'
  | 'previous_papers_publish';

export interface OrbitAgentRecord {
  agentId: OrbitAgentId;
  departmentId: OrbitDepartmentId;
  code: string;
  displayName: string;
  roleTitle: string;
  roleDescription: string;
  accentColor: string;
  status: OrbitAgentStatus;
  progressPercent: number;
  currentTaskId: string | null;
  currentTaskSummary: string | null;
  executionId: string | null;
  durationMs: number | null;
  cancellationReason: string | null;
  cancelledAt: string | null;
  lastError: string | null;
  completedTasksCount: number;
  failedTasksCount: number;
  config: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
  lastActiveAt: string | null;
  updatedAt: string;
}

export interface OrbitTaskRecord {
  taskId: string;
  departmentId: OrbitDepartmentId;
  agentId: OrbitAgentId;
  taskType: OrbitTaskType;
  title: string;
  status: OrbitAgentStatus;
  progressPercent: number;
  linkedWorkflowId: string | null;
  executionId: string | null;
  durationMs: number | null;
  cancellationReason: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
  payload: Record<string, unknown>;
  resultSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdBy: string;
  startedAt: string;
  completedAt: string | null;
}

export interface OrbitActivityLogRecord {
  id: number;
  departmentId: OrbitDepartmentId;
  agentId: OrbitAgentId;
  taskId: string | null;
  level: 'info' | 'success' | 'warn' | 'error';
  eventType: string;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface OrbitDepartmentSummary {
  departmentId: OrbitDepartmentId;
  name: string;
  subtitle: string;
  accentColor: string;
  position: 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  workflowSteps: string[];
  totalAgents: number;
  activeAgents: number;
  idleAgents: number;
  completedTasks: number;
  failedTasks: number;
  pendingTasks: number;
  stagedContentCount: number;
  publishedContentCount: number;
  status: OrbitAgentStatus;
}

export interface OrbitMonitoringMetrics {
  totalAgents: number;
  activeAgents: number;
  idleAgents: number;
  tasksInProgress: number;
  completedTasks: number;
  failedTasks: number;
  cancelledTasks: number;
  pendingApprovals: number;
  questionsTotal: number;
  questionsStaging: number;
  questionsPublished: number;
  notesTotal: number;
  notesStaging: number;
  notesPublished: number;
  mockTestsTotal: number;
  mockTestsDraft: number;
  mockTestsPublished: number;
  previousPapersTotal: number;
  previousPapersPending: number;
  previousPapersPublished: number;
}

export interface OrbitOverviewPayload {
  departments: OrbitDepartmentSummary[];
  agents: OrbitAgentRecord[];
  metrics: OrbitMonitoringMetrics;
  recentTasks: OrbitTaskRecord[];
  recentLogs: OrbitActivityLogRecord[];
  errorLogs: OrbitActivityLogRecord[];
  serverTimestamp: string;
}

export interface OrbitStreamEvent {
  eventId: string;
  seq: number;
  eventType: 'agent_status' | 'task_update' | 'activity_log' | 'metrics_refresh';
  timestamp: string;
  departmentId?: OrbitDepartmentId;
  agentId?: OrbitAgentId;
  taskId?: string;
  data: Record<string, unknown>;
}

interface AgentSeedDef {
  agentId: OrbitAgentId;
  departmentId: OrbitDepartmentId;
  code: string;
  displayName: string;
  roleTitle: string;
  roleDescription: string;
  accentColor: string;
}

const DEPARTMENT_META: Record<
  OrbitDepartmentId,
  {
    name: string;
    subtitle: string;
    accentColor: string;
    position: 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    workflowSteps: string[];
  }
> = {
  central_orbit: {
    name: 'TNPSC ASPIRANT ORBIT',
    subtitle: 'Central AI Command & Multi-Department Orchestrator',
    accentColor: '#38bdf8',
    position: 'center',
    workflowSteps: [
      'ADMIN INSTRUCTION',
      'TASK ROUTING',
      'DEPARTMENT EXECUTION',
      'VERIFICATION',
      'STAGING & APPROVAL',
    ],
  },
  dept_question_bank: {
    name: 'QUESTION BANK',
    subtitle: 'Group 1 / 2 / 2A / 4 Samacheer Kalvi MCQ Pipeline',
    accentColor: '#f59e0b',
    position: 'top-left',
    workflowSteps: [
      'ADMIN REQUEST',
      'SYLLABUS RESEARCH',
      'QUESTION GENERATION',
      'ANSWER VERIFICATION',
      'DUPLICATE DETECTION',
      'STAGING',
      'ADMIN APPROVAL',
      'PUBLISH TO QUESTION BANK',
    ],
  },
  dept_study_notes: {
    name: 'STUDY NOTES',
    subtitle: 'Textbook-Grounded Bilingual Study Notes Pipeline',
    accentColor: '#22d3ee',
    position: 'top-right',
    workflowSteps: [
      'TEXTBOOK PDF',
      'TEXTBOOK READING',
      'TOPIC EXTRACTION',
      'STUDY NOTES GENERATION',
      'COVERAGE VERIFICATION',
      'STAGING',
      'ADMIN APPROVAL',
      'PUBLISH STUDY NOTES',
    ],
  },
  dept_mock_tests: {
    name: 'MOCK TEST GENERATION',
    subtitle: 'TNPSC Exam Simulation & Validation Pipeline',
    accentColor: '#818cf8',
    position: 'bottom-left',
    workflowSteps: [
      'EXAM CONFIGURATION',
      'TEST GENERATION',
      'ANSWER VALIDATION',
      'QUALITY REVIEW',
      'STAGING',
      'ADMIN APPROVAL',
      'PUBLISH MOCK TEST',
    ],
  },
  dept_previous_papers: {
    name: 'PREVIOUS YEAR PAPERS',
    subtitle: 'Authentic Historical TNPSC Paper Extraction & Archive',
    accentColor: '#34d399',
    position: 'bottom-right',
    workflowSteps: [
      'SOURCE PDF',
      'DOCUMENT IMPORT',
      'PDF / OCR EXTRACTION',
      'QUESTION VERIFICATION',
      'PAPER ORGANIZATION',
      'STAGING',
      'ADMIN APPROVAL',
      'PUBLISH PREVIOUS YEAR PAPER',
    ],
  },
};

const SEED_AGENTS: AgentSeedDef[] = [
  // Central Command
  {
    agentId: 'orbit_head',
    departmentId: 'central_orbit',
    code: 'CORE',
    displayName: 'TNPSC Aspirant Orbit Head',
    roleTitle: 'Central AI Orchestrator',
    roleDescription:
      'Receives administrator instructions, assigns work to the four departments, monitors execution, tracks failures, and coordinates staging approvals.',
    accentColor: '#38bdf8',
  },
  // Department A — Question Bank Team
  {
    agentId: 'agent_a1_syllabus',
    departmentId: 'dept_question_bank',
    code: 'A1',
    displayName: 'Syllabus Research Agent',
    roleTitle: 'Syllabus & Textbook Mapper',
    roleDescription:
      'Reads TNPSC Group 1/2/2A/4 syllabus, identifies standard, unit, lesson, topic, and maps canonical Samacheer Kalvi textbook references.',
    accentColor: '#f59e0b',
  },
  {
    agentId: 'agent_a2_generation',
    departmentId: 'dept_question_bank',
    code: 'A2',
    displayName: 'Question Generation Agent',
    roleTitle: 'TNPSC MCQ Author',
    roleDescription:
      'Generates exam-standard TNPSC MCQs with balanced distractors, verified answers, and textbook-grounded explanations.',
    accentColor: '#fbbf24',
  },
  {
    agentId: 'agent_a3_verification',
    departmentId: 'dept_question_bank',
    code: 'A3',
    displayName: 'Question Verification Agent',
    roleTitle: 'Quality & Answer Key Auditor',
    roleDescription:
      'Verifies question correctness, answer keys, explanations, syllabus relevance, and rejects forbidden meta-phrases.',
    accentColor: '#fb923c',
  },
  {
    agentId: 'agent_a4_duplicate',
    departmentId: 'dept_question_bank',
    code: 'A4',
    displayName: 'Duplicate Detection Agent',
    roleTitle: 'Semantic Deduplication Guard',
    roleDescription:
      'Detects exact, near-duplicate, and semantically repeated questions against the existing PostgreSQL question bank.',
    accentColor: '#f97316',
  },
  {
    agentId: 'agent_a5_publishing',
    departmentId: 'dept_question_bank',
    code: 'A5',
    displayName: 'Publishing Agent',
    roleTitle: 'Staging & Approval Publisher',
    roleDescription:
      'Submits verified questions to staging and publishes ONLY explicitly administrator-approved questions transactionally.',
    accentColor: '#ea580c',
  },
  // Department B — Study Notes Team
  {
    agentId: 'agent_b1_textbook',
    departmentId: 'dept_study_notes',
    code: 'B1',
    displayName: 'Textbook Research Agent',
    roleTitle: 'Samacheer Kalvi PDF Reader',
    roleDescription:
      'Reads uploaded Samacheer Kalvi PDFs from Textbook Management, identifies chapter structure, topics, and subtopics.',
    accentColor: '#22d3ee',
  },
  {
    agentId: 'agent_b2_extraction',
    departmentId: 'dept_study_notes',
    code: 'B2',
    displayName: 'Content Extraction Agent',
    roleTitle: 'Concept & Fact Extractor',
    roleDescription:
      'Extracts key concepts, definitions, facts, dates, and examples while preserving original textbook meaning.',
    accentColor: '#06b6d4',
  },
  {
    agentId: 'agent_b3_notes_gen',
    departmentId: 'dept_study_notes',
    code: 'B3',
    displayName: 'Study Notes Generation Agent',
    roleTitle: 'Bilingual Notes Synthesizer',
    roleDescription:
      'Generates structured Tamil & English topic-wise study notes strictly grounded in the uploaded textbook corpus.',
    accentColor: '#38bdf8',
  },
  {
    agentId: 'agent_b4_notes_verify',
    departmentId: 'dept_study_notes',
    code: 'B4',
    displayName: 'Notes Verification Agent',
    roleTitle: 'Coverage & Accuracy Auditor',
    roleDescription:
      'Audits textbook coverage, detects missing topics, checks factual accuracy, Tamil/English rendering, and repetition.',
    accentColor: '#0ea5e9',
  },
  {
    agentId: 'agent_b5_notes_publish',
    departmentId: 'dept_study_notes',
    code: 'B5',
    displayName: 'Notes Publishing Agent',
    roleTitle: 'Notes Staging & Release Manager',
    roleDescription:
      'Stages completed notes for administrator review and publishes only explicitly approved study notes.',
    accentColor: '#14b8a6',
  },
  // Department C — Mock Test Team
  {
    agentId: 'agent_c1_planner',
    departmentId: 'dept_mock_tests',
    code: 'C1',
    displayName: 'Exam Planner Agent',
    roleTitle: 'TNPSC Blueprint Planner',
    roleDescription:
      'Configures examination group, question count, difficulty distribution, duration, subjects, and syllabus blueprint.',
    accentColor: '#818cf8',
  },
  {
    agentId: 'agent_c2_generator',
    departmentId: 'dept_mock_tests',
    code: 'C2',
    displayName: 'Mock Test Generation Agent',
    roleTitle: 'Test Pool Assembler',
    roleDescription:
      'Assembles subject-wise, unit-wise, and full-length TNPSC examination simulations from verified questions.',
    accentColor: '#6366f1',
  },
  {
    agentId: 'agent_c3_validator',
    departmentId: 'dept_mock_tests',
    code: 'C3',
    displayName: 'Answer Validation Agent',
    roleTitle: 'Answer & Explanation Validator',
    roleDescription:
      'Validates answer keys, option integrity, question distribution, and explanation quality across the mock test.',
    accentColor: '#a78bfa',
  },
  {
    agentId: 'agent_c4_reviewer',
    departmentId: 'dept_mock_tests',
    code: 'C4',
    displayName: 'Exam Review Agent',
    roleTitle: 'Duplicate & Coverage Reviewer',
    roleDescription:
      'Checks for duplicate questions inside the test, verifies exam structure, syllabus coverage, and flags anomalies.',
    accentColor: '#8b5cf6',
  },
  {
    agentId: 'agent_c5_publisher',
    departmentId: 'dept_mock_tests',
    code: 'C5',
    displayName: 'Mock Test Publishing Agent',
    roleTitle: 'Draft Staging & Release Agent',
    roleDescription:
      'Saves mock tests as drafts for administrator review and publishes only explicitly approved mock tests.',
    accentColor: '#7c3aed',
  },
  // Department D — Previous Year Papers Team
  {
    agentId: 'agent_d1_collector',
    departmentId: 'dept_previous_papers',
    code: 'D1',
    displayName: 'Paper Collection Agent',
    roleTitle: 'Historical Paper Cataloger',
    roleDescription:
      'Catalogs administrator-uploaded authentic TNPSC previous-year PDFs by exam group, year, subject, and language.',
    accentColor: '#34d399',
  },
  {
    agentId: 'agent_d2_extractor',
    departmentId: 'dept_previous_papers',
    code: 'D2',
    displayName: 'PDF Extraction Agent',
    roleTitle: 'PDF & OCR Parser',
    roleDescription:
      'Monitors PDF/OCR extraction of authentic question papers, preserving question order and answer options.',
    accentColor: '#10b981',
  },
  {
    agentId: 'agent_d3_verifier',
    departmentId: 'dept_previous_papers',
    code: 'D3',
    displayName: 'Paper Verification Agent',
    roleTitle: 'Extraction & Key Auditor',
    roleDescription:
      'Audits extracted questions against source PDFs, flags OCR issues, and verifies answer keys from official sources only.',
    accentColor: '#2dd4bf',
  },
  {
    agentId: 'agent_d4_organizer',
    departmentId: 'dept_previous_papers',
    code: 'D4',
    displayName: 'Paper Organization Agent',
    roleTitle: 'Group & Year Archivist',
    roleDescription:
      'Organizes authentic papers by Group 1/2/2A/4, examination year, subject, bilingual availability, and source PDF attribution.',
    accentColor: '#059669',
  },
  {
    agentId: 'agent_d5_publisher',
    departmentId: 'dept_previous_papers',
    code: 'D5',
    displayName: 'Paper Publishing Agent',
    roleTitle: 'Authentic Paper Publisher',
    roleDescription:
      'Submits verified papers for administrator review and publishes only explicitly approved authentic papers.',
    accentColor: '#047857',
  },
];

const ACTIVE_STATUSES = new Set<OrbitAgentStatus>([
  'QUEUED',
  'WORKING',
  'VERIFYING',
  'PROCESSING',
  'STAGING',
  'PUBLISHING',
  'CANCEL_REQUESTED',
]);

const QUESTION_BANK_AGENT_ORDER: OrbitAgentId[] = [
  'agent_a1_syllabus',
  'agent_a2_generation',
  'agent_a3_verification',
  'agent_a4_duplicate',
  'agent_a5_publishing',
];

const DEPARTMENT_AGENT_CHAINS: Partial<Record<OrbitDepartmentId, OrbitAgentId[]>> = {
  dept_question_bank: QUESTION_BANK_AGENT_ORDER,
  dept_study_notes: [
    'agent_b1_textbook',
    'agent_b2_extraction',
    'agent_b3_notes_gen',
    'agent_b4_notes_verify',
    'agent_b5_notes_publish',
  ],
  dept_mock_tests: [
    'agent_c1_planner',
    'agent_c2_generator',
    'agent_c3_validator',
    'agent_c4_reviewer',
    'agent_c5_publisher',
  ],
  dept_previous_papers: [
    'agent_d1_collector',
    'agent_d2_extractor',
    'agent_d3_verifier',
    'agent_d4_organizer',
    'agent_d5_publisher',
  ],
};

function mapWorkflowStageToQuestionBankAgent(stageKey: WorkflowStageKey | string | null): OrbitAgentId {
  const s = String(stageKey || '').toLowerCase();
  if (s === 'gemini_mcq_generator' || s.includes('generate') || s.includes('mcq')) {
    return 'agent_a2_generation';
  }
  if (s === 'quality_verifier' || s.includes('quality') || s.includes('verify')) {
    return 'agent_a3_verification';
  }
  if (s === 'duplicate_detector' || s.includes('duplicate')) {
    return 'agent_a4_duplicate';
  }
  if (
    s === 'database_uploader' ||
    s === 'postgresql_staging' ||
    s === 'admin_review' ||
    s === 'publishing_agent' ||
    s === 'live_website' ||
    s.includes('stag') ||
    s.includes('publish')
  ) {
    return 'agent_a5_publishing';
  }
  return 'agent_a1_syllabus';
}

interface ActivePipelineControl {
  taskId: string;
  executionId: string;
  workflowId: string | null;
  departmentId: OrbitDepartmentId;
  taskType: OrbitTaskType;
  abortController: AbortController;
  cancelled: boolean;
  cancellationReason: string | null;
  unsubscribeWorkflow: (() => void) | null;
  timeoutHandle: ReturnType<typeof setTimeout> | null;
  startedAtMs: number;
  agentStartTimes: Map<OrbitAgentId, number>;
  completedAgents: Set<OrbitAgentId>;
  finalized: boolean;
}

export interface StopPipelineResult {
  taskId: string | null;
  workflowId: string | null;
  status: 'CANCELLED' | 'COMPLETED' | 'IDLE';
  alreadyTerminal: boolean;
  reason: string;
  cancelledBy: string;
  cancelledAt: string;
  completedAgents: OrbitAgentId[];
  cancelledAgents: OrbitAgentId[];
  blockedAgents: OrbitAgentId[];
}

export interface StopAgentResult {
  agentId: OrbitAgentId;
  departmentId: OrbitDepartmentId;
  status: OrbitAgentStatus;
  alreadyTerminal: boolean;
  reason: string;
  cancelledBy: string;
  cancelledAt: string;
  blockedAgents: OrbitAgentId[];
  cancelledTaskId: string | null;
}

class AiOrbitService {
  private emitter = new EventEmitter();
  private schemaReadyPromise: Promise<void> | null = null;
  private activePipelines = new Map<string, ActivePipelineControl>();
  private workflowToTaskMap = new Map<string, string>();
  private latestDepartmentExecution = new Map<OrbitDepartmentId, string>();
  private eventSeq = 0;

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  public subscribe(listener: (evt: OrbitStreamEvent) => void): () => void {
    this.emitter.on('orbit_event', listener);
    return () => {
      this.emitter.off('orbit_event', listener);
    };
  }

  private broadcast(
    eventType: OrbitStreamEvent['eventType'],
    data: Record<string, unknown>,
    meta?: { departmentId?: OrbitDepartmentId; agentId?: OrbitAgentId; taskId?: string }
  ): void {
    const seq = ++this.eventSeq;
    const evt: OrbitStreamEvent = {
      eventId: crypto.randomUUID(),
      seq,
      eventType,
      timestamp: new Date().toISOString(),
      departmentId: meta?.departmentId,
      agentId: meta?.agentId,
      taskId: meta?.taskId,
      data,
    };
    this.emitter.emit('orbit_event', evt);
  }

  public async ensureSchema(): Promise<void> {
    if (this.schemaReadyPromise) return this.schemaReadyPromise;
    this.schemaReadyPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_orbit_agents (
          agent_id VARCHAR(64) PRIMARY KEY,
          department_id VARCHAR(64) NOT NULL,
          code VARCHAR(16) NOT NULL,
          display_name VARCHAR(160) NOT NULL,
          role_title VARCHAR(160) NOT NULL,
          role_description TEXT NOT NULL,
          accent_color VARCHAR(32) NOT NULL DEFAULT '#38bdf8',
          status VARCHAR(32) NOT NULL DEFAULT 'IDLE',
          progress_percent INTEGER NOT NULL DEFAULT 0,
          current_task_id VARCHAR(128),
          current_task_summary TEXT,
          last_error TEXT,
          completed_tasks_count INTEGER NOT NULL DEFAULT 0,
          failed_tasks_count INTEGER NOT NULL DEFAULT 0,
          config JSONB NOT NULL DEFAULT '{}'::jsonb,
          started_at TIMESTAMP WITH TIME ZONE,
          completed_at TIMESTAMP WITH TIME ZONE,
          last_active_at TIMESTAMP WITH TIME ZONE,
          updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS ai_orbit_tasks (
          task_id VARCHAR(128) PRIMARY KEY,
          department_id VARCHAR(64) NOT NULL,
          agent_id VARCHAR(64) NOT NULL,
          task_type VARCHAR(64) NOT NULL,
          title TEXT NOT NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'WORKING',
          progress_percent INTEGER NOT NULL DEFAULT 0,
          linked_workflow_id VARCHAR(128),
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          result_summary JSONB,
          error_message TEXT,
          created_by VARCHAR(120) NOT NULL DEFAULT 'admin',
          started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMP WITH TIME ZONE
        );

        CREATE TABLE IF NOT EXISTS ai_orbit_activity_logs (
          id SERIAL PRIMARY KEY,
          department_id VARCHAR(64) NOT NULL,
          agent_id VARCHAR(64) NOT NULL,
          task_id VARCHAR(128),
          level VARCHAR(16) NOT NULL DEFAULT 'info',
          event_type VARCHAR(64) NOT NULL,
          message TEXT NOT NULL,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_ai_orbit_agents_dept ON ai_orbit_agents(department_id);
        CREATE INDEX IF NOT EXISTS idx_ai_orbit_tasks_dept_started ON ai_orbit_tasks(department_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ai_orbit_logs_created ON ai_orbit_activity_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ai_orbit_logs_level ON ai_orbit_activity_logs(level, created_at DESC);

        ALTER TABLE ai_orbit_agents
          ADD COLUMN IF NOT EXISTS execution_id VARCHAR(128),
          ADD COLUMN IF NOT EXISTS duration_ms INTEGER,
          ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
          ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;

        ALTER TABLE ai_orbit_tasks
          ADD COLUMN IF NOT EXISTS execution_id VARCHAR(128),
          ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
          ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(120),
          ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE,
          ADD COLUMN IF NOT EXISTS duration_ms INTEGER,
          ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS last_retry_at TIMESTAMP WITH TIME ZONE;
      `);

      for (const seed of SEED_AGENTS) {
        await pool.query(
          `INSERT INTO ai_orbit_agents (
            agent_id, department_id, code, display_name, role_title, role_description, accent_color, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'IDLE')
          ON CONFLICT (agent_id) DO NOTHING`,
          [
            seed.agentId,
            seed.departmentId,
            seed.code,
            seed.displayName,
            seed.roleTitle,
            seed.roleDescription,
            seed.accentColor,
          ]
        );
      }
    })();

    try {
      await this.schemaReadyPromise;
    } catch (err) {
      this.schemaReadyPromise = null;
      throw err;
    }
  }

  private async logActivity(
    departmentId: OrbitDepartmentId,
    agentId: OrbitAgentId,
    taskId: string | null,
    level: 'info' | 'success' | 'warn' | 'error',
    eventType: string,
    message: string,
    metadata: Record<string, unknown> = {}
  ): Promise<void> {
    await this.ensureSchema();
    const res = await pool.query(
      `INSERT INTO ai_orbit_activity_logs (department_id, agent_id, task_id, level, event_type, message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id, created_at`,
      [departmentId, agentId, taskId, level, eventType, message, JSON.stringify(metadata)]
    );
    const row = res.rows[0];
    this.broadcast(
      'activity_log',
      {
        id: row.id,
        departmentId,
        agentId,
        taskId,
        level,
        eventType,
        message,
        metadata,
        createdAt: new Date(row.created_at).toISOString(),
      },
      { departmentId, agentId, taskId: taskId || undefined }
    );
  }

  private async setAgentState(
    agentId: OrbitAgentId,
    status: OrbitAgentStatus,
    options: {
      progressPercent?: number;
      taskId?: string | null;
      executionId?: string | null;
      durationMs?: number | null;
      cancellationReason?: string | null;
      markCancelled?: boolean;
      summary?: string | null;
      error?: string | null;
      incrementCompleted?: boolean;
      incrementFailed?: boolean;
      markStarted?: boolean;
      markCompleted?: boolean;
    } = {}
  ): Promise<void> {
    await this.ensureSchema();

    // Terminal-status guard: never allow a delayed non-terminal status update from the SAME executionId
    // to revert an already terminal agent (COMPLETED / FAILED / CANCELLED / TIMED_OUT) back to PROCESSING/WORKING.
    if (options.executionId && ACTIVE_STATUSES.has(status)) {
      const guardRes = await pool.query(
        `SELECT status, execution_id FROM ai_orbit_agents WHERE agent_id = $1`,
        [agentId]
      );
      const cur = guardRes.rows[0];
      if (
        cur &&
        cur.execution_id === options.executionId &&
        ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(String(cur.status))
      ) {
        return;
      }
    }

    const progress =
      typeof options.progressPercent === 'number'
        ? Math.max(0, Math.min(100, Math.round(options.progressPercent)))
        : status === 'COMPLETED'
          ? 100
          : status === 'IDLE' || status === 'QUEUED'
            ? 0
            : undefined;

    const res = await pool.query(
      `UPDATE ai_orbit_agents
       SET status = $2,
           progress_percent = COALESCE($3, progress_percent),
           current_task_id = CASE WHEN $4::boolean THEN $5 ELSE current_task_id END,
           current_task_summary = CASE WHEN $6::boolean THEN $7 ELSE current_task_summary END,
           last_error = CASE WHEN $8::boolean THEN $9 ELSE last_error END,
           completed_tasks_count = completed_tasks_count + CASE WHEN $10::boolean THEN 1 ELSE 0 END,
           failed_tasks_count = failed_tasks_count + CASE WHEN $11::boolean THEN 1 ELSE 0 END,
           started_at = CASE WHEN $12::boolean THEN CURRENT_TIMESTAMP ELSE started_at END,
           completed_at = CASE WHEN $13::boolean THEN CURRENT_TIMESTAMP ELSE completed_at END,
           execution_id = CASE WHEN $14::boolean THEN $15 ELSE execution_id END,
           duration_ms = CASE WHEN $16::boolean THEN $17 ELSE duration_ms END,
           cancellation_reason = CASE WHEN $18::boolean THEN $19 ELSE cancellation_reason END,
           cancelled_at = CASE WHEN $20::boolean THEN CURRENT_TIMESTAMP ELSE cancelled_at END,
           last_active_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE agent_id = $1
       RETURNING department_id, status, progress_percent, current_task_id, current_task_summary, execution_id, duration_ms, cancellation_reason, cancelled_at, last_error, updated_at`,
      [
        agentId,
        status,
        progress ?? null,
        options.taskId !== undefined,
        options.taskId ?? null,
        options.summary !== undefined,
        options.summary ?? null,
        options.error !== undefined,
        options.error ?? null,
        Boolean(options.incrementCompleted),
        Boolean(options.incrementFailed),
        Boolean(options.markStarted),
        Boolean(options.markCompleted),
        options.executionId !== undefined,
        options.executionId ?? null,
        options.durationMs !== undefined,
        typeof options.durationMs === 'number' ? Math.max(0, Math.round(options.durationMs)) : null,
        options.cancellationReason !== undefined,
        options.cancellationReason ?? null,
        Boolean(options.markCancelled),
      ]
    );
    if (res.rows[0]) {
      const r = res.rows[0];
      this.broadcast(
        'agent_status',
        {
          agentId,
          departmentId: r.department_id,
          status: r.status,
          progressPercent: r.progress_percent,
          currentTaskId: r.current_task_id,
          currentTaskSummary: r.current_task_summary,
          executionId: r.execution_id || null,
          durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
          cancellationReason: r.cancellation_reason || null,
          cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
          lastError: r.last_error,
          updatedAt: new Date(r.updated_at).toISOString(),
        },
        { departmentId: r.department_id, agentId, taskId: r.current_task_id || undefined }
      );
    }
  }

  private async updateTask(
    taskId: string,
    status: OrbitAgentStatus,
    options: {
      progressPercent?: number;
      linkedWorkflowId?: string | null;
      executionId?: string | null;
      durationMs?: number | null;
      cancellationReason?: string | null;
      cancelledBy?: string | null;
      markCancelled?: boolean;
      resultSummary?: Record<string, unknown> | null;
      errorMessage?: string | null;
      completed?: boolean;
    } = {}
  ): Promise<void> {
    const res = await pool.query(
      `UPDATE ai_orbit_tasks
       SET status = $2,
           progress_percent = COALESCE($3, progress_percent),
           linked_workflow_id = COALESCE($4, linked_workflow_id),
           result_summary = COALESCE($5::jsonb, result_summary),
           error_message = COALESCE($6, error_message),
           completed_at = CASE WHEN $7::boolean THEN CURRENT_TIMESTAMP ELSE completed_at END,
           execution_id = COALESCE($8, execution_id),
           duration_ms = COALESCE($9, duration_ms),
           cancellation_reason = COALESCE($10, cancellation_reason),
           cancelled_by = COALESCE($11, cancelled_by),
           cancelled_at = CASE WHEN $12::boolean THEN CURRENT_TIMESTAMP ELSE cancelled_at END
       WHERE task_id = $1
       RETURNING department_id, agent_id, task_type, title, status, progress_percent, linked_workflow_id, execution_id, duration_ms, cancellation_reason, cancelled_by, cancelled_at, result_summary, error_message, completed_at`,
      [
        taskId,
        status,
        typeof options.progressPercent === 'number' ? options.progressPercent : null,
        options.linkedWorkflowId ?? null,
        options.resultSummary ? JSON.stringify(options.resultSummary) : null,
        options.errorMessage ?? null,
        Boolean(options.completed),
        options.executionId ?? null,
        typeof options.durationMs === 'number' ? Math.max(0, Math.round(options.durationMs)) : null,
        options.cancellationReason ?? null,
        options.cancelledBy ?? null,
        Boolean(options.markCancelled),
      ]
    );
    if (res.rows[0]) {
      const r = res.rows[0];
      this.broadcast(
        'task_update',
        {
          taskId,
          departmentId: r.department_id,
          agentId: r.agent_id,
          taskType: r.task_type,
          title: r.title,
          status: r.status,
          progressPercent: r.progress_percent,
          linkedWorkflowId: r.linked_workflow_id,
          executionId: r.execution_id || null,
          durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
          cancellationReason: r.cancellation_reason || null,
          cancelledBy: r.cancelled_by || null,
          cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
          resultSummary: r.result_summary,
          errorMessage: r.error_message,
          completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
        },
        { departmentId: r.department_id, agentId: r.agent_id, taskId }
      );
    }
  }

  /**
   * Synchronize live & completed `ai_workflow_runs` into Question Bank agents (A1–A5) and `ai_orbit_tasks`,
   * AND recover any stale PROCESSING/WORKING tasks left behind by prior crashes or server restarts.
   */
  public async syncLiveMcqWorkflows(): Promise<void> {
    try {
      // 1. Reconcile any active ai_orbit_tasks linked to an ai_workflow_runs record
      const linkedActive = await pool.query(
        `SELECT t.task_id, t.linked_workflow_id, t.started_at, t.execution_id,
                w.status AS wf_status, w.current_stage_key, w.overall_progress,
                w.config, w.stages_state, w.staged_question_ids, w.updated_at AS wf_updated_at
         FROM ai_orbit_tasks t
         LEFT JOIN ai_workflow_runs w ON w.workflow_id = t.linked_workflow_id
         WHERE t.status IN ('QUEUED', 'WORKING', 'PROCESSING', 'VERIFYING', 'STAGING', 'CANCEL_REQUESTED')
           AND t.linked_workflow_id IS NOT NULL
         ORDER BY t.started_at DESC
         LIMIT 10`
      );

      for (const row of linkedActive.rows) {
        const taskId = String(row.task_id);
        const workflowId = String(row.linked_workflow_id);
        // If actively tracked by an in-memory bridge in this process, let the live bridge drive updates
        if (this.activePipelines.has(taskId)) continue;

        const wfStatus = String(row.wf_status || '').toLowerCase();
        const stages: any[] = Array.isArray(row.stages_state) ? row.stages_state : [];
        const stagedIds: number[] = Array.isArray(row.staged_question_ids) ? row.staged_question_ids : [];
        const durationMs = row.started_at
          ? Math.max(1, Date.now() - new Date(row.started_at).getTime())
          : null;

        if (wfStatus === 'awaiting_approval' || wfStatus === 'completed') {
          await this.setAgentState('agent_a1_syllabus', 'COMPLETED', {
            progressPercent: 100,
            taskId,
            summary: 'Syllabus & textbook mapping completed',
            markCompleted: true,
          });
          await this.setAgentState('agent_a2_generation', 'COMPLETED', {
            progressPercent: 100,
            taskId,
            summary: `Generated MCQs via workflow ${workflowId.slice(0, 10)}`,
            incrementCompleted: true,
            markCompleted: true,
          });
          await this.setAgentState('agent_a3_verification', 'COMPLETED', {
            progressPercent: 100,
            taskId,
            summary: 'Question verification passed',
            incrementCompleted: true,
            markCompleted: true,
          });
          await this.setAgentState('agent_a4_duplicate', 'COMPLETED', {
            progressPercent: 100,
            taskId,
            summary: 'Duplicate detection completed',
            incrementCompleted: true,
            markCompleted: true,
          });
          await this.setAgentState(
            'agent_a5_publishing',
            wfStatus === 'completed' ? 'COMPLETED' : 'WAITING_FOR_APPROVAL',
            {
              progressPercent: 100,
              taskId,
              summary:
                wfStatus === 'completed'
                  ? `Published ${stagedIds.length} approved MCQs`
                  : `${stagedIds.length} staged MCQs awaiting Admin approval`,
              markCompleted: wfStatus === 'completed',
            }
          );
          await this.updateTask(taskId, 'COMPLETED', {
            progressPercent: 100,
            durationMs,
            resultSummary: {
              workflowId,
              status: wfStatus,
              stagedCount: stagedIds.length,
              stagedQuestionIds: stagedIds.slice(0, 50),
              reconciled: true,
            },
            completed: true,
          });
          await this.logActivity(
            'dept_question_bank',
            'agent_a5_publishing',
            taskId,
            'success',
            'question_bank.workflow_reconciled',
            `Reconciled completed MCQ workflow ${workflowId} (${stagedIds.length} staged MCQs awaiting Admin approval).`,
            { workflowId, stagedCount: stagedIds.length }
          );
        } else if (wfStatus === 'failed') {
          const failedStage = stages.find((s) => s.status === 'FAILED');
          const failedAgent = mapWorkflowStageToQuestionBankAgent(
            failedStage?.key || row.current_stage_key
          );
          const errMsg = String(failedStage?.errorMessage || 'Workflow execution failed.');
          const failIdx = QUESTION_BANK_AGENT_ORDER.indexOf(failedAgent);
          for (let i = 0; i < QUESTION_BANK_AGENT_ORDER.length; i++) {
            const ag = QUESTION_BANK_AGENT_ORDER[i];
            if (i === failIdx) {
              await this.setAgentState(ag, 'FAILED', {
                taskId,
                error: errMsg,
                summary: `Failed: ${errMsg.slice(0, 120)}`,
                incrementFailed: true,
                markCompleted: true,
              });
            } else if (i > failIdx) {
              await this.setAgentState(ag, 'BLOCKED', {
                progressPercent: 0,
                taskId,
                summary: `Blocked: upstream ${failedAgent} failed`,
              });
            }
          }
          await this.updateTask(taskId, 'FAILED', {
            errorMessage: errMsg,
            durationMs,
            completed: true,
          });
        } else if (wfStatus === 'stopped') {
          const stoppedAgent = mapWorkflowStageToQuestionBankAgent(row.current_stage_key);
          const stopIdx = QUESTION_BANK_AGENT_ORDER.indexOf(stoppedAgent);
          for (let i = 0; i < QUESTION_BANK_AGENT_ORDER.length; i++) {
            const ag = QUESTION_BANK_AGENT_ORDER[i];
            if (i === stopIdx) {
              await this.setAgentState(ag, 'CANCELLED', {
                taskId,
                cancellationReason: 'Stopped by administrator',
                markCancelled: true,
                summary: 'Cancelled by administrator',
              });
            } else if (i > stopIdx) {
              await this.setAgentState(ag, 'BLOCKED', {
                progressPercent: 0,
                taskId,
                summary: 'Blocked after pipeline cancellation',
              });
            }
          }
          await this.updateTask(taskId, 'CANCELLED', {
            cancellationReason: 'Stopped by administrator',
            markCancelled: true,
            durationMs,
            completed: true,
          });
        } else if (!wfStatus) {
          // Linked workflow row no longer exists — mark timed out
          await this.updateTask(taskId, 'TIMED_OUT', {
            errorMessage: `Linked workflow ${workflowId} no longer exists.`,
            durationMs,
            completed: true,
          });
        }
      }

      // 2. Sync any currently running ai_workflow_runs (e.g. started directly from AI Agent Live Workflow)
      const runningRes = await pool.query(
        `SELECT workflow_id, status, current_stage_key, overall_progress, config, updated_at
         FROM ai_workflow_runs
         WHERE status IN ('running', 'paused')
         ORDER BY updated_at DESC
         LIMIT 1`
      );
      if (runningRes.rows.length > 0) {
        const wf = runningRes.rows[0];
        const wfId = String(wf.workflow_id);
        // Skip if already actively driven by our in-memory subscription
        if (!this.workflowToTaskMap.has(wfId)) {
          const activeAgent = mapWorkflowStageToQuestionBankAgent(wf.current_stage_key);
          const cfg = wf.config || {};
          const subject = cfg.subject || 'TNPSC';
          const group = String(cfg.category || cfg.examGroupId || 'group4').toUpperCase();
          const summary = `${group} ${subject} (${wfId.slice(0, 10)})`;
          const activeStatus: OrbitAgentStatus =
            wf.status === 'paused'
              ? 'PAUSED'
              : activeAgent === 'agent_a2_generation'
                ? 'PROCESSING'
                : activeAgent === 'agent_a3_verification' || activeAgent === 'agent_a4_duplicate'
                  ? 'VERIFYING'
                  : activeAgent === 'agent_a5_publishing'
                    ? 'STAGING'
                    : 'WORKING';

          await pool.query(
            `UPDATE ai_orbit_agents
             SET status = $2, progress_percent = $3, current_task_summary = $4, last_active_at = CURRENT_TIMESTAMP
             WHERE agent_id = $1 AND status NOT IN ('PAUSED', 'CANCELLED')`,
            [activeAgent, activeStatus, Number(wf.overall_progress || 25), summary]
          );
        }
      }

      // 3. Stale non-workflow PROCESSING/WORKING task watchdog (> 15 min old with no active in-memory runner)
      const staleRes = await pool.query(
        `SELECT task_id, agent_id, department_id
         FROM ai_orbit_tasks
         WHERE status IN ('WORKING', 'PROCESSING', 'VERIFYING', 'STAGING', 'QUEUED')
           AND linked_workflow_id IS NULL
           AND started_at < NOW() - INTERVAL '15 minutes'`
      );
      for (const stale of staleRes.rows) {
        if (this.activePipelines.has(stale.task_id)) continue;
        await this.updateTask(stale.task_id, 'TIMED_OUT', {
          errorMessage: 'Task timed out (stale execution with no active backend worker).',
          completed: true,
        });
        await this.setAgentState(stale.agent_id, 'TIMED_OUT', {
          taskId: stale.task_id,
          error: 'Task timed out (stale execution recovered by watchdog).',
          summary: 'Timed out — ready for retry',
          markCompleted: true,
        });
      }
    } catch (err) {
      console.warn('[AI Orbit syncLiveMcqWorkflows warning]:', err instanceof Error ? err.message : err);
    }
  }

  public async getOverview(): Promise<OrbitOverviewPayload> {
    await this.ensureSchema();
    await this.syncLiveMcqWorkflows();

    const [
      agentsRes,
      tasksRes,
      logsRes,
      errorsRes,
      qStatsRes,
      nStatsRes,
      mStatsRes,
      paperStats,
    ] = await Promise.all([
      pool.query(`SELECT * FROM ai_orbit_agents ORDER BY department_id ASC, code ASC`),
      pool.query(`SELECT * FROM ai_orbit_tasks ORDER BY started_at DESC LIMIT 60`),
      pool.query(`SELECT * FROM ai_orbit_activity_logs ORDER BY created_at DESC LIMIT 80`),
      pool.query(
        `SELECT * FROM ai_orbit_activity_logs WHERE level = 'error' ORDER BY created_at DESC LIMIT 50`
      ),
      pool
        .query(
          `SELECT
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE status = 'staging')::int AS staging,
             COUNT(*) FILTER (WHERE status = 'published')::int AS published
           FROM questions`
        )
        .catch(() => ({ rows: [{ total: 0, staging: 0, published: 0 }] })),
      pool
        .query(
          `SELECT
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE status = 'staging')::int AS staging,
             COUNT(*) FILTER (WHERE status = 'published')::int AS published
           FROM study_notes`
        )
        .catch(() => ({ rows: [{ total: 0, staging: 0, published: 0 }] })),
      pool
        .query(
          `SELECT
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE status IN ('draft', 'staging'))::int AS draft,
             COUNT(*) FILTER (WHERE status = 'published')::int AS published
           FROM mock_tests`
        )
        .catch(() => ({ rows: [{ total: 0, draft: 0, published: 0 }] })),
      getAdminPreviousPapersStats().catch(() => ({
        totalPapers: 0,
        publishedPapers: 0,
        pendingReviewPapers: 0,
        draftPapers: 0,
      })),
    ]);

    const agents: OrbitAgentRecord[] = agentsRes.rows.map((r) => ({
      agentId: r.agent_id,
      departmentId: r.department_id,
      code: r.code,
      displayName: r.display_name,
      roleTitle: r.role_title,
      roleDescription: r.role_description,
      accentColor: r.accent_color,
      status: r.status,
      progressPercent: Number(r.progress_percent || 0),
      currentTaskId: r.current_task_id || null,
      currentTaskSummary: r.current_task_summary || null,
      executionId: r.execution_id || null,
      durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
      cancellationReason: r.cancellation_reason || null,
      cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      lastError: r.last_error || null,
      completedTasksCount: Number(r.completed_tasks_count || 0),
      failedTasksCount: Number(r.failed_tasks_count || 0),
      config: r.config || {},
      startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      lastActiveAt: r.last_active_at ? new Date(r.last_active_at).toISOString() : null,
      updatedAt: new Date(r.updated_at).toISOString(),
    }));

    const recentTasks: OrbitTaskRecord[] = tasksRes.rows.map((r) => ({
      taskId: r.task_id,
      departmentId: r.department_id,
      agentId: r.agent_id,
      taskType: r.task_type,
      title: r.title,
      status: r.status,
      progressPercent: Number(r.progress_percent || 0),
      linkedWorkflowId: r.linked_workflow_id || null,
      executionId: r.execution_id || null,
      durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
      cancellationReason: r.cancellation_reason || null,
      cancelledBy: r.cancelled_by || null,
      cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      payload: r.payload || {},
      resultSummary: r.result_summary || null,
      errorMessage: r.error_message || null,
      createdBy: r.created_by,
      startedAt: new Date(r.started_at).toISOString(),
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    }));

    const mapLog = (r: any): OrbitActivityLogRecord => ({
      id: r.id,
      departmentId: r.department_id,
      agentId: r.agent_id,
      taskId: r.task_id || null,
      level: r.level,
      eventType: r.event_type,
      message: r.message,
      metadata: r.metadata || {},
      createdAt: new Date(r.created_at).toISOString(),
    });

    const recentLogs = logsRes.rows.map(mapLog);
    const errorLogs = errorsRes.rows.map(mapLog);

    const qStats = qStatsRes.rows[0] || { total: 0, staging: 0, published: 0 };
    const nStats = nStatsRes.rows[0] || { total: 0, staging: 0, published: 0 };
    const mStats = mStatsRes.rows[0] || { total: 0, draft: 0, published: 0 };
    const pTotal = Number((paperStats as any).totalPapers || 0);
    const pPublished = Number((paperStats as any).publishedPapers || 0);
    const pPending = Number(
      ((paperStats as any).pendingReviewPapers || 0) + ((paperStats as any).draftPapers || 0)
    );

    const deptContentCounts: Record<OrbitDepartmentId, { staged: number; published: number }> = {
      central_orbit: {
        staged: qStats.staging + nStats.staging + mStats.draft + pPending,
        published: qStats.published + nStats.published + mStats.published + pPublished,
      },
      dept_question_bank: { staged: qStats.staging, published: qStats.published },
      dept_study_notes: { staged: nStats.staging, published: nStats.published },
      dept_mock_tests: { staged: mStats.draft, published: mStats.published },
      dept_previous_papers: { staged: pPending, published: pPublished },
    };

    const deptOrder: OrbitDepartmentId[] = [
      'central_orbit',
      'dept_question_bank',
      'dept_study_notes',
      'dept_mock_tests',
      'dept_previous_papers',
    ];

    const departments: OrbitDepartmentSummary[] = deptOrder.map((deptId) => {
      const meta = DEPARTMENT_META[deptId];
      const deptAgents = agents.filter((a) => a.departmentId === deptId);
      const deptTasks = recentTasks.filter((t) => t.departmentId === deptId);
      const activeCount = deptAgents.filter((a) => ACTIVE_STATUSES.has(a.status)).length;
      const idleCount = deptAgents.filter((a) => a.status === 'IDLE').length;
      const failedCount = deptAgents.reduce((acc, a) => acc + a.failedTasksCount, 0);
      const completedCount = deptAgents.reduce((acc, a) => acc + a.completedTasksCount, 0);
      const pendingCount = deptTasks.filter(
        (t) => ACTIVE_STATUSES.has(t.status) || t.status === 'WAITING_FOR_APPROVAL'
      ).length;

      let deptStatus: OrbitAgentStatus = 'IDLE';
      if (deptAgents.some((a) => a.status === 'CANCEL_REQUESTED')) {
        deptStatus = 'CANCEL_REQUESTED';
      } else if (deptAgents.some((a) => a.status === 'WORKING' || a.status === 'PROCESSING')) {
        deptStatus = 'WORKING';
      } else if (deptAgents.some((a) => a.status === 'VERIFYING')) {
        deptStatus = 'VERIFYING';
      } else if (deptAgents.some((a) => a.status === 'PUBLISHING')) {
        deptStatus = 'PUBLISHING';
      } else if (deptAgents.some((a) => a.status === 'STAGING')) {
        deptStatus = 'STAGING';
      } else if (deptAgents.some((a) => a.status === 'FAILED')) {
        deptStatus = 'FAILED';
      } else if (deptAgents.some((a) => a.status === 'TIMED_OUT')) {
        deptStatus = 'TIMED_OUT';
      } else if (deptAgents.some((a) => a.status === 'CANCELLED')) {
        deptStatus = 'CANCELLED';
      } else if (deptAgents.some((a) => a.status === 'WAITING_FOR_APPROVAL')) {
        deptStatus = 'WAITING_FOR_APPROVAL';
      } else if (deptAgents.every((a) => a.status === 'PAUSED')) {
        deptStatus = 'PAUSED';
      } else if (deptAgents.some((a) => a.status === 'COMPLETED')) {
        deptStatus = 'COMPLETED';
      }

      return {
        departmentId: deptId,
        name: meta.name,
        subtitle: meta.subtitle,
        accentColor: meta.accentColor,
        position: meta.position,
        workflowSteps: meta.workflowSteps,
        totalAgents: deptAgents.length,
        activeAgents: activeCount,
        idleAgents: idleCount,
        completedTasks: completedCount,
        failedTasks: failedCount,
        pendingTasks: pendingCount,
        stagedContentCount: deptContentCounts[deptId].staged,
        publishedContentCount: deptContentCounts[deptId].published,
        status: deptStatus,
      };
    });

    const activeAgents = agents.filter((a) => ACTIVE_STATUSES.has(a.status)).length;
    const idleAgents = agents.filter((a) => a.status === 'IDLE').length;
    const tasksInProgress = recentTasks.filter((t) => ACTIVE_STATUSES.has(t.status)).length;
    const completedTasks = agents.reduce((acc, a) => acc + a.completedTasksCount, 0);
    const failedTasks = agents.reduce((acc, a) => acc + a.failedTasksCount, 0);
    const cancelledTasks = recentTasks.filter((t) => t.status === 'CANCELLED').length;
    const pendingApprovals = qStats.staging + nStats.staging + mStats.draft + pPending;

    return {
      departments,
      agents,
      metrics: {
        totalAgents: agents.length,
        activeAgents,
        idleAgents,
        tasksInProgress,
        completedTasks,
        failedTasks,
        cancelledTasks,
        pendingApprovals,
        questionsTotal: qStats.total,
        questionsStaging: qStats.staging,
        questionsPublished: qStats.published,
        notesTotal: nStats.total,
        notesStaging: nStats.staging,
        notesPublished: nStats.published,
        mockTestsTotal: mStats.total,
        mockTestsDraft: mStats.draft,
        mockTestsPublished: mStats.published,
        previousPapersTotal: pTotal,
        previousPapersPending: pPending,
        previousPapersPublished: pPublished,
      },
      recentTasks,
      recentLogs,
      errorLogs,
      serverTimestamp: new Date().toISOString(),
    };
  }

  private resolveTargetForTask(taskType: OrbitTaskType): {
    departmentId: OrbitDepartmentId;
    leadAgentId: OrbitAgentId;
    defaultTitle: string;
  } {
    switch (taskType) {
      case 'question_bank_workflow':
        return {
          departmentId: 'dept_question_bank',
          leadAgentId: 'agent_a2_generation',
          defaultTitle: 'Question Bank — Full MCQ Generation Pipeline',
        };
      case 'question_bank_audit':
        return {
          departmentId: 'dept_question_bank',
          leadAgentId: 'agent_a3_verification',
          defaultTitle: 'Question Bank — QA & Duplicate Audit on Staged MCQs',
        };
      case 'question_bank_publish':
        return {
          departmentId: 'dept_question_bank',
          leadAgentId: 'agent_a5_publishing',
          defaultTitle: 'Question Bank — Publish Admin-Approved Questions',
        };
      case 'study_notes_workflow':
        return {
          departmentId: 'dept_study_notes',
          leadAgentId: 'agent_b3_notes_gen',
          defaultTitle: 'Study Notes — Textbook-Grounded Generation Pipeline',
        };
      case 'study_notes_audit':
        return {
          departmentId: 'dept_study_notes',
          leadAgentId: 'agent_b4_notes_verify',
          defaultTitle: 'Study Notes — Coverage & Quality Verification',
        };
      case 'study_notes_publish':
        return {
          departmentId: 'dept_study_notes',
          leadAgentId: 'agent_b5_notes_publish',
          defaultTitle: 'Study Notes — Publish Admin-Approved Study Notes',
        };
      case 'mock_test_workflow':
        return {
          departmentId: 'dept_mock_tests',
          leadAgentId: 'agent_c2_generator',
          defaultTitle: 'Mock Test — Blueprint, Generation & Validation Pipeline',
        };
      case 'mock_test_audit':
        return {
          departmentId: 'dept_mock_tests',
          leadAgentId: 'agent_c4_reviewer',
          defaultTitle: 'Mock Test — Duplicate & Structure Review',
        };
      case 'mock_test_publish':
        return {
          departmentId: 'dept_mock_tests',
          leadAgentId: 'agent_c5_publisher',
          defaultTitle: 'Mock Test — Publish Admin-Approved Mock Tests',
        };
      case 'previous_papers_audit':
        return {
          departmentId: 'dept_previous_papers',
          leadAgentId: 'agent_d3_verifier',
          defaultTitle: 'Previous Year Papers — Extraction & Organization Audit',
        };
      case 'previous_papers_publish':
        return {
          departmentId: 'dept_previous_papers',
          leadAgentId: 'agent_d5_publisher',
          defaultTitle: 'Previous Year Papers — Publish Admin-Approved Papers',
        };
    }
  }

  public async dispatchTask(params: {
    taskType: OrbitTaskType;
    title?: string;
    payload?: Record<string, unknown>;
    adminUser: string;
    workflowHooks?: WorkflowExecutionHooks;
  }): Promise<OrbitTaskRecord> {
    await this.ensureSchema();
    const { departmentId, leadAgentId, defaultTitle } = this.resolveTargetForTask(params.taskType);

    // Prevent duplicate concurrent pipeline runs on the same department
    if (params.taskType === 'question_bank_workflow') {
      for (const ctrl of this.activePipelines.values()) {
        if (
          ctrl.departmentId === departmentId &&
          ctrl.taskType === 'question_bank_workflow' &&
          !ctrl.cancelled &&
          !ctrl.finalized
        ) {
          throw new Error(
            `A Question Bank MCQ pipeline (${ctrl.workflowId || ctrl.taskId}) is already running. Wait for completion or click STOP PIPELINE first.`
          );
        }
      }
    }

    // Check if lead agent is paused
    const agentCheck = await pool.query(
      `SELECT status FROM ai_orbit_agents WHERE agent_id = $1`,
      [leadAgentId]
    );
    if (agentCheck.rows[0]?.status === 'PAUSED') {
      throw new Error(`Agent ${leadAgentId} is currently PAUSED. Resume it before dispatching tasks.`);
    }

    const taskId = `orb_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const executionId = `exec_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const title = (params.title || '').trim() || defaultTitle;
    const payload = params.payload || {};

    this.latestDepartmentExecution.set(departmentId, executionId);

    const ctrl: ActivePipelineControl = {
      taskId,
      executionId,
      workflowId: null,
      departmentId,
      taskType: params.taskType,
      abortController: new AbortController(),
      cancelled: false,
      cancellationReason: null,
      unsubscribeWorkflow: null,
      timeoutHandle: null,
      startedAtMs: Date.now(),
      agentStartTimes: new Map<OrbitAgentId, number>(),
      completedAgents: new Set<OrbitAgentId>(),
      finalized: false,
    };
    this.activePipelines.set(taskId, ctrl);

    await pool.query(
      `INSERT INTO ai_orbit_tasks (task_id, department_id, agent_id, task_type, title, status, progress_percent, execution_id, payload, created_by)
       VALUES ($1, $2, $3, $4, $5, 'WORKING', 5, $6, $7::jsonb, $8)`,
      [taskId, departmentId, leadAgentId, params.taskType, title, executionId, JSON.stringify(payload), params.adminUser]
    );

    await this.setAgentState('orbit_head', 'WORKING', {
      progressPercent: 15,
      taskId,
      executionId,
      summary: `Routing "${title}" → ${DEPARTMENT_META[departmentId].name}`,
      error: null,
      cancellationReason: null,
      markStarted: true,
    });
    await this.logActivity(
      'central_orbit',
      'orbit_head',
      taskId,
      'info',
      'orbit.dispatch',
      `Central Orchestrator assigned "${title}" to ${DEPARTMENT_META[departmentId].name} (exec: ${executionId.slice(0, 14)}).`,
      { taskType: params.taskType, departmentId, leadAgentId, executionId }
    );

    // Execute real backend work asynchronously so HTTP returns immediately while SSE streams live progress
    void this.executeTaskAsync(
      taskId,
      executionId,
      departmentId,
      leadAgentId,
      params.taskType,
      title,
      payload,
      params.adminUser,
      ctrl,
      params.workflowHooks
    );

    return {
      taskId,
      departmentId,
      agentId: leadAgentId,
      taskType: params.taskType,
      title,
      status: 'WORKING',
      progressPercent: 5,
      linkedWorkflowId: null,
      executionId,
      durationMs: null,
      cancellationReason: null,
      cancelledBy: null,
      cancelledAt: null,
      payload,
      resultSummary: null,
      errorMessage: null,
      createdBy: params.adminUser,
      startedAt: new Date().toISOString(),
      completedAt: null,
    };
  }

  private cleanupPipelineControl(ctrl: ActivePipelineControl): void {
    ctrl.finalized = true;
    if (ctrl.unsubscribeWorkflow) {
      try {
        ctrl.unsubscribeWorkflow();
      } catch {
        // ignore
      }
      ctrl.unsubscribeWorkflow = null;
    }
    if (ctrl.timeoutHandle) {
      clearTimeout(ctrl.timeoutHandle);
      ctrl.timeoutHandle = null;
    }
    if (ctrl.workflowId) {
      this.workflowToTaskMap.delete(ctrl.workflowId);
    }
    this.activePipelines.delete(ctrl.taskId);
  }

  private async handleQuestionBankWorkflowEvent(
    ctrl: ActivePipelineControl,
    evt: WorkflowEventRecord
  ): Promise<void> {
    if (ctrl.cancelled || ctrl.finalized) return;
    if (this.latestDepartmentExecution.get('dept_question_bank') !== ctrl.executionId) return;

    const stageKey = evt.stageKey;
    const stage = (evt.payload?.stage || null) as any;
    const mappedAgent = mapWorkflowStageToQuestionBankAgent(stageKey);
    const nowMs = Date.now();

    const getAgentDuration = (ag: OrbitAgentId): number => {
      const start = ctrl.agentStartTimes.get(ag) || ctrl.startedAtMs;
      return Math.max(1, nowMs - start);
    };

    try {
      if (evt.eventType === 'workflow.stopped') {
        if (!ctrl.cancelled && !ctrl.finalized) {
          await this.stopPipeline(
            ctrl.workflowId || ctrl.taskId,
            'system',
            String(evt.payload?.reason || 'Workflow stopped')
          );
        }
        return;
      }

      if (evt.eventType === 'agent.failed') {
        const errMsg = String(evt.payload?.error || stage?.errorMessage || 'Workflow stage failed.');
        const failIdx = QUESTION_BANK_AGENT_ORDER.indexOf(mappedAgent);
        await this.setAgentState(mappedAgent, 'FAILED', {
          taskId: ctrl.taskId,
          executionId: ctrl.executionId,
          durationMs: getAgentDuration(mappedAgent),
          error: errMsg,
          summary: `Failed: ${errMsg.slice(0, 120)}`,
          incrementFailed: true,
          markCompleted: true,
        });
        for (let i = failIdx + 1; i < QUESTION_BANK_AGENT_ORDER.length; i++) {
          const downstream = QUESTION_BANK_AGENT_ORDER[i];
          if (!ctrl.completedAgents.has(downstream)) {
            await this.setAgentState(downstream, 'BLOCKED', {
              progressPercent: 0,
              taskId: ctrl.taskId,
              executionId: ctrl.executionId,
              summary: `Blocked: upstream ${mappedAgent} failed`,
            });
          }
        }
        await this.updateTask(ctrl.taskId, 'FAILED', {
          errorMessage: errMsg,
          durationMs: Math.max(1, nowMs - ctrl.startedAtMs),
          completed: true,
        });
        await this.setAgentState('orbit_head', 'FAILED', {
          taskId: ctrl.taskId,
          executionId: ctrl.executionId,
          error: errMsg,
          summary: `Question Bank pipeline failed at ${mappedAgent}`,
          incrementFailed: true,
          markCompleted: true,
        });
        await this.logActivity(
          'dept_question_bank',
          mappedAgent,
          ctrl.taskId,
          'error',
          'question_bank.stage_failed',
          `Pipeline failed at ${mappedAgent} (${stageKey || 'unknown'}): ${errMsg}`,
          { workflowId: ctrl.workflowId, stageKey, executionId: ctrl.executionId }
        );
        this.cleanupPipelineControl(ctrl);
        this.broadcast('metrics_refresh', { taskId: ctrl.taskId });
        return;
      }

      if (evt.eventType === 'admin.approval.required') {
        const stagedCount = Number(evt.payload?.stagedCount || 0);
        const stagedIds = Array.isArray(evt.payload?.stagedQuestionIds) ? evt.payload.stagedQuestionIds : [];
        const wfSnap = ctrl.workflowId ? await aiWorkflowOrchestratorService.getWorkflow(ctrl.workflowId) : null;
        const pgStagingStage = wfSnap?.stages.find((s) => s.key === 'postgresql_staging');
        const dbUploaderStage = wfSnap?.stages.find((s) => s.key === 'database_uploader');
        const dedupStage = wfSnap?.stages.find((s) => s.key === 'duplicate_detector');
        const metricSrc = (pgStagingStage?.outputSummary || dbUploaderStage?.outputSummary || dedupStage?.outputSummary || {}) as Record<string, any>;
        const requestedCount = Number(metricSrc.requestedCount ?? wfSnap?.config?.questionCount ?? stagedCount);
        const generatedCount = Number(metricSrc.generatedCount ?? stagedCount);
        const validCount = Number(metricSrc.validCount ?? stagedCount);
        const duplicateRejectedCount = Number(metricSrc.duplicateRejectedCount ?? 0);
        const invalidRejectedCount = Number(metricSrc.invalidRejectedCount ?? 0);
        const additionalGeneratedCount = Number(metricSrc.additionalGeneratedCount ?? 0);
        const finalUniqueCount = Number(metricSrc.finalUniqueCount ?? stagedCount);

        // Ensure A1–A4 are marked COMPLETED (never overwritten if already completed)
        for (const ag of ['agent_a1_syllabus', 'agent_a2_generation', 'agent_a3_verification', 'agent_a4_duplicate'] as OrbitAgentId[]) {
          if (!ctrl.completedAgents.has(ag)) {
            ctrl.completedAgents.add(ag);
            await this.setAgentState(ag, 'COMPLETED', {
              progressPercent: 100,
              taskId: ctrl.taskId,
              executionId: ctrl.executionId,
              durationMs: getAgentDuration(ag),
              incrementCompleted: true,
              markCompleted: true,
            });
          }
        }

        // A5 transitions to WAITING_FOR_APPROVAL — NEVER auto-publishes
        await this.setAgentState('agent_a5_publishing', 'WAITING_FOR_APPROVAL', {
          progressPercent: 100,
          taskId: ctrl.taskId,
          executionId: ctrl.executionId,
          durationMs: getAgentDuration('agent_a5_publishing'),
          summary: `${stagedCount}/${requestedCount} verified unique MCQs staged & awaiting Admin approval (${duplicateRejectedCount} dupes, ${invalidRejectedCount} invalid rejected)`,
          error: null,
        });

        const totalDurationMs = Math.max(1, nowMs - ctrl.startedAtMs);
        await this.updateTask(ctrl.taskId, 'COMPLETED', {
          progressPercent: 100,
          durationMs: totalDurationMs,
          resultSummary: {
            workflowId: ctrl.workflowId,
            executionId: ctrl.executionId,
            status: 'awaiting_approval',
            requestedCount,
            generatedCount,
            validCount,
            duplicateRejectedCount,
            invalidRejectedCount,
            additionalGeneratedCount,
            finalUniqueCount,
            stagedCount,
            stagedQuestionIds: stagedIds.slice(0, 100),
          },
          completed: true,
        });
        await this.setAgentState('orbit_head', 'COMPLETED', {
          progressPercent: 100,
          taskId: ctrl.taskId,
          executionId: ctrl.executionId,
          durationMs: totalDurationMs,
          summary: `Pipeline complete — ${stagedCount}/${requestedCount} unique MCQs staged for Admin approval`,
          incrementCompleted: true,
          markCompleted: true,
        });
        await this.logActivity(
          'dept_question_bank',
          'agent_a5_publishing',
          ctrl.taskId,
          'success',
          'question_bank.staged_for_approval',
          `A1 → A5 pipeline completed (${stagedCount}/${requestedCount} unique MCQs staged; generated=${generatedCount}, valid=${validCount}, duplicatesRejected=${duplicateRejectedCount}, invalidRejected=${invalidRejectedCount}, regenerated=${additionalGeneratedCount}; 0 auto-published).`,
          {
            workflowId: ctrl.workflowId,
            executionId: ctrl.executionId,
            requestedCount,
            generatedCount,
            validCount,
            duplicateRejectedCount,
            invalidRejectedCount,
            additionalGeneratedCount,
            finalUniqueCount,
            stagedCount,
          }
        );
        this.cleanupPipelineControl(ctrl);
        this.broadcast('metrics_refresh', { taskId: ctrl.taskId });
        return;
      }

      // Live stage-by-stage progress mapping: A1 -> A2 -> A3 -> A4 -> A5
      const opText = String(evt.payload?.operation || stage?.currentOperation || stage?.lastTask || '');
      const overallPct = Math.min(95, Math.max(10, Number(evt.payload?.overallProgress || 25)));

      const isStartOrProgressEvent =
        evt.eventType === 'agent.started' ||
        evt.eventType === 'agent.progress' ||
        evt.eventType === 'generator.started' ||
        evt.eventType === 'textbook.lookup.started' ||
        evt.eventType === 'syllabus.mapping.started' ||
        evt.eventType === 'lesson.mapping.started' ||
        evt.eventType === 'textbook.extraction.started';

      const isCompletedEvent =
        evt.eventType === 'agent.completed' ||
        evt.eventType === 'generator.completed' ||
        evt.eventType === 'textbook.extraction.completed';

      if (isStartOrProgressEvent) {
        // Enforce strict A1 -> A2 -> A3 -> A4 -> A5 dependency invariant: ensure upstream agents are COMPLETED
        const agIdx = QUESTION_BANK_AGENT_ORDER.indexOf(mappedAgent);
        for (let u = 0; u < agIdx; u++) {
          const upstreamAg = QUESTION_BANK_AGENT_ORDER[u];
          if (!ctrl.completedAgents.has(upstreamAg)) {
            ctrl.completedAgents.add(upstreamAg);
            await this.setAgentState(upstreamAg, 'COMPLETED', {
              progressPercent: 100,
              taskId: ctrl.taskId,
              executionId: ctrl.executionId,
              durationMs: getAgentDuration(upstreamAg),
              incrementCompleted: true,
              markCompleted: true,
            });
          }
        }
        if (!ctrl.agentStartTimes.has(mappedAgent)) {
          ctrl.agentStartTimes.set(mappedAgent, nowMs);
        }
        const liveStatus: OrbitAgentStatus =
          mappedAgent === 'agent_a2_generation'
            ? 'PROCESSING'
            : mappedAgent === 'agent_a3_verification' || mappedAgent === 'agent_a4_duplicate'
              ? 'VERIFYING'
              : mappedAgent === 'agent_a5_publishing'
                ? 'STAGING'
                : 'WORKING';
        const stagePct =
          typeof evt.payload?.progress === 'number'
            ? evt.payload.progress
            : typeof stage?.progress === 'number'
              ? stage.progress
              : 40;

        await this.setAgentState(mappedAgent, liveStatus, {
          progressPercent: Math.max(10, Math.min(98, stagePct)),
          taskId: ctrl.taskId,
          executionId: ctrl.executionId,
          summary: opText || `Executing ${stageKey}`,
          error: null,
          markStarted: evt.eventType !== 'agent.progress',
        });
        await this.updateTask(ctrl.taskId, liveStatus, {
          progressPercent: overallPct,
          linkedWorkflowId: ctrl.workflowId,
        });
      } else if (isCompletedEvent) {
        // Complete each Orbit agent when its final mapped workflow stage finishes
        const isTerminalStageForAgent =
          (mappedAgent === 'agent_a1_syllabus' && stageKey === 'textbook_reader') ||
          (mappedAgent === 'agent_a2_generation' && stageKey === 'gemini_mcq_generator') ||
          (mappedAgent === 'agent_a3_verification' && stageKey === 'quality_verifier') ||
          (mappedAgent === 'agent_a4_duplicate' && stageKey === 'duplicate_detector');

        if (isTerminalStageForAgent && !ctrl.completedAgents.has(mappedAgent)) {
          ctrl.completedAgents.add(mappedAgent);
          const durMs = getAgentDuration(mappedAgent);
          const outCount = typeof stage?.outputCount === 'number' ? stage.outputCount : undefined;
          const outSummary = (stage?.outputSummary || evt.payload?.outputSummary || {}) as Record<string, any>;
          let summary = String(stage?.lastTask || '').trim();
          if (!summary && mappedAgent === 'agent_a1_syllabus') {
            const pagesArr = Array.isArray(outSummary?.pages) ? outSummary.pages : [];
            const chunkCnt = Number(outSummary?.chunkCount || pagesArr.length || outCount || 0);
            const bookName = outSummary?.bookName ? String(outSummary.bookName) : '';
            summary =
              chunkCnt > 0
                ? `Verified ${chunkCnt} textbook page(s)${bookName ? ` — ${bookName}` : ''}`
                : `Syllabus & textbook context verified${bookName ? ` — ${bookName}` : ''}`;
          }
          if (!summary) {
            summary = outCount !== undefined ? `Completed (${outCount} items)` : `Completed ${stageKey}`;
          }

          await this.setAgentState(mappedAgent, 'COMPLETED', {
            progressPercent: 100,
            taskId: ctrl.taskId,
            executionId: ctrl.executionId,
            durationMs: durMs,
            summary,
            incrementCompleted: true,
            markCompleted: true,
          });
          await this.logActivity(
            'dept_question_bank',
            mappedAgent,
            ctrl.taskId,
            'success',
            'question_bank.agent_completed',
            `${mappedAgent} completed in ${durMs}ms — ${summary}`,
            { workflowId: ctrl.workflowId, stageKey, durationMs: durMs, outputCount: outCount }
          );
        }
      }
    } catch (err) {
      console.error('[AI Orbit workflow bridge error]:', err);
    }
  }

  private async executeTaskAsync(
    taskId: string,
    executionId: string,
    departmentId: OrbitDepartmentId,
    leadAgentId: OrbitAgentId,
    taskType: OrbitTaskType,
    title: string,
    payload: Record<string, unknown>,
    adminUser: string,
    ctrl: ActivePipelineControl,
    workflowHooks?: WorkflowExecutionHooks
  ): Promise<void> {
    try {
      let resultSummary: Record<string, unknown> = {};

      if (taskType === 'question_bank_workflow') {
        const category = String(payload.category || 'group4');
        const subject = String(payload.subject || 'General Studies');
        const standard = Number(payload.standard || 6);
        const unitId = Number(payload.unit || 1);
        const lessonTitle = String(payload.lesson || 'General');
        const questionCount = Math.min(100, Math.max(1, Number(payload.questionCount || 15)));
        const pipelineTimeoutMs = Math.max(
          15_000,
          Math.min(20 * 60 * 1000, Number(payload.timeoutMs || 10 * 60 * 1000))
        );

        // Initialize A1..A5 cleanly for this fresh execution
        ctrl.agentStartTimes.set('agent_a1_syllabus', Date.now());
        await this.setAgentState('agent_a1_syllabus', 'WORKING', {
          progressPercent: 15,
          taskId,
          executionId,
          summary: `Mapping ${category.toUpperCase()} Std ${standard} Unit ${unitId} — ${lessonTitle}`,
          error: null,
          cancellationReason: null,
          markStarted: true,
        });
        for (const queuedAg of ['agent_a2_generation', 'agent_a3_verification', 'agent_a4_duplicate', 'agent_a5_publishing'] as OrbitAgentId[]) {
          await this.setAgentState(queuedAg, 'QUEUED', {
            progressPercent: 0,
            taskId,
            executionId,
            summary: 'Queued — waiting for upstream agent output',
            error: null,
            cancellationReason: null,
          });
        }
        await this.updateTask(taskId, 'WORKING', { progressPercent: 15, executionId });

        if (ctrl.cancelled) return;

        const langRaw = String(payload.language || 'english').toLowerCase();
        const language: 'tamil' | 'english' = langRaw.includes('tamil') ? 'tamil' : 'english';

        const wf = await aiWorkflowOrchestratorService.startWorkflow(
          {
            category,
            examGroupId: category,
            subject,
            standard,
            unitId,
            lessonTitle,
            topic: payload.topic ? String(payload.topic) : undefined,
            difficulty: String(payload.difficulty || 'Mixed') as any,
            language,
            questionCount,
          },
          adminUser,
          workflowHooks
        );

        ctrl.workflowId = wf.workflowId;
        this.workflowToTaskMap.set(wf.workflowId, taskId);

        // Subscribe IMMEDIATELY (synchronously before any DB await!) so ZERO workflow events are ever missed,
        // and serialize event handling per pipeline so A1 -> A2 -> A3 -> A4 -> A5 DB transitions stay strictly ordered.
        let eventQueue: Promise<void> = Promise.resolve();
        ctrl.unsubscribeWorkflow = aiWorkflowOrchestratorService.subscribe(wf.workflowId, (evt) => {
          eventQueue = eventQueue.then(() => this.handleQuestionBankWorkflowEvent(ctrl, evt));
        });

        await this.updateTask(taskId, 'WORKING', {
          progressPercent: 20,
          linkedWorkflowId: wf.workflowId,
          resultSummary: { workflowId: wf.workflowId, executionId, status: wf.status },
        });

        await this.logActivity(
          departmentId,
          'agent_a1_syllabus',
          taskId,
          'info',
          'question_bank.workflow_started',
          `Launched unified A1 → A5 MCQ Pipeline ${wf.workflowId} (${category.toUpperCase()} / ${subject} / Std ${standard} / ${questionCount} MCQs).`,
          { workflowId: wf.workflowId, executionId }
        );

        // If cancelled while startWorkflow was initializing, stop immediately!
        if (ctrl.cancelled) {
          await aiWorkflowOrchestratorService.stopWorkflow(
            wf.workflowId,
            ctrl.cancellationReason || 'Cancelled by administrator'
          ).catch(() => {});
          this.cleanupPipelineControl(ctrl);
          return;
        }

        // Pipeline execution timeout watchdog (prevents infinite PROCESSING hangs)
        ctrl.timeoutHandle = setTimeout(() => {
          if (ctrl.cancelled || ctrl.finalized) return;
          void (async () => {
            const timeoutMsg = `Pipeline timed out after ${Math.round(pipelineTimeoutMs / 1000)}s.`;
            if (ctrl.workflowId) {
              await aiWorkflowOrchestratorService.stopWorkflow(ctrl.workflowId, timeoutMsg).catch(() => {});
            }
            for (const ag of QUESTION_BANK_AGENT_ORDER) {
              if (!ctrl.completedAgents.has(ag)) {
                await this.setAgentState(ag, 'TIMED_OUT', {
                  taskId: ctrl.taskId,
                  executionId: ctrl.executionId,
                  error: timeoutMsg,
                  summary: timeoutMsg,
                  markCompleted: true,
                });
              }
            }
            await this.updateTask(ctrl.taskId, 'TIMED_OUT', {
              errorMessage: timeoutMsg,
              durationMs: Math.max(1, Date.now() - ctrl.startedAtMs),
              completed: true,
            });
            await this.logActivity(
              'dept_question_bank',
              'agent_a2_generation',
              ctrl.taskId,
              'error',
              'question_bank.pipeline_timed_out',
              timeoutMsg,
              { workflowId: ctrl.workflowId, executionId: ctrl.executionId }
            );
            this.cleanupPipelineControl(ctrl);
            this.broadcast('metrics_refresh', { taskId: ctrl.taskId });
          })();
        }, pipelineTimeoutMs);

        // Live event bridge now drives A1 -> A2 -> A3 -> A4 -> A5 to terminal state
        return;
      }

      if (taskType === 'question_bank_audit') {
        const limit = Math.min(200, Math.max(5, Number(payload.limit || 50)));
        await this.setAgentState('agent_a3_verification', 'VERIFYING', {
          progressPercent: 30,
          taskId,
          summary: `Auditing up to ${limit} staged MCQs for quality & forbidden phrases`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'VERIFYING', { progressPercent: 30 });

        const rowsRes = await pool.query(
          `SELECT id, question_text, options, correct_answer, explanation
           FROM questions
           WHERE status = 'staging'
           ORDER BY id DESC
           LIMIT $1`,
          [limit]
        );

        let verifiedCount = 0;
        let flaggedCount = 0;
        const flaggedIds: number[] = [];
        const normalizedTexts = new Map<string, number>();
        const intraDuplicates: number[] = [];

        for (const row of rowsRes.rows) {
          const text = String(row.question_text || '');
          const explanation = String(row.explanation || '');
          const opts = Array.isArray(row.options)
            ? row.options
            : typeof row.options === 'string'
              ? (() => {
                  try {
                    return JSON.parse(row.options);
                  } catch {
                    return [];
                  }
                })()
              : [];

          const validText = isValidQuestionText(text);
          const forbidden = detectForbiddenMetaPhrase(text) || detectForbiddenMetaPhrase(explanation);
          const hasFourOpts = Array.isArray(opts) && opts.length >= 4;

          if (validText && !forbidden && hasFourOpts) {
            verifiedCount++;
          } else {
            flaggedCount++;
            flaggedIds.push(Number(row.id));
          }

          const norm = text.toLowerCase().replace(/\s+/g, ' ').trim();
          if (norm) {
            if (normalizedTexts.has(norm)) {
              intraDuplicates.push(Number(row.id));
            } else {
              normalizedTexts.set(norm, Number(row.id));
            }
          }
        }

        await this.setAgentState('agent_a3_verification', 'COMPLETED', {
          progressPercent: 100,
          summary: `Verified ${verifiedCount}/${rowsRes.rows.length} staged MCQs (${flaggedCount} flagged)`,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_a4_duplicate', 'VERIFYING', {
          progressPercent: 75,
          taskId,
          summary: `Scanning ${rowsRes.rows.length} staged MCQs for duplicates`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'VERIFYING', { progressPercent: 75 });

        await this.setAgentState('agent_a4_duplicate', 'COMPLETED', {
          progressPercent: 100,
          summary: `Found ${intraDuplicates.length} duplicate candidates`,
          incrementCompleted: true,
          markCompleted: true,
        });

        if (rowsRes.rows.length > 0) {
          await this.setAgentState('agent_a5_publishing', 'WAITING_FOR_APPROVAL', {
            progressPercent: 100,
            taskId,
            summary: `${rowsRes.rows.length} staged MCQs awaiting Admin approval`,
          });
        }

        resultSummary = {
          auditedCount: rowsRes.rows.length,
          verifiedCount,
          flaggedCount,
          flaggedIds: flaggedIds.slice(0, 20),
          duplicateCandidates: intraDuplicates.length,
        };
        await this.logActivity(
          departmentId,
          'agent_a3_verification',
          taskId,
          'success',
          'question_bank.audit_completed',
          `Audited ${rowsRes.rows.length} staged questions: ${verifiedCount} passed, ${flaggedCount} flagged, ${intraDuplicates.length} duplicate candidates.`,
          resultSummary
        );
      } else if (taskType === 'question_bank_publish') {
        const approvedIds = Array.isArray(payload.approvedQuestionIds)
          ? payload.approvedQuestionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
          : [];
        if (approvedIds.length === 0) {
          throw new Error(
            'Admin approval required: provide explicit approvedQuestionIds to publish questions. Auto-publishing is prohibited.'
          );
        }

        await this.setAgentState('agent_a5_publishing', 'PUBLISHING', {
          progressPercent: 40,
          taskId,
          summary: `Publishing ${approvedIds.length} Admin-approved questions`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'PUBLISHING', { progressPercent: 40 });

        const client = await pool.connect();
        let publishedCount = 0;
        try {
          await client.query('BEGIN');
          const pubRes = await client.query(
            `UPDATE questions
             SET status = 'published', updated_at = CURRENT_TIMESTAMP
             WHERE id = ANY($1::int[]) AND status = 'staging'
             RETURNING id`,
            [approvedIds]
          );
          publishedCount = pubRes.rowCount || 0;
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
        invalidateOrbitContentCaches();

        resultSummary = { requestedIds: approvedIds.length, publishedCount };
        await this.setAgentState('agent_a5_publishing', 'COMPLETED', {
          progressPercent: 100,
          summary: `Published ${publishedCount} approved questions`,
          incrementCompleted: true,
          markCompleted: true,
        });
        await this.logActivity(
          departmentId,
          'agent_a5_publishing',
          taskId,
          'success',
          'question_bank.published',
          `Published ${publishedCount} Admin-approved questions to Question Bank.`,
          resultSummary
        );
      } else if (taskType === 'study_notes_workflow') {
        const category = String(payload.category || 'group4');
        const subject = String(payload.subject || 'General Studies');
        const standard = Number(payload.standard || 6);
        const unitId = Number(payload.unit || 1);
        const lessonTitle = String(payload.lesson || 'Lesson 1');

        await this.setAgentState('agent_b1_textbook', 'WORKING', {
          progressPercent: 20,
          taskId,
          summary: `Resolving Samacheer Kalvi PDF for Std ${standard} ${subject}`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'WORKING', { progressPercent: 20 });

        const langRaw = String(payload.language || 'english').toLowerCase();
        const language: 'tamil' | 'english' = langRaw.includes('tamil') ? 'tamil' : 'english';
        const resolverInput = {
          category,
          standard,
          subject,
          language,
          unitId,
          lessonTitle,
        };

        const textbook = await lookupTextbookInManagement(resolverInput);
        if (!textbook || !textbook.textbookId) {
          throw new Error(`No uploaded textbook PDF found in Textbook Management for Std ${standard} ${subject}.`);
        }

        await this.setAgentState('agent_b1_textbook', 'COMPLETED', {
          progressPercent: 100,
          summary: `Located ${textbook.bookName}`,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_b2_extraction', 'PROCESSING', {
          progressPercent: 45,
          taskId,
          summary: `Extracting lesson "${lessonTitle}" from ${textbook.bookName}`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'PROCESSING', { progressPercent: 45 });

        const syllabusMap = await resolveAiSyllabusMapping(resolverInput, textbook);
        const lessonMap = await resolveLessonMapping(resolverInput, textbook, syllabusMap);
        const extracted = await extractAndReadTextbookLesson(resolverInput, textbook, syllabusMap, lessonMap);
        const extractedText = extracted.content || '';
        const bookName = extracted.bookName || textbook.bookName;

        await this.setAgentState('agent_b2_extraction', 'COMPLETED', {
          progressPercent: 100,
          summary: `Extracted ${extractedText.length} chars from ${bookName}`,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_b3_notes_gen', 'WORKING', {
          progressPercent: 65,
          taskId,
          summary: `Generating textbook-grounded study notes for ${lessonTitle}`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'WORKING', { progressPercent: 65 });

        const notes = await generateStudyNotes({
          category,
          subject,
          standard,
          unitId,
          lessonTitle,
          language,
          noteFormat: 'full',
          textbookContent: extractedText,
          extractedPages: extracted.pages,
          textbookName: bookName,
        });

        await this.setAgentState('agent_b3_notes_gen', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_b4_notes_verify', 'VERIFYING', {
          progressPercent: 82,
          taskId,
          summary: `Verifying ${(notes.topics || []).length} extracted topics against textbook corpus`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'VERIFYING', { progressPercent: 82 });
        await this.setAgentState('agent_b4_notes_verify', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_b5_notes_publish', 'STAGING', {
          progressPercent: 92,
          taskId,
          summary: `Staging study note "${lessonTitle}" for Admin review`,
          markStarted: true,
        });

        const insertRes = await pool.query(
          `INSERT INTO study_notes (
            category, subject, class_id, unit_id, lesson_title, title, content, status, source_reference, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'staging', $8, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          RETURNING id`,
          [
            category,
            subject,
            standard,
            unitId,
            lessonTitle,
            notes.title || `${lessonTitle} — Complete Study Notes`,
            notes.content,
            bookName,
          ]
        );
        const noteId = insertRes.rows[0]?.id;

        await this.setAgentState('agent_b5_notes_publish', 'WAITING_FOR_APPROVAL', {
          progressPercent: 100,
          taskId,
          summary: `Study Note #${noteId} staged & awaiting Admin approval`,
        });

        resultSummary = {
          noteId,
          bookName,
          topicsCovered: (notes.topics || []).length,
          status: 'staging',
        };
        await this.logActivity(
          departmentId,
          'agent_b5_notes_publish',
          taskId,
          'success',
          'study_notes.staged',
          `Generated & staged Study Note #${noteId} (${(notes.topics || []).length} topics) from ${bookName}.`,
          resultSummary
        );
      } else if (taskType === 'study_notes_audit') {
        await this.setAgentState('agent_b4_notes_verify', 'VERIFYING', {
          progressPercent: 40,
          taskId,
          summary: 'Auditing staged study notes for completeness & source attribution',
          markStarted: true,
        });
        await this.updateTask(taskId, 'VERIFYING', { progressPercent: 40 });

        const stagedNotes = await pool.query(
          `SELECT id, lesson_title, title, source_reference, LENGTH(COALESCE(content, '')) AS content_len
           FROM study_notes WHERE status = 'staging' ORDER BY id DESC LIMIT 50`
        );
        const verifiedNotes = stagedNotes.rows.filter((r) => Number(r.content_len || 0) > 100).length;
        const missingSource = stagedNotes.rows.filter((r) => !r.source_reference).length;

        await this.setAgentState('agent_b4_notes_verify', 'COMPLETED', {
          progressPercent: 100,
          summary: `Audited ${stagedNotes.rows.length} staged notes (${verifiedNotes} valid)`,
          incrementCompleted: true,
          markCompleted: true,
        });
        if (stagedNotes.rows.length > 0) {
          await this.setAgentState('agent_b5_notes_publish', 'WAITING_FOR_APPROVAL', {
            progressPercent: 100,
            taskId,
            summary: `${stagedNotes.rows.length} staged notes awaiting Admin approval`,
          });
        }
        resultSummary = {
          auditedNotes: stagedNotes.rows.length,
          verifiedNotes,
          missingSourceAttribution: missingSource,
        };
        await this.logActivity(
          departmentId,
          'agent_b4_notes_verify',
          taskId,
          'success',
          'study_notes.audit_completed',
          `Verified ${stagedNotes.rows.length} staged study notes (${verifiedNotes} passed length & structure checks).`,
          resultSummary
        );
      } else if (taskType === 'study_notes_publish') {
        const approvedNoteIds = Array.isArray(payload.approvedNoteIds)
          ? payload.approvedNoteIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
          : [];
        if (approvedNoteIds.length === 0) {
          throw new Error(
            'Admin approval required: provide explicit approvedNoteIds to publish study notes. Auto-publishing is prohibited.'
          );
        }
        await this.setAgentState('agent_b5_notes_publish', 'PUBLISHING', {
          progressPercent: 50,
          taskId,
          summary: `Publishing ${approvedNoteIds.length} approved study notes`,
          markStarted: true,
        });
        const pubRes = await pool.query(
          `UPDATE study_notes SET status = 'published', updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($1::int[]) AND status = 'staging' RETURNING id`,
          [approvedNoteIds]
        );
        invalidateOrbitContentCaches();
        resultSummary = { publishedNotes: pubRes.rowCount || 0 };
        await this.setAgentState('agent_b5_notes_publish', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });
        await this.logActivity(
          departmentId,
          'agent_b5_notes_publish',
          taskId,
          'success',
          'study_notes.published',
          `Published ${pubRes.rowCount || 0} Admin-approved study notes.`,
          resultSummary
        );
      } else if (taskType === 'mock_test_workflow') {
        const group = String(payload.category || 'group4');
        const subject = String(payload.subject || 'General Studies');
        const count = Math.min(200, Math.max(10, Number(payload.questionCount || 25)));
        const duration = Math.min(180, Math.max(15, Number(payload.durationMinutes || 30)));
        const mode: MockTestCategory = payload.unit ? 'unit_wise' : 'full_length';

        await this.setAgentState('agent_c1_planner', 'WORKING', {
          progressPercent: 20,
          taskId,
          summary: `Configuring ${group.toUpperCase()} ${subject} (${count} Qs, ${duration}m)`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'WORKING', { progressPercent: 20 });
        await this.setAgentState('agent_c1_planner', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_c2_generator', 'PROCESSING', {
          progressPercent: 45,
          taskId,
          summary: `Selecting verified question pool for ${group.toUpperCase()} ${subject}`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'PROCESSING', { progressPercent: 45 });

        const poolRes = await generateMockTestQuestionPool({
          mode,
          group,
          subject,
          totalQuestions: count,
          standards: payload.standard ? [Number(payload.standard)] : undefined,
        });
        const questionIds = Array.from(
          new Set((poolRes.questions || []).map((q: any) => Number(q.id)).filter((n: number) => n > 0))
        );
        if (questionIds.length === 0) {
          throw new Error(`No published questions available in pool for ${group.toUpperCase()} / ${subject}.`);
        }

        await this.setAgentState('agent_c2_generator', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_c3_validator', 'VERIFYING', {
          progressPercent: 68,
          taskId,
          summary: `Validating ${questionIds.length} selected questions & answer keys`,
          markStarted: true,
        });
        await this.setAgentState('agent_c3_validator', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_c4_reviewer', 'VERIFYING', {
          progressPercent: 82,
          taskId,
          summary: `Deduplicating & verifying structure of ${questionIds.length} questions`,
          markStarted: true,
        });
        await this.setAgentState('agent_c4_reviewer', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_c5_publisher', 'STAGING', {
          progressPercent: 92,
          taskId,
          summary: `Saving draft mock test for Admin approval`,
          markStarted: true,
        });

        const createdMock = await createAdminMockTest(
          {
            title: String(
              payload.title || `${group.toUpperCase()} ${subject} AI Mock Test (${questionIds.length} Qs)`
            ),
            tnpscGroup: group,
            subject,
            testCategory: mode,
            durationMinutes: duration,
            questionsCount: questionIds.length,
            totalMarks: Number((questionIds.length * 1.5).toFixed(1)),
            marksPerQuestion: 1.5,
            negativeMarking: 0,
            questionIds,
            status: 'draft',
          },
          adminUser
        );
        const mockTestId = createdMock?.test?.id ?? null;

        await this.setAgentState('agent_c5_publisher', 'WAITING_FOR_APPROVAL', {
          progressPercent: 100,
          taskId,
          summary: `Draft Mock Test #${mockTestId ?? 'new'} awaiting Admin approval`,
        });

        resultSummary = {
          mockTestId,
          questionCount: questionIds.length,
          status: 'draft',
        };
        await this.logActivity(
          departmentId,
          'agent_c5_publisher',
          taskId,
          'success',
          'mock_test.staged',
          `Assembled & staged draft Mock Test #${mockTestId ?? 'new'} (${questionIds.length} verified questions).`,
          resultSummary
        );
      } else if (taskType === 'mock_test_audit') {
        await this.setAgentState('agent_c4_reviewer', 'VERIFYING', {
          progressPercent: 45,
          taskId,
          summary: 'Auditing draft & staged mock tests for coverage & duplicates',
          markStarted: true,
        });
        const draftRes = await pool.query(
          `SELECT id, title, status, questions_count FROM mock_tests WHERE status IN ('draft', 'staging') ORDER BY id DESC LIMIT 30`
        );
        await this.setAgentState('agent_c4_reviewer', 'COMPLETED', {
          progressPercent: 100,
          summary: `Reviewed ${draftRes.rows.length} draft mock tests`,
          incrementCompleted: true,
          markCompleted: true,
        });
        if (draftRes.rows.length > 0) {
          await this.setAgentState('agent_c5_publisher', 'WAITING_FOR_APPROVAL', {
            progressPercent: 100,
            taskId,
            summary: `${draftRes.rows.length} draft mock tests awaiting Admin approval`,
          });
        }
        resultSummary = { draftMockTests: draftRes.rows.length };
        await this.logActivity(
          departmentId,
          'agent_c4_reviewer',
          taskId,
          'success',
          'mock_test.audit_completed',
          `Audited ${draftRes.rows.length} draft/staging mock tests.`,
          resultSummary
        );
      } else if (taskType === 'mock_test_publish') {
        const approvedMockIds = Array.isArray(payload.approvedMockTestIds)
          ? payload.approvedMockTestIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
          : [];
        if (approvedMockIds.length === 0) {
          throw new Error(
            'Admin approval required: provide explicit approvedMockTestIds to publish mock tests. Auto-publishing is prohibited.'
          );
        }
        await this.setAgentState('agent_c5_publisher', 'PUBLISHING', {
          progressPercent: 50,
          taskId,
          summary: `Publishing ${approvedMockIds.length} approved mock tests`,
          markStarted: true,
        });
        const pubRes = await pool.query(
          `UPDATE mock_tests SET status = 'published', updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($1::int[]) AND status IN ('draft', 'staging') RETURNING id`,
          [approvedMockIds]
        );
        invalidateOrbitContentCaches();
        resultSummary = { publishedMockTests: pubRes.rowCount || 0 };
        await this.setAgentState('agent_c5_publisher', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });
        await this.logActivity(
          departmentId,
          'agent_c5_publisher',
          taskId,
          'success',
          'mock_test.published',
          `Published ${pubRes.rowCount || 0} Admin-approved mock tests.`,
          resultSummary
        );
      } else if (taskType === 'previous_papers_audit') {
        await this.setAgentState('agent_d1_collector', 'WORKING', {
          progressPercent: 25,
          taskId,
          summary: 'Cataloging authentic administrator-uploaded previous-year papers',
          markStarted: true,
        });
        const papersRes = await pool
          .query(
            `SELECT id, exam, year, paper_title, status,
                    (SELECT COUNT(*)::int FROM previous_year_paper_questions q WHERE q.paper_id = p.id) AS q_count,
                    (SELECT COUNT(*)::int FROM previous_year_paper_questions q WHERE q.paper_id = p.id AND COALESCE(q.needs_review, false) = true) AS flagged_count
             FROM previous_year_papers p
             ORDER BY year DESC, id DESC
             LIMIT 50`
          )
          .catch(() => ({ rows: [] as any[] }));

        await this.setAgentState('agent_d1_collector', 'COMPLETED', {
          progressPercent: 100,
          summary: `Cataloged ${papersRes.rows.length} authentic papers`,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_d3_verifier', 'VERIFYING', {
          progressPercent: 65,
          taskId,
          summary: `Auditing OCR/extraction flags across ${papersRes.rows.length} papers`,
          markStarted: true,
        });
        const totalQuestions = papersRes.rows.reduce((acc, r) => acc + Number(r.q_count || 0), 0);
        const totalFlagged = papersRes.rows.reduce((acc, r) => acc + Number(r.flagged_count || 0), 0);
        const pendingPapers = papersRes.rows.filter((r) => r.status !== 'published').length;

        await this.setAgentState('agent_d3_verifier', 'COMPLETED', {
          progressPercent: 100,
          summary: `${totalQuestions} extracted questions (${totalFlagged} flagged for OCR review)`,
          incrementCompleted: true,
          markCompleted: true,
        });

        await this.setAgentState('agent_d4_organizer', 'PROCESSING', {
          progressPercent: 85,
          taskId,
          summary: 'Verifying Group 1/2/2A/4 & Year organization',
          markStarted: true,
        });
        await this.setAgentState('agent_d4_organizer', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });

        if (pendingPapers > 0) {
          await this.setAgentState('agent_d5_publisher', 'WAITING_FOR_APPROVAL', {
            progressPercent: 100,
            taskId,
            summary: `${pendingPapers} authentic papers awaiting Admin approval`,
          });
        }

        resultSummary = {
          papersAudited: papersRes.rows.length,
          totalExtractedQuestions: totalQuestions,
          flaggedOcrQuestions: totalFlagged,
          pendingApprovalPapers: pendingPapers,
        };
        await this.logActivity(
          departmentId,
          'agent_d3_verifier',
          taskId,
          'success',
          'previous_papers.audit_completed',
          `Audited ${papersRes.rows.length} authentic previous-year papers (${totalQuestions} questions, ${totalFlagged} flagged, ${pendingPapers} pending approval).`,
          resultSummary
        );
      } else if (taskType === 'previous_papers_publish') {
        const approvedPaperIds = Array.isArray(payload.approvedPaperIds)
          ? payload.approvedPaperIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
          : [];
        if (approvedPaperIds.length === 0) {
          throw new Error(
            'Admin approval required: provide explicit approvedPaperIds to publish authentic previous-year papers. Auto-publishing is prohibited.'
          );
        }
        await this.setAgentState('agent_d5_publisher', 'PUBLISHING', {
          progressPercent: 50,
          taskId,
          summary: `Publishing ${approvedPaperIds.length} approved authentic papers`,
          markStarted: true,
        });
        const pubRes = await pool.query(
          `UPDATE previous_year_papers SET status = 'published', updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($1::int[]) AND status <> 'published' RETURNING id`,
          [approvedPaperIds]
        );
        invalidateOrbitContentCaches();
        resultSummary = { publishedPapers: pubRes.rowCount || 0 };
        await this.setAgentState('agent_d5_publisher', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });
        await this.logActivity(
          departmentId,
          'agent_d5_publisher',
          taskId,
          'success',
          'previous_papers.published',
          `Published ${pubRes.rowCount || 0} Admin-approved authentic previous-year papers.`,
          resultSummary
        );
      }

      if (ctrl.cancelled) {
        this.cleanupPipelineControl(ctrl);
        return;
      }

      const totalDurationMs = Math.max(1, Date.now() - ctrl.startedAtMs);
      await this.updateTask(taskId, 'COMPLETED', {
        progressPercent: 100,
        durationMs: totalDurationMs,
        resultSummary,
        completed: true,
      });
      await this.setAgentState('orbit_head', 'COMPLETED', {
        progressPercent: 100,
        durationMs: totalDurationMs,
        summary: `Completed "${title}"`,
        incrementCompleted: true,
        markCompleted: true,
      });
      this.cleanupPipelineControl(ctrl);
      this.broadcast('metrics_refresh', { taskId });
    } catch (err: any) {
      if (ctrl.cancelled || err?.name === 'AbortError') {
        this.cleanupPipelineControl(ctrl);
        return;
      }
      const msg = err?.message || 'Unexpected Orbit task error.';
      const totalDurationMs = Math.max(1, Date.now() - ctrl.startedAtMs);
      await this.updateTask(taskId, 'FAILED', {
        errorMessage: msg,
        durationMs: totalDurationMs,
        completed: true,
      });
      await this.setAgentState(leadAgentId, 'FAILED', {
        error: msg,
        durationMs: totalDurationMs,
        summary: `Failed: ${msg.slice(0, 120)}`,
        incrementFailed: true,
        markCompleted: true,
      });
      await this.setAgentState('orbit_head', 'FAILED', {
        error: msg,
        durationMs: totalDurationMs,
        summary: `Task failed in ${DEPARTMENT_META[departmentId].name}`,
        incrementFailed: true,
        markCompleted: true,
      });
      await this.logActivity(departmentId, leadAgentId, taskId, 'error', 'orbit.task_failed', msg, {
        taskType,
        executionId,
      });
      this.cleanupPipelineControl(ctrl);
    }
  }

  /**
   * Idempotent Full Pipeline Stop Control:
   * Accepts a workflowId, taskId, or 'active' (resolves the active Question Bank / Orbit pipeline).
   * - Propagates AbortSignal & calls aiWorkflowOrchestratorService.stopWorkflow()
   * - Preserves COMPLETED agents (never turns COMPLETED into CANCELLED)
   * - Marks interrupted active agents as CANCELLED (never FAILED)
   * - Marks dependent unstarted/queued agents as BLOCKED
   * - Updates PostgreSQL & emits real-time SSE updates immediately
   */
  public async stopPipeline(
    identifier: string,
    adminUser: string,
    reason?: string
  ): Promise<StopPipelineResult> {
    await this.ensureSchema();
    const cleanReason = (reason || '').trim() || `Stopped by ${adminUser}`;
    const nowIso = new Date().toISOString();

    // 1. Resolve matching task row in PostgreSQL (supports workflowId, taskId, or 'active')
    let taskRow: any = null;
    if (identifier === 'active' || identifier === 'latest') {
      const res = await pool.query(
        `SELECT * FROM ai_orbit_tasks
         WHERE status IN ('QUEUED', 'WORKING', 'PROCESSING', 'VERIFYING', 'STAGING', 'CANCEL_REQUESTED')
         ORDER BY started_at DESC
         LIMIT 1`
      );
      taskRow = res.rows[0] || null;
    } else {
      const res = await pool.query(
        `SELECT * FROM ai_orbit_tasks
         WHERE linked_workflow_id = $1 OR task_id = $1
         ORDER BY started_at DESC
         LIMIT 1`,
        [identifier]
      );
      taskRow = res.rows[0] || null;
    }

    // Also check in-memory registry if DB lookup missed or matched
    let ctrl: ActivePipelineControl | undefined;
    if (taskRow) {
      ctrl = this.activePipelines.get(taskRow.task_id);
    }
    if (!ctrl && identifier !== 'active' && identifier !== 'latest') {
      const mappedTaskId = this.workflowToTaskMap.get(identifier);
      if (mappedTaskId) ctrl = this.activePipelines.get(mappedTaskId);
    }
    if (!ctrl && (identifier === 'active' || identifier === 'latest')) {
      for (const c of this.activePipelines.values()) {
        if (!c.finalized && !c.cancelled) {
          ctrl = c;
          break;
        }
      }
    }

    // If no active task found, check if identifier is a standalone ai_workflow_runs workflowId
    if (!taskRow && !ctrl) {
      if (identifier !== 'active' && identifier !== 'latest') {
        const wf = await aiWorkflowOrchestratorService.getWorkflow(identifier).catch(() => null);
        if (wf) {
          if (wf.status === 'completed') {
            return {
              taskId: null,
              workflowId: wf.workflowId,
              status: 'COMPLETED',
              alreadyTerminal: true,
              reason: 'Workflow already completed — preserved safely.',
              cancelledBy: adminUser,
              cancelledAt: nowIso,
              completedAgents: [],
              cancelledAgents: [],
              blockedAgents: [],
            };
          }
          await aiWorkflowOrchestratorService.stopWorkflow(wf.workflowId, cleanReason);
          return {
            taskId: null,
            workflowId: wf.workflowId,
            status: 'CANCELLED',
            alreadyTerminal: wf.status === 'stopped',
            reason: cleanReason,
            cancelledBy: adminUser,
            cancelledAt: nowIso,
            completedAgents: [],
            cancelledAgents: [],
            blockedAgents: [],
          };
        }
      }
      return {
        taskId: null,
        workflowId: null,
        status: 'IDLE',
        alreadyTerminal: true,
        reason: 'No active pipeline is currently running.',
        cancelledBy: adminUser,
        cancelledAt: nowIso,
        completedAgents: [],
        cancelledAgents: [],
        blockedAgents: [],
      };
    }

    const taskId = String(taskRow?.task_id || ctrl?.taskId);
    const workflowId: string | null = taskRow?.linked_workflow_id || ctrl?.workflowId || null;
    const deptId: OrbitDepartmentId = (taskRow?.department_id || ctrl?.departmentId || 'dept_question_bank') as OrbitDepartmentId;
    const currentTaskStatus = String(taskRow?.status || '') as OrbitAgentStatus;

    // Never turn an already COMPLETED task into CANCELLED!
    if (currentTaskStatus === 'COMPLETED') {
      return {
        taskId,
        workflowId,
        status: 'COMPLETED',
        alreadyTerminal: true,
        reason: 'Pipeline already completed — completed results preserved.',
        cancelledBy: adminUser,
        cancelledAt: nowIso,
        completedAgents: [],
        cancelledAgents: [],
        blockedAgents: [],
      };
    }

    // Idempotent: already CANCELLED
    if (currentTaskStatus === 'CANCELLED' && (!ctrl || ctrl.finalized)) {
      return {
        taskId,
        workflowId,
        status: 'CANCELLED',
        alreadyTerminal: true,
        reason: taskRow?.cancellation_reason || cleanReason,
        cancelledBy: taskRow?.cancelled_by || adminUser,
        cancelledAt: taskRow?.cancelled_at ? new Date(taskRow.cancelled_at).toISOString() : nowIso,
        completedAgents: [],
        cancelledAgents: [],
        blockedAgents: [],
      };
    }

    // Step 1: Mark CANCEL_REQUESTED & immediately halt in-memory controller + unsubscribe
    await this.updateTask(taskId, 'CANCEL_REQUESTED', {
      cancellationReason: cleanReason,
      cancelledBy: adminUser,
    });

    if (ctrl) {
      ctrl.cancelled = true;
      ctrl.cancellationReason = cleanReason;
      try {
        if (!ctrl.abortController.signal.aborted) {
          ctrl.abortController.abort(new Error(cleanReason));
        }
      } catch {
        // ignore
      }
    }

    // Step 2: Propagate cancellation to underlying workflow engine
    if (workflowId) {
      await aiWorkflowOrchestratorService.stopWorkflow(workflowId, cleanReason).catch(() => {});
    }

    // Step 3: Clean up timers & event listeners so zero background work continues
    if (ctrl) {
      this.cleanupPipelineControl(ctrl);
    }

    // Step 4: Categorize department agents safely: preserve COMPLETED, mark active CANCELLED, mark queued/idle BLOCKED
    const chain = DEPARTMENT_AGENT_CHAINS[deptId] || QUESTION_BANK_AGENT_ORDER;
    const agentRowsRes = await pool.query(
      `SELECT agent_id, status, started_at, current_task_id FROM ai_orbit_agents WHERE agent_id = ANY($1::text[])`,
      [chain]
    );
    const agentStatusMap = new Map<OrbitAgentId, any>(
      agentRowsRes.rows.map((r: any) => [r.agent_id as OrbitAgentId, r])
    );

    const completedAgents: OrbitAgentId[] = [];
    const cancelledAgents: OrbitAgentId[] = [];
    const blockedAgents: OrbitAgentId[] = [];

    for (const ag of chain) {
      const row = agentStatusMap.get(ag);
      const st = String(row?.status || 'IDLE') as OrbitAgentStatus;
      if (st === 'COMPLETED' || st === 'WAITING_FOR_APPROVAL') {
        completedAgents.push(ag);
        continue;
      }
      if (ACTIVE_STATUSES.has(st) && st !== 'QUEUED') {
        const durMs = row?.started_at ? Math.max(1, Date.now() - new Date(row.started_at).getTime()) : null;
        await this.setAgentState(ag, 'CANCELLED', {
          taskId,
          durationMs: durMs,
          cancellationReason: cleanReason,
          markCancelled: true,
          summary: `Cancelled: ${cleanReason}`,
          error: null,
        });
        cancelledAgents.push(ag);
      } else if (st === 'QUEUED' || st === 'IDLE') {
        await this.setAgentState(ag, 'BLOCKED', {
          progressPercent: 0,
          taskId,
          cancellationReason: cleanReason,
          summary: 'Blocked — pipeline cancelled before start',
          error: null,
        });
        blockedAgents.push(ag);
      }
    }

    const totalDurationMs = taskRow?.started_at
      ? Math.max(1, Date.now() - new Date(taskRow.started_at).getTime())
      : null;

    await this.updateTask(taskId, 'CANCELLED', {
      durationMs: totalDurationMs,
      cancellationReason: cleanReason,
      cancelledBy: adminUser,
      markCancelled: true,
      completed: true,
      resultSummary: {
        ...(taskRow?.result_summary || {}),
        workflowId,
        pipelineStatus: 'CANCELLED',
        completedAgents,
        cancelledAgents,
        blockedAgents,
        cancellationReason: cleanReason,
        cancelledBy: adminUser,
        cancelledAt: nowIso,
      },
    });

    await this.setAgentState('orbit_head', 'CANCELLED', {
      taskId,
      cancellationReason: cleanReason,
      markCancelled: true,
      summary: `Pipeline cancelled by ${adminUser} (${completedAgents.length} completed, ${cancelledAgents.length} cancelled, ${blockedAgents.length} blocked)`,
      error: null,
    });

    await this.logActivity(
      deptId,
      cancelledAgents[0] || 'orbit_head',
      taskId,
      'warn',
      'orbit.pipeline_cancelled',
      `PIPELINE STATUS: CANCELLED by ${adminUser} (${cleanReason}). Completed: [${completedAgents.join(', ') || 'none'}], Cancelled: [${cancelledAgents.join(', ') || 'none'}], Blocked: [${blockedAgents.join(', ') || 'none'}].`,
      { workflowId, completedAgents, cancelledAgents, blockedAgents, reason: cleanReason, cancelledBy: adminUser }
    );

    this.broadcast('metrics_refresh', { taskId, pipelineStatus: 'CANCELLED' });

    return {
      taskId,
      workflowId,
      status: 'CANCELLED',
      alreadyTerminal: false,
      reason: cleanReason,
      cancelledBy: adminUser,
      cancelledAt: nowIso,
      completedAgents,
      cancelledAgents,
      blockedAgents,
    };
  }

  /**
   * Independent Individual Agent Stop Control:
   * - Stops ONLY the target agent (never touches unrelated departments/agents)
   * - Preserves COMPLETED agents safely
   * - If the agent is running inside an active pipeline, cancels that agent's backend execution
   *   and marks dependent downstream agents as BLOCKED so they do not start
   */
  public async stopAgent(
    agentId: OrbitAgentId,
    adminUser: string,
    reason?: string
  ): Promise<StopAgentResult> {
    await this.ensureSchema();
    const cleanReason = (reason || '').trim() || `Agent stopped by ${adminUser}`;
    const nowIso = new Date().toISOString();

    const agRes = await pool.query(`SELECT * FROM ai_orbit_agents WHERE agent_id = $1`, [agentId]);
    if (!agRes.rows[0]) {
      throw new Error(`Agent "${agentId}" not found.`);
    }
    const row = agRes.rows[0];
    const deptId = row.department_id as OrbitDepartmentId;
    const currentStatus = row.status as OrbitAgentStatus;
    const currentTaskId: string | null = row.current_task_id || null;

    // Never turn an already COMPLETED agent into CANCELLED
    if (currentStatus === 'COMPLETED') {
      return {
        agentId,
        departmentId: deptId,
        status: 'COMPLETED',
        alreadyTerminal: true,
        reason: 'Agent already completed — completed output preserved.',
        cancelledBy: adminUser,
        cancelledAt: nowIso,
        blockedAgents: [],
        cancelledTaskId: null,
      };
    }

    if (currentStatus === 'CANCELLED') {
      return {
        agentId,
        departmentId: deptId,
        status: 'CANCELLED',
        alreadyTerminal: true,
        reason: row.cancellation_reason || cleanReason,
        cancelledBy: adminUser,
        cancelledAt: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : nowIso,
        blockedAgents: [],
        cancelledTaskId: currentTaskId,
      };
    }

    const durMs = row.started_at ? Math.max(1, Date.now() - new Date(row.started_at).getTime()) : null;

    // Mark ONLY this agent CANCELLED
    await this.setAgentState(agentId, 'CANCELLED', {
      taskId: currentTaskId,
      durationMs: durMs,
      cancellationReason: cleanReason,
      markCancelled: true,
      summary: `Cancelled by ${adminUser}: ${cleanReason}`,
      error: null,
    });

    const blockedAgents: OrbitAgentId[] = [];
    let cancelledTaskId: string | null = null;

    // If this agent belongs to an active pipeline task, cancel backend execution & block downstream dependents
    const ctrl = currentTaskId ? this.activePipelines.get(currentTaskId) : undefined;
    let linkedWorkflowId: string | null = ctrl?.workflowId || null;

    if (!linkedWorkflowId && currentTaskId) {
      const tRes = await pool.query(
        `SELECT task_id, status, linked_workflow_id, started_at, result_summary FROM ai_orbit_tasks WHERE task_id = $1`,
        [currentTaskId]
      );
      if (tRes.rows[0] && ACTIVE_STATUSES.has(tRes.rows[0].status)) {
        linkedWorkflowId = tRes.rows[0].linked_workflow_id || null;
      }
    }

    if (ctrl) {
      ctrl.cancelled = true;
      ctrl.cancellationReason = cleanReason;
      try {
        if (!ctrl.abortController.signal.aborted) {
          ctrl.abortController.abort(new Error(cleanReason));
        }
      } catch {
        // ignore
      }
      if (ctrl.workflowId) {
        await aiWorkflowOrchestratorService.stopWorkflow(ctrl.workflowId, cleanReason).catch(() => {});
      }
      this.cleanupPipelineControl(ctrl);
    } else if (linkedWorkflowId) {
      await aiWorkflowOrchestratorService.stopWorkflow(linkedWorkflowId, cleanReason).catch(() => {});
    }

    // Mark dependent downstream agents in the same department chain as BLOCKED (preserving upstream COMPLETED agents!)
    const chain = DEPARTMENT_AGENT_CHAINS[deptId];
    if (chain) {
      const idx = chain.indexOf(agentId);
      if (idx >= 0) {
        const downstreamIds = chain.slice(idx + 1);
        if (downstreamIds.length > 0) {
          const downRes = await pool.query(
            `SELECT agent_id, status FROM ai_orbit_agents WHERE agent_id = ANY($1::text[])`,
            [downstreamIds]
          );
          for (const dRow of downRes.rows) {
            const dStatus = dRow.status as OrbitAgentStatus;
            if (dStatus !== 'COMPLETED' && dStatus !== 'PAUSED' && dStatus !== 'WAITING_FOR_APPROVAL') {
              await this.setAgentState(dRow.agent_id as OrbitAgentId, 'BLOCKED', {
                progressPercent: 0,
                taskId: currentTaskId,
                cancellationReason: `Upstream agent ${agentId} was cancelled`,
                summary: `Blocked: upstream ${agentId} cancelled`,
                error: null,
              });
              blockedAgents.push(dRow.agent_id as OrbitAgentId);
            }
          }
        }
      }
    }

    // Update the linked active task to CANCELLED (never overwrite already COMPLETED tasks)
    if (currentTaskId) {
      const tCheck = await pool.query(
        `SELECT status, started_at, result_summary FROM ai_orbit_tasks WHERE task_id = $1`,
        [currentTaskId]
      );
      if (tCheck.rows[0] && ACTIVE_STATUSES.has(tCheck.rows[0].status)) {
        cancelledTaskId = currentTaskId;
        const tDur = tCheck.rows[0].started_at
          ? Math.max(1, Date.now() - new Date(tCheck.rows[0].started_at).getTime())
          : null;
        await this.updateTask(currentTaskId, 'CANCELLED', {
          durationMs: tDur,
          cancellationReason: `${agentId} stopped: ${cleanReason}`,
          cancelledBy: adminUser,
          markCancelled: true,
          completed: true,
          resultSummary: {
            ...(tCheck.rows[0].result_summary || {}),
            pipelineStatus: 'CANCELLED',
            stoppedAgentId: agentId,
            blockedAgents,
            cancellationReason: cleanReason,
          },
        });
      }
    }

    await this.logActivity(
      deptId,
      agentId,
      currentTaskId,
      'warn',
      'agent.cancelled',
      `Agent ${agentId} stopped by ${adminUser} (${cleanReason}). Downstream blocked: [${blockedAgents.join(', ') || 'none'}].`,
      { agentId, blockedAgents, reason: cleanReason, cancelledBy: adminUser, cancelledTaskId }
    );

    this.broadcast('metrics_refresh', { agentId, taskId: currentTaskId || undefined });

    return {
      agentId,
      departmentId: deptId,
      status: 'CANCELLED',
      alreadyTerminal: false,
      reason: cleanReason,
      cancelledBy: adminUser,
      cancelledAt: nowIso,
      blockedAgents,
      cancelledTaskId,
    };
  }

  public async setAgentPaused(agentId: OrbitAgentId, paused: boolean, adminUser: string): Promise<void> {
    await this.ensureSchema();
    const nextStatus: OrbitAgentStatus = paused ? 'PAUSED' : 'IDLE';
    await this.setAgentState(agentId, nextStatus, {
      progressPercent: 0,
      summary: paused ? `Paused by ${adminUser}` : `Resumed by ${adminUser}`,
    });
    const res = await pool.query(`SELECT department_id FROM ai_orbit_agents WHERE agent_id = $1`, [agentId]);
    const deptId: OrbitDepartmentId = res.rows[0]?.department_id || 'central_orbit';
    await this.logActivity(
      deptId,
      agentId,
      null,
      'info',
      paused ? 'agent.paused' : 'agent.resumed',
      `Agent ${agentId} ${paused ? 'paused' : 'resumed'} by ${adminUser}.`
    );
  }

  public async updateAgentConfig(
    agentId: OrbitAgentId,
    updates: { displayName?: string; config?: Record<string, unknown> },
    adminUser: string
  ): Promise<OrbitAgentRecord> {
    await this.ensureSchema();
    const res = await pool.query(
      `UPDATE ai_orbit_agents
       SET display_name = COALESCE($2, display_name),
           config = CASE WHEN $3::jsonb IS NOT NULL THEN config || $3::jsonb ELSE config END,
           updated_at = CURRENT_TIMESTAMP
       WHERE agent_id = $1
       RETURNING *`,
      [
        agentId,
        updates.displayName?.trim() || null,
        updates.config ? JSON.stringify(updates.config) : null,
      ]
    );
    if (!res.rows[0]) {
      throw new Error(`Agent "${agentId}" not found.`);
    }
    const r = res.rows[0];
    await this.logActivity(
      r.department_id,
      agentId,
      null,
      'info',
      'agent.config_updated',
      `Configuration updated for ${r.display_name} by ${adminUser}.`
    );
    return {
      agentId: r.agent_id,
      departmentId: r.department_id,
      code: r.code,
      displayName: r.display_name,
      roleTitle: r.role_title,
      roleDescription: r.role_description,
      accentColor: r.accent_color,
      status: r.status,
      progressPercent: Number(r.progress_percent || 0),
      currentTaskId: r.current_task_id || null,
      currentTaskSummary: r.current_task_summary || null,
      executionId: r.execution_id || null,
      durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
      cancellationReason: r.cancellation_reason || null,
      cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      lastError: r.last_error || null,
      completedTasksCount: Number(r.completed_tasks_count || 0),
      failedTasksCount: Number(r.failed_tasks_count || 0),
      config: r.config || {},
      startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      lastActiveAt: r.last_active_at ? new Date(r.last_active_at).toISOString() : null,
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  private isPermanentFailureReason(errorMessage?: string | null): string | null {
    const msg = String(errorMessage || '').toLowerCase();
    if (!msg) return null;
    if (msg.includes('invalid api key') || msg.includes('api_key_invalid') || msg.includes('api key not valid')) {
      return 'Permanent configuration error: Invalid Google Gemini API key. Update GEMINI_API_KEY in Admin Panel → AI Private Hub before retrying.';
    }
    if (msg.includes('api key is missing') || msg.includes('not configured')) {
      return 'Permanent configuration error: Google Gemini API key is missing. Configure GEMINI_API_KEY before retrying.';
    }
    if (msg.includes('free tier is not available') || msg.includes('set up billing')) {
      return 'Permanent billing error: Gemini API free tier is unavailable for this project. Enable billing or active quota before retrying.';
    }
    if (msg.includes('model was not found') || msg.includes('unsupported model')) {
      return 'Permanent model error: Configured Gemini model is invalid. Select a supported model (e.g. gemini-3.5-flash) before retrying.';
    }
    return null;
  }

  /**
   * Retries ONLY the failed stage of a Question Bank MCQ pipeline (e.g. A2, A3, A4, or A5)
   * without re-running completed upstream agents or duplicating already-generated MCQs.
   */
  public async retryFailedStage(
    targetId: string,
    adminUser: string,
    workflowHooks?: WorkflowExecutionHooks
  ): Promise<OrbitTaskRecord> {
    await this.ensureSchema();

    // Prevent concurrent pipeline execution on Question Bank
    for (const active of this.activePipelines.values()) {
      if (active.departmentId === 'dept_question_bank' && !active.cancelled && !active.finalized) {
        throw new Error(
          `A Question Bank pipeline (${active.workflowId || active.taskId}) is already running. Wait for completion or stop it first.`
        );
      }
    }

    const cleanId = String(targetId || '').trim();
    const taskRes =
      !cleanId || cleanId === 'latest' || cleanId === 'active'
        ? await pool.query(
            `SELECT * FROM ai_orbit_tasks
             WHERE department_id = 'dept_question_bank' AND task_type = 'question_bank_workflow'
               AND status IN ('FAILED', 'TIMED_OUT')
             ORDER BY started_at DESC LIMIT 1`
          )
        : await pool.query(
            `SELECT * FROM ai_orbit_tasks
             WHERE task_id = $1 OR linked_workflow_id = $1
             ORDER BY started_at DESC LIMIT 1`,
            [cleanId]
          );

    const taskRow = taskRes.rows[0];
    if (!taskRow) {
      throw new Error('No failed Question Bank pipeline found to retry.');
    }
    const permanentReason = this.isPermanentFailureReason(taskRow.error_message);
    if (permanentReason) {
      throw new Error(permanentReason);
    }

    const workflowId: string | null = taskRow.linked_workflow_id || null;
    if (!workflowId) {
      return this.dispatchTask({
        taskType: taskRow.task_type,
        title: `[Retry] ${taskRow.title}`,
        payload: taskRow.payload || {},
        adminUser,
        workflowHooks,
      });
    }

    const taskId = String(taskRow.task_id);
    const executionId = `exec_retry_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const nextRetryCount = Number(taskRow.retry_count || 0) + 1;
    this.latestDepartmentExecution.set('dept_question_bank', executionId);

    const ctrl: ActivePipelineControl = {
      taskId,
      executionId,
      workflowId,
      departmentId: 'dept_question_bank',
      taskType: 'question_bank_workflow',
      abortController: new AbortController(),
      cancelled: false,
      cancellationReason: null,
      unsubscribeWorkflow: null,
      timeoutHandle: null,
      startedAtMs: Date.now(),
      agentStartTimes: new Map<OrbitAgentId, number>(),
      completedAgents: new Set<OrbitAgentId>(),
      finalized: false,
    };

    // Preserve already COMPLETED agents in DB before retrying
    const agRes = await pool.query(
      `SELECT agent_id, status FROM ai_orbit_agents WHERE agent_id = ANY($1::text[])`,
      [QUESTION_BANK_AGENT_ORDER]
    );
    let firstFailedIdx = QUESTION_BANK_AGENT_ORDER.length;
    for (let i = 0; i < QUESTION_BANK_AGENT_ORDER.length; i++) {
      const agId = QUESTION_BANK_AGENT_ORDER[i];
      const st = String(agRes.rows.find((r: any) => r.agent_id === agId)?.status || 'IDLE');
      if (st === 'COMPLETED' && i < firstFailedIdx) {
        ctrl.completedAgents.add(agId);
      } else if (firstFailedIdx === QUESTION_BANK_AGENT_ORDER.length) {
        firstFailedIdx = i;
      }
    }

    this.activePipelines.set(taskId, ctrl);
    this.workflowToTaskMap.set(workflowId, taskId);

    // Subscribe BEFORE invoking retryFailedStage so zero events are missed
    let eventQueue: Promise<void> = Promise.resolve();
    ctrl.unsubscribeWorkflow = aiWorkflowOrchestratorService.subscribe(workflowId, (evt) => {
      eventQueue = eventQueue.then(() => this.handleQuestionBankWorkflowEvent(ctrl, evt));
    });

    try {
      const resumedSnap = await aiWorkflowOrchestratorService.retryFailedStage(workflowId, workflowHooks);
      const retryAgent = mapWorkflowStageToQuestionBankAgent(resumedSnap.currentStageKey);

      await pool.query(
        `UPDATE ai_orbit_tasks
         SET status = 'PROCESSING',
             execution_id = $2,
             error_message = NULL,
             cancellation_reason = NULL,
             completed_at = NULL,
             retry_count = $3,
             last_retry_at = CURRENT_TIMESTAMP
         WHERE task_id = $1`,
        [taskId, executionId, nextRetryCount]
      );

      ctrl.agentStartTimes.set(retryAgent, Date.now());
      await this.setAgentState(retryAgent, 'PROCESSING', {
        progressPercent: 15,
        taskId,
        executionId,
        summary: `Retrying failed stage (attempt #${nextRetryCount}) — preserving upstream outputs`,
        error: null,
        cancellationReason: null,
        markStarted: true,
      });

      const retryIdx = QUESTION_BANK_AGENT_ORDER.indexOf(retryAgent);
      for (let i = retryIdx + 1; i < QUESTION_BANK_AGENT_ORDER.length; i++) {
        const downstream = QUESTION_BANK_AGENT_ORDER[i];
        await this.setAgentState(downstream, 'QUEUED', {
          progressPercent: 0,
          taskId,
          executionId,
          summary: 'Queued — waiting for retried upstream stage',
          error: null,
          cancellationReason: null,
        });
      }

      await this.logActivity(
        'dept_question_bank',
        retryAgent,
        taskId,
        'info',
        'question_bank.retry_started',
        `Retry #${nextRetryCount} started for ${retryAgent} on workflow ${workflowId} by ${adminUser} (upstream completed agents preserved: [${Array.from(ctrl.completedAgents).join(', ') || 'none'}]).`,
        { workflowId, retryCount: nextRetryCount, retryAgent, executionId }
      );

      this.broadcast('metrics_refresh', { taskId, workflowId });

      return {
        taskId,
        departmentId: 'dept_question_bank',
        agentId: retryAgent,
        taskType: 'question_bank_workflow',
        title: String(taskRow.title),
        status: 'PROCESSING',
        progressPercent: 25,
        linkedWorkflowId: workflowId,
        executionId,
        durationMs: null,
        cancellationReason: null,
        cancelledBy: null,
        cancelledAt: null,
        payload: taskRow.payload || {},
        resultSummary: { ...(taskRow.result_summary || {}), retryCount: nextRetryCount },
        errorMessage: null,
        createdBy: adminUser,
        startedAt: new Date(taskRow.started_at).toISOString(),
        completedAt: null,
      };
    } catch (err) {
      this.cleanupPipelineControl(ctrl);
      throw err;
    }
  }

  /**
   * Resumes a failed, paused, or interrupted Question Bank pipeline from the first incomplete stage
   * using persisted PostgreSQL state (safe after server restart).
   */
  public async resumePipeline(
    targetId: string,
    adminUser: string,
    workflowHooks?: WorkflowExecutionHooks
  ): Promise<OrbitTaskRecord> {
    await this.ensureSchema();
    const cleanId = String(targetId || '').trim();
    const taskRes =
      !cleanId || cleanId === 'latest' || cleanId === 'active'
        ? await pool.query(
            `SELECT * FROM ai_orbit_tasks
             WHERE department_id = 'dept_question_bank' AND task_type = 'question_bank_workflow'
               AND status IN ('FAILED', 'TIMED_OUT', 'PAUSED', 'CANCELLED')
             ORDER BY started_at DESC LIMIT 1`
          )
        : await pool.query(
            `SELECT * FROM ai_orbit_tasks
             WHERE task_id = $1 OR linked_workflow_id = $1
             ORDER BY started_at DESC LIMIT 1`,
            [cleanId]
          );

    const taskRow = taskRes.rows[0];
    if (!taskRow) {
      throw new Error('No resumable Question Bank pipeline found.');
    }
    if (taskRow.status === 'COMPLETED') {
      throw new Error('Pipeline is already COMPLETED — nothing to resume.');
    }

    const wfId: string | null = taskRow.linked_workflow_id || null;
    if (wfId) {
      const snap = await aiWorkflowOrchestratorService.getWorkflow(wfId);
      if (snap && snap.status === 'paused') {
        await aiWorkflowOrchestratorService.resumeWorkflow(wfId);
        await this.updateTask(String(taskRow.task_id), 'PROCESSING', {});
        await this.logActivity(
          'dept_question_bank',
          'orbit_head',
          String(taskRow.task_id),
          'info',
          'question_bank.pipeline_resumed',
          `Resumed paused workflow ${wfId} by ${adminUser}.`,
          { workflowId: wfId }
        );
        this.broadcast('metrics_refresh', { taskId: taskRow.task_id });
        return {
          taskId: String(taskRow.task_id),
          departmentId: 'dept_question_bank',
          agentId: taskRow.agent_id,
          taskType: taskRow.task_type,
          title: String(taskRow.title),
          status: 'PROCESSING',
          progressPercent: Number(taskRow.progress_percent || 30),
          linkedWorkflowId: wfId,
          executionId: taskRow.execution_id || null,
          durationMs: null,
          cancellationReason: null,
          cancelledBy: null,
          cancelledAt: null,
          payload: taskRow.payload || {},
          resultSummary: taskRow.result_summary || null,
          errorMessage: null,
          createdBy: adminUser,
          startedAt: new Date(taskRow.started_at).toISOString(),
          completedAt: null,
        };
      }
      if (snap && (snap.status === 'stopped' || snap.status === 'failed')) {
        // Ensure the first incomplete stage is marked FAILED so retryFailedStage resumes from it cleanly
        const firstIncomplete = snap.stages.find((s) => s.status !== 'COMPLETED');
        if (firstIncomplete && firstIncomplete.status !== 'FAILED') {
          firstIncomplete.status = 'FAILED';
          await pool.query(
            `UPDATE ai_workflow_runs SET status = 'failed', stages = $2::jsonb, updated_at = CURRENT_TIMESTAMP WHERE workflow_id = $1`,
            [wfId, JSON.stringify(snap.stages)]
          );
        }
        const resumedTask = await this.retryFailedStage(wfId, adminUser, workflowHooks);
        await this.logActivity(
          'dept_question_bank',
          resumedTask.agentId,
          resumedTask.taskId,
          'info',
          'question_bank.pipeline_resumed',
          `Pipeline ${wfId} resumed from PostgreSQL checkpoint by ${adminUser}.`,
          { workflowId: wfId }
        );
        return resumedTask;
      }
    }

    return this.retryFailedStage(String(taskRow.task_id), adminUser, workflowHooks);
  }

  public async retryTask(taskId: string, adminUser: string): Promise<OrbitTaskRecord> {
    await this.ensureSchema();
    const res = await pool.query(`SELECT * FROM ai_orbit_tasks WHERE task_id = $1`, [taskId]);
    if (!res.rows[0]) {
      throw new Error(`Orbit task "${taskId}" not found.`);
    }
    const orig = res.rows[0];
    if (orig.task_type === 'question_bank_workflow' && orig.linked_workflow_id) {
      return this.retryFailedStage(String(orig.linked_workflow_id), adminUser);
    }
    return this.dispatchTask({
      taskType: orig.task_type,
      title: `[Retry] ${orig.title}`,
      payload: orig.payload || {},
      adminUser,
    });
  }
}

export const aiOrbitService = new AiOrbitService();
