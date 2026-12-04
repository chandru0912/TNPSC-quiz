import React, { useState, useMemo } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  RotateCcw,
  Terminal,
  RefreshCw,
  Database,
  ShieldCheck,
  Sparkles,
  Layers,
  BookOpen,
  ArrowRight,
  Cpu,
} from 'lucide-react';

export interface AutomationBatchCheckpoint {
  batchNumber: number;
  targetCount: number;
  generatedCount: number;
  verifiedCount: number;
  stagedCount: number;
  rejectedCount?: number;
  pendingCount?: number;
  stagedQuestionIds: number[];
  workflowId: string | null;
  status: 'pending' | 'running' | 'retrying' | 'partial' | 'completed' | 'failed';
  retryCount: number;
  retryAttempt?: number;
  apiResponseStatus?: string | null;
  finishReason?: string | null;
  activeModel?: string | null;
  durationMs?: number | null;
  nextRetryStatus?: string | null;
  lastCheckpointAt?: string | null;
  errorMessage: string | null;
  updatedAt: string;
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
  status:
    | 'pending'
    | 'processing'
    | 'retrying'
    | 'waiting'
    | 'completed'
    | 'partially_completed'
    | 'failed'
    | 'source_content_missing'
    | 'skipped';
  generationStatus: string;
  verificationStatus: string;
  stagingStatus: string;
  targetQuestionCount?: number;
  totalBatches?: number;
  completedBatches?: number;
  currentBatch?: number;
  batchCheckpoints?: AutomationBatchCheckpoint[];
  shortfallCount?: number;
  shortfallReason?: string | null;
  mcqsGenerated: number;
  mcqsVerified: number;
  mcqsStaged: number;
  stagedQuestionIds: number[];
  retryCount: number;
  startedAt: string | null;
  completedAt: string | null;
  errorDetails: string | null;
  updatedAt: string;
}

export interface AutomationStandardProgressRecord {
  standardNumber: number;
  status: 'pending' | 'processing' | 'waiting' | 'completed' | 'failed' | 'skipped';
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
  selectedStandard?: number | null;
  questionsPerLesson?: number;
  totalQuestionsTargeted?: number;
  currentBatch?: number;
  totalBatchesInLesson?: number;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'completed_with_errors' | 'stopped' | 'failed';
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
  selectedStandard?: number | null;
  questionsPerLesson?: number;
  totalQuestionsTargeted?: number;
  status: string;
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

export interface PipelineHealthSnapshot {
  gemini: {
    configured: boolean;
    primaryModel: string;
    activeModel: string | null;
    activeCount: number;
    queuedCount: number;
    maxConcurrency: number;
    lastApiStatus: string;
    retryCount: number;
    totalRequests: number;
    totalFailures: number;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastFailureReason: string | null;
  };
  googleDrive: {
    ok: boolean;
    status: string;
    connected: boolean;
    tokenStatus: string;
    accountEmail: string | null;
    needsReconnect: boolean;
    message: string;
  };
  checkedAt: string;
}

interface FullSyllabusAutomationPanelProps {
  job: AutomationJobSnapshot;
  recentJobs: AutomationJobSummary[];
  pipelineHealth?: PipelineHealthSnapshot | null;
  showLogs: boolean;
  actionBusy: boolean;
  onSelectJob: (jobId: string) => void;
  onRetryLesson: (taskId: string) => void;
  onResumeLesson?: (taskId: string) => void;
  onRetryBatch?: (taskId: string, batchNumber?: number) => void;
  onResumeAllPending?: () => void;
  onTestGeminiConnection?: () => void;
  onValidateModels?: () => void;
  onInspectLessonWorkflow?: (workflowId: string) => void;
  onNavigateToStaging?: () => void;
  onNavigateToDrive?: () => void;
  onSyncDb: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  completed: 'Completed',
  processing: 'Generating',
  generating: 'Generating',
  validating: 'Validating',
  top_up_required: 'Top-up Required',
  retrying: 'Retrying',
  partially_completed: 'Partially Completed',
  source_content_missing: 'Source Content Missing',
  waiting: 'Waiting',
  failed: 'Failed',
  pending: 'Pending',
  skipped: 'Skipped',
};

function StatusDot({ status }: { status: string }) {
  const cls =
    status === 'completed'
      ? 'fsa-badge-completed'
      : status === 'processing'
      ? 'fsa-badge-processing'
      : status === 'retrying' || status === 'partially_completed' || status === 'waiting'
      ? 'fsa-badge-waiting'
      : status === 'failed' || status === 'source_content_missing'
      ? 'fsa-badge-failed'
      : 'fsa-badge-pending';

  return (
    <span className={`fsa-status-badge ${cls}`}>
      {status === 'completed' && <CheckCircle2 size={12} />}
      {(status === 'processing' || status === 'retrying') && <Loader2 size={12} className="spin-icon" />}
      {(status === 'failed' || status === 'source_content_missing') && <XCircle size={12} />}
      {(status === 'pending' || status === 'waiting' || status === 'partially_completed') && <Clock size={12} />}
      {STATUS_LABEL[status] || status}
    </span>
  );
}

export const FullSyllabusAutomationPanel: React.FC<FullSyllabusAutomationPanelProps> = ({
  job,
  recentJobs,
  pipelineHealth,
  showLogs,
  actionBusy,
  onSelectJob,
  onRetryLesson,
  onResumeLesson,
  onRetryBatch,
  onResumeAllPending,
  onTestGeminiConnection,
  onValidateModels,
  onInspectLessonWorkflow,
  onNavigateToStaging,
  onNavigateToDrive,
  onSyncDb,
}) => {
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [expandedStandards, setExpandedStandards] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    if (job.currentStandard) initial[job.currentStandard] = true;
    else if (job.standards[0]) initial[job.standards[0].standardNumber] = true;
    return initial;
  });

  const toggleStandard = (stdNum: number) => {
    setExpandedStandards((prev) => ({ ...prev, [stdNum]: !prev[stdNum] }));
  };

  // Group tasks by Standard -> Unit
  const treeByStandard = useMemo(() => {
    const map = new Map<
      number,
      Array<{
        unitNumber: number;
        unitTitle: string;
        status: string;
        completedCount: number;
        totalCount: number;
        lessons: AutomationLessonTaskRecord[];
      }>
    >();

    for (const std of job.standards) {
      const stdTasks = job.tasks.filter((t) => t.standardNumber === std.standardNumber);
      const unitMap = new Map<number, { unitTitle: string; lessons: AutomationLessonTaskRecord[] }>();
      for (const t of stdTasks) {
        const entry = unitMap.get(t.unitNumber) || { unitTitle: t.unitTitle, lessons: [] };
        entry.lessons.push(t);
        unitMap.set(t.unitNumber, entry);
      }

      const units = Array.from(unitMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([unitNumber, uData]) => {
          const completedCount = uData.lessons.filter((l) => l.status === 'completed').length;
          const hasProcessing = uData.lessons.some((l) => l.status === 'processing');
          const hasFailed = uData.lessons.some((l) => l.status === 'failed');
          const unitStatus = hasProcessing
            ? 'processing'
            : completedCount === uData.lessons.length && uData.lessons.length > 0
            ? 'completed'
            : hasFailed
            ? 'failed'
            : completedCount > 0
            ? 'waiting'
            : 'pending';
          return {
            unitNumber,
            unitTitle: uData.unitTitle,
            status: unitStatus,
            completedCount,
            totalCount: uData.lessons.length,
            lessons: uData.lessons,
          };
        });

      map.set(std.standardNumber, units);
    }

    return map;
  }, [job.standards, job.tasks]);

  const questionsPerLesson = job.questionsPerLesson || 50;
  const totalQuestionsTargeted = job.totalQuestionsTargeted ?? job.totalLessons * questionsPerLesson;
  const scopeLabel =
    job.selectedStandard != null
      ? `${job.selectedStandard}th Standard`
      : '6th – 12th Standard';

  const batchStats = useMemo(() => {
    let failedBatches = 0;
    let pendingBatches = 0;
    let completedBatches = 0;
    let totalBatchRetries = 0;
    let latestBatchFailure: string | null = null;
    for (const t of job.tasks) {
      for (const b of t.batchCheckpoints || []) {
        totalBatchRetries += Number(b.retryCount || 0);
        if (b.status === 'failed') {
          failedBatches += 1;
          if (b.errorMessage) latestBatchFailure = b.errorMessage;
        } else if (b.status === 'completed') {
          completedBatches += 1;
        } else {
          pendingBatches += 1;
        }
      }
    }
    return { failedBatches, pendingBatches, completedBatches, totalBatchRetries, latestBatchFailure };
  }, [job.tasks]);

  const activeModelDisplay =
    pipelineHealth?.gemini?.activeModel || pipelineHealth?.gemini?.primaryModel || 'gemini-3.5-flash-lite';
  const apiStatusDisplay = pipelineHealth?.gemini?.lastApiStatus || 'READY';
  const totalRetriesDisplay =
    batchStats.totalBatchRetries + Number(pipelineHealth?.gemini?.retryCount || 0);
  const lastSuccessDisplay = pipelineHealth?.gemini?.lastSuccessAt
    ? new Date(pipelineHealth.gemini.lastSuccessAt).toLocaleTimeString()
    : job.completedAt
    ? new Date(job.completedAt).toLocaleTimeString()
    : '—';
  const detailedFailureReason =
    batchStats.latestBatchFailure ||
    job.errorDetails ||
    pipelineHealth?.gemini?.lastFailureReason ||
    null;

  const progressBars = [
    { label: 'Overall Standard Completion', value: job.progress.standardPercent, tone: 'cyan' },
    { label: 'Unit Completion', value: job.progress.unitPercent, tone: 'blue' },
    { label: 'Lesson Completion', value: job.progress.lessonPercent, tone: 'indigo' },
    { label: 'MCQ Generation', value: job.progress.generationPercent, tone: 'violet' },
    { label: 'MCQ Verification', value: job.progress.verificationPercent, tone: 'teal' },
    { label: 'PostgreSQL Staging', value: job.progress.stagingPercent, tone: 'emerald' },
  ];

  return (
    <section className="fsa-dashboard-shell" aria-label="Full Syllabus Automation Progress Dashboard">
      {/* Header Bar */}
      <div className="fsa-dashboard-header">
        <div>
          <div className="fsa-eyebrow">
            <Layers size={14} />
            Standard-Wise Sequential Automation ({scopeLabel} · {questionsPerLesson} MCQs/Lesson)
          </div>
          <h4 className="fsa-title">
            {job.tnpscGroupLabel} — {job.subjectName}
            {job.selectedStandard != null ? ` — ${job.selectedStandard}th Std` : ''}
            <span className={`aiwf-run-status-pill ${job.status}`} style={{ marginLeft: '0.65rem' }}>
              {job.status.replace(/_/g, ' ')}
            </span>
          </h4>
          <div className="fsa-active-line">
            <Cpu size={13} />
            <span>
              <strong>Active Pointer:</strong>{' '}
              {job.currentStandard ? `${job.currentStandard}th Std` : '—'}
              {job.currentUnit ? ` → Unit ${job.currentUnit}` : ''}
              {job.currentLesson ? ` → ${job.currentLesson}` : ''}
              {job.currentBatch && job.totalBatchesInLesson
                ? ` • Batch ${job.currentBatch}/${job.totalBatchesInLesson}`
                : ''}
              {job.currentAgent ? ` • Agent: ${job.currentAgent}` : ''}
            </span>
          </div>
        </div>

        <div className="fsa-header-actions">
          {recentJobs.length > 1 && (
            <select
              className="aiwf-recent-select"
              aria-label="Switch Full Syllabus Automation Job"
              value={job.jobId}
              onChange={(e) => onSelectJob(e.target.value)}
            >
              {recentJobs.map((rj) => (
                <option key={rj.jobId} value={rj.jobId}>
                  {rj.tnpscGroupLabel} · {rj.subjectName}
                  {rj.selectedStandard != null ? ` · ${rj.selectedStandard}th Std` : ''}
                  {rj.questionsPerLesson ? ` (${rj.questionsPerLesson}Q)` : ''} ({rj.overallPercent}% ·{' '}
                  {rj.status.toUpperCase()})
                </option>
              ))}
            </select>
          )}
          {onTestGeminiConnection && (
            <button type="button" className="aiwf-btn ghost" onClick={onTestGeminiConnection} disabled={actionBusy}>
              <ShieldCheck size={13} />
              Test Gemini Connection
            </button>
          )}
          {onValidateModels && (
            <button type="button" className="aiwf-btn ghost" onClick={onValidateModels} disabled={actionBusy}>
              <Sparkles size={13} />
              Validate Models
            </button>
          )}
          {onResumeAllPending && (job.pendingLessons > 0 || job.failedLessons > 0) && (
            <button type="button" className="aiwf-btn ghost" onClick={onResumeAllPending} disabled={actionBusy}>
              <RotateCcw size={13} />
              Resume All Pending Lessons
            </button>
          )}
          {detailedFailureReason && (
            <button
              type="button"
              className="aiwf-btn ghost"
              onClick={() => setShowErrorDetails((v) => !v)}
            >
              <Terminal size={13} />
              {showErrorDetails ? 'Hide Error Details' : 'Inspect Error Details'}
            </button>
          )}
          <button type="button" className="aiwf-btn ghost" onClick={onSyncDb} disabled={actionBusy}>
            <RefreshCw size={13} />
            Sync DB
          </button>
          {onNavigateToStaging && job.totalMcqsStaged > 0 && (
            <button type="button" className="aiwf-btn success" onClick={onNavigateToStaging}>
              Review {job.totalMcqsStaged} Staged MCQs
              <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>

      {showErrorDetails && detailedFailureReason && (
        <div
          style={{
            margin: '0 0 0.85rem',
            padding: '0.75rem 1rem',
            borderRadius: '0.6rem',
            background: 'rgba(127, 29, 29, 0.25)',
            border: '1px solid rgba(248, 113, 113, 0.4)',
            color: '#fecaca',
            fontSize: '0.82rem',
            lineHeight: 1.5,
          }}
        >
          <strong>Latest Provider Error Details ({apiStatusDisplay} • Model: {activeModelDisplay}):</strong>
          <div style={{ marginTop: '0.3rem', wordBreak: 'break-word' }}>{detailedFailureReason}</div>
        </div>
      )}

      {/* Overall Automation Progress KPI Grid */}
      <div className="fsa-kpi-grid">
        <div className="fsa-kpi-card">
          <span className="fsa-kpi-label">Selected Scope</span>
          <strong className="fsa-kpi-val">{scopeLabel}</strong>
          <span className="fsa-kpi-sub">
            {job.tnpscGroupLabel} · {job.subjectName}
          </span>
        </div>
        <div className="fsa-kpi-card">
          <span className="fsa-kpi-label">Units &amp; Lessons</span>
          <strong className="fsa-kpi-val">
            {job.completedLessons} / {job.totalLessons}
          </strong>
          <span className="fsa-kpi-sub">
            {job.totalUnits} Unit(s) · Pending: {job.pendingLessons} · Failed: {job.failedLessons}
          </span>
        </div>
        <div className="fsa-kpi-card">
          <span className="fsa-kpi-label">Questions Targeted</span>
          <strong className="fsa-kpi-val">{totalQuestionsTargeted}</strong>
          <span className="fsa-kpi-sub">
            {questionsPerLesson} MCQs/Lesson ({job.totalBatchesInLesson || Math.ceil(questionsPerLesson / 25)} × 25)
          </span>
        </div>
        <div className="fsa-kpi-card purple">
          <span className="fsa-kpi-label">
            <Sparkles size={12} /> MCQs Generated
          </span>
          <strong className="fsa-kpi-val">{job.totalMcqsGenerated}</strong>
          <span className="fsa-kpi-sub">Controlled 25-MCQ batches</span>
        </div>
        <div className="fsa-kpi-card cyan">
          <span className="fsa-kpi-label">
            <ShieldCheck size={12} /> Verified Questions
          </span>
          <strong className="fsa-kpi-val">{job.totalMcqsVerified}</strong>
          <span className="fsa-kpi-sub">Deduplicated &amp; validated</span>
        </div>
        <div className="fsa-kpi-card emerald">
          <span className="fsa-kpi-label">
            <Database size={12} /> Staging Questions
          </span>
          <strong className="fsa-kpi-val">{job.totalMcqsStaged}</strong>
          <span className="fsa-kpi-sub">Awaiting Admin Approval</span>
        </div>
      </div>

      {/* Gemini Queue, Batch Reliability & Google Drive OAuth Health Telemetry */}
      <div className="fsa-health-strip" aria-label="Pipeline Health and Batch Diagnostics">
        <div className="fsa-health-pill">
          <span className="fsa-health-label">Active Model</span>
          <strong>{activeModelDisplay}</strong>
        </div>
        <div className="fsa-health-pill">
          <span className="fsa-health-label">API Status</span>
          <strong className={apiStatusDisplay.includes('200') || apiStatusDisplay === 'READY' ? 'ok' : 'warn'}>
            {apiStatusDisplay}
          </strong>
        </div>
        <div className="fsa-health-pill">
          <span className="fsa-health-label">Batches (Failed / Pending)</span>
          <strong className={batchStats.failedBatches > 0 ? 'err' : 'ok'}>
            {batchStats.failedBatches} Failed · {batchStats.pendingBatches} Pending
          </strong>
        </div>
        <div className="fsa-health-pill">
          <span className="fsa-health-label">Retries</span>
          <strong>{totalRetriesDisplay}</strong>
        </div>
        <div className="fsa-health-pill">
          <span className="fsa-health-label">Last Success</span>
          <strong>{lastSuccessDisplay}</strong>
        </div>
        <div className="fsa-health-pill">
          <span className="fsa-health-label">Google Drive</span>
          <strong className={pipelineHealth?.googleDrive?.ok ? 'ok' : 'err'}>
            {pipelineHealth
              ? pipelineHealth.googleDrive.ok
                ? 'CONNECTED'
                : pipelineHealth.googleDrive.status.replace(/_/g, ' ')
              : 'CHECKING…'}
          </strong>
          {pipelineHealth && !pipelineHealth.googleDrive.ok && onNavigateToDrive && (
            <button
              type="button"
              className="fsa-mini-btn retry"
              onClick={onNavigateToDrive}
              title={pipelineHealth.googleDrive.message}
              style={{ marginLeft: '0.35rem' }}
            >
              Reconnect
            </button>
          )}
        </div>
      </div>

      {detailedFailureReason && (
        <div className="fsa-failure-banner" role="alert">
          <strong>Detailed Failure Reason:</strong> {detailedFailureReason}
        </div>
      )}

      {/* 7 Live Progress Bars */}
      <div className="fsa-bars-grid">
        {progressBars.map((bar) => (
          <div key={bar.label} className="fsa-bar-item">
            <div className="fsa-bar-meta">
              <span>{bar.label}</span>
              <strong>{bar.value}%</strong>
            </div>
            <div className="fsa-bar-track">
              <div className={`fsa-bar-fill ${bar.tone}`} style={{ width: `${bar.value}%` }} />
            </div>
          </div>
        ))}
      </div>

      {/* Standard-Wise Expandable Workflow Visualization */}
      <div className="fsa-tree-section">
        <div className="fsa-tree-header">
          <h5>
            <BookOpen size={15} />
            Standard-Wise Sequential Hierarchy ({scopeLabel})
          </h5>
          <span className="fsa-tree-legend">
            <i className="dot completed" /> Completed
            <i className="dot processing" /> Processing
            <i className="dot waiting" /> Waiting
            <i className="dot failed" /> Failed
            <i className="dot pending" /> Pending
          </span>
        </div>

        <div className="fsa-standards-list">
          {job.standards.map((std) => {
            const isOpen = Boolean(expandedStandards[std.standardNumber]);
            const units = treeByStandard.get(std.standardNumber) || [];
            return (
              <div key={std.standardNumber} className={`fsa-std-card status-${std.status}`}>
                <button
                  type="button"
                  className="fsa-std-toggle"
                  onClick={() => toggleStandard(std.standardNumber)}
                  aria-expanded={isOpen}
                >
                  <div className="fsa-std-left">
                    {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    <strong>{std.standardNumber}th Standard</strong>
                    <StatusDot status={std.status} />
                  </div>
                  <div className="fsa-std-right">
                    <span>
                      Units: {std.completedUnits}/{std.totalUnits}
                    </span>
                    <span>
                      Lessons: {std.completedLessons}/{std.totalLessons}
                    </span>
                    <span>Staged MCQs: {std.mcqsStaged}</span>
                    <strong>{std.completionPercent}%</strong>
                  </div>
                </button>

                {isOpen && (
                  <div className="fsa-std-body">
                    {units.map((unit) => (
                      <div key={`${std.standardNumber}-${unit.unitNumber}`} className="fsa-unit-block">
                        <div className="fsa-unit-row">
                          <div className="fsa-unit-title">
                            <strong>Unit {unit.unitNumber}:</strong> {unit.unitTitle}
                          </div>
                          <div className="fsa-unit-meta">
                            <span>
                              {unit.completedCount}/{unit.totalCount} lessons
                            </span>
                            <StatusDot status={unit.status} />
                          </div>
                        </div>

                        <div className="fsa-lessons-list">
                          {unit.lessons.map((lesson) => {
                            const lessonTarget = lesson.targetQuestionCount || questionsPerLesson;
                            const totalBatches = lesson.totalBatches || lesson.batchCheckpoints?.length || 0;
                            const completedBatches = lesson.completedBatches || 0;
                            const recoverableBatch = lesson.batchCheckpoints?.find(
                              (b) => b.status === 'failed' || b.status === 'partial' || b.status === 'retrying'
                            );
                            const activeBatch =
                              lesson.batchCheckpoints?.find((b) => b.status === 'running' || b.status === 'retrying') ||
                              recoverableBatch ||
                              lesson.batchCheckpoints?.slice().reverse().find((b) => b.durationMs || b.activeModel);
                            const totalDurationMs = (lesson.batchCheckpoints || []).reduce(
                              (sum, b) => sum + Number(b.durationMs || 0),
                              0
                            );
                            const totalRetries =
                              Number(lesson.retryCount || 0) +
                              (lesson.batchCheckpoints || []).reduce((sum, b) => sum + Number(b.retryCount || 0), 0);
                            const activeModelLabel = activeBatch?.activeModel || null;
                            const nextRetryLabel = activeBatch?.nextRetryStatus || (recoverableBatch ? `Ready to resume Batch #${recoverableBatch.batchNumber}` : null);
                            const rejectedCount = (lesson.batchCheckpoints || []).reduce(
                              (sum, b) => sum + Number(b.rejectedCount || 0),
                              0
                            );
                            const replacementCount = (lesson.batchCheckpoints || []).reduce(
                              (sum, b) => sum + Number((b as any).replacementCount || 0),
                              0
                            );
                            const pendingCount = Math.max(0, lessonTarget - Number(lesson.mcqsStaged || 0));
                            const lastCheckpointAt = (lesson.batchCheckpoints || [])
                              .map((b) => b.lastCheckpointAt || (b.status === 'completed' ? b.updatedAt : null))
                              .filter(Boolean)
                              .sort()
                              .slice(-1)[0];
                            return (
                              <div key={lesson.taskId} className={`fsa-lesson-row status-${lesson.status}`}>
                                <div className="fsa-lesson-main">
                                  <span className="fsa-lesson-seq">#{lesson.sequenceOrder}</span>
                                  <span className="fsa-lesson-title">
                                    {lesson.lessonNumber ? `${lesson.lessonNumber}: ` : ''}
                                    {lesson.lessonTitle}
                                  </span>
                                  <StatusDot status={lesson.status} />
                                  <span
                                    className="fsa-lesson-count-pill"
                                    title={`Requested: ${lessonTarget} | Generated Candidates: ${lesson.mcqsGenerated} | Valid: ${lesson.mcqsVerified} | Staged: ${lesson.mcqsStaged} | Rejected: ${rejectedCount} | Replaced: ${replacementCount} | Remaining: ${pendingCount} | Retries: ${totalRetries}`}
                                  >
                                    {lesson.mcqsStaged}/{lessonTarget} staged
                                    {pendingCount > 0 ? ` • ${pendingCount} remaining` : ''}
                                    {rejectedCount > 0 ? ` • ${rejectedCount} rej` : ''}
                                    {replacementCount > 0 ? ` • +${replacementCount} top-up` : ''}
                                  </span>
                                  {totalBatches > 0 && (
                                    <span className="fsa-lesson-batch-pill">
                                      Batch {lesson.currentBatch || completedBatches}/{totalBatches}
                                      {totalRetries > 0 ? ` • Retries: ${totalRetries}` : ''}
                                      {activeModelLabel ? ` • ${activeModelLabel}` : ''}
                                      {totalDurationMs > 0 ? ` • ${(totalDurationMs / 1000).toFixed(1)}s` : ''}
                                      {activeBatch?.apiResponseStatus ? ` • ${activeBatch.apiResponseStatus}` : ''}
                                    </span>
                                  )}
                                  {nextRetryLabel && (
                                    <span className="fsa-lesson-agent" style={{ color: '#fde68a' }}>
                                      {nextRetryLabel}
                                    </span>
                                  )}
                                  {lastCheckpointAt && (
                                    <span className="fsa-lesson-agent" title={`Last saved checkpoint: ${lastCheckpointAt}`}>
                                      Checkpoint {new Date(lastCheckpointAt).toLocaleTimeString()}
                                    </span>
                                  )}
                                  {(lesson.status === 'processing' || lesson.status === 'retrying') && lesson.currentAgent && (
                                    <span className="fsa-lesson-agent">{lesson.currentAgent}</span>
                                  )}
                                  {(lesson.errorDetails || lesson.shortfallReason) && (
                                    <span
                                      className="fsa-lesson-agent"
                                      style={{ color: '#fca5a5' }}
                                      title={lesson.errorDetails || lesson.shortfallReason || ''}
                                    >
                                      {(lesson.errorDetails || lesson.shortfallReason || '').slice(0, 120)}
                                    </span>
                                  )}
                                </div>
                                <div className="fsa-lesson-actions">
                                  {lesson.workflowId && onInspectLessonWorkflow && (
                                    <button
                                      type="button"
                                      className="fsa-mini-btn"
                                      onClick={() => onInspectLessonWorkflow(lesson.workflowId!)}
                                      title="Inspect 14-stage agent execution for this lesson"
                                    >
                                      Inspect
                                    </button>
                                  )}
                                  {recoverableBatch && onRetryBatch && (
                                    <button
                                      type="button"
                                      className="fsa-mini-btn retry"
                                      disabled={actionBusy}
                                      onClick={() => onRetryBatch(lesson.taskId, recoverableBatch.batchNumber)}
                                      title={`Resume only Batch #${recoverableBatch.batchNumber} (${recoverableBatch.stagedCount}/${recoverableBatch.targetCount} staged; completed batches preserved)`}
                                    >
                                      <RotateCcw size={11} />
                                      Resume Failed Batch #{recoverableBatch.batchNumber}
                                    </button>
                                  )}
                                  {(lesson.status === 'failed' ||
                                    lesson.status === 'partially_completed' ||
                                    lesson.status === 'retrying' ||
                                    lesson.status === 'pending') &&
                                    onResumeLesson &&
                                    lesson.mcqsStaged > 0 && (
                                      <button
                                        type="button"
                                        className="fsa-mini-btn retry"
                                        disabled={actionBusy}
                                        onClick={() => onResumeLesson(lesson.taskId)}
                                        title="Resume this lesson from its last saved batch checkpoint"
                                      >
                                        <RefreshCw size={11} />
                                        Resume Lesson
                                      </button>
                                    )}
                                  {(lesson.status === 'failed' || lesson.status === 'partially_completed') && (
                                    <button
                                      type="button"
                                      className="fsa-mini-btn retry"
                                      disabled={actionBusy}
                                      onClick={() => onRetryLesson(lesson.taskId)}
                                      title={lesson.errorDetails || 'Retry failed batches in this lesson'}
                                    >
                                      <RotateCcw size={11} />
                                      Retry Lesson
                                    </button>
                                  )}
                                </div>
                                {lesson.shortfallCount != null && lesson.shortfallCount > 0 && lesson.shortfallReason && (
                                  <div className="fsa-lesson-shortfall">{lesson.shortfallReason}</div>
                                )}
                                {lesson.status === 'failed' && lesson.errorDetails && (
                                  <div className="fsa-lesson-error">{lesson.errorDetails}</div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Execution Logs Panel */}
      {showLogs && (
        <div className="fsa-logs-panel">
          <div className="fsa-logs-header">
            <Terminal size={14} />
            <strong>Live Full Syllabus Automation Logs ({job.logs.length})</strong>
          </div>
          <div className="fsa-logs-body">
            {job.logs.length === 0 ? (
              <div className="fsa-log-empty">No execution logs yet.</div>
            ) : (
              job.logs.map((log) => (
                <div key={log.id} className={`fsa-log-line level-${log.level}`}>
                  <span className="fsa-log-time">
                    {new Date(log.createdAt).toLocaleTimeString()}
                  </span>
                  <span className="fsa-log-msg">{log.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
};
