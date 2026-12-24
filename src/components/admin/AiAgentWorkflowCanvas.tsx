import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Clock,
  Cpu,
  BookOpen,
  FileSearch,
  Sparkles,
  ShieldCheck,
  CopyCheck,
  Database,
  Server,
  UserCheck,
  Rocket,
  Globe,
  Activity,
  Terminal,
  Package,
  X,
  RefreshCw,
  UploadCloud,
  Layers,
  Zap,
  Lock,
} from 'lucide-react';
import { apiFetch, getApiUrl, parseApiResponse } from '../../utils/api';
import { useSyllabusCascade, type GroupFilterValue } from '../SyllabusCascadeSelector';
import { TNPSC_GROUPS } from '../../data/unifiedSyllabusRegistry';
import {
  FullSyllabusAutomationPanel,
  type AutomationJobSnapshot,
  type AutomationJobSummary,
  type PipelineHealthSnapshot,
} from './FullSyllabusAutomationPanel';
import {
  Stage12ApprovalPanel,
  type BatchApprovalSummary,
} from './Stage12ApprovalPanel';
import {
  AutomationRunManagementBar,
  type UnifiedAutomationRunRecord,
} from './AutomationRunManagementBar';
import './AiAgentWorkflowCanvas.css';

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

export type AgentExecutionStatus = 'IDLE' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'PAUSED';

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

export interface StageLogEntry {
  ts: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  metadata?: {
    provider?: string;
    model?: string;
    endpoint?: string;
    executionTimestamp?: string;
    requestId?: string;
    generationStatus?: string;
    [key: string]: unknown;
  };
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
  lessonId?: string;
  lessonTitle: string;
  topic?: string;
  language: 'tamil' | 'english';
  questionCount: number;
  difficulty: 'Easy' | 'Medium' | 'Moderate' | 'Hard' | 'Difficult' | 'Advanced' | 'Mixed';
  provider: 'gemini' | 'claude' | 'openai' | 'ollama' | 'nemotron';
  customText?: string;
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

interface RecentWorkflowSummary {
  workflowId: string;
  status: WorkflowRunStatus;
  currentStageKey: WorkflowStageKey;
  overallProgress: number;
  lessonTitle: string;
  subject: string;
  standard: number;
  questionCount: number;
  stagedCount: number;
  publishedCount: number;
  startedAt: string;
  updatedAt: string;
}

interface GlobalSseLogItem {
  eventId: number;
  eventType: string;
  stageKey: string | null;
  timestamp: string;
  summary: string;
}

interface AiAgentWorkflowCanvasProps {
  token: string;
  onNavigateToStaging?: () => void;
  onNavigateToDrive?: () => void;
  onQuestionsUpdated?: () => void;
}

const DEFAULT_IDLE_STAGES: WorkflowStageState[] = [
  { index: 1, key: 'admin_input', name: 'Admin Input', shortName: 'Admin Input', category: 'input', status: 'IDLE', progress: 0, currentOperation: 'Ready for syllabus & textbook task input', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 2, key: 'syllabus_parser', name: 'Syllabus Parser Agent', shortName: 'Syllabus Parser', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Admin Input', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 3, key: 'textbook_lookup', name: 'Textbook Management Lookup Agent', shortName: 'Textbook Lookup', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Syllabus Data Packet', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 4, key: 'ai_syllabus_mapping', name: 'AI Syllabus Mapping Agent', shortName: 'AI Syllabus Map', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Textbook Reference', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 5, key: 'lesson_mapping', name: 'Lesson Mapping Agent', shortName: 'Lesson Mapper', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for AI Syllabus Mapping', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 6, key: 'textbook_reader', name: 'Textbook Reading & PDF Extraction Agent', shortName: 'Textbook Reader', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Lesson Page Map', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 7, key: 'gemini_mcq_generator', name: 'Gemini MCQ Generation Agent', shortName: 'Gemini MCQ Gen', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Extracted Lesson Data', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 8, key: 'quality_verifier', name: 'Quality Verification Agent', shortName: 'Quality Verifier', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Generated MCQ Data', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 9, key: 'duplicate_detector', name: 'Duplicate Detection Agent', shortName: 'Duplicate Detector', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Verified Questions', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 10, key: 'database_uploader', name: 'Database Upload Agent', shortName: 'DB Uploader', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Deduplicated Questions', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 11, key: 'postgresql_staging', name: 'PostgreSQL Staging', shortName: 'PG Staging', category: 'database', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Database Records', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 12, key: 'admin_review', name: 'Admin Review & Approval', shortName: 'Admin Approval', category: 'approval', status: 'IDLE', progress: 0, currentOperation: 'Mandatory human approval gate before publishing', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 13, key: 'publishing_agent', name: 'Publishing Agent', shortName: 'Publishing Agent', category: 'agent', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Admin Approval Signal', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
  { index: 14, key: 'live_website', name: 'Live Website', shortName: 'Live Website', category: 'live', status: 'IDLE', progress: 0, currentOperation: 'Waiting for Published MCQs', inputCount: 0, outputCount: 0, startedAt: null, completedAt: null, durationMs: null, lastTask: null, errorMessage: null, inputSummary: null, outputSummary: null, logs: [] },
];

const PACKET_LABELS_BY_SOURCE: Partial<Record<WorkflowStageKey, { dest: WorkflowStageKey; label: string }>> = {
  admin_input: { dest: 'syllabus_parser', label: 'Admin Task Brief' },
  syllabus_parser: { dest: 'textbook_lookup', label: 'Syllabus Data Packet' },
  textbook_lookup: { dest: 'ai_syllabus_mapping', label: 'Textbook Reference Packet' },
  ai_syllabus_mapping: { dest: 'lesson_mapping', label: 'AI Syllabus Mapping Packet' },
  lesson_mapping: { dest: 'textbook_reader', label: 'Lesson Page Map Packet' },
  textbook_reader: { dest: 'gemini_mcq_generator', label: 'Extracted Lesson Data' },
  gemini_mcq_generator: { dest: 'quality_verifier', label: 'Generated MCQ Data' },
  quality_verifier: { dest: 'duplicate_detector', label: 'Verified Questions' },
  duplicate_detector: { dest: 'database_uploader', label: 'Deduplicated Questions' },
  database_uploader: { dest: 'postgresql_staging', label: 'Database Records' },
  postgresql_staging: { dest: 'admin_review', label: 'Staging Review Batch' },
  admin_review: { dest: 'publishing_agent', label: 'Approval Signal' },
  publishing_agent: { dest: 'live_website', label: 'Published MCQs' },
};

function getDynamicStageDisplay(
  key: WorkflowStageKey,
  provider?: WorkflowStartConfig['provider'] | string | null
): { name: string; shortName: string } | null {
  const clean = String(provider || 'gemini').trim().toLowerCase();
  const label =
    clean === 'ollama'
      ? 'Ollama'
      : clean === 'nemotron'
      ? 'NVIDIA Nemotron 3 Ultra'
      : clean === 'claude'
      ? 'Claude'
      : clean === 'openai'
      ? 'OpenAI'
      : 'Gemini';

  if (key === 'gemini_mcq_generator') {
    return {
      name: `${label} MCQ Generation Agent`,
      shortName: `${label} MCQ Gen`,
    };
  }
  if (key === 'quality_verifier') {
    return {
      name: `Quality Verification Agent (${label})`,
      shortName: 'Quality Verifier',
    };
  }
  if (key === 'duplicate_detector') {
    return {
      name: `Duplicate Detection Agent (${label})`,
      shortName: 'Duplicate Detector',
    };
  }
  return null;
}

function formatDuration(ms: number | null): string {
  if (ms === null || ms <= 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

/**
 * Renders bespoke per-agent animated icon effects driven strictly by live agent status.
 */
function renderAnimatedAgentIcon(
  key: WorkflowStageKey,
  status: AgentExecutionStatus,
  reducedMotion: boolean,
  stage7Provider?: WorkflowStartConfig['provider']
) {
  const isRunning = status === 'RUNNING' && !reducedMotion;
  const isCompleted = status === 'COMPLETED';

  switch (key) {
    case 'admin_input':
      return <Cpu size={18} />;
    case 'syllabus_parser':
    case 'ai_syllabus_mapping':
      return (
        <>
          <FileSearch size={18} />
          {isRunning && <span className="aiwf-scan-laser" aria-hidden="true" />}
        </>
      );
    case 'textbook_lookup':
    case 'lesson_mapping':
    case 'textbook_reader':
      return (
        <>
          <BookOpen size={18} />
          {isRunning && <span className="aiwf-scan-laser" aria-hidden="true" />}
        </>
      );
    case 'gemini_mcq_generator':
      return (
        <>
          {stage7Provider === 'ollama' ? <Cpu size={18} /> : <Sparkles size={18} />}
          {isRunning && <span className="aiwf-ai-orbit-ring" aria-hidden="true" />}
        </>
      );
    case 'quality_verifier':
      return (
        <>
          <ShieldCheck size={18} />
          {isRunning && <span className="aiwf-shield-sweep" aria-hidden="true" />}
        </>
      );
    case 'duplicate_detector':
      return (
        <>
          <CopyCheck size={18} />
          {isRunning && <span className="aiwf-radar-ring" aria-hidden="true" />}
        </>
      );
    case 'database_uploader':
      return <UploadCloud size={18} className={isRunning ? 'aiwf-upload-float' : undefined} />;
    case 'postgresql_staging':
      return (
        <>
          <Database size={18} />
          {isRunning && <span className="aiwf-radar-ring" aria-hidden="true" />}
        </>
      );
    case 'admin_review':
      return <UserCheck size={18} />;
    case 'publishing_agent':
      return <Rocket size={18} className={isRunning ? 'aiwf-rocket-launch' : undefined} />;
    case 'live_website':
      return (
        <>
          <Globe size={18} />
          {(isRunning || (isCompleted && !reducedMotion)) && (
            <span className="aiwf-live-beacon" aria-hidden="true" />
          )}
        </>
      );
  }
}

export interface Stage7ProviderDisplayInfo {
  provider: WorkflowStartConfig['provider'];
  providerBadge: string;
  modelLabel: string;
  statusLabel: string;
  pendingNextLabel?: string | null;
}

interface StageCardProps {
  stage: WorkflowStageState;
  isSelected: boolean;
  outgoingPacket: WorkflowDataPacket | null;
  outgoingSpec: { dest: WorkflowStageKey; label: string } | undefined;
  showPipeBelow?: boolean;
  reducedMotion: boolean;
  stage7ProviderInfo?: Stage7ProviderDisplayInfo | null;
  onSelectStage: (stage: WorkflowStageState) => void;
  onSelectPacket: (packet: WorkflowDataPacket) => void;
}

const WorkflowStageCard = React.memo<StageCardProps>(
  ({
    stage,
    isSelected,
    outgoingPacket,
    outgoingSpec,
    showPipeBelow = true,
    reducedMotion,
    stage7ProviderInfo,
    onSelectStage,
    onSelectPacket,
  }) => {
    const pipeState = outgoingPacket
      ? outgoingPacket.status === 'rejected'
        ? 'rejected'
        : outgoingPacket.status === 'delivered'
        ? 'delivered'
        : 'active'
      : stage.status === 'RUNNING'
      ? 'active'
      : 'idle';

    // Real filtered/duplicate counts from backend outputSummary (never hardcoded)
    const rejectedCount =
      (stage.key === 'quality_verifier' || stage.key === 'gemini_mcq_generator') && stage.outputSummary
        ? Number(stage.outputSummary.rejectedQuestions ?? stage.outputSummary.rejectedCount ?? 0)
        : 0;
    const duplicatesRemoved =
      stage.key === 'duplicate_detector' && stage.outputSummary
        ? Number(stage.outputSummary.duplicatesRemoved || 0)
        : 0;
    const targetQuestionsCount =
      stage.outputSummary
        ? Number(stage.outputSummary.targetQuestions ?? stage.outputSummary.requestedCount ?? 0)
        : 0;
    const missingQuestionsCount =
      stage.outputSummary && targetQuestionsCount > 0
        ? Math.max(
            0,
            Number(
              stage.outputSummary.missingQuestions ??
                Math.max(0, targetQuestionsCount - Number(stage.outputCount || 0))
            )
          )
        : 0;
    const genBatchLabel =
      stage.key === 'gemini_mcq_generator' && stage.outputSummary && Number(stage.outputSummary.totalBatches || 0) > 0
        ? `Batch ${Math.max(
            0,
            Number(stage.outputSummary.completedBatches ?? stage.outputSummary.currentBatch ?? 0)
          )}/${Number(stage.outputSummary.totalBatches)}`
        : null;
    const failedBatchesCount =
      stage.key === 'gemini_mcq_generator' && stage.outputSummary
        ? Number(stage.outputSummary.failedBatches || 0)
        : 0;
    const retryCountVal =
      stage.key === 'gemini_mcq_generator' && stage.outputSummary
        ? Number(stage.outputSummary.retryCount || 0)
        : 0;
    const validationStatusVal =
      stage.key === 'gemini_mcq_generator' && stage.outputSummary?.validationStatus
        ? String(stage.outputSummary.validationStatus)
        : null;
    const isPartialSuccess =
      Boolean(stage.outputSummary?.partialSuccess) ||
      String(stage.outputSummary?.generationStatus || '').toUpperCase() === 'PARTIAL_SUCCESS';
    // Never render COMPLETED on Stage 7/8 if target count is incomplete
    const isIncompleteTarget =
      (stage.key === 'gemini_mcq_generator' || stage.key === 'quality_verifier') &&
      stage.status === 'COMPLETED' &&
      targetQuestionsCount > 0 &&
      stage.outputCount < targetQuestionsCount;

    return (
      <div className="aiwf-stage-cell">
        <motion.button
          type="button"
          layout={!reducedMotion}
          whileHover={reducedMotion ? undefined : { scale: 1.01 }}
          whileTap={reducedMotion ? undefined : { scale: 0.99 }}
          className={`aiwf-node-card status-${stage.status} ${isSelected ? 'selected' : ''}`}
          onClick={() => onSelectStage(stage)}
          aria-label={`${stage.name} (${stage.status})`}
        >
          <div className="aiwf-node-top">
            <span className="aiwf-node-step-badge">
              <span className="aiwf-node-step-num">{stage.index}</span>
              <span>STAGE {stage.index}</span>
            </span>
            <span
              className={`aiwf-status-badge ${
                isPartialSuccess
                  ? 'PAUSED'
                  : isIncompleteTarget
                  ? 'RETRYING'
                  : stage.status === 'RUNNING' && /retry|top-up/i.test(stage.currentOperation)
                  ? 'RETRYING'
                  : stage.status === 'IDLE' && /stopped by administrator/i.test(stage.currentOperation)
                  ? 'CANCELLED'
                  : stage.status
              }`}
            >
              {stage.status === 'RUNNING' && <Activity size={11} />}
              {stage.status === 'COMPLETED' && !isIncompleteTarget && <CheckCircle2 size={11} />}
              {stage.status === 'PARTIAL' && <Clock size={11} />}
              {isIncompleteTarget && <Clock size={11} />}
              {stage.status === 'FAILED' && <XCircle size={11} />}
              {stage.status === 'PAUSED' && <Clock size={11} />}
              {isPartialSuccess
                ? 'PARTIAL SUCCESS'
                : isIncompleteTarget
                ? 'INCOMPLETE'
                : stage.status === 'RUNNING' && /retry|top-up/i.test(stage.currentOperation)
                ? 'RETRYING'
                : stage.status === 'IDLE' && /stopped by administrator/i.test(stage.currentOperation)
                ? 'CANCELLED'
                : stage.status}
            </span>
          </div>

          <div className="aiwf-node-title-row">
            <span className="aiwf-agent-icon-stage">
              {renderAnimatedAgentIcon(stage.key, stage.status, reducedMotion, stage7ProviderInfo?.provider)}
            </span>
            <span className="aiwf-node-name">{stage.name}</span>
          </div>

          {stage.key === 'gemini_mcq_generator' && stage7ProviderInfo && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '0.28rem',
                marginTop: '0.32rem',
                marginBottom: '0.22rem',
                fontSize: '0.67rem',
              }}
            >
              <span
                style={{
                  padding: '0.12rem 0.42rem',
                  borderRadius: '999px',
                  background:
                    stage7ProviderInfo.provider === 'ollama'
                      ? 'rgba(16,185,129,0.16)'
                      : stage7ProviderInfo.provider === 'nemotron'
                      ? 'rgba(132,204,22,0.16)'
                      : 'rgba(56,189,248,0.16)',
                  color:
                    stage7ProviderInfo.provider === 'ollama'
                      ? '#6ee7b7'
                      : stage7ProviderInfo.provider === 'nemotron'
                      ? '#bef264'
                      : '#7dd3fc',
                  border:
                    stage7ProviderInfo.provider === 'ollama'
                      ? '1px solid rgba(16,185,129,0.35)'
                      : stage7ProviderInfo.provider === 'nemotron'
                      ? '1px solid rgba(132,204,22,0.38)'
                      : '1px solid rgba(56,189,248,0.35)',
                  fontWeight: 600,
                }}
              >
                Provider: {stage7ProviderInfo.providerBadge}
              </span>
              <span
                style={{
                  padding: '0.12rem 0.42rem',
                  borderRadius: '999px',
                  background: 'rgba(148,163,184,0.12)',
                  color: '#cbd5e1',
                  border: '1px solid rgba(148,163,184,0.24)',
                }}
              >
                Model: {stage7ProviderInfo.modelLabel}
              </span>
              <span
                style={{
                  padding: '0.12rem 0.42rem',
                  borderRadius: '999px',
                  background:
                    stage7ProviderInfo.statusLabel === 'Generating'
                      ? 'rgba(245,158,11,0.18)'
                      : stage7ProviderInfo.statusLabel === 'Offline'
                      ? 'rgba(239,68,68,0.18)'
                      : 'rgba(16,185,129,0.14)',
                  color:
                    stage7ProviderInfo.statusLabel === 'Generating'
                      ? '#fcd34d'
                      : stage7ProviderInfo.statusLabel === 'Offline'
                      ? '#fca5a5'
                      : '#6ee7b7',
                  border: '1px solid rgba(148,163,184,0.2)',
                }}
              >
                Status: {stage7ProviderInfo.statusLabel}
              </span>
              {stage7ProviderInfo.pendingNextLabel && (
                <span
                  style={{
                    padding: '0.12rem 0.42rem',
                    borderRadius: '999px',
                    background: 'rgba(168,85,247,0.18)',
                    color: '#d8b4fe',
                    border: '1px solid rgba(168,85,247,0.35)',
                  }}
                >
                  {stage7ProviderInfo.pendingNextLabel}
                </span>
              )}
            </div>
          )}

          <div className="aiwf-node-op" title={stage.errorMessage || stage.currentOperation}>
            {stage.errorMessage ? `Error: ${stage.errorMessage}` : stage.currentOperation}
          </div>

          <div className="aiwf-node-progress-bar" aria-hidden="true">
            <div className="aiwf-node-progress-inner" style={{ width: `${stage.progress}%` }} />
          </div>

          <div className="aiwf-node-metrics">
            <span>
              In: <strong>{stage.inputCount}</strong> · Out: <strong>{stage.outputCount}</strong>
            </span>

            {stage.key === 'quality_verifier' && stage.status === 'COMPLETED' ? (
              <span className="aiwf-verifier-pills">
                <span className="aiwf-mini-pill ok">✓ {stage.outputCount}</span>
                {rejectedCount > 0 && <span className="aiwf-mini-pill bad">✕ {rejectedCount}</span>}
              </span>
            ) : stage.key === 'duplicate_detector' && stage.status === 'COMPLETED' ? (
              <span className="aiwf-verifier-pills">
                <span className="aiwf-mini-pill ok">Unique {stage.outputCount}</span>
                {duplicatesRemoved > 0 && <span className="aiwf-mini-pill bad">Dup {duplicatesRemoved}</span>}
              </span>
            ) : stage.key === 'gemini_mcq_generator' && genBatchLabel ? (
              <span className="aiwf-verifier-pills">
                <span className="aiwf-mini-pill ok">{genBatchLabel}</span>
                {targetQuestionsCount > 0 && (
                  <span className={`aiwf-mini-pill ${stage.outputCount >= targetQuestionsCount ? 'ok' : 'bad'}`}>
                    Valid {stage.outputCount}/{targetQuestionsCount}
                  </span>
                )}
                {missingQuestionsCount > 0 && (
                  <span className="aiwf-mini-pill bad">Rem {missingQuestionsCount}</span>
                )}
                {retryCountVal > 0 && (
                  <span className="aiwf-mini-pill">Retry {retryCountVal}</span>
                )}
                {failedBatchesCount > 0 && (
                  <span className="aiwf-mini-pill bad">Fail {failedBatchesCount}</span>
                )}
                {validationStatusVal && (
                  <span className={`aiwf-mini-pill ${validationStatusVal === 'passed' ? 'ok' : ''}`}>
                    {validationStatusVal === 'passed' ? 'Validated' : validationStatusVal}
                  </span>
                )}
              </span>
            ) : (
              <span>{stage.status === 'RUNNING' ? `${stage.progress}%` : formatDuration(stage.durationMs)}</span>
            )}
          </div>
        </motion.button>

        {showPipeBelow && outgoingSpec && (
          <button
            type="button"
            className={`aiwf-packet-pipe ${pipeState}`}
            onClick={() => {
              if (outgoingPacket) onSelectPacket(outgoingPacket);
            }}
            disabled={!outgoingPacket}
            title={
              outgoingPacket
                ? `Inspect Data Packet: ${outgoingPacket.dataType} (${outgoingPacket.recordCount} records)`
                : `Data Packet (${outgoingSpec.label}) activates when ${stage.shortName} transfers data`
            }
          >
            <svg className="aiwf-pipe-svg" viewBox="0 0 50 14" aria-hidden="true">
              <defs>
                <marker id={`arrow-${stage.key}`} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                  <path
                    d="M0,0 L6,3 L0,6 Z"
                    fill={pipeState === 'delivered' ? '#10b981' : pipeState === 'active' ? '#38bdf8' : '#64748b'}
                  />
                </marker>
              </defs>
              <line
                x1="2"
                y1="7"
                x2="44"
                y2="7"
                className="aiwf-pipe-line"
                markerEnd={`url(#arrow-${stage.key})`}
              />
              {!reducedMotion && (pipeState === 'active' || pipeState === 'delivered') && (
                <>
                  <circle r="3" cy="7" cx="6" fill={pipeState === 'delivered' ? '#34d399' : '#38bdf8'}>
                    <animate attributeName="cx" values="4;42" dur="1.25s" repeatCount="indefinite" />
                  </circle>
                  <circle r="2" cy="7" cx="6" fill="#c084fc" opacity="0.85">
                    <animate attributeName="cx" values="4;42" dur="1.25s" begin="0.6s" repeatCount="indefinite" />
                  </circle>
                </>
              )}
            </svg>
            <Package size={12} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {outgoingPacket?.dataType || outgoingSpec.label}
            </span>
            <span className="aiwf-packet-count">{outgoingPacket ? outgoingPacket.recordCount : 0}</span>
          </button>
        )}
      </div>
    );
  }
);

WorkflowStageCard.displayName = 'WorkflowStageCard';

export const AiAgentWorkflowCanvas: React.FC<AiAgentWorkflowCanvasProps> = ({
  token,
  onNavigateToStaging,
  onNavigateToDrive,
  onQuestionsUpdated,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [workflow, setWorkflow] = useState<WorkflowRunSnapshot | null>(null);
  const [recentWorkflows, setRecentWorkflows] = useState<RecentWorkflowSummary[]>([]);
  const [sseState, setSseState] = useState<'standby' | 'connected' | 'reconnecting' | 'error'>('standby');
  const [selectedStageKey, setSelectedStageKey] = useState<WorkflowStageKey | null>(null);
  const [selectedPacket, setSelectedPacket] = useState<WorkflowDataPacket | null>(null);
  const [showGlobalLogs, setShowGlobalLogs] = useState(false);
  const [globalLogs, setGlobalLogs] = useState<GlobalSseLogItem[]>([]);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Automation Mode: Single Lesson (existing) vs Full Syllabus Automation (Standard-wise Sequential)
  const [automationMode, setAutomationMode] = useState<'single_lesson' | 'full_syllabus'>('single_lesson');
  const [fullSyllabusStandard, setFullSyllabusStandard] = useState<number>(6);
  const [fullSyllabusQuestionsPerLesson, setFullSyllabusQuestionsPerLesson] = useState<20 | 30 | 50 | 80 | 100>(100);
  const [fullSyllabusJob, setFullSyllabusJob] = useState<AutomationJobSnapshot | null>(null);
  const [recentFullJobs, setRecentFullJobs] = useState<AutomationJobSummary[]>([]);
  const [fullSyllabusPreview, setFullSyllabusPreview] = useState<{
    selectedStandard: number | null;
    totalStandards: number;
    standards: number[];
    totalUnits: number;
    totalLessons: number;
    batchesPerLesson: number;
    totalQuestionsTargeted: number;
    loading: boolean;
  }>({
    selectedStandard: 6,
    totalStandards: 0,
    standards: [],
    totalUnits: 0,
    totalLessons: 0,
    batchesPerLesson: 4,
    totalQuestionsTargeted: 0,
    loading: false,
  });
  const [showFullLogs, setShowFullLogs] = useState(false);
  const [runManagementRefreshTick, setRunManagementRefreshTick] = useState(0);
  const [pipelineHealth, setPipelineHealth] = useState<PipelineHealthSnapshot | null>(null);

  // Shared Syllabus Cascade (Exact single source of truth from Create New MCQ Questions)
  const syllabusCascade = useSyllabusCascade({
    allowAll: false,
    initialGroupId: 'group1',
    initialSubjectId: 'general-studies',
    initialClassId: 6,
    initialUnitId: 1,
  });

  // Language defaults strictly to English; MCQ count defaults to 50 (max 100)
  const [language, setLanguage] = useState<'english' | 'tamil'>('english');
  const [questionCount, setQuestionCount] = useState<number>(50);
  const [difficulty, setDifficulty] = useState<'Mixed' | 'Easy' | 'Medium' | 'Hard'>('Mixed');
  const isLocalhostUi =
    typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const [provider, setProvider] = useState<'gemini' | 'claude' | 'openai' | 'ollama' | 'nemotron'>('gemini');
  const [pinnedHistoricalWorkflowId, setPinnedHistoricalWorkflowId] = useState<string | null>(null);
  const providerManuallySelectedRef = useRef(false);
  const [customText, setCustomText] = useState('');

  const processedEventIdsRef = useRef<Set<number>>(new Set());
  const lastEventIdRef = useRef<number>(0);
  const streamAbortRef = useRef<AbortController | null>(null);

  const authHeaders = useMemo(
    () => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    }),
    [token]
  );

  const fetchActiveWorkflow = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/ai-workflow/active', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data?.activeWorkflow) {
        setWorkflow(data.activeWorkflow);
        lastEventIdRef.current = Number(data.activeWorkflow.lastEventId || 0);
      }
      if (Array.isArray(data?.recentWorkflows)) {
        setRecentWorkflows(data.recentWorkflows);
      }
      const activeHubProv = data?.activeProvider?.provider;
      if (
        !providerManuallySelectedRef.current &&
        (activeHubProv === 'gemini' ||
          activeHubProv === 'ollama' ||
          activeHubProv === 'claude' ||
          activeHubProv === 'openai' ||
          activeHubProv === 'nemotron')
      ) {
        if (activeHubProv === 'ollama') {
          if (isLocalhostUi) setProvider('ollama');
        } else {
          setProvider(activeHubProv);
        }
      }
    } catch (err: any) {
      setErrorBanner(err?.message || 'Unable to load persisted AI workflow state.');
    }
  }, [token, isLocalhostUi]);

  const fetchPipelineHealth = useCallback(async (forceSyncProvider = false) => {
    if (!token) return;
    try {
      const res = await apiFetch('/api/admin/ai-workflow/health', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (res.ok && data?.status === 'success') {
        setPipelineHealth({
          activeProvider: data.activeProvider || null,
          gemini: data.gemini,
          ollama: data.ollama,
          nemotron: data.nemotron,
          googleDrive: data.googleDrive,
          checkedAt: data.checkedAt,
        });
        const hubProvider = data.activeProvider?.provider;
        if (
          (forceSyncProvider || !providerManuallySelectedRef.current) &&
          (hubProvider === 'gemini' ||
            hubProvider === 'ollama' ||
            hubProvider === 'claude' ||
            hubProvider === 'openai' ||
            hubProvider === 'nemotron')
        ) {
          if (hubProvider === 'ollama') {
            if (isLocalhostUi) setProvider('ollama');
          } else {
            setProvider(hubProvider);
          }
        }
      }
    } catch {
      // non-fatal
    }
  }, [token, isLocalhostUi]);

  useEffect(() => {
    void fetchActiveWorkflow();
    void fetchPipelineHealth();
  }, [fetchActiveWorkflow, fetchPipelineHealth]);

  useEffect(() => {
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchPipelineHealth();
      }
    };
    const onHubProviderChanged = () => {
      providerManuallySelectedRef.current = false;
      setPinnedHistoricalWorkflowId(null);
      void fetchPipelineHealth(true);
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    window.addEventListener('tnpsc-ai-provider-changed', onHubProviderChanged);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.removeEventListener('tnpsc-ai-provider-changed', onHubProviderChanged);
    };
  }, [fetchPipelineHealth]);

  const onQuestionsUpdatedRef = useRef(onQuestionsUpdated);
  onQuestionsUpdatedRef.current = onQuestionsUpdated;

  // Persistent Admin Live SSE client via fetch() ReadableStream (token strictly in Authorization header).
  // Connects immediately on mount (never stuck on Standby), handles BOTH Single Lesson workflows
  // and Full Syllabus Automation jobs, avoids duplicate subscriptions, and reconnects with exponential backoff.
  useEffect(() => {
    if (!token) {
      setSseState('standby');
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const scheduleReconnect = () => {
      if (cancelled) return;
      attempt += 1;
      setSseState(attempt >= 3 ? 'error' : 'reconnecting');
      const delayMs = Math.min(15000, Math.round(1000 * Math.pow(1.6, attempt - 1)));
      reconnectTimer = window.setTimeout(() => {
        void connectStream();
      }, delayMs);
    };

    const connectStream = async () => {
      if (cancelled) return;
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      try {
        if (attempt > 0) {
          setSseState(attempt >= 3 ? 'error' : 'reconnecting');
        }
        const url = getApiUrl('/api/admin/ai-workflow/stream');
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        };
        if (lastEventIdRef.current > 0) {
          headers['Last-Event-ID'] = String(lastEventIdRef.current);
        }

        const resp = await fetch(url, {
          method: 'GET',
          headers,
          signal: controller.signal,
          credentials: 'include',
        });

        if (!resp.ok || !resp.body) {
          throw new Error(`SSE stream failed (HTTP ${resp.status})`);
        }

        // Only mark LIVE CONNECTED after the actual HTTP 200 event-stream is established
        attempt = 0;
        setSseState('connected');

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) {
            // Stream closed by server/proxy — reconnect cleanly instead of freezing
            if (!cancelled) {
              scheduleReconnect();
            }
            return;
          }
          buffer += decoder.decode(value, { stream: true });

          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';

          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let eventName = 'message';
            let dataStr = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataStr += line.slice(5).trim();
              }
            }
            if (!dataStr) continue;

            try {
              const parsed = JSON.parse(dataStr);

              if (eventName === 'connected' || eventName === 'heartbeat') {
                setSseState('connected');
                continue;
              }

              if (eventName === 'snapshot') {
                if (parsed.workflow) {
                  setWorkflow((prev) => prev || parsed.workflow);
                  lastEventIdRef.current = Math.max(
                    lastEventIdRef.current,
                    Number(parsed.workflow.lastEventId || 0)
                  );
                }
                if (parsed.fullSyllabusJob) {
                  setFullSyllabusJob((prev) => prev || parsed.fullSyllabusJob);
                }
                const snapProv = parsed.activeProvider?.provider;
                if (
                  !providerManuallySelectedRef.current &&
                  (snapProv === 'gemini' ||
                    snapProv === 'ollama' ||
                    snapProv === 'claude' ||
                    snapProv === 'openai' ||
                    snapProv === 'nemotron')
                ) {
                  if (snapProv === 'ollama') {
                    if (isLocalhostUi) setProvider('ollama');
                  } else {
                    setProvider(snapProv);
                  }
                }
                continue;
              }

              if (eventName === 'provider.updated') {
                providerManuallySelectedRef.current = false;
                setPinnedHistoricalWorkflowId(null);
                const nextProv = parsed?.payload?.provider;
                if (
                  nextProv === 'gemini' ||
                  nextProv === 'ollama' ||
                  nextProv === 'claude' ||
                  nextProv === 'openai' ||
                  nextProv === 'nemotron'
                ) {
                  if (nextProv !== 'ollama' || isLocalhostUi) {
                    setProvider(nextProv);
                  }
                }
                void fetchPipelineHealth(true);
                continue;
              }

              if (eventName === 'full_syllabus_update') {
                if (parsed.job) {
                  setFullSyllabusJob(parsed.job);
                  if (
                    ['job.started', 'job.completed', 'job.stopped', 'job.paused', 'task.completed', 'task.failed'].includes(
                      String(parsed.eventType || '')
                    )
                  ) {
                    setRunManagementRefreshTick((t) => t + 1);
                  }
                  if (parsed.eventType === 'task.completed' || parsed.eventType === 'job.synced') {
                    onQuestionsUpdatedRef.current?.();
                  }
                } else if (parsed.eventType === 'task.stage_progress' && parsed.jobId) {
                  setFullSyllabusJob((prev) => {
                    if (!prev || prev.jobId !== parsed.jobId) return prev;
                    return {
                      ...prev,
                      currentAgent: parsed.agentName || prev.currentAgent,
                      currentStage: parsed.stageKey || prev.currentStage,
                      currentWorkflowId: parsed.workflowId || prev.currentWorkflowId,
                      currentBatch:
                        typeof parsed.batchNumber === 'number' ? parsed.batchNumber : prev.currentBatch,
                      totalBatchesInLesson:
                        typeof parsed.totalBatches === 'number'
                          ? parsed.totalBatches
                          : prev.totalBatchesInLesson,
                    };
                  });
                }
                continue;
              }

              const evtWorkflowId = String(parsed.workflowId || '');
              const evtId = Number(parsed.eventId || 0);
              if (evtId > 0) {
                const dedupKey = `${evtWorkflowId}:${evtId}`;
                if ((processedEventIdsRef.current as unknown as Set<string>).has(dedupKey)) {
                  continue;
                }
                (processedEventIdsRef.current as unknown as Set<string>).add(dedupKey);
                lastEventIdRef.current = Math.max(lastEventIdRef.current, evtId);
              }

              const payload = parsed.payload || {};
              setWorkflow((prev) => {
                if (!prev || (evtWorkflowId && prev.workflowId !== evtWorkflowId)) return prev;
                const nextStages = payload.stage
                  ? prev.stages.map((s) => (s.key === payload.stage.key ? payload.stage : s))
                  : prev.stages;
                return {
                  ...prev,
                  status: payload.workflowStatus || prev.status,
                  currentStageKey: payload.currentStageKey || prev.currentStageKey,
                  overallProgress:
                    typeof payload.overallProgress === 'number'
                      ? payload.overallProgress
                      : prev.overallProgress,
                  estimatedRemainingMs:
                    payload.estimatedRemainingMs !== undefined
                      ? payload.estimatedRemainingMs
                      : prev.estimatedRemainingMs,
                  stages: nextStages,
                  packets: Array.isArray(payload.packets) ? payload.packets : prev.packets,
                  stagedQuestionIds: Array.isArray(payload.stagedQuestionIds)
                    ? payload.stagedQuestionIds
                    : prev.stagedQuestionIds,
                  publishedQuestionIds: Array.isArray(payload.publishedQuestionIds)
                    ? payload.publishedQuestionIds
                    : prev.publishedQuestionIds,
                  rejectionReason:
                    payload.rejectionReason !== undefined
                      ? payload.rejectionReason
                      : prev.rejectionReason,
                  lastEventId: evtId || prev.lastEventId,
                  updatedAt: parsed.timestamp || prev.updatedAt,
                };
              });

              const logSummary =
                payload.stage?.currentOperation ||
                payload.message ||
                payload.error ||
                payload.reason ||
                `${parsed.eventType}`;
              setGlobalLogs((prev) =>
                [
                  {
                    eventId: evtId || Date.now(),
                    eventType: parsed.eventType || eventName,
                    stageKey: parsed.stageKey || null,
                    timestamp: parsed.timestamp || new Date().toISOString(),
                    summary: String(logSummary),
                  },
                  ...prev,
                ].slice(0, 120)
              );

              if (
                parsed.eventType === 'staging.uploaded' ||
                parsed.eventType === 'publishing.completed'
              ) {
                setRunManagementRefreshTick((t) => t + 1);
                onQuestionsUpdatedRef.current?.();
              }
            } catch {
              // Ignore malformed SSE chunks
            }
          }
        }
      } catch (err: any) {
        if (cancelled || err?.name === 'AbortError') return;
        scheduleReconnect();
      }
    };

    void connectStream();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      streamAbortRef.current?.abort();
    };
  }, [token]);

  const handleStartWorkflow = async () => {
    const resolvedLessonTitle = syllabusCascade.currentLessonTitle.trim();
    if (!resolvedLessonTitle) {
      setErrorBanner('Select a valid Lesson Title before clicking Start Automation.');
      return;
    }
    if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > 100) {
      setErrorBanner('MCQ Count must be between 1 and 100 (maximum 100 questions per task).');
      return;
    }
    if (provider === 'ollama' && pipelineHealth?.ollama && !pipelineHealth.ollama.connected) {
      setErrorBanner(
        pipelineHealth.ollama.message ||
          'Ollama Local AI is offline or model qwen3:8b is unavailable at http://127.0.0.1:11434. Refusing silent fallback.'
      );
      return;
    }
    if (provider === 'nemotron' && pipelineHealth?.nemotron && !pipelineHealth.nemotron.configured) {
      setErrorBanner(
        pipelineHealth.nemotron.message ||
          'NVIDIA Nemotron 3 Ultra API key (NVIDIA_API_KEY) is not configured in backend environment. Refusing silent fallback.'
      );
      return;
    }
    setErrorBanner(null);
    setActionBusy(true);
    try {
      processedEventIdsRef.current.clear();
      lastEventIdRef.current = 0;
      setGlobalLogs([]);
      const resolvedSubjectName =
        syllabusCascade.selectedSubjectObj?.name ||
        syllabusCascade.currentUnit?.subjectName ||
        'General Studies';
      const res = await apiFetch('/api/admin/ai-workflow/start', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          category: syllabusCascade.effectiveGroupId,
          examGroupId: syllabusCascade.effectiveGroupId,
          subjectId: syllabusCascade.currentSubjectId,
          subject: resolvedSubjectName,
          standard: syllabusCascade.currentClassId,
          standardId: syllabusCascade.currentClassId,
          unitId: syllabusCascade.currentUnitId,
          unitTitle: syllabusCascade.currentUnit?.title,
          lessonId: syllabusCascade.selectedLessonObj?.id,
          lessonTitle: resolvedLessonTitle,
          topic: syllabusCascade.topic || undefined,
          language,
          questionCount,
          difficulty,
          provider,
          customText: customText.trim() || undefined,
        }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data?.workflow) {
        setPinnedHistoricalWorkflowId(null);
        setWorkflow(data.workflow);
        setSelectedStageKey('admin_input');
      }
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to start AI Agent Automation.');
    } finally {
      setActionBusy(false);
    }
  };

  const runControlAction = async (
    action: 'pause' | 'resume' | 'stop' | 'retry' | 'approve' | 'publish' | 'reject',
    body?: Record<string, unknown>
  ) => {
    if (!workflow) return;
    setErrorBanner(null);
    setActionBusy(true);
    try {
      const res = await apiFetch(
        `/api/admin/ai-workflow/${encodeURIComponent(workflow.workflowId)}/${action}`,
        {
          method: 'POST',
          headers: authHeaders,
          body: body ? JSON.stringify(body) : undefined,
        }
      );
      const { data } = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data?.workflow) {
        setWorkflow(data.workflow);
      }
      if (action === 'approve' || action === 'publish' || action === 'reject') {
        setRejectReason('');
        onQuestionsUpdated?.();
      }
    } catch (err: any) {
      setErrorBanner(err?.message || `Failed to execute "${action}" action.`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSelectRecentWorkflow = async (wfId: string) => {
    setErrorBanner(null);
    try {
      processedEventIdsRef.current.clear();
      lastEventIdRef.current = 0;
      const res = await apiFetch(`/api/admin/ai-workflow/${encodeURIComponent(wfId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data?.workflow) {
        setPinnedHistoricalWorkflowId(wfId);
        setWorkflow(data.workflow);
        lastEventIdRef.current = Number(data.workflow.lastEventId || 0);
      }
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to load workflow snapshot.');
    }
  };

  // ============================================================================
  // SEQUENTIAL FULL SYLLABUS AUTOMATION — API & LIVE SYNC HANDLERS
  // ============================================================================
  const fetchFullSyllabusJobs = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiFetch('/api/admin/ai-workflow/full-syllabus/jobs', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (res.ok && data?.status === 'success') {
        setRecentFullJobs(Array.isArray(data.jobs) ? data.jobs : []);
        if (data.activeJob) {
          setFullSyllabusJob((prev) => prev || data.activeJob);
        }
      }
    } catch {
      // non-fatal
    }
  }, [token]);

  useEffect(() => {
    if (automationMode === 'full_syllabus') {
      void fetchFullSyllabusJobs();
    }
  }, [automationMode, fetchFullSyllabusJobs]);

  // Live preview of mapped units/lessons/targeted MCQs whenever Group + Subject + Standard + Questions/Lesson change
  useEffect(() => {
    if (automationMode !== 'full_syllabus' || !token) return;
    let cancelled = false;
    setFullSyllabusPreview((prev) => ({ ...prev, loading: true }));
    void (async () => {
      try {
        const grp = encodeURIComponent(syllabusCascade.effectiveGroupId);
        const subj = encodeURIComponent(syllabusCascade.currentSubjectId);
        const std = encodeURIComponent(String(fullSyllabusStandard));
        const qpl = encodeURIComponent(String(fullSyllabusQuestionsPerLesson));
        const res = await apiFetch(
          `/api/admin/ai-workflow/full-syllabus/preview?group=${grp}&subject=${subj}&standard=${std}&questionsPerLesson=${qpl}`,
          {
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        const { data } = await parseApiResponse(res);
        if (!cancelled && res.ok && data?.status === 'success') {
          setFullSyllabusPreview({
            selectedStandard: data.selectedStandard != null ? Number(data.selectedStandard) : fullSyllabusStandard,
            totalStandards: Number(data.totalStandards || 0),
            standards: Array.isArray(data.standards) ? data.standards : [],
            totalUnits: Number(data.totalUnits || 0),
            totalLessons: Number(data.totalLessons || 0),
            batchesPerLesson: Number(data.batchesPerLesson || Math.ceil(fullSyllabusQuestionsPerLesson / 25)),
            totalQuestionsTargeted: Number(
              data.totalQuestionsTargeted ?? Number(data.totalLessons || 0) * fullSyllabusQuestionsPerLesson
            ),
            loading: false,
          });
        } else if (!cancelled) {
          setFullSyllabusPreview((prev) => ({ ...prev, loading: false }));
        }
      } catch {
        if (!cancelled) setFullSyllabusPreview((prev) => ({ ...prev, loading: false }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    automationMode,
    token,
    syllabusCascade.effectiveGroupId,
    syllabusCascade.currentSubjectId,
    fullSyllabusStandard,
    fullSyllabusQuestionsPerLesson,
  ]);

  // Poll active Full Syllabus job every 2.5s while running so progress bars & tree update smoothly
  useEffect(() => {
    if (!token || !fullSyllabusJob) return;
    if (!['running', 'queued'].includes(fullSyllabusJob.status)) return;
    const jobId = fullSyllabusJob.jobId;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await apiFetch(`/api/admin/ai-workflow/full-syllabus/jobs/${encodeURIComponent(jobId)}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const { data } = await parseApiResponse(res);
          if (res.ok && data?.job) {
            setFullSyllabusJob(data.job);
            if (data.job.currentWorkflowId && data.job.currentWorkflowId !== workflow?.workflowId) {
              void handleSelectRecentWorkflow(data.job.currentWorkflowId);
            }
          }
        } catch {
          // ignore transient poll errors
        }
      })();
    }, 2500);
    return () => clearInterval(timer);
  }, [token, fullSyllabusJob?.jobId, fullSyllabusJob?.status, workflow?.workflowId]);

  const handleStartFullSyllabus = async () => {
    if (provider === 'ollama' && pipelineHealth?.ollama && !pipelineHealth.ollama.connected) {
      setErrorBanner(
        pipelineHealth.ollama.message ||
          'Ollama Local AI is offline or model qwen3:8b is unavailable at http://127.0.0.1:11434. Refusing silent fallback.'
      );
      return;
    }
    if (provider === 'nemotron' && pipelineHealth?.nemotron && !pipelineHealth.nemotron.configured) {
      setErrorBanner(
        pipelineHealth.nemotron.message ||
          'NVIDIA Nemotron 3 Ultra API key (NVIDIA_API_KEY) is not configured in backend environment. Refusing silent fallback.'
      );
      return;
    }
    setErrorBanner(null);
    setActionBusy(true);
    try {
      const selectedSubjObj = syllabusCascade.availableSubjects.find(
        (s) => s.id === syllabusCascade.currentSubjectId
      );
      const res = await apiFetch('/api/admin/ai-workflow/full-syllabus/start', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          tnpscGroup: syllabusCascade.effectiveGroupId,
          subjectSlug: syllabusCascade.currentSubjectId,
          subjectName: selectedSubjObj?.name || syllabusCascade.currentSubjectId,
          standardNumber: fullSyllabusStandard,
          questionsPerLesson: fullSyllabusQuestionsPerLesson,
          provider,
        }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data?.job) {
        setFullSyllabusJob(data.job);
        setRunManagementRefreshTick((t) => t + 1);
        void fetchFullSyllabusJobs();
      }
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to start Full Syllabus Automation.');
    } finally {
      setActionBusy(false);
    }
  };

  const runFullSyllabusAction = async (
    action: 'pause' | 'resume' | 'stop' | 'retry' | 'retry-batch' | 'resume-lesson' | 'resume-all-pending' | 'sync',
    body?: Record<string, unknown>
  ) => {
    if (!fullSyllabusJob) return;
    setErrorBanner(null);
    setActionBusy(true);
    try {
      const res = await apiFetch(
        `/api/admin/ai-workflow/full-syllabus/jobs/${encodeURIComponent(fullSyllabusJob.jobId)}/${action}`,
        {
          method: 'POST',
          headers: authHeaders,
          body: body ? JSON.stringify(body) : undefined,
        }
      );
      const { data } = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data?.job) {
        setFullSyllabusJob(data.job);
        void fetchFullSyllabusJobs();
      }
      if (action === 'sync') {
        onQuestionsUpdated?.();
      }
    } catch (err: any) {
      setErrorBanner(err?.message || `Failed to execute "${action}" on Full Syllabus Automation.`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSelectFullJob = async (jobId: string) => {
    setErrorBanner(null);
    try {
      const res = await apiFetch(`/api/admin/ai-workflow/full-syllabus/jobs/${encodeURIComponent(jobId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (res.ok && data?.job) {
        setFullSyllabusJob(data.job);
      }
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to load automation job.');
    }
  };

  const isWorkflowActivelyRunning = Boolean(
    workflow && (workflow.status === 'running' || workflow.status === 'publishing')
  );
  const isPinnedHistorical = Boolean(
    pinnedHistoricalWorkflowId && workflow?.workflowId === pinnedHistoricalWorkflowId
  );
  const effectiveCanvasProvider: WorkflowStartConfig['provider'] =
    isWorkflowActivelyRunning || isPinnedHistorical
      ? workflow?.config?.provider || provider
      : provider;

  const stages = useMemo(() => {
    const baseStages = workflow?.stages?.length === 14 ? workflow.stages : DEFAULT_IDLE_STAGES;
    const isShowingSyncedReadyProvider =
      !isWorkflowActivelyRunning &&
      !isPinnedHistorical &&
      Boolean(workflow && workflow.config?.provider && workflow.config.provider !== provider);

    return baseStages.map((s) => {
      const dyn = getDynamicStageDisplay(s.key, effectiveCanvasProvider);
      if (!dyn) return s;
      // When no workflow is actively running and AI Private Hub switched to another provider,
      // clear stale output summary provider/model labels on Stage 7 so ready state accurately matches active engine.
      if (s.key === 'gemini_mcq_generator' && isShowingSyncedReadyProvider) {
        return {
          ...s,
          name: dyn.name,
          shortName: dyn.shortName,
          status: 'IDLE' as AgentExecutionStatus,
          progress: 0,
          currentOperation: `Ready with ${
            effectiveCanvasProvider === 'ollama'
              ? `Ollama Local AI (${pipelineHealth?.ollama?.model || pipelineHealth?.activeProvider?.model || 'qwen3:8b'})`
              : effectiveCanvasProvider === 'nemotron'
              ? `NVIDIA Nemotron 3 Ultra (${pipelineHealth?.nemotron?.model || pipelineHealth?.activeProvider?.model || 'nvidia/nemotron-3-ultra-550b-a55b'})`
              : effectiveCanvasProvider === 'claude'
              ? 'Anthropic Claude'
              : effectiveCanvasProvider === 'openai'
              ? 'OpenAI'
              : `Google Gemini Cloud (${pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash'})`
          }`,
          outputSummary: null,
          errorMessage: null,
        };
      }
      return { ...s, name: dyn.name, shortName: dyn.shortName };
    });
  }, [
    workflow?.stages,
    workflow?.config?.provider,
    isWorkflowActivelyRunning,
    isPinnedHistorical,
    provider,
    effectiveCanvasProvider,
    pipelineHealth?.ollama?.model,
    pipelineHealth?.nemotron?.model,
    pipelineHealth?.activeProvider?.model,
    pipelineHealth?.gemini?.primaryModel,
  ]);

  const stage7CardProviderInfo = useMemo<Stage7ProviderDisplayInfo>(() => {
    const s7 = stages.find((s) => s.key === 'gemini_mcq_generator');
    const activeStage7Prov = effectiveCanvasProvider;
    const providerBadge =
      activeStage7Prov === 'ollama'
        ? 'Ollama Local AI'
        : activeStage7Prov === 'nemotron'
        ? 'NVIDIA Nemotron 3 Ultra'
        : activeStage7Prov === 'claude'
        ? 'Anthropic Claude'
        : activeStage7Prov === 'openai'
        ? 'OpenAI'
        : 'Google Gemini Cloud';
    const modelLabel =
      activeStage7Prov === 'ollama'
        ? pipelineHealth?.ollama?.model || pipelineHealth?.activeProvider?.model || 'qwen3:8b'
        : activeStage7Prov === 'nemotron'
        ? pipelineHealth?.nemotron?.model || pipelineHealth?.activeProvider?.model || 'nvidia/nemotron-3-ultra-550b-a55b'
        : activeStage7Prov === 'gemini'
        ? pipelineHealth?.gemini?.activeModel || pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash'
        : pipelineHealth?.activeProvider?.model || activeStage7Prov;

    const statusLabel =
      s7?.status === 'RUNNING'
        ? 'Generating'
        : s7?.status === 'COMPLETED'
        ? 'Completed'
        : activeStage7Prov === 'ollama'
        ? pipelineHealth?.ollama?.connected
          ? 'Connected'
          : 'Offline'
        : activeStage7Prov === 'nemotron'
        ? pipelineHealth?.nemotron?.connected
          ? 'Connected'
          : pipelineHealth?.nemotron?.configured
          ? 'Ready'
          : 'Not Configured'
        : activeStage7Prov === 'gemini'
        ? pipelineHealth?.gemini?.configured
          ? 'Connected'
          : 'Not Configured'
        : 'Connected';

    const pendingNextLabel =
      isWorkflowActivelyRunning && workflow?.config?.provider && workflow.config.provider !== provider
        ? `Pending next run: ${
            provider === 'ollama'
              ? `Ollama Local AI (${pipelineHealth?.ollama?.model || 'qwen3:8b'})`
              : provider === 'nemotron'
              ? `NVIDIA Nemotron 3 Ultra (${pipelineHealth?.nemotron?.model || 'nvidia/nemotron-3-ultra-550b-a55b'})`
              : 'Google Gemini Cloud'
          }`
        : null;

    return {
      provider: activeStage7Prov,
      providerBadge,
      modelLabel,
      statusLabel,
      pendingNextLabel,
    };
  }, [stages, effectiveCanvasProvider, pipelineHealth, isWorkflowActivelyRunning, workflow?.config?.provider, provider]);
  const packetsBySource = useMemo(() => {
    const map = new Map<WorkflowStageKey, WorkflowDataPacket>();
    for (const pkt of workflow?.packets || []) {
      if (pkt.status !== 'rejected') {
        map.set(pkt.sourceStageKey, pkt);
      }
    }
    return map;
  }, [workflow?.packets]);

  const rejectionPacket = useMemo(
    () => (workflow?.packets || []).find((p) => p.status === 'rejected') || null,
    [workflow?.packets]
  );

  const selectedStage = useMemo(
    () => (selectedStageKey ? stages.find((s) => s.key === selectedStageKey) || null : null),
    [selectedStageKey, stages]
  );

  const hasFailedStage = stages.some((s) => s.status === 'FAILED' && s.index <= 11);

  // Real-time Top Statistics computed strictly from backend stage & DB counts
  const completedStageCount = stages.filter((s) => s.status === 'COMPLETED').length;
  const generatedCount = stages.find((s) => s.key === 'gemini_mcq_generator')?.outputCount || 0;
  const verifiedUniqueCount = stages.find((s) => s.key === 'duplicate_detector')?.outputCount || 0;
  const stagedCount = workflow?.stagedQuestionIds?.length || 0;
  const publishedCount = workflow?.publishedQuestionIds?.length || 0;

  // Reference Blueprint 3-Column Partitioning (14 Stages):
  // Left: Stage 1 (Admin Input)
  // Center (Purple AI Orchestrator): Stages 2–9 (Syllabus Parser -> Textbook Lookup -> AI Syllabus Map -> Lesson Map -> Textbook Reader -> Gemini Gen -> Quality Verifier -> Duplicate Detector)
  // Right (Database & Publishing Flow): Stages 10–14 (DB Uploader -> PG Staging -> Admin Review -> Publishing Agent -> Live Website)
  const adminInputStage = stages[0];
  const orchestratorStages = stages.slice(1, 9);
  const databaseAndPublishStages = stages.slice(9, 14);

  const leftToCenterActive =
    adminInputStage.status === 'RUNNING' ||
    adminInputStage.status === 'COMPLETED' ||
    orchestratorStages.some((s) => s.status === 'RUNNING');
  const centerToRightActive =
    stages[8].status === 'COMPLETED' ||
    databaseAndPublishStages.some((s) => s.status === 'RUNNING' || s.status === 'COMPLETED');

  return (
    <div className="aiwf-root">
      {/* Header */}
      <div className="aiwf-header">
        <div className="aiwf-header-title-group">
          <div className="aiwf-header-icon">
            <Activity size={24} />
          </div>
          <div>
            <h3 className="aiwf-header-title">TNPSC Study Hub — Live AI Agent Control Center</h3>
            <p className="aiwf-header-sub">
              Real-time 11-stage multi-agent orchestration • Live SSE telemetry • Mandatory Admin Approval Gate
            </p>
          </div>
        </div>

        <div className="aiwf-header-badges">
          <span
            className="aiwf-sse-pill connected"
            title={
              provider === 'ollama'
                ? `Provider: Ollama | Model: ${pipelineHealth?.ollama?.model || pipelineHealth?.activeProvider?.model || 'qwen3:8b'} | Endpoint: ${pipelineHealth?.ollama?.endpoint || 'http://127.0.0.1:11434'}`
                : provider === 'nemotron'
                ? `Provider: NVIDIA Nemotron 3 Ultra | Model: ${pipelineHealth?.nemotron?.model || pipelineHealth?.activeProvider?.model || 'nvidia/nemotron-3-ultra-550b-a55b'} | Endpoint: ${pipelineHealth?.nemotron?.endpoint || 'https://integrate.api.nvidia.com/v1/chat/completions'}`
                : `Provider: ${provider} | Model: ${pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash'}`
            }
          >
            <Cpu size={12} />
            AI Engine:{' '}
            {provider === 'ollama'
              ? `Ollama Local AI (${pipelineHealth?.ollama?.model || pipelineHealth?.activeProvider?.model || 'qwen3:8b'})`
              : provider === 'nemotron'
              ? `NVIDIA Nemotron 3 Ultra (${pipelineHealth?.nemotron?.model || pipelineHealth?.activeProvider?.model || 'nvidia/nemotron-3-ultra-550b-a55b'})`
              : provider === 'claude'
              ? 'Anthropic Claude'
              : provider === 'openai'
              ? 'OpenAI'
              : `Google Gemini Cloud (${pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash'})`}
          </span>
          <span className={`aiwf-sse-pill ${sseState}`}>
            <span className="aiwf-sse-dot" />
            {sseState === 'connected'
              ? 'LIVE CONNECTED'
              : sseState === 'reconnecting'
              ? 'RECONNECTING'
              : sseState === 'error'
              ? 'CONNECTION ERROR'
              : 'STANDBY'}
          </span>
          <span className={`aiwf-run-status-pill ${workflow?.status || 'idle'}`}>
            {workflow?.status === 'stopped'
              ? 'CANCELLED'
              : (workflow?.status || 'idle').replace(/_/g, ' ')}
          </span>
          {recentWorkflows.length > 0 && (
            <select
              className="aiwf-recent-select"
              aria-label="Recent workflow runs"
              value={workflow?.workflowId || ''}
              onChange={(e) => {
                if (e.target.value) void handleSelectRecentWorkflow(e.target.value);
              }}
            >
              <option value="">Recent Runs ({recentWorkflows.length})</option>
              {recentWorkflows.map((rw) => (
                <option key={rw.workflowId} value={rw.workflowId}>
                  {rw.lessonTitle.slice(0, 26)} ({rw.status.toUpperCase()} · {rw.overallProgress}%)
                </option>
              ))}
            </select>
          )}
          {workflow && workflow.status !== 'running' && workflow.status !== 'publishing' && (
            <button
              type="button"
              className="aiwf-btn ghost"
              style={{ padding: '0.25rem 0.6rem', fontSize: '0.73rem' }}
              onClick={() => {
                setPinnedHistoricalWorkflowId(null);
                setWorkflow(null);
                setSelectedStageKey(null);
                setSelectedPacket(null);
              }}
              title="Reset canvas to ready view for the currently selected AI Engine without deleting saved runs"
            >
              Ready View
            </button>
          )}
        </div>
      </div>

      {/* Run Management Toolbar: Recent Runs, STOP AUTOMATION, DELETE SELECTED RUN, DELETE ALL RUNS */}
      <AutomationRunManagementBar
        token={token}
        selectedRunId={
          automationMode === 'full_syllabus'
            ? fullSyllabusJob?.jobId || workflow?.workflowId || null
            : workflow?.workflowId || fullSyllabusJob?.jobId || null
        }
        refreshTrigger={runManagementRefreshTick}
        onSelectRun={(run: UnifiedAutomationRunRecord) => {
          if (run.runType === 'full_syllabus') {
            setAutomationMode('full_syllabus');
            void handleSelectFullJob(run.jobId);
          } else {
            setAutomationMode('single_lesson');
            void handleSelectRecentWorkflow(run.jobId);
          }
        }}
        onRunStopped={(stoppedId) => {
          setRunManagementRefreshTick((t) => t + 1);
          if (stoppedId === 'all' || stoppedId === workflow?.workflowId) {
            void fetchActiveWorkflow();
          }
          if (stoppedId === 'all' || stoppedId === fullSyllabusJob?.jobId) {
            if (fullSyllabusJob?.jobId) void handleSelectFullJob(fullSyllabusJob.jobId);
            void fetchFullSyllabusJobs();
          }
        }}
        onRunDeleted={(deletedId) => {
          setRunManagementRefreshTick((t) => t + 1);
          if (deletedId === 'all') {
            setWorkflow(null);
            setRecentWorkflows([]);
            setFullSyllabusJob(null);
            setRecentFullJobs([]);
            setSelectedStageKey(null);
            setSelectedPacket(null);
            setGlobalLogs([]);
          } else {
            if (workflow?.workflowId === deletedId) {
              setWorkflow(null);
              setSelectedStageKey(null);
              setSelectedPacket(null);
            }
            if (fullSyllabusJob?.jobId === deletedId) {
              setFullSyllabusJob(null);
            }
            setRecentWorkflows((prev) => prev.filter((r) => r.workflowId !== deletedId));
            setRecentFullJobs((prev) => prev.filter((j) => j.jobId !== deletedId));
          }
          onQuestionsUpdated?.();
        }}
        onNotify={(type, msg) => {
          if (type === 'error') setErrorBanner(msg);
          else setErrorBanner(null);
        }}
      />

      {/* Top Agent Dashboard Statistics (100% real backend counts) */}
      <div className="aiwf-stats-strip" aria-label="Live Agent Dashboard Statistics">
        <div className="aiwf-stat-card">
          <div className="aiwf-stat-icon">
            <Layers size={18} />
          </div>
          <div>
            <div className="aiwf-stat-label">Completed Stages</div>
            <div className="aiwf-stat-value">{completedStageCount} / 14</div>
          </div>
        </div>
        <div className="aiwf-stat-card purple">
          <div className="aiwf-stat-icon">
            <Sparkles size={18} />
          </div>
          <div>
            <div className="aiwf-stat-label">AI Generated MCQs</div>
            <div className="aiwf-stat-value">{generatedCount}</div>
          </div>
        </div>
        <div className="aiwf-stat-card">
          <div className="aiwf-stat-icon">
            <ShieldCheck size={18} />
          </div>
          <div>
            <div className="aiwf-stat-label">Verified &amp; Unique</div>
            <div className="aiwf-stat-value">{verifiedUniqueCount}</div>
          </div>
        </div>
        <div className="aiwf-stat-card amber">
          <div className="aiwf-stat-icon">
            <Database size={18} />
          </div>
          <div>
            <div className="aiwf-stat-label">PostgreSQL Staged</div>
            <div className="aiwf-stat-value">{stagedCount}</div>
          </div>
        </div>
        <div className="aiwf-stat-card emerald">
          <div className="aiwf-stat-icon">
            <Globe size={18} />
          </div>
          <div>
            <div className="aiwf-stat-label">Live Published</div>
            <div className="aiwf-stat-value">{publishedCount}</div>
          </div>
        </div>
      </div>

      {errorBanner && (
        <div className="aiwf-error-box" role="alert">
          <strong>Workflow Alert:</strong> {errorBanner}
        </div>
      )}

      {/* Overall Progress & ETA */}
      {workflow && (
        <div className="aiwf-progress-strip">
          <div className="aiwf-progress-meta">
            <span>
              <strong>Task ID:</strong> <code>{workflow.workflowId}</code> ·{' '}
              <strong>Lesson:</strong> {workflow.config.lessonTitle}
            </span>
            <span>
              <strong>Overall Progress:</strong> {workflow.overallProgress}%
              {workflow.estimatedRemainingMs !== null && (
                <> · <strong>Est. Remaining:</strong> {formatDuration(workflow.estimatedRemainingMs)}</>
              )}
            </span>
          </div>
          <div className="aiwf-progress-track">
            <div className="aiwf-progress-fill" style={{ width: `${workflow.overallProgress}%` }} />
          </div>
        </div>
      )}

      {/* Mandatory Stage 12–14 Admin Review, One-Click Approval & Automatic Publishing Panel */}
      <AnimatePresence>
        {workflow &&
          workflow.approvalSummary &&
          (workflow.status === 'awaiting_approval' ||
            workflow.status === 'publishing' ||
            workflow.approvalSummary.publishingStatus === 'PUBLISH_FAILED' ||
            (workflow.status === 'completed' && workflow.approvalSummary.successfullyPublished > 0)) && (
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -8 }}
            >
              <Stage12ApprovalPanel
                token={token}
                workflowId={workflow.workflowId}
                workflowStatus={workflow.status}
                approvalSummary={workflow.approvalSummary}
                actionBusy={actionBusy}
                rejectReason={rejectReason}
                onRejectReasonChange={setRejectReason}
                onApproveAll={() => runControlAction('approve', { autoPublish: true })}
                onPublishApproved={() => runControlAction('publish')}
                onRejectBatch={() =>
                  runControlAction('reject', {
                    reason: rejectReason.trim() || 'Rejected during Admin Review — returned for revision',
                  })
                }
                onNavigateToStaging={onNavigateToStaging}
              />
            </motion.div>
          )}
      </AnimatePresence>

      {/* Full Syllabus Automation Progress Dashboard & Standard-Wise Expandable Tree */}
      {automationMode === 'full_syllabus' && fullSyllabusJob && (
        <FullSyllabusAutomationPanel
          job={fullSyllabusJob}
          recentJobs={recentFullJobs}
          pipelineHealth={pipelineHealth}
          showLogs={showFullLogs}
          actionBusy={actionBusy}
          onSelectJob={(id) => void handleSelectFullJob(id)}
          onRetryLesson={(taskId) => void runFullSyllabusAction('retry', { taskId })}
          onResumeLesson={(taskId) => void runFullSyllabusAction('resume-lesson', { taskId })}
          onRetryBatch={(taskId, batchNumber) =>
            void runFullSyllabusAction('retry-batch', { taskId, batchNumber })
          }
          onResumeAllPending={() => void runFullSyllabusAction('resume-all-pending')}
          onTestGeminiConnection={() => {
            setActionBusy(true);
            setErrorBanner(null);
            void apiFetch('/api/gemini/test', { method: 'POST', headers: authHeaders, body: JSON.stringify({}) })
              .then(async (r) => {
                const { data } = await parseApiResponse(r);
                if (!r.ok || !data?.success) {
                  setErrorBanner(data?.message || `Gemini connection test failed (HTTP ${r.status}).`);
                } else {
                  setErrorBanner(null);
                }
              })
              .catch((e: any) => setErrorBanner(e?.message || 'Gemini connection test failed.'))
              .finally(() => setActionBusy(false));
          }}
          onTestOllamaConnection={() => {
            setActionBusy(true);
            setErrorBanner(null);
            void apiFetch('/api/ollama/test', { method: 'POST', headers: authHeaders, body: JSON.stringify({}) })
              .then(async (r) => {
                const { data } = await parseApiResponse(r);
                if (!r.ok || !data?.success) {
                  setErrorBanner(data?.message || `Ollama Local AI connection test failed (HTTP ${r.status}).`);
                } else {
                  setErrorBanner(null);
                }
                void fetchPipelineHealth();
              })
              .catch((e: any) => setErrorBanner(e?.message || 'Ollama connection test failed.'))
              .finally(() => setActionBusy(false));
          }}
          onValidateModels={() => {
            setActionBusy(true);
            setErrorBanner(null);
            void apiFetch('/api/gemini/models/validate', { method: 'POST', headers: authHeaders })
              .then(async (r) => {
                const { data } = await parseApiResponse(r);
                if (!r.ok || !data?.success) {
                  setErrorBanner(data?.message || `Model validation failed (HTTP ${r.status}).`);
                } else if (data?.registry?.verifiedModels?.length === 0) {
                  setErrorBanner(`Model validation completed: 0 healthy models (Auth: ${data.registry.authStatus}).`);
                } else {
                  setErrorBanner(null);
                }
              })
              .catch((e: any) => setErrorBanner(e?.message || 'Model validation failed.'))
              .finally(() => setActionBusy(false));
          }}
          onInspectLessonWorkflow={(wfId) => void handleSelectRecentWorkflow(wfId)}
          onNavigateToStaging={onNavigateToStaging}
          onNavigateToDrive={onNavigateToDrive}
          onSyncDb={() => {
            void runFullSyllabusAction('sync');
            void fetchPipelineHealth();
          }}
        />
      )}

      {/* ====================================================================
          REFERENCE 3-COLUMN FUTURISTIC ARCHITECTURE
          LEFT: Admin Input Panel | CENTER: Purple AI Orchestrator | RIGHT: DB & Publishing
         ==================================================================== */}
      <div className="aiwf-blueprint-grid" aria-label="11-Stage Live AI Agent Architecture">
        {/* LEFT COLUMN: Admin Input Panel (Stage 1 + Live Launcher & Controls) */}
        <section className="aiwf-zone-panel zone-left" aria-label="Admin Input Panel">
          <div className="aiwf-zone-header">
            <span className="aiwf-zone-title">
              <Cpu size={15} style={{ color: '#38bdf8' }} />
              Admin Input Panel
            </span>
            <span className="aiwf-zone-tag">Stage 1</span>
          </div>

          <WorkflowStageCard
            stage={adminInputStage}
            isSelected={selectedStageKey === adminInputStage.key}
            outgoingPacket={packetsBySource.get(adminInputStage.key) || null}
            outgoingSpec={PACKET_LABELS_BY_SOURCE[adminInputStage.key]}
            reducedMotion={prefersReducedMotion}
            onSelectStage={(s) => setSelectedStageKey(s.key)}
            onSelectPacket={(p) => setSelectedPacket(p)}
          />

          <div className="aiwf-left-form">
            {/* Mode Selector: Single Lesson Generation vs Full Syllabus Automation */}
            <div className="fsa-mode-switcher" role="tablist" aria-label="Automation Mode">
              <button
                type="button"
                role="tab"
                aria-selected={automationMode === 'single_lesson'}
                className={`fsa-mode-btn ${automationMode === 'single_lesson' ? 'active' : ''}`}
                onClick={() => setAutomationMode('single_lesson')}
              >
                Single Lesson Generation
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={automationMode === 'full_syllabus'}
                className={`fsa-mode-btn ${automationMode === 'full_syllabus' ? 'active' : ''}`}
                onClick={() => setAutomationMode('full_syllabus')}
              >
                Full Syllabus Automation
              </button>
            </div>

            {/* 1. TNPSC Examination Group */}
            <div className="aiwf-field">
              <label htmlFor="aiwf-category">1. TNPSC Examination Group *</label>
              <select
                id="aiwf-category"
                value={syllabusCascade.effectiveGroupId}
                onChange={(e) => syllabusCascade.handleGroupChange(e.target.value as GroupFilterValue)}
              >
                {TNPSC_GROUPS.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            {/* 2. Subject Selection */}
            <div className="aiwf-field">
              <label htmlFor="aiwf-subject">2. Subject Selection *</label>
              <select
                id="aiwf-subject"
                value={syllabusCascade.currentSubjectId}
                onChange={(e) => syllabusCascade.handleSubjectChange(e.target.value)}
              >
                {syllabusCascade.availableSubjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            {automationMode === 'full_syllabus' ? (
              <>
                {/* 3. Standard Selection (6th – 12th Standard) */}
                <div className="aiwf-field">
                  <label htmlFor="fsa-standard-select">3. Standard Selection *</label>
                  <select
                    id="fsa-standard-select"
                    value={fullSyllabusStandard}
                    onChange={(e) => setFullSyllabusStandard(Number(e.target.value))}
                  >
                    {[6, 7, 8, 9, 10, 11, 12].map((stdNum) => (
                      <option key={stdNum} value={stdNum}>
                        {stdNum}th Standard
                      </option>
                    ))}
                  </select>
                </div>

                {/* 4. Questions Count Per Lesson (20 / 30 / 50 / 80 / 100) */}
                <div className="aiwf-field">
                  <label htmlFor="fsa-questions-per-lesson">4. Questions Count Per Lesson *</label>
                  <select
                    id="fsa-questions-per-lesson"
                    value={fullSyllabusQuestionsPerLesson}
                    onChange={(e) => setFullSyllabusQuestionsPerLesson(Number(e.target.value) as 20 | 30 | 50 | 80 | 100)}
                  >
                    <option value={100}>100 Questions per Lesson (Compulsory Target • 4 Batches × 25)</option>
                    <option value={80}>80 Questions per Lesson (4 Batches × 20)</option>
                    <option value={50}>50 Questions per Lesson (2 Batches × 25)</option>
                    <option value={30}>30 Questions per Lesson (2 Batches × 15)</option>
                    <option value={20}>20 Questions per Lesson (1 Batch × 20)</option>
                  </select>
                </div>

                {/* 5. AI Provider Selection */}
                <div className="aiwf-field">
                  <label htmlFor="fsa-provider-select">5. AI Engine *</label>
                  <select
                    id="fsa-provider-select"
                    value={provider}
                    onChange={(e) => {
                      providerManuallySelectedRef.current = true;
                      setProvider(e.target.value as any);
                    }}
                  >
                    <option value="gemini">Google Gemini Cloud</option>
                    <option value="nemotron">NVIDIA Nemotron 3 Ultra (550B)</option>
                    {isLocalhostUi && <option value="ollama">Ollama Local AI</option>}
                    {provider === 'claude' && <option value="claude">Anthropic Claude</option>}
                    {provider === 'openai' && <option value="openai">OpenAI</option>}
                  </select>
                </div>

                {provider === 'nemotron' ? (
                  <div
                    className="aiwf-provider-status-card"
                    style={{
                      fontSize: '0.76rem',
                      border: `1px solid ${pipelineHealth?.nemotron?.configured ? 'rgba(132,204,22,0.4)' : 'rgba(239,68,68,0.45)'}`,
                      background: pipelineHealth?.nemotron?.configured ? 'rgba(132,204,22,0.1)' : 'rgba(239,68,68,0.1)',
                      color: pipelineHealth?.nemotron?.configured ? '#bef264' : '#fca5a5',
                    }}
                  >
                    <div>
                      <strong>Provider: NVIDIA Nemotron 3 Ultra</strong>
                      {pipelineHealth?.activeProvider?.provider === 'nemotron' ? ' (Active in AI Private Hub)' : ''}
                    </div>
                    <div className="aiwf-provider-status-break">
                      Model: {pipelineHealth?.nemotron?.model || 'nvidia/nemotron-3-ultra-550b-a55b'}
                    </div>
                    <div className="aiwf-provider-status-break">
                      Endpoint: {pipelineHealth?.nemotron?.endpoint || 'https://integrate.api.nvidia.com/v1/chat/completions'}
                    </div>
                    <div style={{ marginTop: '0.2rem' }}>
                      {pipelineHealth?.nemotron?.connected
                        ? 'Status: CONNECTED'
                        : pipelineHealth?.nemotron?.configured
                        ? 'Status: CONFIGURED / READY'
                        : 'Status: NVIDIA_API_KEY NOT CONFIGURED (silent fallback disabled).'}
                    </div>
                  </div>
                ) : provider === 'ollama' ? (
                  <div
                    className="aiwf-provider-status-card"
                    style={{
                      fontSize: '0.76rem',
                      border: `1px solid ${pipelineHealth?.ollama?.connected ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.45)'}`,
                      background: pipelineHealth?.ollama?.connected ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
                      color: pipelineHealth?.ollama?.connected ? '#6ee7b7' : '#fca5a5',
                    }}
                  >
                    <div>
                      <strong>Provider: Ollama</strong>
                      {pipelineHealth?.activeProvider?.provider === 'ollama' ? ' (Active in AI Private Hub)' : ''}
                    </div>
                    <div className="aiwf-provider-status-break">
                      Model: {pipelineHealth?.ollama?.model || pipelineHealth?.activeProvider?.model || 'qwen3:8b'}
                    </div>
                    <div className="aiwf-provider-status-break">
                      Endpoint: {pipelineHealth?.ollama?.endpoint || 'http://127.0.0.1:11434'}
                    </div>
                    <div style={{ marginTop: '0.2rem' }}>
                      {pipelineHealth?.ollama?.connected
                        ? 'Status: CONNECTED (Localhost)'
                        : pipelineHealth?.ollama?.message ||
                          'Status: OFFLINE — Start local Ollama (silent fallback to Gemini is disabled).'}
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>
                    Model: {pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash'}
                    {pipelineHealth?.activeProvider?.provider === provider ? ' · Active in AI Private Hub' : ''}
                  </div>
                )}

                <div className="fsa-scope-preview-card">
                  <div className="fsa-scope-preview-title">
                    <Sparkles size={13} />
                    Mapped {fullSyllabusStandard}th Standard Syllabus Scope
                  </div>
                  {fullSyllabusPreview.loading ? (
                    <div className="fsa-scope-preview-meta">Reading {fullSyllabusStandard}th Standard syllabus mappings from PostgreSQL...</div>
                  ) : (
                    <div className="fsa-scope-preview-meta">
                      <strong>{fullSyllabusPreview.totalUnits}</strong> Unit(s) ·{' '}
                      <strong>{fullSyllabusPreview.totalLessons}</strong> Lesson(s) ·{' '}
                      <strong>{fullSyllabusQuestionsPerLesson}</strong> MCQs/Lesson (
                      {fullSyllabusPreview.batchesPerLesson} × 25) ·{' '}
                      <strong>{fullSyllabusPreview.totalQuestionsTargeted}</strong> Total Targeted MCQs
                    </div>
                  )}
                  <div className="fsa-scope-preview-note">
                    Processes every available Unit &amp; Lesson in <strong>{fullSyllabusStandard}th Standard</strong>{' '}
                    sequentially (batch-checkpointed). Next Standard will not auto-start. All MCQs enter PostgreSQL{' '}
                    <code>staging</code> for Admin Review (zero auto-publishing).
                  </div>
                </div>

                <div className="aiwf-controls-grid">
                  <button
                    type="button"
                    className="aiwf-btn primary full"
                    onClick={() => void handleStartFullSyllabus()}
                    disabled={
                      actionBusy ||
                      fullSyllabusPreview.totalLessons === 0 ||
                      (fullSyllabusJob?.status === 'running' &&
                        fullSyllabusJob?.tnpscGroup === syllabusCascade.effectiveGroupId &&
                        fullSyllabusJob?.subjectSlug === syllabusCascade.currentSubjectId &&
                        fullSyllabusJob?.selectedStandard === fullSyllabusStandard)
                    }
                  >
                    <Play size={15} />
                    START {fullSyllabusStandard}TH STD AUTOMATION ({fullSyllabusQuestionsPerLesson} Q/LESSON)
                  </button>
                  <button
                    type="button"
                    className="aiwf-btn warning"
                    onClick={() => void runFullSyllabusAction('pause')}
                    disabled={actionBusy || fullSyllabusJob?.status !== 'running'}
                  >
                    <Pause size={14} />
                    Pause Automation
                  </button>
                  <button
                    type="button"
                    className="aiwf-btn success"
                    onClick={() => void runFullSyllabusAction('resume')}
                    disabled={
                      actionBusy ||
                      !fullSyllabusJob ||
                      !['paused', 'stopped'].includes(fullSyllabusJob.status)
                    }
                  >
                    <Play size={14} />
                    Resume Automation
                  </button>
                  <button
                    type="button"
                    className="aiwf-btn danger"
                    onClick={() => void runFullSyllabusAction('stop')}
                    disabled={
                      actionBusy ||
                      !fullSyllabusJob ||
                      !['running', 'paused', 'queued'].includes(fullSyllabusJob.status)
                    }
                  >
                    <Square size={13} />
                    Stop Automation
                  </button>
                  <button
                    type="button"
                    className="aiwf-btn ghost"
                    onClick={() => void runFullSyllabusAction('retry')}
                    disabled={actionBusy || !fullSyllabusJob || fullSyllabusJob.failedLessons === 0}
                  >
                    <RotateCcw size={14} />
                    Retry Failed Lesson
                  </button>
                  <button
                    type="button"
                    className="aiwf-btn ghost"
                    onClick={() => setShowFullLogs((prev) => !prev)}
                  >
                    <Terminal size={14} />
                    {showFullLogs ? 'Hide Live Logs' : 'View Live Logs'}
                  </button>
                  <button
                    type="button"
                    className="aiwf-btn ghost"
                    onClick={() =>
                      fullSyllabusJob
                        ? void runFullSyllabusAction('sync')
                        : void fetchFullSyllabusJobs()
                    }
                  >
                    <RefreshCw size={14} />
                    Sync Database
                  </button>
                </div>
              </>
            ) : (
              <>

            {/* 3. Standard (6th to 12th) */}
            <div className="aiwf-field">
              <label htmlFor="aiwf-standard">3. Standard (6th to 12th) *</label>
              <select
                id="aiwf-standard"
                value={syllabusCascade.currentClassId}
                onChange={(e) => syllabusCascade.handleStandardChange(Number(e.target.value))}
              >
                {syllabusCascade.availableStandards.map((std) => (
                  <option key={std.id} value={std.id}>
                    {std.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 4. Unit */}
            <div className="aiwf-field">
              <label htmlFor="aiwf-unit">4. Unit *</label>
              <select
                id="aiwf-unit"
                value={syllabusCascade.currentUnitId}
                onChange={(e) => syllabusCascade.handleUnitChange(Number(e.target.value))}
                disabled={syllabusCascade.availableUnits.length === 0}
              >
                {syllabusCascade.availableUnits.length === 0 ? (
                  <option value="">No units available for this selection</option>
                ) : (
                  syllabusCascade.availableUnits.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.unitNumber ? `${u.unitNumber}: ` : ''}{u.title}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* 5. Lesson Title */}
            <div className="aiwf-field">
              <label htmlFor="aiwf-lesson">
                5. Lesson Title * ({syllabusCascade.availableLessons.length} available)
              </label>
              <select
                id="aiwf-lesson"
                value={syllabusCascade.currentLessonTitle}
                onChange={(e) => syllabusCascade.handleLessonChange(e.target.value)}
                disabled={syllabusCascade.availableLessons.length === 0}
                required
              >
                {syllabusCascade.availableLessons.length === 0 ? (
                  <option value="">No lessons mapped for this Standard &amp; Unit</option>
                ) : (
                  syllabusCascade.availableLessons.map((l) => (
                    <option key={l.id || l.title} value={l.title}>
                      {l.lessonNumber ? `${l.lessonNumber}: ` : ''}{l.title}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="aiwf-left-row-2">
              <div className="aiwf-field">
                <label htmlFor="aiwf-count">MCQ Count (Max 100)</label>
                <select
                  id="aiwf-count"
                  value={questionCount}
                  onChange={(e) => setQuestionCount(Math.min(100, Math.max(1, Number(e.target.value))))}
                >
                  {[10, 20, 30, 50, 80, 100].map((c) => (
                    <option key={c} value={c}>{c} MCQs</option>
                  ))}
                </select>
              </div>
              <div className="aiwf-field">
                <label htmlFor="aiwf-lang">Language</label>
                <select
                  id="aiwf-lang"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as 'english' | 'tamil')}
                >
                  <option value="english">English</option>
                  <option value="tamil">Tamil (தமிழ்)</option>
                </select>
              </div>
            </div>

            <div className="aiwf-left-row-2">
              <div className="aiwf-field">
                <label htmlFor="aiwf-diff">Difficulty</label>
                <select id="aiwf-diff" value={difficulty} onChange={(e) => setDifficulty(e.target.value as any)}>
                  <option value="Mixed">Mixed</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>
              <div className="aiwf-field">
                <label htmlFor="aiwf-provider">AI Engine</label>
                <select
                  id="aiwf-provider"
                  value={provider}
                  onChange={(e) => {
                    providerManuallySelectedRef.current = true;
                    setProvider(e.target.value as any);
                  }}
                >
                  <option value="gemini">Google Gemini Cloud</option>
                  <option value="nemotron">NVIDIA Nemotron 3 Ultra (550B)</option>
                  {isLocalhostUi && <option value="ollama">Ollama Local AI</option>}
                  {provider === 'claude' && <option value="claude">Anthropic Claude</option>}
                  {provider === 'openai' && <option value="openai">OpenAI</option>}
                </select>
              </div>
            </div>

            {provider === 'nemotron' ? (
              <div
                className="aiwf-provider-status-card"
                style={{
                  border: `1px solid ${pipelineHealth?.nemotron?.configured ? 'rgba(132,204,22,0.4)' : 'rgba(239,68,68,0.45)'}`,
                  background: pipelineHealth?.nemotron?.configured ? 'rgba(132,204,22,0.1)' : 'rgba(239,68,68,0.1)',
                  color: pipelineHealth?.nemotron?.configured ? '#bef264' : '#fca5a5',
                }}
              >
                <div>
                  <strong>Provider: NVIDIA Nemotron 3 Ultra</strong>
                  {pipelineHealth?.activeProvider?.provider === 'nemotron' ? ' (Active in AI Private Hub)' : ''}
                </div>
                <div className="aiwf-provider-status-break">
                  Model: {pipelineHealth?.nemotron?.model || 'nvidia/nemotron-3-ultra-550b-a55b'}
                </div>
                <div className="aiwf-provider-status-break">
                  Endpoint: {pipelineHealth?.nemotron?.endpoint || 'https://integrate.api.nvidia.com/v1/chat/completions'}
                </div>
                <div style={{ marginTop: '0.2rem' }}>
                  {pipelineHealth?.nemotron?.connected
                    ? 'Status: CONNECTED'
                    : pipelineHealth?.nemotron?.configured
                    ? 'Status: CONFIGURED / READY'
                    : 'Status: NVIDIA_API_KEY NOT CONFIGURED (silent fallback disabled).'}
                </div>
              </div>
            ) : provider === 'ollama' ? (
              <div
                className="aiwf-provider-status-card"
                style={{
                  border: `1px solid ${pipelineHealth?.ollama?.connected ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.45)'}`,
                  background: pipelineHealth?.ollama?.connected ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
                  color: pipelineHealth?.ollama?.connected ? '#6ee7b7' : '#fca5a5',
                }}
              >
                <div>
                  <strong>Provider: Ollama</strong>
                  {pipelineHealth?.activeProvider?.provider === 'ollama' ? ' (Active in AI Private Hub)' : ''}
                </div>
                <div className="aiwf-provider-status-break">
                  Model: {pipelineHealth?.ollama?.model || pipelineHealth?.activeProvider?.model || 'qwen3:8b'}
                </div>
                <div className="aiwf-provider-status-break">
                  Endpoint: {pipelineHealth?.ollama?.endpoint || 'http://127.0.0.1:11434'}
                </div>
                <div style={{ marginTop: '0.2rem' }}>
                  {pipelineHealth?.ollama?.connected
                    ? 'Status: CONNECTED (Localhost)'
                    : pipelineHealth?.ollama?.message ||
                      'Status: OFFLINE — Start local Ollama to run (silent fallback disabled).'}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>
                Model: {pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash'}
                {pipelineHealth?.activeProvider?.provider === provider ? ' · Active in AI Private Hub' : ''}
              </div>
            )}

            <div className="aiwf-field">
              <label htmlFor="aiwf-custom-text">Optional Source Passage</label>
              <textarea
                id="aiwf-custom-text"
                rows={2}
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                placeholder="Optional textbook excerpt (or leave empty to auto-read from PostgreSQL textbooks)..."
              />
            </div>

            <div className="aiwf-controls-grid">
              <button
                type="button"
                className="aiwf-btn primary full"
                onClick={handleStartWorkflow}
                disabled={actionBusy || workflow?.status === 'running' || workflow?.status === 'publishing'}
              >
                <Play size={15} />
                Start Automation
              </button>
              <button
                type="button"
                className="aiwf-btn warning"
                onClick={() => runControlAction('pause')}
                disabled={actionBusy || workflow?.status !== 'running'}
              >
                <Pause size={14} />
                Pause
              </button>
              <button
                type="button"
                className="aiwf-btn success"
                onClick={() => runControlAction('resume')}
                disabled={actionBusy || workflow?.status !== 'paused'}
              >
                <Play size={14} />
                Resume
              </button>
              <button
                type="button"
                className="aiwf-btn danger"
                onClick={() => runControlAction('stop')}
                disabled={
                  actionBusy ||
                  !workflow ||
                  !['running', 'paused', 'awaiting_approval'].includes(workflow.status)
                }
              >
                <Square size={13} />
                Stop
              </button>
              <button
                type="button"
                className="aiwf-btn ghost"
                onClick={() => runControlAction('retry')}
                disabled={actionBusy || !hasFailedStage}
              >
                <RotateCcw size={14} />
                Retry Failed
              </button>
              <button
                type="button"
                className="aiwf-btn ghost"
                onClick={() => setShowGlobalLogs((prev) => !prev)}
              >
                <Terminal size={14} />
                {showGlobalLogs ? 'Hide Logs' : 'Live Logs'}
              </button>
              <button
                type="button"
                className="aiwf-btn ghost"
                onClick={() => void fetchActiveWorkflow()}
              >
                <RefreshCw size={14} />
                Sync DB
              </button>
            </div>
              </>
            )}
          </div>
        </section>

        {/* Animated Bridge: Left -> Center */}
        <div className="aiwf-column-bridge" aria-hidden="true">
          <svg className="aiwf-column-bridge-svg" viewBox="0 0 36 90">
            <defs>
              <marker id="bridge-arrow-1" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7 Z" fill={leftToCenterActive ? '#38bdf8' : '#475569'} />
              </marker>
            </defs>
            <line
              x1="2"
              y1="45"
              x2="30"
              y2="45"
              stroke={leftToCenterActive ? '#38bdf8' : 'rgba(148,163,184,0.35)'}
              strokeWidth="2.5"
              strokeDasharray={leftToCenterActive ? '4 4' : 'none'}
              markerEnd="url(#bridge-arrow-1)"
            />
            {!prefersReducedMotion && leftToCenterActive && (
              <circle r="3.5" cy="45" cx="4" fill="#67e8f9">
                <animate attributeName="cx" values="4;28" dur="1.1s" repeatCount="indefinite" />
              </circle>
            )}
          </svg>
        </div>

        {/* CENTER COLUMN: Purple AI Orchestrator Section (Stages 2–6) */}
        <section className="aiwf-zone-panel zone-center" aria-label="Purple AI Orchestrator">
          <div className="aiwf-zone-header">
            <span className="aiwf-zone-title">
              <Sparkles size={15} style={{ color: '#c084fc' }} />
              AI Multi-Agent Orchestrator
            </span>
            <span className="aiwf-zone-tag">Stages 2 – 9</span>
          </div>

          <div className="aiwf-stage-stack">
            {orchestratorStages.map((stage) => (
              <WorkflowStageCard
                key={stage.key}
                stage={stage}
                isSelected={selectedStageKey === stage.key}
                outgoingPacket={packetsBySource.get(stage.key) || null}
                outgoingSpec={PACKET_LABELS_BY_SOURCE[stage.key]}
                reducedMotion={prefersReducedMotion}
                stage7ProviderInfo={stage.key === 'gemini_mcq_generator' ? stage7CardProviderInfo : null}
                onSelectStage={(s) => setSelectedStageKey(s.key)}
                onSelectPacket={(p) => setSelectedPacket(p)}
              />
            ))}
          </div>
        </section>

        {/* Animated Bridge: Center -> Right */}
        <div className="aiwf-column-bridge" aria-hidden="true">
          <svg className="aiwf-column-bridge-svg" viewBox="0 0 36 90">
            <defs>
              <marker id="bridge-arrow-2" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7 Z" fill={centerToRightActive ? '#10b981' : '#475569'} />
              </marker>
            </defs>
            <line
              x1="2"
              y1="45"
              x2="30"
              y2="45"
              stroke={centerToRightActive ? '#10b981' : 'rgba(148,163,184,0.35)'}
              strokeWidth="2.5"
              strokeDasharray={centerToRightActive ? '4 4' : 'none'}
              markerEnd="url(#bridge-arrow-2)"
            />
            {!prefersReducedMotion && centerToRightActive && (
              <circle r="3.5" cy="45" cx="4" fill="#34d399">
                <animate attributeName="cx" values="4;28" dur="1.1s" repeatCount="indefinite" />
              </circle>
            )}
          </svg>
        </div>

        {/* RIGHT COLUMN: Database & Publishing Flow (Stages 7–11) */}
        <section className="aiwf-zone-panel zone-right" aria-label="Database and Publishing Flow">
          <div className="aiwf-zone-header">
            <span className="aiwf-zone-title">
              <Server size={15} style={{ color: '#34d399' }} />
              Database &amp; Publishing Flow
            </span>
            <span className="aiwf-zone-tag">Stages 10 – 14</span>
          </div>

          <div className="aiwf-stage-stack">
            {databaseAndPublishStages.map((stage) => (
              <WorkflowStageCard
                key={stage.key}
                stage={stage}
                isSelected={selectedStageKey === stage.key}
                outgoingPacket={packetsBySource.get(stage.key) || null}
                outgoingSpec={PACKET_LABELS_BY_SOURCE[stage.key]}
                showPipeBelow={stage.key !== 'live_website'}
                reducedMotion={prefersReducedMotion}
                onSelectStage={(s) => setSelectedStageKey(s.key)}
                onSelectPacket={(p) => setSelectedPacket(p)}
              />
            ))}
          </div>
        </section>
      </div>

      {/* Revision Return Ribbon when Admin Rejects */}
      {rejectionPacket && (
        <div className="aiwf-rejection-flow">
          <div>
            <strong>Revision Return Flow Active:</strong> {rejectionPacket.sourceAgent} →{' '}
            {rejectionPacket.destAgent} ({rejectionPacket.recordCount} staged MCQs returned for revision; 0 published).
            {workflow?.rejectionReason && (
              <div style={{ marginTop: '0.2rem', color: '#fca5a5' }}>Reason: {workflow.rejectionReason}</div>
            )}
          </div>
          <button
            type="button"
            className="aiwf-btn danger"
            onClick={() => setSelectedPacket(rejectionPacket)}
          >
            Inspect Revision Packet
          </button>
        </div>
      )}

      {/* Interactive Agent Detail Panel, Packet Inspector & Live SSE Stream */}
      <AnimatePresence>
        {(selectedStage || selectedPacket || showGlobalLogs) && (
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: 10 }}
            className="aiwf-drawer-grid"
          >
            {selectedStage && (
              <div className="aiwf-detail-panel" role="region" aria-label="Agent Details">
                <div className="aiwf-detail-header">
                  <h4>Stage {selectedStage.index}: {selectedStage.name}</h4>
                  <button
                    type="button"
                    className="aiwf-btn ghost"
                    style={{ padding: '0.28rem 0.52rem' }}
                    onClick={() => setSelectedStageKey(null)}
                    aria-label="Close agent detail panel"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="aiwf-kv-grid">
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Status</div>
                    <div className="aiwf-kv-value">{selectedStage.status} ({selectedStage.progress}%)</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Duration</div>
                    <div className="aiwf-kv-value">{formatDuration(selectedStage.durationMs)}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Input / Output</div>
                    <div className="aiwf-kv-value">{selectedStage.inputCount} → {selectedStage.outputCount}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Started / Completed</div>
                    <div className="aiwf-kv-value">
                      {selectedStage.startedAt ? new Date(selectedStage.startedAt).toLocaleTimeString() : '—'}
                      {' / '}
                      {selectedStage.completedAt ? new Date(selectedStage.completedAt).toLocaleTimeString() : '—'}
                    </div>
                  </div>
                </div>

                {workflow && ['gemini_mcq_generator', 'quality_verifier', 'duplicate_detector', 'database_uploader', 'postgresql_staging'].includes(selectedStage.key) && (() => {
                  const s7 = workflow.stages.find((s) => s.key === 'gemini_mcq_generator')?.outputSummary as Record<string, any> | null;
                  const s8 = workflow.stages.find((s) => s.key === 'quality_verifier')?.outputSummary as Record<string, any> | null;
                  const s9 = workflow.stages.find((s) => s.key === 'duplicate_detector')?.outputSummary as Record<string, any> | null;
                  const s11 = workflow.stages.find((s) => s.key === 'postgresql_staging')?.outputSummary as Record<string, any> | null;
                  const targetQ = Number(workflow.config?.questionCount || s7?.targetQuestions || 0);
                  const rawGeneratedQ = Number(s7?.rawQuestionsGenerated ?? s8?.candidateQuestionsGenerated ?? s7?.candidateQuestionsGenerated ?? s7?.generatedCount ?? 0);
                  const validQ = Number(s7?.validQuestions ?? s8?.verifiedQuestions ?? s8?.validCount ?? s7?.validCount ?? 0);
                  const exactDupQ = Number(s9?.exactDuplicatesRejected ?? s7?.exactDuplicates ?? 0);
                  const semanticDupQ = Number(s9?.semanticDuplicatesRejected ?? s7?.semanticDuplicates ?? 0);
                  const reverseDupQ = Number(s7?.reverseDuplicates ?? 0);
                  const invalidQ = Number(s7?.invalidQuestions ?? s8?.invalidRejectedCount ?? 0);
                  const lowQualityQ = Number(s7?.lowQualityQuestions ?? 0);
                  const remainingQ = Number(s7?.remainingRequiredQuestions ?? Math.max(0, targetQ - validQ));
                  const replacementQ = Number(s7?.regeneratedQuestions ?? s8?.replacementQuestionsGenerated ?? s8?.additionalGeneratedCount ?? s7?.replacementQuestionsGenerated ?? 0);
                  const attemptsCount = Number(s7?.attempts ?? 0);
                  const stagedQ = Number(s11?.stagedCount ?? workflow.stagedQuestionIds?.length ?? 0);
                  const curBatch = Number(s7?.currentBatch ?? 0);
                  const totBatches = Number(s7?.totalBatches ?? Math.max(1, Math.ceil(targetQ / 5)));
                  const rejectionList = Array.isArray(s7?.rejectionDiagnostics)
                    ? (s7.rejectionDiagnostics as Array<Record<string, any>>)
                    : [];
                  const failureReason = s7?.failureReason || s7?.topRejectionReason || selectedStage.errorMessage;
                  return (
                    <div className="aiwf-mcq-counters-box" aria-label="Exact MCQ Generation Counters">
                      <div className="aiwf-mcq-counters-header">
                        <span>Exact MCQ Pipeline Counters</span>
                        <span className="aiwf-mcq-batch-badge">
                          Batch {Math.min(totBatches, curBatch)}/{totBatches}
                          {s7?.partialSuccess ? ' · PARTIAL SUCCESS' : ''}
                        </span>
                      </div>
                      {s7 && (
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                            gap: '0.35rem 0.65rem',
                            padding: '0.45rem 0.6rem',
                            marginBottom: '0.45rem',
                            borderRadius: '8px',
                            background: 'rgba(15, 23, 42, 0.55)',
                            border: '1px solid rgba(56, 189, 248, 0.18)',
                            fontSize: '0.7rem',
                            color: '#cbd5e1',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          <div>Selected Provider: <strong>{String(s7.selectedProvider || workflow.config?.provider || '—')}</strong></div>
                          <div>Executing Provider: <strong>{String(s7.executingProvider || s7.provider || '—')}</strong></div>
                          <div>Stage ID: <strong>{String(s7.stageExecutionId || selectedStage.key)}</strong></div>
                          <div>Model ID: <strong>{String(s7.model || '—')}</strong></div>
                          <div>Endpoint: <strong>{String(s7.endpoint || '—')}</strong></div>
                          <div>Request ID: <strong>{String(s7.requestId || '—')}</strong></div>
                          <div>HTTP Status: <strong>{String(s7.httpStatus ?? s7.apiRequestStatus ?? '—')}</strong></div>
                          <div>Duration: <strong>{s7.durationMs != null ? `${(Number(s7.durationMs) / 1000).toFixed(1)}s` : '—'}</strong></div>
                          <div>Retry Count: <strong>{Number(s7.retryCount ?? 0)}</strong></div>
                          <div>Fallback Provider: <strong>{s7.fallbackProvider ? String(s7.fallbackProvider) : 'None (Strict Isolation)'}</strong></div>
                        </div>
                      )}
                      <div className="aiwf-mcq-counters-grid">
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Target Questions</span>
                          <strong className="val">{targetQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Raw Questions Generated</span>
                          <strong className="val">{rawGeneratedQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Valid Questions</span>
                          <strong className="val ok">{validQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Exact Duplicates</span>
                          <strong className="val bad">{exactDupQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Semantic Duplicates</span>
                          <strong className="val bad">{semanticDupQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Reverse Duplicates</span>
                          <strong className="val bad">{reverseDupQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Invalid Questions</span>
                          <strong className="val bad">{invalidQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Low-Quality Questions</span>
                          <strong className="val bad">{lowQualityQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Regenerated Questions</span>
                          <strong className="val">{replacementQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Remaining Required</span>
                          <strong className={`val ${remainingQ > 0 ? 'warn' : 'ok'}`}>{remainingQ}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Attempts</span>
                          <strong className="val">{attemptsCount}</strong>
                        </div>
                        <div className="aiwf-mcq-counter-item">
                          <span className="lbl">Staged Questions</span>
                          <strong className="val ok">{stagedQ}</strong>
                        </div>
                      </div>
                      {failureReason && (
                        <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: '#fca5a5' }}>
                          <strong>Failure / Shortage Reason:</strong> {String(failureReason)}
                        </div>
                      )}
                      {rejectionList.length > 0 && (
                        <div style={{ marginTop: '0.45rem', maxHeight: '140px', overflowY: 'auto', fontSize: '0.72rem', color: '#cbd5e1', borderTop: '1px solid rgba(148,163,184,0.18)', paddingTop: '0.4rem' }}>
                          <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>
                            Recent Rejected Candidate Reasons ({rejectionList.length}):
                          </div>
                          {rejectionList.slice(0, 8).map((rej, idx) => (
                            <div key={idx} style={{ marginBottom: '0.25rem', lineHeight: 1.35 }}>
                              <span style={{ color: '#f87171', fontWeight: 600 }}>
                                [{rej.duplicateReason || rej.rejectionCategory || 'REJECTED'}
                                {rej.duplicateQuestionId != null ? ` #${rej.duplicateQuestionId}` : ''}
                                {typeof rej.similarityScore === 'number' ? ` ${Math.round(rej.similarityScore * 100)}%` : ''}]
                              </span>{' '}
                              {String(rej.originalQuestion || '').slice(0, 90)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {selectedStage.errorMessage && (
                  <div className="aiwf-error-box">
                    <div>{selectedStage.errorMessage}</div>
                    {onNavigateToDrive && /google drive|oauth|token|permission denied/i.test(selectedStage.errorMessage) && (
                      <div style={{ marginTop: '0.55rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button type="button" className="aiwf-btn primary" onClick={onNavigateToDrive}>
                          Connect Google Drive
                        </button>
                        {hasFailedStage && (
                          <button
                            type="button"
                            className="aiwf-btn ghost"
                            disabled={actionBusy}
                            onClick={() => void runControlAction('retry')}
                          >
                            <RotateCcw size={14} />
                            Retry Failed Stage
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {selectedStage.inputSummary && (
                  <div>
                    <div className="aiwf-kv-label" style={{ marginBottom: '0.28rem' }}>Inputs</div>
                    <pre className="aiwf-json-pre">{JSON.stringify(selectedStage.inputSummary, null, 2)}</pre>
                  </div>
                )}

                {selectedStage.outputSummary && (
                  <div>
                    <div className="aiwf-kv-label" style={{ marginBottom: '0.28rem' }}>Outputs</div>
                    <pre className="aiwf-json-pre">{JSON.stringify(selectedStage.outputSummary, null, 2)}</pre>
                  </div>
                )}

                <div>
                  <div className="aiwf-kv-label" style={{ marginBottom: '0.28rem' }}>
                    Agent Execution Logs ({selectedStage.logs.length})
                  </div>
                  <div className="aiwf-log-list">
                    {selectedStage.logs.length === 0 ? (
                      <span style={{ color: '#64748b' }}>No logs emitted for this agent yet.</span>
                    ) : (
                      selectedStage.logs.map((log, i) => (
                        <div key={`${log.ts}-${i}`} className={`aiwf-log-line ${log.level}`}>
                          <span className="aiwf-log-ts">{new Date(log.ts).toLocaleTimeString()}</span>
                          <span>
                            {log.message}
                            {log.metadata && (
                              <span style={{ display: 'block', fontSize: '0.7rem', color: '#94a3b8', marginTop: '0.15rem' }}>
                                {[
                                  log.metadata.provider ? `provider=${log.metadata.provider}` : null,
                                  log.metadata.agentName ? `agent=${log.metadata.agentName}` : null,
                                  log.metadata.model ? `model=${log.metadata.model}` : null,
                                  log.metadata.endpoint ? `endpoint=${log.metadata.endpoint}` : null,
                                  log.metadata.executionTimestamp ? `ts=${log.metadata.executionTimestamp}` : null,
                                  log.metadata.requestId ? `req=${log.metadata.requestId}` : null,
                                  log.metadata.generationStatus ? `status=${log.metadata.generationStatus}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(' • ')}
                              </span>
                            )}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {selectedPacket && (
              <div className="aiwf-detail-panel" role="region" aria-label="Data Packet Inspector">
                <div className="aiwf-detail-header">
                  <h4>Data Packet Inspector: {selectedPacket.dataType}</h4>
                  <button
                    type="button"
                    className="aiwf-btn ghost"
                    style={{ padding: '0.28rem 0.52rem' }}
                    onClick={() => setSelectedPacket(null)}
                    aria-label="Close packet inspector"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="aiwf-kv-grid">
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Task ID</div>
                    <div className="aiwf-kv-value">{selectedPacket.taskId}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Source Agent</div>
                    <div className="aiwf-kv-value">{selectedPacket.sourceAgent}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Destination Agent</div>
                    <div className="aiwf-kv-value">{selectedPacket.destAgent}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Data Type</div>
                    <div className="aiwf-kv-value">{selectedPacket.dataType}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Records</div>
                    <div className="aiwf-kv-value">{selectedPacket.recordCount}</div>
                  </div>
                  <div className="aiwf-kv-card">
                    <div className="aiwf-kv-label">Transfer Status</div>
                    <div className="aiwf-kv-value" style={{ textTransform: 'uppercase' }}>{selectedPacket.status}</div>
                  </div>
                  <div className="aiwf-kv-card" style={{ gridColumn: '1 / -1' }}>
                    <div className="aiwf-kv-label">Timestamp</div>
                    <div className="aiwf-kv-value">{new Date(selectedPacket.timestamp).toLocaleString()}</div>
                  </div>
                </div>

                <div className="aiwf-kv-card">
                  <div className="aiwf-kv-label">Payload Summary (Sanitized)</div>
                  <div className="aiwf-kv-value" style={{ fontWeight: 500, color: '#cbd5e1' }}>
                    {selectedPacket.summary}
                  </div>
                </div>
              </div>
            )}

            {showGlobalLogs && (
              <div className="aiwf-detail-panel" role="region" aria-label="Live SSE Event Stream">
                <div className="aiwf-detail-header">
                  <h4>Live Backend SSE Event Stream ({globalLogs.length})</h4>
                  <button
                    type="button"
                    className="aiwf-btn ghost"
                    style={{ padding: '0.28rem 0.52rem' }}
                    onClick={() => setShowGlobalLogs(false)}
                    aria-label="Close global logs"
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="aiwf-log-list">
                  {globalLogs.length === 0 ? (
                    <span style={{ color: '#64748b' }}>
                      Click Start Automation to stream real-time backend SSE events.
                    </span>
                  ) : (
                    globalLogs.map((item) => (
                      <div
                        key={`${item.eventId}-${item.eventType}`}
                        className={`aiwf-log-line ${
                          item.eventType.includes('failed') || item.eventType.includes('rejected')
                            ? 'error'
                            : item.eventType.includes('completed') || item.eventType.includes('uploaded')
                            ? 'success'
                            : item.eventType.includes('paused') || item.eventType.includes('approval')
                            ? 'warn'
                            : 'info'
                        }`}
                      >
                        <span className="aiwf-log-ts">
                          #{item.eventId} {new Date(item.timestamp).toLocaleTimeString()}
                        </span>
                        <span>
                          <strong>[{item.eventType}]</strong> {item.summary}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bottom Key Benefits Section (Reference Blueprint Footer) */}
      <div className="aiwf-benefits-grid" aria-label="AI Workflow Key Benefits">
        <div className="aiwf-benefit-card">
          <span className="aiwf-benefit-icon"><BookOpen size={17} /></span>
          <div>
            <div className="aiwf-benefit-title">100% Textbook-Grounded</div>
            <div className="aiwf-benefit-desc">
              Every MCQ is generated directly from indexed Samacheer Kalvi syllabus lessons and verified passages.
            </div>
          </div>
        </div>
        <div className="aiwf-benefit-card">
          <span className="aiwf-benefit-icon"><CopyCheck size={17} /></span>
          <div>
            <div className="aiwf-benefit-title">Zero-Duplicate Guard</div>
            <div className="aiwf-benefit-desc">
              Multi-level semantic, hash, and reverse-question checks filter duplicates against PostgreSQL before staging.
            </div>
          </div>
        </div>
        <div className="aiwf-benefit-card">
          <span className="aiwf-benefit-icon"><Lock size={17} /></span>
          <div>
            <div className="aiwf-benefit-title">Mandatory Admin Approval</div>
            <div className="aiwf-benefit-desc">
              Questions always land in PostgreSQL staging first; Publishing Agent activates only on explicit approval.
            </div>
          </div>
        </div>
        <div className="aiwf-benefit-card">
          <span className="aiwf-benefit-icon"><Zap size={17} /></span>
          <div>
            <div className="aiwf-benefit-title">Live SSE + Crash Recovery</div>
            <div className="aiwf-benefit-desc">
              Every agent transition persists to PostgreSQL with Last-Event-ID SSE replay across page refreshes.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
