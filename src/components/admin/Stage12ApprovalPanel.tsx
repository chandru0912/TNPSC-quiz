import React, { useState, useCallback } from 'react';
import {
  ShieldCheck,
  Eye,
  BookOpen,
  Rocket,
  UploadCloud,
  Terminal,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowRight,
  Loader2,
} from 'lucide-react';
import { apiFetch, parseApiResponse } from '../../utils/api';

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

interface BatchQuestionItem {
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
  difficulty: string;
  language: string;
  status: string;
  eligibleForApproval: boolean;
  ineligibleReasons: string[];
}

interface StageLogRow {
  timestamp: string;
  level: string;
  message: string;
}

interface Stage12ApprovalPanelProps {
  token: string;
  workflowId: string;
  workflowStatus: string;
  approvalSummary: BatchApprovalSummary;
  actionBusy: boolean;
  rejectReason: string;
  onRejectReasonChange: (val: string) => void;
  onApproveAll: () => Promise<void>;
  onPublishApproved: () => Promise<void>;
  onRejectBatch: () => Promise<void>;
  onNavigateToStaging?: () => void;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'];

export const Stage12ApprovalPanel: React.FC<Stage12ApprovalPanelProps> = ({
  token,
  workflowId,
  workflowStatus,
  approvalSummary,
  actionBusy,
  rejectReason,
  onRejectReasonChange,
  onApproveAll,
  onPublishApproved,
  onRejectBatch,
  onNavigateToStaging,
}) => {
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showQuestions, setShowQuestions] = useState(false);
  const [showAnswersExplanations, setShowAnswersExplanations] = useState(false);
  const [showPubLogs, setShowPubLogs] = useState(false);

  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questions, setQuestions] = useState<BatchQuestionItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [pubLogs, setPubLogs] = useState<StageLogRow[]>([]);
  const [panelError, setPanelError] = useState<string | null>(null);

  const loadBatchQuestions = useCallback(async () => {
    setQuestionsLoading(true);
    setPanelError(null);
    try {
      const res = await apiFetch(
        `/api/admin/ai-workflow/${encodeURIComponent(workflowId)}/batch-questions`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const { data } = await parseApiResponse(res);
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setQuestions(Array.isArray(data?.questions) ? data.questions : []);
    } catch (err: any) {
      setPanelError(err?.message || 'Unable to load batch questions.');
    } finally {
      setQuestionsLoading(false);
    }
  }, [token, workflowId]);

  const loadPublishingLogs = useCallback(async () => {
    setLogsLoading(true);
    setPanelError(null);
    try {
      const res = await apiFetch(
        `/api/admin/ai-workflow/${encodeURIComponent(workflowId)}/publishing-logs`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const { data } = await parseApiResponse(res);
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const combined: StageLogRow[] = [
        ...(Array.isArray(data?.reviewLogs) ? data.reviewLogs : []),
        ...(Array.isArray(data?.publishingLogs) ? data.publishingLogs : []),
        ...(Array.isArray(data?.liveWebsiteLogs) ? data.liveWebsiteLogs : []),
      ];
      setPubLogs(combined);
    } catch (err: any) {
      setPanelError(err?.message || 'Unable to load publishing logs.');
    } finally {
      setLogsLoading(false);
    }
  }, [token, workflowId]);

  const handleToggleQuestions = () => {
    const next = !showQuestions;
    setShowQuestions(next);
    if (next && questions.length === 0) {
      void loadBatchQuestions();
    }
  };

  const handleToggleAnswers = () => {
    const next = !showAnswersExplanations;
    setShowAnswersExplanations(next);
    if (next) {
      setShowQuestions(true);
      if (questions.length === 0) {
        void loadBatchQuestions();
      }
    }
  };

  const handleToggleLogs = () => {
    const next = !showPubLogs;
    setShowPubLogs(next);
    if (next) {
      void loadPublishingLogs();
    }
  };

  const handleConfirmApproval = async () => {
    setShowConfirmModal(false);
    await onApproveAll();
  };

  const pubStatus = approvalSummary.publishingStatus;
  const canApproveAll =
    workflowStatus === 'awaiting_approval' && approvalSummary.pendingApproval > 0 && !actionBusy;
  const canPublishOrRetry =
    (pubStatus === 'PUBLISH_FAILED' ||
      pubStatus === 'APPROVED' ||
      (approvalSummary.adminApproved > approvalSummary.successfullyPublished && pubStatus !== 'PUBLISHING')) &&
    !actionBusy;

  const isCompletedPublished = pubStatus === 'PUBLISHED' && approvalSummary.successfullyPublished > 0;

  return (
    <section
      className={`s12-panel ${isCompletedPublished ? 'is-published' : pubStatus === 'PUBLISH_FAILED' ? 'is-failed' : ''}`}
      role="region"
      aria-label="AI Generated Question Approval"
    >
      {/* Header */}
      <div className="s12-header">
        <div>
          <div className="s12-eyebrow">
            <ShieldCheck size={15} />
            STAGE 12–14 · AI GENERATED QUESTION APPROVAL
          </div>
          <h4 className="s12-title">
            Batch <code>{approvalSummary.batchId}</code>
            <span className={`s12-status-badge st-${pubStatus.toLowerCase()}`}>
              {pubStatus === 'PUBLISHING' && <Loader2 size={12} className="spin-icon" />}
              {pubStatus === 'PUBLISHED' && <CheckCircle2 size={12} />}
              {pubStatus === 'PUBLISH_FAILED' && <AlertTriangle size={12} />}
              {pubStatus.replace(/_/g, ' ')}
            </span>
          </h4>
        </div>

        {onNavigateToStaging && (
          <button type="button" className="aiwf-btn ghost" onClick={onNavigateToStaging}>
            Inspect Staging Bank
            <ArrowRight size={14} />
          </button>
        )}
      </div>

      {/* 7 Required Approval & Publishing Metrics */}
      <div className="s12-metrics-grid">
        <div className="s12-metric-card">
          <span className="s12-metric-label">Total Generated</span>
          <strong className="s12-metric-val">{approvalSummary.totalGenerated}</strong>
        </div>
        <div className="s12-metric-card cyan">
          <span className="s12-metric-label">Verified Questions</span>
          <strong className="s12-metric-val">{approvalSummary.qualityVerified}</strong>
        </div>
        <div className="s12-metric-card red">
          <span className="s12-metric-label">Rejected Questions</span>
          <strong className="s12-metric-val">{approvalSummary.rejectedQuestions}</strong>
        </div>
        <div className="s12-metric-card amber">
          <span className="s12-metric-label">Pending Approval</span>
          <strong className="s12-metric-val">{approvalSummary.pendingApproval}</strong>
        </div>
        <div className="s12-metric-card purple">
          <span className="s12-metric-label">Already Approved</span>
          <strong className="s12-metric-val">{approvalSummary.alreadyApproved}</strong>
        </div>
        <div className="s12-metric-card emerald">
          <span className="s12-metric-label">Published Questions</span>
          <strong className="s12-metric-val">{approvalSummary.successfullyPublished}</strong>
        </div>
        <div className="s12-metric-card red">
          <span className="s12-metric-label">Failed Publishing</span>
          <strong className="s12-metric-val">{approvalSummary.failedPublishing}</strong>
        </div>
      </div>

      {panelError && (
        <div className="aiwf-error-box" role="alert">
          <strong>Approval Panel Notice:</strong> {panelError}
        </div>
      )}

      {approvalSummary.lastError && pubStatus === 'PUBLISH_FAILED' && (
        <div className="aiwf-error-box" role="alert">
          <strong>Stage 13 Publishing Error:</strong> {approvalSummary.lastError}
        </div>
      )}

      {/* 5 Required Action Buttons */}
      <div className="s12-actions-bar">
        <button
          type="button"
          className="s12-btn-approve-primary"
          disabled={!canApproveAll}
          onClick={() => setShowConfirmModal(true)}
          title="Approve all verified questions in this batch and automatically publish to Student Dashboard"
        >
          {actionBusy && pubStatus === 'PUBLISHING' ? (
            <Loader2 size={15} className="spin-icon" />
          ) : (
            <Rocket size={15} />
          )}
          APPROVE ALL VERIFIED QUESTIONS ({approvalSummary.pendingApproval})
        </button>

        <button type="button" className="aiwf-btn ghost" onClick={handleToggleQuestions}>
          <Eye size={14} />
          {showQuestions ? 'Hide Generated Questions' : 'View Generated Questions'}
        </button>

        <button type="button" className="aiwf-btn ghost" onClick={handleToggleAnswers}>
          <BookOpen size={14} />
          {showAnswersExplanations ? 'Hide Answers & Explanations' : 'Preview Answers & Explanations'}
        </button>

        <button
          type="button"
          className="aiwf-btn success"
          disabled={!canPublishOrRetry}
          onClick={() => void onPublishApproved()}
          title="Publish approved questions or safely retry failed publishing without creating duplicates"
        >
          <UploadCloud size={14} />
          {pubStatus === 'PUBLISH_FAILED' ? 'Retry Failed Publishing' : 'Publish Approved Questions'}
        </button>

        <button type="button" className="aiwf-btn ghost" onClick={handleToggleLogs}>
          <Terminal size={14} />
          {showPubLogs ? 'Hide Publishing Logs' : 'View Publishing Logs'}
        </button>
      </div>

      {/* Reject & Return to Revision (shown while awaiting approval) */}
      {workflowStatus === 'awaiting_approval' && (
        <div className="s12-reject-row">
          <input
            type="text"
            className="aiwf-reject-input"
            value={rejectReason}
            onChange={(e) => onRejectReasonChange(e.target.value)}
            placeholder="Optional rejection reason (keeps MCQs in staging for revision; never publishes)..."
          />
          <button
            type="button"
            className="aiwf-btn danger"
            disabled={actionBusy}
            onClick={() => void onRejectBatch()}
          >
            <XCircle size={14} />
            Reject &amp; Return to Revision
          </button>
        </div>
      )}

      {/* Post-Publishing Completion Summary Card */}
      {isCompletedPublished && (
        <div className="s12-completed-summary" role="status">
          <div className="s12-completed-title">
            <CheckCircle2 size={18} />
            BATCH PUBLISHING COMPLETED — LIVE ON STUDENT DASHBOARD
          </div>
          <div className="s12-completed-grid">
            <span><strong>Batch ID:</strong> <code>{approvalSummary.batchId}</code></span>
            <span><strong>Total Generated:</strong> {approvalSummary.totalGenerated}</span>
            <span><strong>Quality Verified:</strong> {approvalSummary.qualityVerified}</span>
            <span><strong>Duplicate Rejected:</strong> {approvalSummary.duplicateRejected}</span>
            <span><strong>Admin Approved:</strong> {approvalSummary.adminApproved}</span>
            <span><strong>Successfully Published:</strong> {approvalSummary.successfullyPublished}</span>
            <span><strong>Publishing Failed:</strong> {approvalSummary.failedPublishing}</span>
            <span><strong>Status:</strong> <strong className="s12-ok-txt">PUBLISHED</strong></span>
          </div>
        </div>
      )}

      {/* Inline Batch Questions & Answers/Explanations Preview */}
      {showQuestions && (
        <div className="s12-preview-box">
          <div className="s12-preview-head">
            <strong>
              Batch Questions ({questions.length}) — {approvalSummary.batchId}
            </strong>
            <button
              type="button"
              className="fsa-mini-btn"
              onClick={() => void loadBatchQuestions()}
              disabled={questionsLoading}
            >
              Refresh List
            </button>
          </div>
          {questionsLoading ? (
            <div className="s12-preview-empty">Loading verified questions from PostgreSQL...</div>
          ) : questions.length === 0 ? (
            <div className="s12-preview-empty">No questions found for this batch.</div>
          ) : (
            <div className="s12-questions-list">
              {questions.map((q, idx) => (
                <div
                  key={q.id}
                  className={`s12-q-item ${q.eligibleForApproval ? '' : 'ineligible'}`}
                >
                  <div className="s12-q-top">
                    <span className="s12-q-num">Q{idx + 1}</span>
                    <span className={`s12-q-status st-${q.status}`}>{q.status.toUpperCase()}</span>
                    <span className="s12-q-meta">
                      {q.category.toUpperCase()} · {q.subject} · Std {q.standard} · Unit {q.unitId}
                    </span>
                  </div>
                  <p className="s12-q-text">{q.question}</p>
                  <div className="s12-q-options">
                    {q.options.map((opt, optIdx) => (
                      <div
                        key={optIdx}
                        className={`s12-q-opt ${
                          showAnswersExplanations && optIdx === q.correctAnswer ? 'correct' : ''
                        }`}
                      >
                        <strong>{OPTION_LETTERS[optIdx] || optIdx + 1}.</strong> {opt}
                      </div>
                    ))}
                  </div>
                  {showAnswersExplanations && (
                    <div className="s12-q-explanation">
                      <strong>Correct Answer:</strong> {OPTION_LETTERS[q.correctAnswer] || '—'} —{' '}
                      <strong>Explanation:</strong> {q.explanation || 'Missing explanation'}
                    </div>
                  )}
                  {!q.eligibleForApproval && q.ineligibleReasons.length > 0 && (
                    <div className="s12-q-warn">
                      Excluded from auto-approval: {q.ineligibleReasons.join(' ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Inline Publishing Logs Panel */}
      {showPubLogs && (
        <div className="s12-preview-box">
          <div className="s12-preview-head">
            <strong>Stage 12–14 Publishing Logs ({pubLogs.length})</strong>
            <button
              type="button"
              className="fsa-mini-btn"
              onClick={() => void loadPublishingLogs()}
              disabled={logsLoading}
            >
              Refresh Logs
            </button>
          </div>
          {logsLoading ? (
            <div className="s12-preview-empty">Loading publishing logs...</div>
          ) : pubLogs.length === 0 ? (
            <div className="s12-preview-empty">No publishing logs recorded yet.</div>
          ) : (
            <div className="fsa-logs-body">
              {pubLogs.map((log, i) => (
                <div key={`${log.timestamp}-${i}`} className={`fsa-log-line level-${log.level}`}>
                  <span className="fsa-log-time">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                  <span className="fsa-log-msg">{log.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Mandatory Confirmation Dialog before One-Click Approval & Auto-Publish */}
      {showConfirmModal && (
        <div className="s12-modal-backdrop" role="dialog" aria-modal="true" aria-label="Approve Generated Questions">
          <div className="s12-modal-card">
            <h4 className="s12-modal-title">APPROVE GENERATED QUESTIONS</h4>
            <div className="s12-modal-stats">
              <div><span>Batch ID:</span> <strong><code>{approvalSummary.batchId}</code></strong></div>
              <div><span>Verified Questions:</span> <strong>{approvalSummary.qualityVerified}</strong></div>
              <div><span>Rejected Questions:</span> <strong>{approvalSummary.rejectedQuestions}</strong></div>
              <div><span>Pending Approval:</span> <strong>{approvalSummary.pendingApproval}</strong></div>
            </div>
            <p className="s12-modal-body">
              Are you sure you want to approve all <strong>{approvalSummary.pendingApproval}</strong> verified
              questions? Confirming will automatically trigger <strong>Stage 13 – Publishing Agent</strong> and
              publish eligible questions live to the <strong>Student Dashboard</strong>.
            </p>
            <div className="s12-modal-actions">
              <button
                type="button"
                className="aiwf-btn ghost"
                onClick={() => setShowConfirmModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="s12-btn-approve-primary"
                disabled={actionBusy}
                onClick={() => void handleConfirmApproval()}
              >
                <CheckCircle2 size={15} />
                Confirm Approval
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
