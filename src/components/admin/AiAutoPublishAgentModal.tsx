import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot,
  CheckCircle2,
  X,
  AlertTriangle,
  RefreshCw,
  Rocket,
  ShieldCheck,
  History,
  FileText,
  Eye,
  RotateCcw,
  Layers,
  BookOpen,
  Sparkles,
} from 'lucide-react';
import { apiFetch } from '../../utils/api';
import {
  SyllabusCascadeSelector,
  useSyllabusCascade,
  type GroupFilterValue,
} from '../SyllabusCascadeSelector';

export interface AutoPublishItemDiagnostic {
  id: number;
  questionPreview: string;
  classification: string;
  agent: string;
  reasons: string[];
}

export interface AutoPublishLogEntry {
  ts: string;
  agent: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface AutoPublishPreviewData {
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
  targetSystem: 'study_materials' | 'main_practice';
  tnpscGroup: string;
  subject: string | null;
  standard: number | null;
  unitId: number | null;
  lessonId: string | null;
  lessonTitle: string | null;
  language: string;
  difficulty: string;
  requestedScope: 'all_matching' | 'selected_only' | 'visible_only';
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

interface AiAutoPublishAgentModalProps {
  isOpen: boolean;
  onClose: () => void;
  token: string;
  initialTargetSystem: 'study_materials' | 'main_practice';
  initialGroup: string;
  initialSubject: string;
  initialStandard: number | 'all';
  initialUnit: number | 'all';
  initialLesson: string;
  initialDifficulty: string;
  selectedQuestionIds: number[];
  visibleQuestionIds: number[];
  onPublishComplete: () => void;
}

const AGENT_PIPELINE = [
  { id: 'A1', label: 'A1 Syllabus Mapping' },
  { id: 'A2', label: 'A2 Question Validation' },
  { id: 'A3', label: 'A3 Duplicate Detection' },
  { id: 'A4', label: 'A4 Eligibility Gate' },
  { id: 'A5', label: 'A5 Auto Publishing' },
];

export const AiAutoPublishAgentModal: React.FC<AiAutoPublishAgentModalProps> = ({
  isOpen,
  onClose,
  token,
  initialTargetSystem,
  initialGroup,
  initialSubject,
  initialStandard,
  initialUnit,
  initialLesson,
  initialDifficulty,
  selectedQuestionIds,
  visibleQuestionIds,
  onPublishComplete,
}) => {
  const [activeTab, setActiveTab] = useState<'control' | 'history'>('control');
  const [targetSystem, setTargetSystem] = useState<'study_materials' | 'main_practice'>(initialTargetSystem);
  const [language, setLanguage] = useState<'all' | 'english' | 'tamil'>('all');
  const [difficulty, setDifficulty] = useState<string>(initialDifficulty || 'all');
  const [scope, setScope] = useState<'all_matching' | 'selected_only' | 'visible_only'>('all_matching');

  const [useGroup2A, setUseGroup2A] = useState<boolean>(initialGroup === 'group2a');
  const initialCascadeGroup: GroupFilterValue =
    initialGroup === 'group1' || initialGroup === 'group2' || initialGroup === 'group4'
      ? initialGroup
      : initialGroup === 'group2a'
      ? 'group2'
      : 'group1';

  const cascade = useSyllabusCascade({
    allowAll: true,
    initialGroupId: initialCascadeGroup,
    initialSubjectId: initialSubject || 'all',
    initialClassId: initialStandard ?? 'all',
    initialUnitId: initialUnit ?? 'all',
    initialLessonTitle: initialLesson || 'all',
  });

  const effectiveGroup = useGroup2A ? 'group2a' : cascade.groupId !== 'all' ? cascade.groupId : 'group1';

  const [preview, setPreview] = useState<AutoPublishPreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);

  const [executing, setExecuting] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [activeExecution, setActiveExecution] = useState<AutoPublishExecutionRecord | null>(null);

  const [history, setHistory] = useState<AutoPublishExecutionRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [inspectModal, setInspectModal] = useState<{
    title: string;
    mode: 'logs' | 'rejected' | 'published';
    logs?: AutoPublishLogEntry[];
    rejected?: AutoPublishItemDiagnostic[];
    published?: any[];
  } | null>(null);

  // Sync initial filters when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setTargetSystem(initialTargetSystem);
    setDifficulty(initialDifficulty || 'all');
    setShowConfirm(false);
    setPreviewError(null);
  }, [isOpen, initialTargetSystem, initialDifficulty]);

  const authHeader = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const buildPayload = useCallback(() => {
    return {
      targetSystem,
      tnpscGroup: effectiveGroup,
      subject: cascade.selectedSubjectObj?.name || (cascade.subjectId !== 'all' ? cascade.subjectId : undefined),
      standard: cascade.classId !== 'all' ? Number(cascade.classId) : undefined,
      unitId: cascade.unitId !== 'all' ? Number(cascade.unitId) : undefined,
      lessonId: cascade.selectedLessonObj?.id || undefined,
      lessonTitle: cascade.selectedLessonObj?.title || (cascade.lessonTitle !== 'all' ? cascade.lessonTitle : undefined),
      language,
      difficulty,
      scope,
      selectedIds: scope === 'selected_only' ? selectedQuestionIds : undefined,
      visibleIds: scope === 'visible_only' ? visibleQuestionIds : undefined,
    };
  }, [
    targetSystem,
    effectiveGroup,
    cascade.subjectId,
    cascade.selectedSubjectObj,
    cascade.classId,
    cascade.unitId,
    cascade.lessonTitle,
    cascade.selectedLessonObj,
    language,
    difficulty,
    scope,
    selectedQuestionIds,
    visibleQuestionIds,
  ]);

  const runPreview = useCallback(async () => {
    if (!token) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await apiFetch('/api/questions/auto-publish/preview', {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify(buildPayload()),
      });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.message || 'Preview failed');
      }
      setPreview(json.data);
    } catch (err: any) {
      setPreviewError(err?.message || 'Failed to analyze matching questions');
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  }, [token, buildPayload]);

  const loadHistory = useCallback(async () => {
    if (!token) return;
    setHistoryLoading(true);
    try {
      const res = await apiFetch('/api/questions/auto-publish/history?limit=25', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.ok && json.status === 'success' && Array.isArray(json.data)) {
        setHistory(json.data);
      }
    } catch {
      // ignore
    } finally {
      setHistoryLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!isOpen) return;
    void runPreview();
    void loadHistory();
  }, [isOpen, runPreview, loadHistory]);

  const handleConfirmExecute = async () => {
    setShowConfirm(false);
    setExecuting(true);
    setProgressPct(25);
    setPreviewError(null);
    try {
      const idempotencyKey = `aap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      setProgressPct(55);
      const res = await apiFetch('/api/questions/auto-publish/execute', {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({ ...buildPayload(), idempotencyKey }),
      });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.message || 'Auto Publish execution failed');
      }
      setProgressPct(100);
      setActiveExecution(json.data);
      await runPreview();
      await loadHistory();
      onPublishComplete();
    } catch (err: any) {
      setPreviewError(err?.message || 'Auto Publish execution failed');
      setProgressPct(0);
    } finally {
      setExecuting(false);
    }
  };

  const handleRetryFailed = async (executionId: string) => {
    setExecuting(true);
    try {
      const res = await apiFetch(`/api/questions/auto-publish/${executionId}/retry-failed`, {
        method: 'POST',
        headers: authHeader,
      });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.message || 'Retry failed');
      }
      setActiveExecution(json.data);
      await loadHistory();
      await runPreview();
      onPublishComplete();
    } catch (err: any) {
      setPreviewError(err?.message || 'Retry failed');
    } finally {
      setExecuting(false);
    }
  };

  const handleViewPublished = async (exec: AutoPublishExecutionRecord) => {
    try {
      const res = await apiFetch(`/api/questions/auto-publish/${exec.executionId}/published`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      setInspectModal({
        title: `Published Questions — ${exec.executionId} (${exec.publishedCount})`,
        mode: 'published',
        published: Array.isArray(json.data) ? json.data : [],
      });
    } catch {
      setInspectModal({
        title: `Published Questions — ${exec.executionId}`,
        mode: 'published',
        published: [],
      });
    }
  };

  if (!isOpen) return null;

  const groupLabel =
    effectiveGroup === 'group1'
      ? 'TNPSC Group 1'
      : effectiveGroup === 'group2'
      ? 'TNPSC Group 2'
      : effectiveGroup === 'group2a'
      ? 'TNPSC Group 2A'
      : effectiveGroup === 'group4'
      ? 'TNPSC Group 4'
      : effectiveGroup;

  const stats = activeExecution
    ? {
        totalMatching: activeExecution.totalMatching,
        validated: activeExecution.validatedCount,
        duplicatesRejected: activeExecution.duplicatesRejectedCount,
        invalidRejected: activeExecution.invalidRejectedCount,
        alreadyPublished: activeExecution.alreadyPublishedCount,
        readyToPublish: activeExecution.eligibleCount,
        published: activeExecution.publishedCount,
        failed: activeExecution.failedCount,
        pendingReview: activeExecution.needsReviewCount,
        status: activeExecution.status.toUpperCase(),
      }
    : {
        totalMatching: preview?.totalMatching ?? 0,
        validated: preview?.validatedCount ?? 0,
        duplicatesRejected: preview?.duplicatesRejectedCount ?? 0,
        invalidRejected: preview?.invalidRejectedCount ?? 0,
        alreadyPublished: preview?.alreadyPublishedCount ?? 0,
        readyToPublish: preview?.readyToPublishCount ?? 0,
        published: 0,
        failed: 0,
        pendingReview: preview?.needsReviewCount ?? 0,
        status: previewLoading ? 'ANALYZING' : 'READY',
      };

  const modalContent = (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(5, 8, 22, 0.78)',
        backdropFilter: 'blur(12px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !executing) onClose();
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '1020px',
          maxHeight: '90vh',
          overflowY: 'auto',
          borderRadius: '18px',
          background: 'linear-gradient(155deg, rgba(15, 23, 42, 0.97), rgba(17, 24, 39, 0.98))',
          border: '1px solid rgba(139, 92, 246, 0.38)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65), 0 0 32px rgba(139, 92, 246, 0.18)',
          color: '#f8fafc',
          padding: '22px 24px',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, #6366f1, #a855f7, #06b6d4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 0 18px rgba(139, 92, 246, 0.45)',
              }}
            >
              <Bot size={22} color="#fff" />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
                AI AUTO PUBLISH AGENT
                <span
                  style={{
                    fontSize: '0.7rem',
                    padding: '2px 8px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.18)',
                    border: '1px solid rgba(16, 185, 129, 0.45)',
                    color: '#34d399',
                  }}
                >
                  5-Agent Pipeline (A1–A5)
                </span>
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '0.82rem', color: '#94a3b8' }}>
                Strict syllabus-wise validation, 3-layer deduplication, Stage 12/13 approval compliance & one-click transactional publishing.
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="admin-btn admin-btn-secondary"
              onClick={() => setActiveTab('control')}
              style={{
                borderColor: activeTab === 'control' ? 'rgba(139, 92, 246, 0.7)' : undefined,
                background: activeTab === 'control' ? 'rgba(139, 92, 246, 0.2)' : undefined,
              }}
            >
              <Sparkles size={14} />
              <span>Agent Control</span>
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-secondary"
              onClick={() => {
                setActiveTab('history');
                void loadHistory();
              }}
              style={{
                borderColor: activeTab === 'history' ? 'rgba(139, 92, 246, 0.7)' : undefined,
                background: activeTab === 'history' ? 'rgba(139, 92, 246, 0.2)' : undefined,
              }}
            >
              <History size={14} />
              <span>History ({history.length})</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={executing}
              style={{
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '10px',
                padding: '8px',
                color: '#cbd5e1',
                cursor: 'pointer',
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {activeTab === 'control' ? (
          <>
            {/* Target System Toggle */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '14px' }}>
              <span style={{ fontSize: '0.8rem', color: '#94a3b8', fontWeight: 600 }}>Target Bank:</span>
              <button
                type="button"
                onClick={() => setTargetSystem('study_materials')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '10px',
                  border: targetSystem === 'study_materials' ? '1px solid rgba(250, 204, 21, 0.65)' : '1px solid rgba(255,255,255,0.12)',
                  background: targetSystem === 'study_materials' ? 'rgba(250, 204, 21, 0.16)' : 'rgba(255,255,255,0.04)',
                  color: targetSystem === 'study_materials' ? '#fde047' : '#cbd5e1',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <BookOpen size={14} /> Study Materials (Lesson-wise Practice)
              </button>
              <button
                type="button"
                onClick={() => setTargetSystem('main_practice')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '10px',
                  border: targetSystem === 'main_practice' ? '1px solid rgba(129, 140, 248, 0.65)' : '1px solid rgba(255,255,255,0.12)',
                  background: targetSystem === 'main_practice' ? 'rgba(99, 102, 241, 0.2)' : 'rgba(255,255,255,0.04)',
                  color: targetSystem === 'main_practice' ? '#a5b4fc' : '#cbd5e1',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <Layers size={14} /> Main Practice Question Bank
              </button>
            </div>

            {/* Section A: Syllabus Selection */}
            <div
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.08)',
                marginBottom: '14px',
              }}
            >
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#a5b4fc', marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                A. Strict Syllabus Selection
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
                <SyllabusCascadeSelector cascade={cascade} allowAll={true} variant="filter" />

                {cascade.groupId === 'group2' && (
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '0.8rem',
                      padding: '6px 10px',
                      borderRadius: '8px',
                      background: useGroup2A ? 'rgba(139, 92, 246, 0.25)' : 'rgba(255,255,255,0.04)',
                      border: useGroup2A ? '1px solid rgba(139, 92, 246, 0.6)' : '1px solid rgba(255,255,255,0.1)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={useGroup2A}
                      onChange={(e) => setUseGroup2A(e.target.checked)}
                    />
                    <span>Target Group 2A</span>
                  </label>
                )}

                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as any)}
                  className="admin-filter-select"
                  aria-label="Language Filter"
                >
                  <option value="all">All Languages</option>
                  <option value="english">English</option>
                  <option value="tamil">Tamil</option>
                </select>

                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value)}
                  className="admin-filter-select"
                  aria-label="Difficulty Filter"
                >
                  <option value="all">All Difficulties</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Moderate">Moderate</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>
            </div>

            {/* Section B: Publishing Scope */}
            <div
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.08)',
                marginBottom: '14px',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#a5b4fc', textTransform: 'uppercase' }}>
                  B. Publishing Scope:
                </span>
                {(
                  [
                    ['all_matching', 'All Matching Questions'],
                    ['selected_only', `Selected Questions Only (${selectedQuestionIds.length})`],
                    ['visible_only', `Current Visible Questions (${visibleQuestionIds.length})`],
                  ] as const
                ).map(([val, label]) => (
                  <label
                    key={val}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      padding: '5px 10px',
                      borderRadius: '8px',
                      background: scope === val ? 'rgba(99, 102, 241, 0.22)' : 'rgba(255,255,255,0.03)',
                      border: scope === val ? '1px solid rgba(129, 140, 248, 0.6)' : '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    <input
                      type="radio"
                      name="aap_scope"
                      checked={scope === val}
                      onChange={() => setScope(val)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => void runPreview()}
                disabled={previewLoading || executing}
              >
                <RefreshCw size={14} />
                <span>{previewLoading ? 'Analyzing...' : 'Refresh Counts'}</span>
              </button>
            </div>

            {previewError && (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: '10px',
                  background: 'rgba(239, 68, 68, 0.14)',
                  border: '1px solid rgba(239, 68, 68, 0.45)',
                  color: '#fca5a5',
                  fontSize: '0.84rem',
                  marginBottom: '14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <AlertTriangle size={16} />
                <span>{previewError}</span>
              </div>
            )}

            {/* 5-Agent Pipeline Visual Strip */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '14px' }}>
              {AGENT_PIPELINE.map((ag) => (
                <div
                  key={ag.id}
                  style={{
                    flex: '1 1 150px',
                    padding: '8px 10px',
                    borderRadius: '10px',
                    background: 'rgba(15, 23, 42, 0.7)',
                    border: '1px solid rgba(139, 92, 246, 0.28)',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    color: '#e2e8f0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <ShieldCheck size={14} color="#34d399" />
                  <span>{ag.label}</span>
                </div>
              ))}
            </div>

            {/* Live Agent Monitoring Dashboard */}
            <div
              style={{
                padding: '16px',
                borderRadius: '14px',
                background: 'rgba(15, 23, 42, 0.65)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                marginBottom: '16px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#38bdf8' }}>
                  LIVE AGENT MONITORING DASHBOARD
                </span>
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: '999px',
                    background: stats.status === 'COMPLETED' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(99, 102, 241, 0.2)',
                    color: stats.status === 'COMPLETED' ? '#34d399' : '#a5b4fc',
                  }}
                >
                  Status: {executing ? 'PUBLISHING...' : stats.status}
                </span>
              </div>

              {/* Real-time Progress Bar */}
              <div style={{ height: '8px', borderRadius: '999px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden', marginBottom: '14px' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${executing ? progressPct : activeExecution ? 100 : preview ? 100 : 0}%`,
                    background: 'linear-gradient(90deg, #6366f1, #06b6d4, #10b981)',
                    transition: 'width 0.35s ease',
                  }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '10px' }}>
                {[
                  ['Total Matching', stats.totalMatching, '#f8fafc'],
                  ['Validated', stats.validated, '#38bdf8'],
                  ['Ready to Publish', stats.readyToPublish, '#34d399'],
                  ['Already Published', stats.alreadyPublished, '#a5b4fc'],
                  ['Duplicates Rejected', stats.duplicatesRejected, '#fbbf24'],
                  ['Invalid Rejected', stats.invalidRejected, '#f87171'],
                  ['Pending Review', stats.pendingReview, '#fb923c'],
                  ['Successfully Published', stats.published, '#10b981'],
                  ['Failed Publishing', stats.failed, '#ef4444'],
                ].map(([label, val, color]) => (
                  <div
                    key={String(label)}
                    style={{
                      padding: '10px',
                      borderRadius: '10px',
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid rgba(255,255,255,0.07)',
                    }}
                  >
                    <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>{label}</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 700, color: String(color), marginTop: '2px' }}>{val}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Confirmation Summary Box */}
            {showConfirm && preview && (
              <div
                style={{
                  padding: '16px',
                  borderRadius: '14px',
                  background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(99, 102, 241, 0.14))',
                  border: '1px solid rgba(16, 185, 129, 0.5)',
                  marginBottom: '16px',
                }}
              >
                <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#34d399', marginBottom: '8px' }}>
                  AI AUTO PUBLISH SUMMARY — CONFIRMATION REQUIRED
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '6px', fontSize: '0.82rem', color: '#e2e8f0', marginBottom: '12px' }}>
                  <div><strong>Group:</strong> {groupLabel}</div>
                  <div><strong>Subject:</strong> {cascade.selectedSubjectObj?.name || 'All Subjects'}</div>
                  <div><strong>Standard:</strong> {cascade.classId !== 'all' ? `${cascade.classId}th Standard` : 'All Standards'}</div>
                  <div><strong>Unit:</strong> {cascade.unitId !== 'all' ? `Unit ${cascade.unitId}` : 'All Units'}</div>
                  <div><strong>Lesson:</strong> {cascade.selectedLessonObj?.title || 'All Lessons'}</div>
                  <div><strong>Target:</strong> {targetSystem === 'study_materials' ? 'Study Materials' : 'Main Practice'}</div>
                  <div><strong>Total Matching:</strong> {preview.totalMatching}</div>
                  <div><strong>Verified / Ready to Publish:</strong> {preview.readyToPublishCount}</div>
                  <div><strong>Already Published:</strong> {preview.alreadyPublishedCount}</div>
                  <div><strong>Rejected (Dup/Invalid):</strong> {preview.duplicatesRejectedCount + preview.invalidRejectedCount}</div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                  <button type="button" className="admin-btn admin-btn-secondary" onClick={() => setShowConfirm(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="admin-btn"
                    style={{ background: 'linear-gradient(135deg, #10b981, #059669)', color: '#fff', fontWeight: 700 }}
                    onClick={() => void handleConfirmExecute()}
                    disabled={executing}
                  >
                    <CheckCircle2 size={15} />
                    <span>Confirm &amp; Start Auto Publish ({preview.readyToPublishCount})</span>
                  </button>
                </div>
              </div>
            )}

            {/* Primary Footer Actions */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {preview && (preview.rejectedItems.length > 0 || preview.needsReviewItems.length > 0) && (
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() =>
                      setInspectModal({
                        title: `Rejected & Needs Review Questions (${preview.rejectedItems.length + preview.needsReviewItems.length})`,
                        mode: 'rejected',
                        rejected: [...preview.rejectedItems, ...preview.needsReviewItems],
                      })
                    }
                  >
                    <Eye size={14} />
                    <span>View Rejected Questions ({preview.rejectedItems.length + preview.needsReviewItems.length})</span>
                  </button>
                )}
                {activeExecution && activeExecution.failedCount > 0 && (
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() => void handleRetryFailed(activeExecution.executionId)}
                    disabled={executing}
                  >
                    <RotateCcw size={14} />
                    <span>Retry Failed Questions ({activeExecution.failedCount})</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                className="admin-btn"
                style={{
                  background: 'linear-gradient(135deg, #6366f1, #8b5cf6, #06b6d4)',
                  color: '#fff',
                  fontWeight: 700,
                  padding: '10px 20px',
                  boxShadow: '0 0 20px rgba(99, 102, 241, 0.4)',
                }}
                disabled={executing || previewLoading || !preview || preview.readyToPublishCount === 0}
                onClick={() => setShowConfirm(true)}
              >
                <Rocket size={16} />
                <span>
                  {executing
                    ? 'Auto Publishing...'
                    : `START AUTO PUBLISH (${preview?.readyToPublishCount ?? 0} Eligible)`}
                </span>
              </button>
            </div>
          </>
        ) : (
          /* Publishing History & Logs Tab */
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '0.88rem', fontWeight: 700 }}>Publishing Execution History</span>
              <button type="button" className="admin-btn admin-btn-secondary" onClick={() => void loadHistory()} disabled={historyLoading}>
                <RefreshCw size={14} />
                <span>Refresh</span>
              </button>
            </div>

            {history.length === 0 ? (
              <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '0.85rem' }}>
                No AI Auto Publish executions recorded yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {history.map((exec) => (
                  <div
                    key={exec.executionId}
                    style={{
                      padding: '12px 14px',
                      borderRadius: '12px',
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid rgba(255,255,255,0.09)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                      <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                        {exec.tnpscGroup.toUpperCase()} • {exec.subject || 'All Subjects'}
                        {exec.standard ? ` • Std ${exec.standard}` : ''}
                        {exec.unitId ? ` • Unit ${exec.unitId}` : ''}
                        {exec.lessonTitle ? ` • ${exec.lessonTitle}` : ''}
                      </div>
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          padding: '2px 8px',
                          borderRadius: '999px',
                          background: exec.status === 'completed' ? 'rgba(16,185,129,0.2)' : 'rgba(245,158,11,0.2)',
                          color: exec.status === 'completed' ? '#34d399' : '#fbbf24',
                        }}
                      >
                        {exec.status.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.76rem', color: '#94a3b8', display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                      <span>ID: {exec.executionId}</span>
                      <span>Admin: {exec.adminId}</span>
                      <span>Target: {exec.targetSystem}</span>
                      <span>Matching: {exec.totalMatching}</span>
                      <span>Eligible: {exec.eligibleCount}</span>
                      <span style={{ color: '#34d399' }}>Published: {exec.publishedCount}</span>
                      <span style={{ color: exec.failedCount > 0 ? '#f87171' : '#94a3b8' }}>Failed: {exec.failedCount}</span>
                      <span>{new Date(exec.startedAt).toLocaleString()}</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() =>
                          setInspectModal({
                            title: `Execution Logs — ${exec.executionId}`,
                            mode: 'logs',
                            logs: exec.logs,
                          })
                        }
                      >
                        <FileText size={13} /> <span>View Logs</span>
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => void handleViewPublished(exec)}
                        disabled={exec.publishedCount === 0}
                      >
                        <CheckCircle2 size={13} /> <span>View Published Questions ({exec.publishedCount})</span>
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() =>
                          setInspectModal({
                            title: `Rejected Questions — ${exec.executionId}`,
                            mode: 'rejected',
                            rejected: exec.rejectedItems,
                          })
                        }
                        disabled={exec.rejectedItems.length === 0}
                      >
                        <Eye size={13} /> <span>View Rejected Questions ({exec.rejectedItems.length})</span>
                      </button>
                      {exec.failedCount > 0 && (
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          onClick={() => void handleRetryFailed(exec.executionId)}
                          disabled={executing}
                        >
                          <RotateCcw size={13} /> <span>Retry Failed Questions ({exec.failedCount})</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Sub-modal for Logs / Rejected / Published inspection */}
        {inspectModal && (
          <div
            style={{
              marginTop: '16px',
              padding: '14px',
              borderRadius: '12px',
              background: 'rgba(2, 6, 23, 0.92)',
              border: '1px solid rgba(99, 102, 241, 0.45)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <strong style={{ fontSize: '0.86rem' }}>{inspectModal.title}</strong>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setInspectModal(null)}
              >
                Close
              </button>
            </div>
            <div style={{ maxHeight: '240px', overflowY: 'auto', fontSize: '0.78rem', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {inspectModal.mode === 'logs' &&
                (inspectModal.logs || []).map((l, idx) => (
                  <div key={idx} style={{ color: l.level === 'error' ? '#fca5a5' : l.level === 'success' ? '#6ee7b7' : '#cbd5e1' }}>
                    [{l.agent}] {l.message}
                  </div>
                ))}
              {inspectModal.mode === 'rejected' &&
                (inspectModal.rejected || []).map((r) => (
                  <div key={r.id} style={{ padding: '6px 8px', borderRadius: '8px', background: 'rgba(239,68,68,0.1)', color: '#fecaca' }}>
                    <strong>#{r.id} ({r.classification} / {r.agent}):</strong> {r.questionPreview} — <em>{r.reasons.join('; ')}</em>
                  </div>
                ))}
              {inspectModal.mode === 'published' &&
                (inspectModal.published || []).map((q: any) => (
                  <div key={q.id} style={{ padding: '6px 8px', borderRadius: '8px', background: 'rgba(16,185,129,0.1)', color: '#d1fae5' }}>
                    <strong>#{q.id}</strong> ({q.category} • {q.subject} • Std {q.standard} • Unit {q.unit_id}): {String(q.question_text || '').slice(0, 140)}
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
