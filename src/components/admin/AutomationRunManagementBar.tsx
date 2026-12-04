import React, { useState, useEffect, useCallback } from 'react';
import {
  Square,
  Trash2,
  Eye,
  RefreshCw,
  AlertTriangle,
  ListFilter,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiFetch, parseApiResponse } from '../../utils/api';
import { AdminConfirmModal } from './AdminConfirmModal';

export interface UnifiedAutomationRunRecord {
  jobId: string;
  runType: 'full_syllabus' | 'single_lesson';
  tnpscGroup: string;
  tnpscGroupLabel: string;
  subject: string;
  subjectSlug: string;
  standard: string;
  currentLesson: string;
  status: string;
  progress: number;
  stagedCount: number;
  publishedCount: number;
  totalLessons: number;
  completedLessons: number;
  failedLessons: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

interface AutomationRunManagementBarProps {
  token: string;
  selectedRunId: string | null;
  refreshTrigger?: number;
  onSelectRun: (run: UnifiedAutomationRunRecord) => void;
  onRunStopped: (jobId: string | 'all') => void;
  onRunDeleted: (jobId: string | 'all') => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

const ACTIVE_RUN_STATUSES = new Set(['running', 'queued', 'publishing']);
const DELETE_ALL_PHRASE = 'DELETE ALL RUNS';

export const AutomationRunManagementBar: React.FC<AutomationRunManagementBarProps> = ({
  token,
  selectedRunId,
  refreshTrigger = 0,
  onSelectRun,
  onRunStopped,
  onRunDeleted,
  onNotify,
}) => {
  const [runs, setRuns] = useState<UnifiedAutomationRunRecord[]>([]);
  const [activeCount, setActiveCount] = useState(0);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [showListPanel, setShowListPanel] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Confirmation modal states
  const [deleteTargetRun, setDeleteTargetRun] = useState<UnifiedAutomationRunRecord | null>(null);
  const [isDeleteAllModalOpen, setIsDeleteAllModalOpen] = useState(false);
  const [deleteAllInput, setDeleteAllInput] = useState('');

  const fetchRuns = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const qs = statusFilter !== 'all' ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const res = await apiFetch(`/api/admin/automation/runs${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (res.ok && data?.status === 'success') {
        setRuns(Array.isArray(data.runs) ? data.runs : []);
        setActiveCount(Number(data.activeCount || 0));
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [token, statusFilter]);

  useEffect(() => {
    void fetchRuns();
  }, [fetchRuns, refreshTrigger]);

  const selectedRun = runs.find((r) => r.jobId === selectedRunId) || runs[0] || null;
  const activeRun =
    runs.find((r) => r.jobId === selectedRunId && ACTIVE_RUN_STATUSES.has(r.status)) ||
    runs.find((r) => ACTIVE_RUN_STATUSES.has(r.status)) ||
    null;

  const handleStopRun = async (targetId?: string) => {
    setLocalError(null);
    setBusyAction(true);
    try {
      const isStopAll = !targetId && activeCount > 1;
      const url = isStopAll
        ? '/api/admin/automation/stop-all'
        : `/api/admin/automation/${encodeURIComponent(targetId || activeRun?.jobId || '')}/stop`;
      if (!isStopAll && !(targetId || activeRun?.jobId)) {
        setLocalError('No active automation run to stop.');
        return;
      }
      const res = await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason: 'Stopped via Run Management Toolbar' }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      onNotify?.('success', data?.message || 'Automation stopped safely.');
      onRunStopped(isStopAll ? 'all' : targetId || activeRun?.jobId || 'all');
      await fetchRuns();
    } catch (err: any) {
      const msg = err?.message || 'Failed to stop automation run.';
      setLocalError(msg);
      onNotify?.('error', msg);
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeleteSingle = async () => {
    if (!deleteTargetRun) return;
    setLocalError(null);
    setBusyAction(true);
    try {
      const res = await apiFetch(`/api/admin/automation/${encodeURIComponent(deleteTargetRun.jobId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const deletedId = deleteTargetRun.jobId;
      setDeleteTargetRun(null);
      onNotify?.('success', data?.message || `Deleted automation run ${deletedId}.`);
      onRunDeleted(deletedId);
      await fetchRuns();
    } catch (err: any) {
      const msg = err?.message || 'Failed to delete automation run.';
      setLocalError(msg);
      onNotify?.('error', msg);
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeleteAll = async () => {
    if (deleteAllInput.trim() !== DELETE_ALL_PHRASE) return;
    setLocalError(null);
    setBusyAction(true);
    try {
      const res = await apiFetch('/api/admin/automation', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ confirmationText: DELETE_ALL_PHRASE }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      setIsDeleteAllModalOpen(false);
      setDeleteAllInput('');
      onNotify?.('success', data?.message || 'All automation runs deleted safely.');
      onRunDeleted('all');
      await fetchRuns();
    } catch (err: any) {
      const msg = err?.message || 'Failed to delete all automation runs.';
      setLocalError(msg);
      onNotify?.('error', msg);
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <section className="arm-toolbar-shell" aria-label="AI Agent Run Management Toolbar">
      <div className="arm-toolbar-row">
        {/* Recent Runs Selector & Status Filter */}
        <div className="arm-selector-group">
          <div className="arm-filter-wrap">
            <ListFilter size={14} className="arm-filter-icon" />
            <select
              className="arm-select compact"
              aria-label="Filter runs by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All Statuses</option>
              <option value="running">Running</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
              <option value="rejected">Rejected</option>
              <option value="stopped">Stopped</option>
            </select>
          </div>

          <select
            className="arm-select runs-dropdown"
            aria-label="Recent Automation Runs"
            value={selectedRun?.jobId || ''}
            onChange={(e) => {
              const found = runs.find((r) => r.jobId === e.target.value);
              if (found) onSelectRun(found);
            }}
            disabled={runs.length === 0}
          >
            {runs.length === 0 ? (
              <option value="">No automation runs available</option>
            ) : (
              runs.map((r) => (
                <option key={r.jobId} value={r.jobId}>
                  [{r.runType === 'full_syllabus' ? 'FULL' : 'SINGLE'}] {r.currentLesson.slice(0, 30)} ·{' '}
                  {r.status.toUpperCase()} ({r.progress}%)
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            className="arm-btn ghost"
            onClick={() => setShowListPanel((prev) => !prev)}
            title="Expand Run Management List"
          >
            {showListPanel ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>Manage Runs ({runs.length})</span>
          </button>

          <button
            type="button"
            className="arm-btn ghost icon-only"
            onClick={() => void fetchRuns()}
            disabled={loading}
            title="Refresh Recent Runs from PostgreSQL"
          >
            <RefreshCw size={14} className={loading ? 'spin-icon' : ''} />
          </button>
        </div>

        {/* Action Buttons: STOP AUTOMATION | DELETE SELECTED RUN | DELETE ALL RUNS */}
        <div className="arm-actions-group">
          <button
            type="button"
            className="arm-btn stop"
            disabled={busyAction || activeCount === 0}
            onClick={() => void handleStopRun(activeCount === 1 ? activeRun?.jobId : undefined)}
            title={
              activeCount > 1
                ? `Stop all ${activeCount} active automation runs safely`
                : 'Stop the currently active automation run safely'
            }
          >
            <Square size={13} />
            <span>{activeCount > 1 ? `STOP ALL ACTIVE (${activeCount})` : 'STOP AUTOMATION'}</span>
          </button>

          <button
            type="button"
            className="arm-btn delete-single"
            disabled={busyAction || !selectedRun || ACTIVE_RUN_STATUSES.has(selectedRun.status)}
            onClick={() => selectedRun && setDeleteTargetRun(selectedRun)}
            title={
              selectedRun && ACTIVE_RUN_STATUSES.has(selectedRun.status)
                ? 'Stop this active run first before deleting'
                : 'Delete the currently selected automation run'
            }
          >
            <Trash2 size={14} />
            <span>DELETE SELECTED RUN</span>
          </button>

          <button
            type="button"
            className="arm-btn delete-all"
            disabled={busyAction || runs.length === 0}
            onClick={() => {
              setDeleteAllInput('');
              setIsDeleteAllModalOpen(true);
            }}
            title="Stop all active runs and delete all eligible automation run history"
          >
            <Trash2 size={14} />
            <span>DELETE ALL RUNS</span>
          </button>
        </div>
      </div>

      {localError && (
        <div className="arm-inline-error" role="alert">
          <AlertTriangle size={14} />
          <span>{localError}</span>
        </div>
      )}

      {runs.length === 0 && !loading && (
        <div className="arm-empty-banner">
          No automation runs available. Start a new automation to begin.
        </div>
      )}

      {/* Expandable Run Management List Panel */}
      {showListPanel && runs.length > 0 && (
        <div className="arm-runs-panel">
          <div className="arm-runs-table-wrap">
            <table className="arm-runs-table">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Group / Subject</th>
                  <th>Standard &amp; Lesson</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Created</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const isActive = ACTIVE_RUN_STATUSES.has(run.status);
                  const isSelected = run.jobId === selectedRun?.jobId;
                  return (
                    <tr key={run.jobId} className={isSelected ? 'selected' : ''}>
                      <td>
                        <code className="arm-run-id">{run.jobId}</code>
                        <div className="arm-run-type">
                          {run.runType === 'full_syllabus' ? 'Full Syllabus' : 'Single Lesson'}
                        </div>
                      </td>
                      <td>
                        <div>{run.tnpscGroupLabel}</div>
                        <div className="arm-subtext">{run.subject}</div>
                      </td>
                      <td>
                        <div>{run.standard}</div>
                        <div className="arm-subtext">{run.currentLesson}</div>
                      </td>
                      <td>
                        <span className={`aiwf-run-status-pill ${run.status}`}>
                          {run.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td>
                        <strong>{run.progress}%</strong>
                        <div className="arm-subtext">{run.stagedCount} staged</div>
                      </td>
                      <td className="arm-subtext">
                        {new Date(run.createdAt).toLocaleString()}
                      </td>
                      <td>
                        <div className="arm-row-actions">
                          <button
                            type="button"
                            className="arm-mini-btn view"
                            onClick={() => onSelectRun(run)}
                          >
                            <Eye size={12} />
                            VIEW
                          </button>
                          {isActive && (
                            <button
                              type="button"
                              className="arm-mini-btn stop"
                              disabled={busyAction}
                              onClick={() => void handleStopRun(run.jobId)}
                            >
                              <Square size={11} />
                              STOP
                            </button>
                          )}
                          <button
                            type="button"
                            className="arm-mini-btn del"
                            disabled={busyAction || isActive}
                            onClick={() => setDeleteTargetRun(run)}
                            title={isActive ? 'Stop active run first' : 'Delete this run'}
                          >
                            <Trash2 size={12} />
                            DELETE
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Individual / Selected Run Delete Confirmation Modal (Portal to document.body) */}
      <AdminConfirmModal
        isOpen={Boolean(deleteTargetRun)}
        title="Delete Automation Run?"
        icon={<Trash2 size={18} />}
        tone="danger"
        busy={busyAction}
        onClose={() => setDeleteTargetRun(null)}
        footer={
          <>
            <button
              type="button"
              className="arm-btn ghost"
              onClick={() => setDeleteTargetRun(null)}
              disabled={busyAction}
            >
              CANCEL
            </button>
            <button
              type="button"
              className="arm-btn stop"
              onClick={() => void handleConfirmDeleteSingle()}
              disabled={busyAction}
            >
              <Trash2 size={14} />
              <span>{busyAction ? 'DELETING...' : 'DELETE RUN'}</span>
            </button>
          </>
        }
      >
        {deleteTargetRun && (
          <>
            <p className="arm-modal-lead">
              Are you sure you want to delete this automation run?
            </p>
            <div className="arm-modal-meta">
              <div>
                <strong>Run ID:</strong> <code>{deleteTargetRun.jobId}</code>
              </div>
              <div>
                <strong>Group / Subject:</strong> {deleteTargetRun.tnpscGroupLabel} — {deleteTargetRun.subject}
              </div>
              <div>
                <strong>Lesson / Scope:</strong> {deleteTargetRun.currentLesson}
              </div>
              <div>
                <strong>Status:</strong> {deleteTargetRun.status.toUpperCase()} ({deleteTargetRun.stagedCount} staged MCQs)
              </div>
            </div>
            <p className="arm-modal-desc">
              This will remove the selected run&apos;s execution history, progress records, and associated temporary
              staging data exclusively owned by this run. Published MCQs, original textbooks, syllabus mappings, and
              other runs will remain untouched.
            </p>
            <p className="arm-modal-warn">This action cannot be undone.</p>
          </>
        )}
      </AdminConfirmModal>

      {/* Delete All Runs Confirmation Modal (Portal to document.body) */}
      <AdminConfirmModal
        isOpen={isDeleteAllModalOpen}
        title="Delete All Automation Runs?"
        icon={<AlertTriangle size={18} />}
        tone="danger"
        busy={busyAction}
        onClose={() => {
          setIsDeleteAllModalOpen(false);
          setDeleteAllInput('');
        }}
        footer={
          <>
            <button
              type="button"
              className="arm-btn ghost"
              onClick={() => {
                setIsDeleteAllModalOpen(false);
                setDeleteAllInput('');
              }}
              disabled={busyAction}
            >
              CANCEL
            </button>
            <button
              type="button"
              className="arm-btn delete-all"
              onClick={() => void handleConfirmDeleteAll()}
              disabled={busyAction || deleteAllInput.trim() !== DELETE_ALL_PHRASE}
            >
              <Trash2 size={14} />
              <span>{busyAction ? 'DELETING ALL...' : 'CONFIRM DELETE ALL'}</span>
            </button>
          </>
        }
      >
        <p className="arm-modal-lead">
          You are about to delete all eligible automation execution records, including:
        </p>
        <ul className="arm-modal-list">
          <li>Completed Runs</li>
          <li>Failed Runs</li>
          <li>Rejected Runs</li>
          <li>Stopped Runs</li>
          <li>Pending Runs</li>
          <li>Recent Run History</li>
          <li>Execution Logs</li>
          <li>Progress Records</li>
          <li>Eligible temporary staging MCQs exclusively owned by these runs</li>
        </ul>
        <p className="arm-modal-desc">
          <strong>Warning:</strong> All active automation jobs will be stopped before deletion. Published MCQs,
          original textbooks, syllabus mappings, and unrelated production records will remain untouched.
        </p>
        <p className="arm-modal-warn">This action cannot be undone.</p>
        <label className="arm-confirm-label">
          Type <code>{DELETE_ALL_PHRASE}</code> to confirm:
          <input
            type="text"
            data-modal-autofocus="true"
            className="arm-confirm-input"
            value={deleteAllInput}
            onChange={(e) => setDeleteAllInput(e.target.value)}
            placeholder={DELETE_ALL_PHRASE}
            disabled={busyAction}
          />
        </label>
      </AdminConfirmModal>
    </section>
  );
};
