import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  Play,
  Square,
  RotateCcw,
  ExternalLink,
  ShieldCheck,
  Cpu,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, getApiUrl, parseApiResponse } from '../../utils/api';
import { useSyllabusCascade, type GroupFilterValue } from '../SyllabusCascadeSelector';
import { TNPSC_GROUPS } from '../../data/unifiedSyllabusRegistry';
import type {
  OrbitDepartmentId,
  OrbitAgentId,
  OrbitAgentStatus,
} from './ThreeAspirantOrbitScene';
import { OrbitFullScreenLayout } from './orbit/OrbitFullScreenLayout';
import { OrbitTopHeader } from './orbit/OrbitTopHeader';
import { OrbitRightNavigation, type OrbitSubSection } from './orbit/OrbitRightNavigation';
import {
  OrbitAgentCard,
  getAgentActionPolicy,
  type OrbitAgentCardData,
} from './orbit/OrbitAgentCard';
import './AiAspirantOrbit.css';

// Lazy-load Three.js Space Orbit scene so non-orbit & student routes never download Three.js
const ThreeAspirantOrbitScene = lazy(() => import('./ThreeAspirantOrbitScene'));

const VALID_TABS: ReadonlySet<OrbitSubSection> = new Set<OrbitSubSection>([
  'overview',
  'question-bank',
  'study-notes',
  'mock-tests',
  'previous-papers',
  'workflow-monitoring',
  'task-history',
  'error-logs',
  'agent-config',
]);

interface OrbitDepartmentSummary {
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

type OrbitAgentRecord = OrbitAgentCardData;

interface OrbitTaskRecord {
  taskId: string;
  departmentId: OrbitDepartmentId;
  agentId: OrbitAgentId;
  taskType: string;
  title: string;
  status: OrbitAgentStatus;
  progressPercent: number;
  linkedWorkflowId: string | null;
  executionId?: string | null;
  durationMs?: number | null;
  cancellationReason?: string | null;
  cancelledBy?: string | null;
  cancelledAt?: string | null;
  resultSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdBy: string;
  startedAt: string;
  completedAt: string | null;
}

interface OrbitActivityLogRecord {
  id: number;
  departmentId: OrbitDepartmentId;
  agentId: OrbitAgentId;
  taskId: string | null;
  level: 'info' | 'success' | 'warn' | 'error';
  eventType: string;
  message: string;
  createdAt: string;
}

interface OrbitMonitoringMetrics {
  totalAgents: number;
  activeAgents: number;
  idleAgents: number;
  tasksInProgress: number;
  completedTasks: number;
  failedTasks: number;
  cancelledTasks?: number;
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

interface AiAspirantOrbitProps {
  token: string;
  adminUser?: { username?: string; name?: string; role?: string } | null;
  isFullScreen?: boolean;
  onToggleFullScreen?: () => void;
  onExitFullScreen?: () => void;
  onNavigate?: (path: string) => void;
}

export const AiAspirantOrbit: React.FC<AiAspirantOrbitProps> = ({
  token,
  adminUser,
  isFullScreen: controlledFullScreen,
  onToggleFullScreen,
  onExitFullScreen,
  onNavigate,
}) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab') as OrbitSubSection | null;
  const activeTab: OrbitSubSection = urlTab && VALID_TABS.has(urlTab) ? urlTab : 'overview';

  const setActiveTab = useCallback(
    (nextTab: OrbitSubSection) => {
      setSearchParams(
        (prev) => {
          const updated = new URLSearchParams(prev);
          if (nextTab === 'overview') updated.delete('tab');
          else updated.set('tab', nextTab);
          return updated;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const [rightNavCollapsed, setRightNavCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('tnpsc_orbit_rnav_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [internalFullScreen, setInternalFullScreen] = useState(false);
  const isFullScreen = controlledFullScreen ?? internalFullScreen;
  const shellRef = useRef<HTMLDivElement | null>(null);

  const exitFullScreenMode = useCallback(() => {
    if (controlledFullScreen === undefined) {
      setInternalFullScreen(false);
    }
    onExitFullScreen?.();
  }, [controlledFullScreen, onExitFullScreen]);

  const toggleFullScreenMode = useCallback(() => {
    if (onToggleFullScreen) {
      onToggleFullScreen();
      return;
    }
    setInternalFullScreen((prev) => !prev);
  }, [onToggleFullScreen]);

  useEffect(() => {
    if (!isFullScreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        exitFullScreenMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullScreen, exitFullScreenMode]);

  const toggleRightNav = useCallback(() => {
    setRightNavCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('tnpsc_orbit_rnav_collapsed', String(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);
  const [departments, setDepartments] = useState<OrbitDepartmentSummary[]>([]);
  const [agents, setAgents] = useState<OrbitAgentRecord[]>([]);
  const [metrics, setMetrics] = useState<OrbitMonitoringMetrics | null>(null);
  const [recentTasks, setRecentTasks] = useState<OrbitTaskRecord[]>([]);
  const [recentLogs, setRecentLogs] = useState<OrbitActivityLogRecord[]>([]);
  const [errorLogs, setErrorLogs] = useState<OrbitActivityLogRecord[]>([]);

  const [selectedDeptId, setSelectedDeptId] = useState<OrbitDepartmentId>('central_orbit');
  const [selectedAgentId, setSelectedAgentId] = useState<OrbitAgentId | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [connectionLost, setConnectionLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<{ type: 'info' | 'err'; text: string } | null>(null);
  const [stopModal, setStopModal] = useState<
    | null
    | { mode: 'pipeline'; workflowId: string; title: string }
    | { mode: 'agent'; agent: OrbitAgentRecord }
  >(null);
  const [stopReason, setStopReason] = useState('');
  const [lastCancelledSummary, setLastCancelledSummary] = useState<{
    workflowId: string | null;
    taskId: string | null;
    reason: string;
    cancelledAt: string;
    completedAgents: string[];
    cancelledAgents: string[];
    blockedAgents: string[];
  } | null>(null);

  // Shared Syllabus Cascade (single source of truth for Question Bank, Study Notes, Mock Tests)
  const cascade = useSyllabusCascade({
    initialGroupId: 'group4',
    initialClassId: 6,
    initialUnitId: 1,
    initialLessonTitle: '',
  });
  const [questionCount, setQuestionCount] = useState(15);
  const [language, setLanguage] = useState<'english' | 'tamil'>('english');
  const [durationMinutes, setDurationMinutes] = useState(30);

  // Agent Config form
  const [configAgentId, setConfigAgentId] = useState<OrbitAgentId>('orbit_head');
  const [configDisplayName, setConfigDisplayName] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const lastAgentMetaRef = useRef<
    Map<OrbitAgentId, { seq: number; updatedAtMs: number; executionId: string | null; status: OrbitAgentStatus }>
  >(new Map());
  const overviewRefreshTimerRef = useRef<number | null>(null);

  const TERMINAL_STATUSES = useMemo(
    () => new Set<OrbitAgentStatus>(['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT']),
    []
  );
  const RUNNING_STATUSES = useMemo(
    () => new Set<OrbitAgentStatus>(['WORKING', 'PROCESSING', 'VERIFYING', 'STAGING', 'PUBLISHING']),
    []
  );

  const applyOverview = useCallback((data: any) => {
    if (!data) return;
    if (Array.isArray(data.departments)) setDepartments(data.departments);
    if (Array.isArray(data.agents)) {
      const incoming = data.agents as OrbitAgentRecord[];
      setAgents((prev) => {
        if (prev.length !== incoming.length) {
          for (const ag of incoming) {
            lastAgentMetaRef.current.set(ag.agentId, {
              seq: lastAgentMetaRef.current.get(ag.agentId)?.seq ?? 0,
              updatedAtMs: Date.parse(ag.updatedAt) || 0,
              executionId: ag.executionId ?? null,
              status: ag.status,
            });
          }
          return incoming;
        }
        const prevMap = new Map(prev.map((a) => [a.agentId, a]));
        let changed = false;
        const next = incoming.map((ag) => {
          const old = prevMap.get(ag.agentId);
          const meta = lastAgentMetaRef.current.get(ag.agentId);
          const incomingTs = Date.parse(ag.updatedAt) || 0;
          // Preserve object identity for unchanged agents so React.memo skips re-rendering them
          if (
            old &&
            old.status === ag.status &&
            old.progressPercent === ag.progressPercent &&
            old.currentTaskSummary === ag.currentTaskSummary &&
            old.currentTaskId === ag.currentTaskId &&
            old.durationMs === ag.durationMs &&
            old.completedTasksCount === ag.completedTasksCount &&
            old.failedTasksCount === ag.failedTasksCount &&
            old.cancellationReason === ag.cancellationReason
          ) {
            return old;
          }
          // Reject stale snapshot overwriting a newer terminal status from the same executionId
          if (
            old &&
            meta &&
            incomingTs > 0 &&
            incomingTs < meta.updatedAtMs &&
            meta.executionId &&
            meta.executionId === (ag.executionId ?? null) &&
            TERMINAL_STATUSES.has(meta.status) &&
            !TERMINAL_STATUSES.has(ag.status)
          ) {
            return old;
          }
          changed = true;
          lastAgentMetaRef.current.set(ag.agentId, {
            seq: meta?.seq ?? 0,
            updatedAtMs: Math.max(incomingTs, meta?.updatedAtMs ?? 0),
            executionId: ag.executionId ?? null,
            status: ag.status,
          });
          return ag;
        });
        return changed ? next : prev;
      });
    }
    if (data.metrics) setMetrics(data.metrics);
    if (Array.isArray(data.recentTasks)) setRecentTasks(data.recentTasks);
    if (Array.isArray(data.recentLogs)) setRecentLogs(data.recentLogs);
    if (Array.isArray(data.errorLogs)) setErrorLogs(data.errorLogs);
  }, [TERMINAL_STATUSES]);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/orbit/overview', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json } = await parseApiResponse<any>(res);
      if (res.ok && json?.status === 'success') {
        applyOverview(json);
        setConnectionLost(false);
      } else {
        setConnectionLost(true);
      }
    } catch {
      setConnectionLost(true);
    }
  }, [token, applyOverview]);

  const scheduleOverviewRefresh = useCallback(() => {
    if (overviewRefreshTimerRef.current) {
      window.clearTimeout(overviewRefreshTimerRef.current);
    }
    overviewRefreshTimerRef.current = window.setTimeout(() => {
      overviewRefreshTimerRef.current = null;
      void fetchOverview();
    }, 240);
  }, [fetchOverview]);

  // Real-time SSE connection via fetch() with Bearer Admin Token
  useEffect(() => {
    let active = true;
    let reconnectTimer: number | null = null;

    const connectSse = async () => {
      if (!active) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const url = getApiUrl('/api/admin/orbit/stream');
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        }
        if (active) {
          setSseConnected(true);
          setConnectionLost(false);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() || '';

          for (const raw of chunks) {
            const lines = raw.split('\n');
            let evName = 'message';
            let dataLine = '';
            for (const line of lines) {
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (!dataLine) continue;
            try {
              const parsed = JSON.parse(dataLine);
              if (evName === 'snapshot') {
                applyOverview(parsed);
              } else if (evName === 'agent_status' && parsed?.data?.agentId) {
                const payload = parsed.data;
                const agId = payload.agentId as OrbitAgentId;
                const nextStatus = payload.status as OrbitAgentStatus;
                const incomingSeq = typeof parsed.seq === 'number' ? parsed.seq : 0;
                const incomingTs = Date.parse(payload.updatedAt || parsed.timestamp || '') || Date.now();
                const incomingExecId: string | null = payload.executionId ?? null;

                const prevMeta = lastAgentMetaRef.current.get(agId);
                // Safe event ordering: reject out-of-order seq/timestamp or delayed non-terminal reverting terminal status
                if (prevMeta) {
                  if (incomingSeq > 0 && prevMeta.seq > 0 && incomingSeq < prevMeta.seq) continue;
                  if (incomingTs < prevMeta.updatedAtMs) continue;
                  if (
                    incomingExecId &&
                    prevMeta.executionId === incomingExecId &&
                    TERMINAL_STATUSES.has(prevMeta.status) &&
                    RUNNING_STATUSES.has(nextStatus)
                  ) {
                    continue;
                  }
                }

                lastAgentMetaRef.current.set(agId, {
                  seq: Math.max(incomingSeq, prevMeta?.seq ?? 0),
                  updatedAtMs: Math.max(incomingTs, prevMeta?.updatedAtMs ?? 0),
                  executionId: incomingExecId ?? prevMeta?.executionId ?? null,
                  status: nextStatus,
                });

                // Surgical per-agent state patch (unchanged agents keep identical object references)
                setAgents((prev) => {
                  const idx = prev.findIndex((a) => a.agentId === agId);
                  if (idx < 0) return prev;
                  const old = prev[idx];
                  const updated: OrbitAgentRecord = {
                    ...old,
                    status: nextStatus,
                    progressPercent:
                      typeof payload.progressPercent === 'number' ? payload.progressPercent : old.progressPercent,
                    currentTaskId:
                      payload.currentTaskId !== undefined ? payload.currentTaskId : old.currentTaskId,
                    currentTaskSummary:
                      payload.currentTaskSummary !== undefined ? payload.currentTaskSummary : old.currentTaskSummary,
                    executionId: incomingExecId !== null ? incomingExecId : old.executionId,
                    durationMs:
                      payload.durationMs !== undefined ? payload.durationMs : old.durationMs,
                    cancellationReason:
                      payload.cancellationReason !== undefined ? payload.cancellationReason : old.cancellationReason,
                    cancelledAt:
                      payload.cancelledAt !== undefined ? payload.cancelledAt : old.cancelledAt,
                    lastError: payload.lastError !== undefined ? payload.lastError : old.lastError,
                    updatedAt: payload.updatedAt || old.updatedAt,
                  };
                  const copy = prev.slice();
                  copy[idx] = updated;
                  return copy;
                });
              } else if (evName === 'activity_log' && parsed?.data?.id) {
                const newLog = parsed.data as OrbitActivityLogRecord;
                setRecentLogs((prev) => {
                  if (prev.some((l) => l.id === newLog.id)) return prev;
                  return [newLog, ...prev].slice(0, 80);
                });
                if (newLog.level === 'error') {
                  setErrorLogs((prev) => {
                    if (prev.some((l) => l.id === newLog.id)) return prev;
                    return [newLog, ...prev].slice(0, 50);
                  });
                }
              } else {
                // On task_update or metrics_refresh, run a debounced overview sync
                scheduleOverviewRefresh();
              }
            } catch {
              // ignore malformed chunk
            }
          }
        }
      } catch {
        if (active) {
          setSseConnected(false);
          setConnectionLost(true);
          reconnectTimer = window.setTimeout(() => void connectSse(), 5000);
        }
      }
    };

    void fetchOverview();
    void connectSse();

    return () => {
      active = false;
      abortRef.current?.abort();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (overviewRefreshTimerRef.current) window.clearTimeout(overviewRefreshTimerRef.current);
    };
  }, [token, fetchOverview, applyOverview, scheduleOverviewRefresh, TERMINAL_STATUSES, RUNNING_STATUSES]);

  const dispatchOrbitTask = async (
    taskType: string,
    title: string,
    payload: Record<string, unknown> = {}
  ) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/admin/orbit/tasks/dispatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ taskType, title, payload }),
      });
      const { data: json } = await parseApiResponse<any>(res);
      if (!res.ok || json?.status !== 'success') {
        throw new Error(json?.message || 'Task dispatch failed.');
      }
      setNotice({ type: 'info', text: `Dispatched "${title}" (${json.task?.taskId}). Live updates streaming.` });
      await fetchOverview();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Failed to dispatch task.' });
    } finally {
      setBusy(false);
    }
  };

  const activeQuestionBankTask = useMemo(
    () =>
      recentTasks.find(
        (t) =>
          t.departmentId === 'dept_question_bank' &&
          (RUNNING_STATUSES.has(t.status) || t.status === 'QUEUED' || t.status === 'CANCEL_REQUESTED')
      ) || null,
    [recentTasks, RUNNING_STATUSES]
  );

  const latestQuestionBankTask = useMemo(
    () =>
      recentTasks.find(
        (t) => t.departmentId === 'dept_question_bank' && t.taskType === 'question_bank_workflow'
      ) || null,
    [recentTasks]
  );

  const canStopQuestionBankPipeline = Boolean(
    activeQuestionBankTask &&
      (RUNNING_STATUSES.has(activeQuestionBankTask.status) || activeQuestionBankTask.status === 'QUEUED')
  );

  const canRetryFailedQuestionBankStage = Boolean(
    !canStopQuestionBankPipeline &&
      latestQuestionBankTask &&
      (latestQuestionBankTask.status === 'FAILED' || latestQuestionBankTask.status === 'TIMED_OUT')
  );

  const canResumeQuestionBankPipeline = Boolean(
    !canStopQuestionBankPipeline &&
      latestQuestionBankTask &&
      (latestQuestionBankTask.status === 'FAILED' ||
        latestQuestionBankTask.status === 'TIMED_OUT' ||
        latestQuestionBankTask.status === 'PAUSED' ||
        latestQuestionBankTask.status === 'CANCELLED')
  );

  const handleRetryFailedStage = useCallback(
    async (workflowOrTaskId: string) => {
      setBusy(true);
      setNotice(null);
      setLastCancelledSummary(null);
      try {
        const res = await apiFetch(
          `/api/admin/orbit/pipelines/${encodeURIComponent(workflowOrTaskId)}/retry-stage`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        const { data: json } = await parseApiResponse<any>(res);
        if (!res.ok || json?.status !== 'success') {
          throw new Error(json?.message || 'Failed to retry failed stage.');
        }
        setNotice({
          type: 'info',
          text: `Retrying failed stage on ${json.task?.linkedWorkflowId || workflowOrTaskId} — completed upstream agents preserved.`,
        });
        await fetchOverview();
      } catch (err: any) {
        setNotice({ type: 'err', text: err?.message || 'Failed to retry stage.' });
      } finally {
        setBusy(false);
      }
    },
    [token, fetchOverview]
  );

  const handleResumePipeline = useCallback(
    async (workflowOrTaskId: string) => {
      setBusy(true);
      setNotice(null);
      setLastCancelledSummary(null);
      try {
        const res = await apiFetch(
          `/api/admin/orbit/pipelines/${encodeURIComponent(workflowOrTaskId)}/resume`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        const { data: json } = await parseApiResponse<any>(res);
        if (!res.ok || json?.status !== 'success') {
          throw new Error(json?.message || 'Failed to resume pipeline.');
        }
        setNotice({
          type: 'info',
          text: `Resumed pipeline ${json.task?.linkedWorkflowId || workflowOrTaskId} from first incomplete stage.`,
        });
        await fetchOverview();
      } catch (err: any) {
        setNotice({ type: 'err', text: err?.message || 'Failed to resume pipeline.' });
      } finally {
        setBusy(false);
      }
    },
    [token, fetchOverview]
  );

  const handleSelectAgentCard = useCallback((ag: OrbitAgentRecord) => {
    setSelectedDeptId(ag.departmentId);
    setSelectedAgentId(ag.agentId);
  }, []);

  const handleRequestStopAgent = useCallback((ag: OrbitAgentRecord) => {
    setStopReason('');
    setStopModal({ mode: 'agent', agent: ag });
  }, []);

  const executeConfirmedStop = async () => {
    if (!stopModal) return;
    setStopping(true);
    setBusy(true);
    setNotice(null);
    const reasonText = stopReason.trim() || 'Stopped by administrator';
    try {
      if (stopModal.mode === 'pipeline') {
        const targetId = encodeURIComponent(stopModal.workflowId || 'active');
        const res = await apiFetch(`/api/admin/orbit/pipelines/${targetId}/stop`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ reason: reasonText }),
        });
        const { data: json } = await parseApiResponse<any>(res);
        if (!res.ok || json?.status !== 'success') {
          throw new Error(json?.message || 'Failed to stop pipeline.');
        }
        setLastCancelledSummary({
          workflowId: json.workflowId || null,
          taskId: json.taskId || null,
          reason: json.reason || reasonText,
          cancelledAt: json.cancelledAt || new Date().toISOString(),
          completedAgents: Array.isArray(json.completedAgents) ? json.completedAgents : [],
          cancelledAgents: Array.isArray(json.cancelledAgents) ? json.cancelledAgents : [],
          blockedAgents: Array.isArray(json.blockedAgents) ? json.blockedAgents : [],
        });
        setNotice({
          type: 'info',
          text: `PIPELINE STATUS: CANCELLED — ${json.reason || reasonText}.`,
        });
      } else {
        const ag = stopModal.agent;
        const res = await apiFetch(`/api/admin/orbit/agents/${ag.agentId}/stop`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ reason: reasonText }),
        });
        const { data: json } = await parseApiResponse<any>(res);
        if (!res.ok || json?.status !== 'success') {
          throw new Error(json?.message || `Failed to stop agent ${ag.code}.`);
        }
        setNotice({
          type: 'info',
          text: `Agent ${ag.code} (${ag.displayName}) stopped (${json.agentStatus || 'CANCELLED'}).`,
        });
      }
      setStopModal(null);
      setStopReason('');
      await fetchOverview();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Cancellation failed.' });
    } finally {
      setStopping(false);
      setBusy(false);
    }
  };

  const handlePauseToggle = useCallback(async (agent: OrbitAgentRecord) => {
    setBusy(true);
    setNotice(null);
    try {
      const action = agent.status === 'PAUSED' ? 'resume' : 'pause';
      const res = await apiFetch(`/api/admin/orbit/agents/${agent.agentId}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json } = await parseApiResponse<any>(res);
      if (!res.ok) throw new Error(json?.message || `Failed to ${action} agent.`);
      setNotice({ type: 'info', text: `Agent ${agent.code} (${agent.displayName}) ${action}d.` });
      await fetchOverview();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Agent state update failed.' });
    } finally {
      setBusy(false);
    }
  }, [token, fetchOverview]);

  const handleRetryTask = useCallback(async (taskId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/admin/orbit/tasks/${taskId}/retry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json } = await parseApiResponse<any>(res);
      if (!res.ok) throw new Error(json?.message || 'Failed to retry task.');
      setNotice({ type: 'info', text: `Retried task ${taskId}.` });
      await fetchOverview();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Retry failed.' });
    } finally {
      setBusy(false);
    }
  }, [token, fetchOverview]);

  const handleSaveConfig = async () => {
    if (!configDisplayName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/admin/orbit/agents/${configAgentId}/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ displayName: configDisplayName.trim() }),
      });
      const { data: json } = await parseApiResponse<any>(res);
      if (!res.ok) throw new Error(json?.message || 'Failed to save configuration.');
      setNotice({ type: 'info', text: `Updated configuration for ${configAgentId}.` });
      setConfigDisplayName('');
      await fetchOverview();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Config update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const selectedDepartment = useMemo(
    () => departments.find((d) => d.departmentId === selectedDeptId) || departments[0] || null,
    [departments, selectedDeptId]
  );

  const selectedAgent = useMemo(
    () => (selectedAgentId ? agents.find((a) => a.agentId === selectedAgentId) || null : null),
    [agents, selectedAgentId]
  );

  const renderSyllabusInputs = (showDuration = false) => (
    <div className="aorb-form-grid">
      <div className="aorb-field">
        <label>TNPSC Examination Group</label>
        <select
          value={cascade.groupId}
          onChange={(e) => cascade.handleGroupChange(e.target.value as GroupFilterValue)}
        >
          {TNPSC_GROUPS.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </div>
      <div className="aorb-field">
        <label>Subject</label>
        <select
          value={cascade.subjectId}
          onChange={(e) => cascade.handleSubjectChange(e.target.value)}
        >
          {cascade.availableSubjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="aorb-field">
        <label>Standard</label>
        <select
          value={cascade.currentClassId}
          onChange={(e) => cascade.handleStandardChange(Number(e.target.value))}
        >
          {cascade.availableStandards.map((std) => (
            <option key={std.id} value={std.id}>
              {std.label}
            </option>
          ))}
        </select>
      </div>
      <div className="aorb-field">
        <label>Unit</label>
        <select
          value={cascade.currentUnitId}
          onChange={(e) => cascade.handleUnitChange(Number(e.target.value))}
        >
          {cascade.availableUnits.map((u) => (
            <option key={u.id} value={u.id}>
              Unit {u.id}: {u.title}
            </option>
          ))}
        </select>
      </div>
      <div className="aorb-field">
        <label>Lesson</label>
        <select
          value={cascade.lessonTitle}
          onChange={(e) => cascade.handleLessonChange(e.target.value)}
        >
          <option value="">All / Auto-Select Lesson</option>
          {cascade.availableLessons.map((l) => (
            <option key={l.id} value={l.title}>
              {l.title}
            </option>
          ))}
        </select>
      </div>
      <div className="aorb-field">
        <label>Language</label>
        <select value={language} onChange={(e) => setLanguage(e.target.value as 'english' | 'tamil')}>
          <option value="english">English</option>
          <option value="tamil">Tamil</option>
        </select>
      </div>
      <div className="aorb-field">
        <label>Question Count</label>
        <input
          type="number"
          min={5}
          max={200}
          value={questionCount}
          onChange={(e) => setQuestionCount(Number(e.target.value) || 15)}
        />
      </div>
      {showDuration && (
        <div className="aorb-field">
          <label>Duration (Minutes)</label>
          <input
            type="number"
            min={15}
            max={180}
            value={durationMinutes}
            onChange={(e) => setDurationMinutes(Number(e.target.value) || 30)}
          />
        </div>
      )}
    </div>
  );

  const renderDepartmentSection = (deptId: OrbitDepartmentId, extraActions: React.ReactNode) => {
    const dept = departments.find((d) => d.departmentId === deptId);
    const deptAgents = agents.filter((a) => a.departmentId === deptId);
    const deptTasks = recentTasks.filter((t) => t.departmentId === deptId).slice(0, 8);
    if (!dept) return null;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div className="aorb-panel">
          <div className="aorb-panel-header">
            <div>
              <h3 className="aorb-panel-title">
                <span className="aorb-pill-dot" style={{ backgroundColor: dept.accentColor }} />
                {dept.name}
              </h3>
              <p className="aorb-topbar-sub">{dept.subtitle}</p>
            </div>
            <span className={`aorb-status-chip st-${dept.status.toLowerCase()}`}>{dept.status}</span>
          </div>

          <div className="aorb-kpi-strip">
            <div className="aorb-kpi-card">
              <span className="aorb-kpi-label">Team Agents</span>
              <span className="aorb-kpi-value">{dept.totalAgents}</span>
            </div>
            <div className="aorb-kpi-card cyan">
              <span className="aorb-kpi-label">Active Now</span>
              <span className="aorb-kpi-value">{dept.activeAgents}</span>
            </div>
            <div className="aorb-kpi-card amber">
              <span className="aorb-kpi-label">Staged / Pending</span>
              <span className="aorb-kpi-value">{dept.stagedContentCount}</span>
            </div>
            <div className="aorb-kpi-card green">
              <span className="aorb-kpi-label">Published</span>
              <span className="aorb-kpi-value">{dept.publishedContentCount}</span>
            </div>
          </div>

          <div>
            <div className="aorb-kpi-label" style={{ marginBottom: '0.4rem' }}>
              Department Pipeline Workflow
            </div>
            <div className="aorb-workflow-chain">
              {dept.workflowSteps.map((step, idx) => (
                <React.Fragment key={step}>
                  <span className="aorb-wf-step">{step}</span>
                  {idx < dept.workflowSteps.length - 1 && <span className="aorb-wf-arrow">→</span>}
                </React.Fragment>
              ))}
            </div>
          </div>

          {extraActions}
        </div>

        <div className="aorb-panel">
          <h3 className="aorb-panel-title">Internal Agent Roles ({deptAgents.length})</h3>
          <div className="aorb-agent-list">
            {deptAgents.map((ag) => (
              <OrbitAgentCard
                key={ag.agentId}
                agent={ag}
                variant="detailed"
                selected={selectedAgentId === ag.agentId}
                disabled={busy || stopping}
                onSelect={handleSelectAgentCard}
                onRequestStop={handleRequestStopAgent}
                onResume={handlePauseToggle}
                onRetryTask={handleRetryTask}
                onOpenApproval={() => onNavigate?.('/admin/question-bank')}
              />
            ))}
          </div>
        </div>

        {deptTasks.length > 0 && (
          <div className="aorb-panel">
            <h3 className="aorb-panel-title">Recent Department Tasks</h3>
            <div className="aorb-table-wrap">
              <table className="aorb-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Result / Error</th>
                  </tr>
                </thead>
                <tbody>
                  {deptTasks.map((t) => (
                    <tr key={t.taskId}>
                      <td>{t.title}</td>
                      <td>
                        <span className={`aorb-status-chip st-${t.status.toLowerCase()}`}>{t.status}</span>
                      </td>
                      <td>{new Date(t.startedAt).toLocaleString()}</td>
                      <td>
                        {t.errorMessage ? (
                          <span style={{ color: '#fca5a5' }}>{t.errorMessage}</span>
                        ) : t.resultSummary ? (
                          <code>{JSON.stringify(t.resultSummary)}</code>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <OrbitFullScreenLayout
      shellRef={shellRef}
      isFullScreen={isFullScreen}
      workspaceClassName={activeTab === 'overview' ? 'overview-mode' : ''}
      header={
        <OrbitTopHeader
          sseConnected={sseConnected}
          connectionLost={connectionLost}
          activeAgentsCount={metrics?.activeAgents ?? 0}
          adminUser={adminUser}
          isFullScreen={isFullScreen}
          onRefresh={() => void fetchOverview()}
          onToggleFullScreen={toggleFullScreenMode}
          onOpenMobileNav={() => setMobileNavOpen(true)}
        />
      }
      rightNavigation={
        <OrbitRightNavigation
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          collapsed={rightNavCollapsed}
          onToggleCollapse={toggleRightNav}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
          errorCount={errorLogs.length}
          activeAgentsCount={metrics?.activeAgents ?? 0}
          pendingApprovalsCount={metrics?.pendingApprovals ?? 0}
        />
      }
    >
      {notice && <div className={`aorb-notice ${notice.type === 'err' ? 'err' : ''}`}>{notice.text}</div>}

      {/* Compact Central Monitoring Panel (7 Required KPIs) */}
      <div className="aorb-kpi-strip">
        <div className="aorb-kpi-card">
          <span className="aorb-kpi-label">Total Agents</span>
          <span className="aorb-kpi-value">{metrics?.totalAgents ?? 21}</span>
        </div>
        <div className="aorb-kpi-card cyan">
          <span className="aorb-kpi-label">Active Agents</span>
          <span className="aorb-kpi-value">{metrics?.activeAgents ?? 0}</span>
        </div>
        <div className="aorb-kpi-card">
          <span className="aorb-kpi-label">Idle Agents</span>
          <span className="aorb-kpi-value">{metrics?.idleAgents ?? 0}</span>
        </div>
        <div className="aorb-kpi-card purple">
          <span className="aorb-kpi-label">Tasks In Progress</span>
          <span className="aorb-kpi-value">{metrics?.tasksInProgress ?? 0}</span>
        </div>
        <div className="aorb-kpi-card green">
          <span className="aorb-kpi-label">Completed Tasks</span>
          <span className="aorb-kpi-value">{metrics?.completedTasks ?? 0}</span>
        </div>
        <div className="aorb-kpi-card red">
          <span className="aorb-kpi-label">Failed Tasks</span>
          <span className="aorb-kpi-value">{metrics?.failedTasks ?? 0}</span>
        </div>
        <div className="aorb-kpi-card amber">
          <span className="aorb-kpi-label">Cancelled Tasks</span>
          <span className="aorb-kpi-value">{metrics?.cancelledTasks ?? 0}</span>
        </div>
        <div className="aorb-kpi-card amber">
          <span className="aorb-kpi-label">Pending Approvals</span>
          <span className="aorb-kpi-value">{metrics?.pendingApprovals ?? 0}</span>
        </div>
      </div>

      {/* TAB 1: ORBIT OVERVIEW (3D Space Scene + Interactive Island/Robot Inspector + Live Feed) */}
      {activeTab === 'overview' && (
        <>
          <Suspense
            fallback={
              <div className="aorb-stage-wrap" style={{ minHeight: 460, display: 'grid', placeItems: 'center' }}>
                <span style={{ color: '#7dd3fc' }}>Initializing 3D Space Orbit Environment…</span>
              </div>
            }
          >
            <ThreeAspirantOrbitScene
              departments={departments}
              agents={agents}
              selectedDepartmentId={selectedDeptId}
              selectedAgentId={selectedAgentId}
              connectionLost={connectionLost}
              onSelectDepartment={(deptId) => {
                setSelectedDeptId(deptId);
                setSelectedAgentId(null);
              }}
              onSelectAgent={(agentId) => {
                const found = agents.find((a) => a.agentId === agentId);
                if (found) setSelectedDeptId(found.departmentId);
                setSelectedAgentId(agentId);
              }}
            />
          </Suspense>

          <div className="aorb-lower-grid">
            {/* Interactive Department or Agent Details Panel */}
            <div className="aorb-panel aorb-bottom-panel">
              {selectedAgent ? (
                <>
                  <div className="aorb-panel-header">
                    <h3 className="aorb-panel-title">
                      <Cpu size={16} />
                      Agent Details · {selectedAgent.code} — {selectedAgent.displayName}
                    </h3>
                    <span className={`aorb-status-chip st-${selectedAgent.status.toLowerCase()}`}>
                      {selectedAgent.status}
                    </span>
                  </div>
                  <div className="aorb-panel-scroll">
                    <p className="aorb-agent-desc">{selectedAgent.roleDescription}</p>
                    <div className="aorb-agent-meta" style={{ marginTop: '0.45rem' }}>
                      <div><strong>Agent ID:</strong> <code>{selectedAgent.agentId}</code></div>
                      <div><strong>Department:</strong> {selectedAgent.departmentId}</div>
                      <div><strong>Assigned Task:</strong> {selectedAgent.currentTaskSummary || 'Idle — no active task'}</div>
                      <div><strong>Progress:</strong> {selectedAgent.progressPercent}%</div>
                      <div>
                        <strong>Last Active:</strong>{' '}
                        {selectedAgent.lastActiveAt ? new Date(selectedAgent.lastActiveAt).toLocaleString() : 'Never'}
                      </div>
                      {selectedAgent.lastError && (
                        <div style={{ color: '#fca5a5' }}>
                          <strong>Last Error:</strong> {selectedAgent.lastError}
                        </div>
                      )}
                    </div>
                    <div className="aorb-btn-row" style={{ marginTop: '0.55rem' }}>
                      {getAgentActionPolicy(selectedAgent.status).showStop && (
                        <button
                          type="button"
                          className="aorb-btn danger"
                          disabled={busy || stopping}
                          onClick={() => handleRequestStopAgent(selectedAgent)}
                        >
                          <Square size={14} /> STOP AGENT
                        </button>
                      )}
                      {getAgentActionPolicy(selectedAgent.status).showResume && (
                        <button
                          type="button"
                          className="aorb-btn"
                          disabled={busy}
                          onClick={() => void handlePauseToggle(selectedAgent)}
                        >
                          <Play size={14} /> Resume Agent
                        </button>
                      )}
                      {getAgentActionPolicy(selectedAgent.status).showRetry && selectedAgent.currentTaskId && (
                        <button
                          type="button"
                          className="aorb-btn"
                          disabled={busy}
                          onClick={() => void handleRetryTask(selectedAgent.currentTaskId!)}
                        >
                          <RotateCcw size={14} /> Retry Task
                        </button>
                      )}
                      <button
                        type="button"
                        className="aorb-btn"
                        onClick={() => setSelectedAgentId(null)}
                      >
                        Back to Department
                      </button>
                    </div>
                  </div>
                </>
              ) : selectedDepartment ? (
                <>
                  <div className="aorb-panel-header">
                    <div>
                      <h3 className="aorb-panel-title">
                        <span className="aorb-pill-dot" style={{ backgroundColor: selectedDepartment.accentColor }} />
                        {selectedDepartment.name}
                      </h3>
                      <p className="aorb-topbar-sub">{selectedDepartment.subtitle}</p>
                    </div>
                    <span className={`aorb-status-chip st-${selectedDepartment.status.toLowerCase()}`}>
                      {selectedDepartment.status}
                    </span>
                  </div>

                  <div className="aorb-panel-scroll">
                    <div className="aorb-workflow-chain" style={{ marginBottom: '0.55rem' }}>
                      {selectedDepartment.workflowSteps.map((step, idx) => (
                        <React.Fragment key={step}>
                          <span className="aorb-wf-step">{step}</span>
                          {idx < selectedDepartment.workflowSteps.length - 1 && (
                            <span className="aorb-wf-arrow">→</span>
                          )}
                        </React.Fragment>
                      ))}
                    </div>

                    <div className="aorb-agent-list">
                      {agents
                        .filter((a) => a.departmentId === selectedDepartment.departmentId)
                        .map((ag) => (
                          <OrbitAgentCard
                            key={ag.agentId}
                            agent={ag}
                            variant="compact"
                            selected={selectedAgentId === ag.agentId}
                            disabled={busy || stopping}
                            onSelect={handleSelectAgentCard}
                            onRequestStop={handleRequestStopAgent}
                            onResume={handlePauseToggle}
                            onRetryTask={handleRetryTask}
                          />
                        ))}
                    </div>
                  </div>
                </>
              ) : (
                <p className="aorb-agent-desc">Select any floating island or robot to inspect real-time status.</p>
              )}
            </div>

            {/* Live Task Activity Panel */}
            <div className="aorb-panel aorb-bottom-panel">
              <div className="aorb-panel-header">
                <h3 className="aorb-panel-title">
                  <Activity size={16} />
                  Live Task Activity Feed
                </h3>
                <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>Real Backend Events</span>
              </div>
              <div className="aorb-log-list aorb-panel-scroll">
                {recentLogs.length === 0 ? (
                  <p className="aorb-agent-desc">
                    No activity events recorded yet. Dispatch a real department workflow to begin live telemetry.
                  </p>
                ) : (
                  recentLogs.map((log) => (
                    <div key={log.id} className={`aorb-log-item lv-${log.level}`}>
                      <div className="aorb-log-meta">
                        <span>
                          <strong>{log.agentId}</strong> · {log.eventType}
                        </span>
                        <span>{new Date(log.createdAt).toLocaleTimeString()}</span>
                      </div>
                      <div>{log.message}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* TAB 2: QUESTION BANK TEAM */}
      {activeTab === 'question-bank' &&
        renderDepartmentSection(
          'dept_question_bank',
          <>
            {renderSyllabusInputs(false)}
            <div className="aorb-btn-row">
              <button
                type="button"
                className="aorb-btn primary"
                disabled={busy || canStopQuestionBankPipeline}
                onClick={() => {
                  setLastCancelledSummary(null);
                  void dispatchOrbitTask(
                    'question_bank_workflow',
                    `Generate ${questionCount} MCQs — ${cascade.effectiveGroupId.toUpperCase()} Std ${cascade.currentClassId} ${cascade.selectedSubjectObj?.name || cascade.currentSubjectId}`,
                    {
                      category: cascade.effectiveGroupId,
                      subject: cascade.selectedSubjectObj?.name || cascade.currentSubjectId,
                      standard: cascade.currentClassId,
                      unit: cascade.currentUnitId,
                      lesson: cascade.currentLessonTitle || cascade.availableLessons[0]?.title || 'Lesson 1',
                      language,
                      questionCount,
                    }
                  );
                }}
              >
                <Play size={14} /> Launch Full MCQ Pipeline (A1 → A5)
              </button>
              {canStopQuestionBankPipeline && activeQuestionBankTask && (
                <button
                  type="button"
                  className="aorb-btn danger"
                  disabled={stopping}
                  onClick={() => {
                    setStopReason('');
                    setStopModal({
                      mode: 'pipeline',
                      workflowId: activeQuestionBankTask.linkedWorkflowId || activeQuestionBankTask.taskId,
                      title: activeQuestionBankTask.title || 'Active Question Bank MCQ Pipeline',
                    });
                  }}
                >
                  <Square size={14} /> {stopping ? 'STOPPING…' : 'STOP PIPELINE'}
                </button>
              )}
              {canRetryFailedQuestionBankStage && latestQuestionBankTask && (
                <button
                  type="button"
                  className="aorb-btn"
                  disabled={busy}
                  onClick={() =>
                    void handleRetryFailedStage(
                      latestQuestionBankTask.linkedWorkflowId || latestQuestionBankTask.taskId
                    )
                  }
                >
                  <RotateCcw size={14} /> Retry Failed Stage
                </button>
              )}
              {canResumeQuestionBankPipeline && latestQuestionBankTask && (
                <button
                  type="button"
                  className="aorb-btn"
                  disabled={busy}
                  onClick={() =>
                    void handleResumePipeline(
                      latestQuestionBankTask.linkedWorkflowId || latestQuestionBankTask.taskId
                    )
                  }
                >
                  <Play size={14} /> Resume Pipeline
                </button>
              )}
              <button
                type="button"
                className="aorb-btn"
                disabled={busy}
                onClick={() =>
                  void dispatchOrbitTask(
                    'question_bank_audit',
                    'Audit Staged MCQs (Quality & Duplicate Detection)',
                    { limit: 100 }
                  )
                }
              >
                <ShieldCheck size={14} /> Run QA & Duplicate Audit (A3 + A4)
              </button>
              {onNavigate && (
                <button
                  type="button"
                  className="aorb-btn"
                  onClick={() => onNavigate('/admin/question-bank')}
                >
                  <ExternalLink size={14} /> Open Question Bank Staging Approval
                </button>
              )}
            </div>
            {lastCancelledSummary && latestQuestionBankTask?.status === 'CANCELLED' && (
              <div className="aorb-cancel-banner" role="status">
                <div className="aorb-cancel-banner-head">
                  <AlertTriangle size={15} />
                  <strong>PIPELINE STATUS: CANCELLED</strong>
                  <span>{new Date(lastCancelledSummary.cancelledAt).toLocaleTimeString()}</span>
                </div>
                <div className="aorb-cancel-banner-meta">
                  <span><strong>Reason:</strong> {lastCancelledSummary.reason}</span>
                  <span><strong>Completed:</strong> {lastCancelledSummary.completedAgents.join(', ') || 'None'}</span>
                  <span><strong>Cancelled:</strong> {lastCancelledSummary.cancelledAgents.join(', ') || 'None'}</span>
                  <span><strong>Blocked / Not Started:</strong> {lastCancelledSummary.blockedAgents.join(', ') || 'None'}</span>
                </div>
              </div>
            )}
          </>
        )}

      {/* TAB 3: STUDY NOTES TEAM */}
      {activeTab === 'study-notes' &&
        renderDepartmentSection(
          'dept_study_notes',
          <>
            {renderSyllabusInputs(false)}
            <div className="aorb-btn-row">
              <button
                type="button"
                className="aorb-btn primary"
                disabled={busy}
                onClick={() =>
                  void dispatchOrbitTask(
                    'study_notes_workflow',
                    `Generate Study Notes — Std ${cascade.currentClassId} ${cascade.selectedSubjectObj?.name || cascade.currentSubjectId}`,
                    {
                      category: cascade.effectiveGroupId,
                      subject: cascade.selectedSubjectObj?.name || cascade.currentSubjectId,
                      standard: cascade.currentClassId,
                      unit: cascade.currentUnitId,
                      lesson: cascade.currentLessonTitle || cascade.availableLessons[0]?.title || 'Lesson 1',
                      language,
                    }
                  )
                }
              >
                <Play size={14} /> Generate Textbook Study Notes (B1 → B5)
              </button>
              <button
                type="button"
                className="aorb-btn"
                disabled={busy}
                onClick={() =>
                  void dispatchOrbitTask('study_notes_audit', 'Audit Staged Study Notes Coverage & Sources')
                }
              >
                <ShieldCheck size={14} /> Verify Staged Notes (B4)
              </button>
              {onNavigate && (
                <button type="button" className="aorb-btn" onClick={() => onNavigate('/admin/study-notes')}>
                  <ExternalLink size={14} /> Open Study Notes Review
                </button>
              )}
            </div>
          </>
        )}

      {/* TAB 4: MOCK TEST TEAM */}
      {activeTab === 'mock-tests' &&
        renderDepartmentSection(
          'dept_mock_tests',
          <>
            {renderSyllabusInputs(true)}
            <div className="aorb-btn-row">
              <button
                type="button"
                className="aorb-btn primary"
                disabled={busy}
                onClick={() =>
                  void dispatchOrbitTask(
                    'mock_test_workflow',
                    `Assemble ${cascade.effectiveGroupId.toUpperCase()} ${cascade.selectedSubjectObj?.name || cascade.currentSubjectId} Mock Test (${questionCount} Qs)`,
                    {
                      category: cascade.effectiveGroupId,
                      subject: cascade.selectedSubjectObj?.name || cascade.currentSubjectId,
                      standard: cascade.currentClassId,
                      unit: cascade.currentUnitId,
                      questionCount,
                      durationMinutes,
                    }
                  )
                }
              >
                <Play size={14} /> Assemble & Validate Mock Test (C1 → C5)
              </button>
              <button
                type="button"
                className="aorb-btn"
                disabled={busy}
                onClick={() => void dispatchOrbitTask('mock_test_audit', 'Audit Draft Mock Tests')}
              >
                <ShieldCheck size={14} /> Run Exam Structure Review (C4)
              </button>
              {onNavigate && (
                <button type="button" className="aorb-btn" onClick={() => onNavigate('/admin/mock-tests')}>
                  <ExternalLink size={14} /> Open Mock Test Management
                </button>
              )}
            </div>
          </>
        )}

      {/* TAB 5: PREVIOUS YEAR PAPERS TEAM */}
      {activeTab === 'previous-papers' &&
        renderDepartmentSection(
          'dept_previous_papers',
          <div className="aorb-btn-row">
            <button
              type="button"
              className="aorb-btn primary"
              disabled={busy}
              onClick={() =>
                void dispatchOrbitTask(
                  'previous_papers_audit',
                  'Audit Authentic Previous Year Papers (OCR & Organization)'
                )
              }
            >
              <ShieldCheck size={14} /> Audit Uploaded Papers & OCR Flags (D1 → D4)
            </button>
            {onNavigate && (
              <button
                type="button"
                className="aorb-btn"
                onClick={() => onNavigate('/admin/previous-year-papers')}
              >
                <ExternalLink size={14} /> Upload / Review Source PDFs
              </button>
            )}
          </div>
        )}

      {/* TAB 6: WORKFLOW MONITORING */}
      {activeTab === 'workflow-monitoring' && (
        <div className="aorb-panel">
          <h3 className="aorb-panel-title">Live PostgreSQL Content & Staging Telemetry</h3>
          <div className="aorb-kpi-strip">
            <div className="aorb-kpi-card">
              <span className="aorb-kpi-label">Questions Total</span>
              <span className="aorb-kpi-value">{metrics?.questionsTotal ?? 0}</span>
            </div>
            <div className="aorb-kpi-card amber">
              <span className="aorb-kpi-label">Questions Staged</span>
              <span className="aorb-kpi-value">{metrics?.questionsStaging ?? 0}</span>
            </div>
            <div className="aorb-kpi-card green">
              <span className="aorb-kpi-label">Questions Published</span>
              <span className="aorb-kpi-value">{metrics?.questionsPublished ?? 0}</span>
            </div>
            <div className="aorb-kpi-card">
              <span className="aorb-kpi-label">Study Notes Staged</span>
              <span className="aorb-kpi-value">{metrics?.notesStaging ?? 0}</span>
            </div>
            <div className="aorb-kpi-card green">
              <span className="aorb-kpi-label">Study Notes Published</span>
              <span className="aorb-kpi-value">{metrics?.notesPublished ?? 0}</span>
            </div>
            <div className="aorb-kpi-card amber">
              <span className="aorb-kpi-label">Mock Tests Draft</span>
              <span className="aorb-kpi-value">{metrics?.mockTestsDraft ?? 0}</span>
            </div>
            <div className="aorb-kpi-card green">
              <span className="aorb-kpi-label">Mock Tests Published</span>
              <span className="aorb-kpi-value">{metrics?.mockTestsPublished ?? 0}</span>
            </div>
            <div className="aorb-kpi-card cyan">
              <span className="aorb-kpi-label">Authentic Papers</span>
              <span className="aorb-kpi-value">{metrics?.previousPapersTotal ?? 0}</span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: TASK HISTORY */}
      {activeTab === 'task-history' && (
        <div className="aorb-panel">
          <h3 className="aorb-panel-title">Persisted Orbit Task History ({recentTasks.length})</h3>
          <div className="aorb-table-wrap">
            <table className="aorb-table">
              <thead>
                <tr>
                  <th>Task ID</th>
                  <th>Department</th>
                  <th>Title</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Started</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {recentTasks.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ color: '#94a3b8' }}>
                      No Orbit tasks dispatched yet.
                    </td>
                  </tr>
                ) : (
                  recentTasks.map((t) => (
                    <tr key={t.taskId}>
                      <td><code>{t.taskId.slice(0, 16)}</code></td>
                      <td>{t.departmentId}</td>
                      <td>{t.title}</td>
                      <td>
                        <span className={`aorb-status-chip st-${t.status.toLowerCase()}`}>{t.status}</span>
                      </td>
                      <td>{t.progressPercent}%</td>
                      <td>{new Date(t.startedAt).toLocaleString()}</td>
                      <td>
                        {t.status === 'FAILED' && (
                          <button
                            type="button"
                            className="aorb-mini-btn"
                            disabled={busy}
                            onClick={() => void handleRetryTask(t.taskId)}
                          >
                            <RotateCcw size={12} /> Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 8: ERROR LOGS */}
      {activeTab === 'error-logs' && (
        <div className="aorb-panel">
          <h3 className="aorb-panel-title">Orbit Error & Failure Logs ({errorLogs.length})</h3>
          <div className="aorb-log-list">
            {errorLogs.length === 0 ? (
              <p className="aorb-agent-desc">Zero error logs recorded across all departments.</p>
            ) : (
              errorLogs.map((log) => (
                <div key={log.id} className="aorb-log-item lv-error">
                  <div className="aorb-log-meta">
                    <span>
                      <strong>{log.agentId}</strong> ({log.departmentId}) · {log.eventType}
                    </span>
                    <span>{new Date(log.createdAt).toLocaleString()}</span>
                  </div>
                  <div>{log.message}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 9: AGENT CONFIGURATION */}
      {activeTab === 'agent-config' && (
        <div className="aorb-panel">
          <h3 className="aorb-panel-title">Agent Configuration & Controls</h3>
          <div className="aorb-form-grid">
            <div className="aorb-field">
              <label>Select Agent (21 Total)</label>
              <select
                value={configAgentId}
                onChange={(e) => setConfigAgentId(e.target.value as OrbitAgentId)}
              >
                {agents.map((ag) => (
                  <option key={ag.agentId} value={ag.agentId}>
                    [{ag.code}] {ag.displayName} ({ag.departmentId})
                  </option>
                ))}
              </select>
            </div>
            <div className="aorb-field">
              <label>Custom Display Name</label>
              <input
                type="text"
                placeholder="Enter updated display name..."
                value={configDisplayName}
                onChange={(e) => setConfigDisplayName(e.target.value)}
              />
            </div>
          </div>
          <div className="aorb-btn-row">
            <button
              type="button"
              className="aorb-btn primary"
              disabled={busy || !configDisplayName.trim()}
              onClick={() => void handleSaveConfig()}
            >
              Save Agent Configuration
            </button>
          </div>
        </div>
      )}
      {/* Cancellation Confirmation Modal */}
      {stopModal && (
        <div className="aorb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm Cancellation">
          <div className="aorb-modal-card">
            <div className="aorb-modal-head">
              <AlertTriangle size={18} color="#f87171" />
              <h3>
                {stopModal.mode === 'pipeline'
                  ? 'Stop Active Pipeline?'
                  : `Stop Agent ${stopModal.agent.code} — ${stopModal.agent.displayName}?`}
              </h3>
            </div>
            <p className="aorb-modal-desc">
              {stopModal.mode === 'pipeline'
                ? `This will immediately cancel "${stopModal.title}", stop running backend work, preserve already completed agent outputs, and block unstarted downstream stages.`
                : `This will cancel only ${stopModal.agent.code} (${stopModal.agent.displayName}), preserve upstream completed work, and block dependent downstream agents from starting.`}
            </p>
            <div className="aorb-field">
              <label>Cancellation Reason (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Incorrect syllabus unit selected, pausing generation..."
                value={stopReason}
                onChange={(e) => setStopReason(e.target.value)}
                disabled={stopping}
              />
            </div>
            <div className="aorb-btn-row" style={{ justifyContent: 'flex-end', marginTop: '0.85rem' }}>
              <button
                type="button"
                className="aorb-btn"
                disabled={stopping}
                onClick={() => {
                  setStopModal(null);
                  setStopReason('');
                }}
              >
                Keep Running
              </button>
              <button
                type="button"
                className="aorb-btn danger"
                disabled={stopping}
                onClick={() => void executeConfirmedStop()}
              >
                <Square size={14} /> {stopping ? 'Stopping…' : 'Confirm Stop'}
              </button>
            </div>
          </div>
        </div>
      )}
    </OrbitFullScreenLayout>
  );
};

export default AiAspirantOrbit;
