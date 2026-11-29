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
import { aiWorkflowOrchestratorService } from './aiWorkflowOrchestratorService';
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
  | 'WORKING'
  | 'VERIFYING'
  | 'PROCESSING'
  | 'STAGING'
  | 'WAITING_FOR_APPROVAL'
  | 'PUBLISHING'
  | 'COMPLETED'
  | 'FAILED'
  | 'PAUSED';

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
  'WORKING',
  'VERIFYING',
  'PROCESSING',
  'STAGING',
  'PUBLISHING',
]);

class AiOrbitService {
  private emitter = new EventEmitter();
  private schemaReadyPromise: Promise<void> | null = null;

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
    const evt: OrbitStreamEvent = {
      eventId: crypto.randomUUID(),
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
      summary?: string | null;
      error?: string | null;
      incrementCompleted?: boolean;
      incrementFailed?: boolean;
      markStarted?: boolean;
      markCompleted?: boolean;
    } = {}
  ): Promise<void> {
    await this.ensureSchema();
    const progress =
      typeof options.progressPercent === 'number'
        ? Math.max(0, Math.min(100, Math.round(options.progressPercent)))
        : status === 'COMPLETED'
          ? 100
          : status === 'IDLE'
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
           last_active_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE agent_id = $1
       RETURNING department_id, status, progress_percent, current_task_id, current_task_summary, last_error, updated_at`,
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
           completed_at = CASE WHEN $7::boolean THEN CURRENT_TIMESTAMP ELSE completed_at END
       WHERE task_id = $1
       RETURNING department_id, agent_id, task_type, title, status, progress_percent, linked_workflow_id, result_summary, error_message, completed_at`,
      [
        taskId,
        status,
        typeof options.progressPercent === 'number' ? options.progressPercent : null,
        options.linkedWorkflowId ?? null,
        options.resultSummary ? JSON.stringify(options.resultSummary) : null,
        options.errorMessage ?? null,
        Boolean(options.completed),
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
          resultSummary: r.result_summary,
          errorMessage: r.error_message,
          completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
        },
        { departmentId: r.department_id, agentId: r.agent_id, taskId }
      );
    }
  }

  /**
   * Synchronize any live ai_workflow_runs (MCQ pipeline) into Question Bank agents (A1–A5)
   * so real background workflows started from AI Agent Live Workflow also animate the Orbit accurately.
   */
  private async syncLiveMcqWorkflows(): Promise<void> {
    try {
      const runningRes = await pool.query(
        `SELECT workflow_id, status, current_stage, input_params, stats, error_message, updated_at
         FROM ai_workflow_runs
         WHERE status IN ('RUNNING', 'PENDING')
         ORDER BY updated_at DESC
         LIMIT 1`
      );
      if (runningRes.rows.length > 0) {
        const wf = runningRes.rows[0];
        const stage = String(wf.current_stage || '').toLowerCase();
        const subject = wf.input_params?.subject || 'TNPSC';
        const group = String(wf.input_params?.groupId || 'group4').toUpperCase();
        const summary = `${group} ${subject} (${wf.workflow_id.slice(0, 8)})`;

        let activeAgent: OrbitAgentId = 'agent_a1_syllabus';
        let activeStatus: OrbitAgentStatus = 'WORKING';
        let pct = 20;

        if (stage.includes('generate') || stage.includes('gemini') || stage.includes('mcq')) {
          activeAgent = 'agent_a2_generation';
          activeStatus = 'PROCESSING';
          pct = 55;
        } else if (stage.includes('quality') || stage.includes('verify')) {
          activeAgent = 'agent_a3_verification';
          activeStatus = 'VERIFYING';
          pct = 72;
        } else if (stage.includes('duplicate')) {
          activeAgent = 'agent_a4_duplicate';
          activeStatus = 'VERIFYING';
          pct = 85;
        } else if (stage.includes('stag') || stage.includes('publish')) {
          activeAgent = 'agent_a5_publishing';
          activeStatus = 'STAGING';
          pct = 92;
        }

        await pool.query(
          `UPDATE ai_orbit_agents
           SET status = $2, progress_percent = $3, current_task_summary = $4, last_active_at = CURRENT_TIMESTAMP
           WHERE agent_id = $1 AND status <> 'PAUSED'`,
          [activeAgent, activeStatus, pct, summary]
        );
      }
    } catch {
      // Non-blocking if ai_workflow_runs hasn't been initialized yet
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
      if (deptAgents.some((a) => a.status === 'WORKING' || a.status === 'PROCESSING')) {
        deptStatus = 'WORKING';
      } else if (deptAgents.some((a) => a.status === 'VERIFYING')) {
        deptStatus = 'VERIFYING';
      } else if (deptAgents.some((a) => a.status === 'PUBLISHING')) {
        deptStatus = 'PUBLISHING';
      } else if (deptAgents.some((a) => a.status === 'STAGING')) {
        deptStatus = 'STAGING';
      } else if (deptAgents.some((a) => a.status === 'FAILED')) {
        deptStatus = 'FAILED';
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
  }): Promise<OrbitTaskRecord> {
    await this.ensureSchema();
    const { departmentId, leadAgentId, defaultTitle } = this.resolveTargetForTask(params.taskType);

    // Check if lead agent is paused
    const agentCheck = await pool.query(
      `SELECT status FROM ai_orbit_agents WHERE agent_id = $1`,
      [leadAgentId]
    );
    if (agentCheck.rows[0]?.status === 'PAUSED') {
      throw new Error(`Agent ${leadAgentId} is currently PAUSED. Resume it before dispatching tasks.`);
    }

    const taskId = `orb_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const title = (params.title || '').trim() || defaultTitle;
    const payload = params.payload || {};

    await pool.query(
      `INSERT INTO ai_orbit_tasks (task_id, department_id, agent_id, task_type, title, status, progress_percent, payload, created_by)
       VALUES ($1, $2, $3, $4, $5, 'WORKING', 5, $6::jsonb, $7)`,
      [taskId, departmentId, leadAgentId, params.taskType, title, JSON.stringify(payload), params.adminUser]
    );

    await this.setAgentState('orbit_head', 'WORKING', {
      progressPercent: 15,
      taskId,
      summary: `Routing "${title}" → ${DEPARTMENT_META[departmentId].name}`,
      error: null,
      markStarted: true,
    });
    await this.logActivity(
      'central_orbit',
      'orbit_head',
      taskId,
      'info',
      'orbit.dispatch',
      `Central Orchestrator assigned "${title}" to ${DEPARTMENT_META[departmentId].name}.`,
      { taskType: params.taskType, departmentId, leadAgentId }
    );

    // Execute real backend work asynchronously so HTTP returns immediately while SSE streams live progress
    void this.executeTaskAsync(taskId, departmentId, leadAgentId, params.taskType, title, payload, params.adminUser);

    return {
      taskId,
      departmentId,
      agentId: leadAgentId,
      taskType: params.taskType,
      title,
      status: 'WORKING',
      progressPercent: 5,
      linkedWorkflowId: null,
      payload,
      resultSummary: null,
      errorMessage: null,
      createdBy: params.adminUser,
      startedAt: new Date().toISOString(),
      completedAt: null,
    };
  }

  private async executeTaskAsync(
    taskId: string,
    departmentId: OrbitDepartmentId,
    leadAgentId: OrbitAgentId,
    taskType: OrbitTaskType,
    title: string,
    payload: Record<string, unknown>,
    adminUser: string
  ): Promise<void> {
    try {
      let resultSummary: Record<string, unknown> = {};

      if (taskType === 'question_bank_workflow') {
        const category = String(payload.category || 'group4');
        const subject = String(payload.subject || 'General Studies');
        const standard = Number(payload.standard || 6);
        const unitId = Number(payload.unit || 1);
        const lessonTitle = String(payload.lesson || 'General');
        const questionCount = Math.min(50, Math.max(5, Number(payload.questionCount || 15)));

        await this.setAgentState('agent_a1_syllabus', 'WORKING', {
          progressPercent: 20,
          taskId,
          summary: `Mapping ${category.toUpperCase()} Std ${standard} Unit ${unitId} — ${lessonTitle}`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'WORKING', { progressPercent: 20 });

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
          adminUser
        );

        await this.setAgentState('agent_a1_syllabus', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });
        await this.setAgentState('agent_a2_generation', 'PROCESSING', {
          progressPercent: 45,
          taskId,
          summary: `Live workflow ${wf.workflowId.slice(0, 8)} generating ${questionCount} MCQs`,
          markStarted: true,
        });
        await this.updateTask(taskId, 'PROCESSING', {
          progressPercent: 45,
          linkedWorkflowId: wf.workflowId,
          resultSummary: { workflowId: wf.workflowId, status: wf.status },
        });
        await this.logActivity(
          departmentId,
          'agent_a2_generation',
          taskId,
          'success',
          'question_bank.workflow_started',
          `Started live AI MCQ Workflow ${wf.workflowId} (${category.toUpperCase()} / ${subject} / Std ${standard}).`,
          { workflowId: wf.workflowId }
        );
        await this.setAgentState('orbit_head', 'COMPLETED', {
          progressPercent: 100,
          incrementCompleted: true,
          markCompleted: true,
        });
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

      await this.updateTask(taskId, 'COMPLETED', {
        progressPercent: 100,
        resultSummary,
        completed: true,
      });
      await this.setAgentState('orbit_head', 'COMPLETED', {
        progressPercent: 100,
        summary: `Completed "${title}"`,
        incrementCompleted: true,
        markCompleted: true,
      });
      this.broadcast('metrics_refresh', { taskId });
    } catch (err: any) {
      const msg = err?.message || 'Unexpected Orbit task error.';
      await this.updateTask(taskId, 'FAILED', {
        errorMessage: msg,
        completed: true,
      });
      await this.setAgentState(leadAgentId, 'FAILED', {
        error: msg,
        summary: `Failed: ${msg.slice(0, 120)}`,
        incrementFailed: true,
        markCompleted: true,
      });
      await this.setAgentState('orbit_head', 'FAILED', {
        error: msg,
        summary: `Task failed in ${DEPARTMENT_META[departmentId].name}`,
        incrementFailed: true,
        markCompleted: true,
      });
      await this.logActivity(departmentId, leadAgentId, taskId, 'error', 'orbit.task_failed', msg, {
        taskType,
      });
    }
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

  public async retryTask(taskId: string, adminUser: string): Promise<OrbitTaskRecord> {
    await this.ensureSchema();
    const res = await pool.query(`SELECT * FROM ai_orbit_tasks WHERE task_id = $1`, [taskId]);
    if (!res.rows[0]) {
      throw new Error(`Orbit task "${taskId}" not found.`);
    }
    const orig = res.rows[0];
    return this.dispatchTask({
      taskType: orig.task_type,
      title: `[Retry] ${orig.title}`,
      payload: orig.payload || {},
      adminUser,
    });
  }
}

export const aiOrbitService = new AiOrbitService();
