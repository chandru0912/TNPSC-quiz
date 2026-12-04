import React from 'react';
import { Play, RotateCcw, Square } from 'lucide-react';
import type { OrbitAgentId, OrbitAgentStatus, OrbitDepartmentId } from '../ThreeAspirantOrbitScene';

export interface OrbitAgentCardData {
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
  executionId?: string | null;
  durationMs?: number | null;
  cancellationReason?: string | null;
  cancelledAt?: string | null;
  lastError: string | null;
  completedTasksCount: number;
  failedTasksCount: number;
  config: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
  lastActiveAt: string | null;
  updatedAt: string;
}

export interface AgentActionPolicy {
  showStop: boolean;
  showResume: boolean;
  showRetry: boolean;
  showApproval: boolean;
  badgeLabel: string;
}

/**
 * Single normalized status -> action button policy.
 * Guarantees no conflicting badges and buttons:
 * - COMPLETED / IDLE / QUEUED / CANCELLED / BLOCKED -> NO STOP, NO PAUSE
 * - PROCESSING / WORKING / VERIFYING / STAGING / PUBLISHING -> STOP only
 * - PAUSED -> RESUME only
 * - FAILED / TIMED_OUT -> RETRY only (when a taskId is present)
 * - WAITING_FOR_APPROVAL -> WAITING FOR APPROVAL badge + Approval action
 */
export function getAgentActionPolicy(status: OrbitAgentStatus): AgentActionPolicy {
  switch (status) {
    case 'PROCESSING':
    case 'WORKING':
    case 'VERIFYING':
    case 'STAGING':
    case 'PUBLISHING':
      return {
        showStop: true,
        showResume: false,
        showRetry: false,
        showApproval: false,
        badgeLabel: status,
      };
    case 'PAUSED':
      return {
        showStop: false,
        showResume: true,
        showRetry: false,
        showApproval: false,
        badgeLabel: 'PAUSED',
      };
    case 'FAILED':
    case 'TIMED_OUT':
      return {
        showStop: false,
        showResume: false,
        showRetry: true,
        showApproval: false,
        badgeLabel: status === 'TIMED_OUT' ? 'TIMED OUT' : 'FAILED',
      };
    case 'WAITING_FOR_APPROVAL':
      return {
        showStop: false,
        showResume: false,
        showRetry: false,
        showApproval: true,
        badgeLabel: 'WAITING FOR APPROVAL',
      };
    case 'CANCEL_REQUESTED':
      return {
        showStop: false,
        showResume: false,
        showRetry: false,
        showApproval: false,
        badgeLabel: 'STOPPING',
      };
    default:
      // COMPLETED, QUEUED, IDLE, CANCELLED, BLOCKED
      return {
        showStop: false,
        showResume: false,
        showRetry: false,
        showApproval: false,
        badgeLabel: status,
      };
  }
}

export function formatAgentDuration(ms?: number | null): string {
  if (typeof ms !== 'number' || ms <= 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${(secs % 60).toFixed(0)}s`;
}

interface OrbitAgentCardProps {
  agent: OrbitAgentCardData;
  variant: 'compact' | 'detailed';
  selected?: boolean;
  disabled?: boolean;
  onSelect: (agent: OrbitAgentCardData) => void;
  onRequestStop: (agent: OrbitAgentCardData) => void;
  onResume: (agent: OrbitAgentCardData) => void;
  onRetryTask?: (taskId: string) => void;
  onOpenApproval?: (agent: OrbitAgentCardData) => void;
}

export const OrbitAgentCard: React.FC<OrbitAgentCardProps> = React.memo(
  ({
    agent,
    variant,
    selected = false,
    disabled = false,
    onSelect,
    onRequestStop,
    onResume,
    onRetryTask,
    onOpenApproval,
  }) => {
    const policy = getAgentActionPolicy(agent.status);
    const summaryText =
      agent.status === 'CANCELLED' && agent.cancellationReason
        ? `Cancelled: ${agent.cancellationReason}`
        : agent.currentTaskSummary ||
          (variant === 'detailed'
            ? 'Standing by for Central Orchestrator task.'
            : agent.roleTitle);

    return (
      <div
        className={`aorb-agent-card aorb-agent-card-${variant} ${selected ? 'selected' : ''}`}
        onClick={() => onSelect(agent)}
      >
        {/* Row 1: Stable single-line title + fixed-width status badge (never wraps/clips) */}
        <div className="aorb-agent-card-top">
          <strong className="aorb-agent-title" title={`${agent.code} · ${agent.displayName}`}>
            {agent.code} · {agent.displayName}
          </strong>
          <span
            className={`aorb-status-chip aorb-status-chip-fixed st-${agent.status.toLowerCase()}`}
            title={agent.status}
          >
            {policy.badgeLabel}
          </span>
        </div>

        {/* Optional role description in detailed Department tab */}
        {variant === 'detailed' && (
          <p className="aorb-agent-desc aorb-agent-desc-clamp" title={agent.roleDescription}>
            {agent.roleDescription}
          </p>
        )}

        {/* Row 2: Fixed 2-line clamped summary (prevents vertical resize on text change) */}
        <div
          className={`aorb-agent-meta aorb-agent-meta-clamp ${
            agent.status === 'CANCELLED' ? 'is-cancelled' : ''
          }`}
          title={summaryText}
        >
          {summaryText}
        </div>

        {/* Row 3: Reserved fixed-height action footer (zero layout shift across all transitions) */}
        <div className="aorb-agent-card-footer">
          <span className="aorb-agent-stats">
            {variant === 'detailed'
              ? `Done: ${agent.completedTasksCount} · Fail: ${agent.failedTasksCount} · ${formatAgentDuration(agent.durationMs)}`
              : agent.durationMs
                ? `Dur: ${formatAgentDuration(agent.durationMs)}`
                : agent.roleTitle}
          </span>

          <div className="aorb-agent-action-slot">
            {policy.showStop && (
              <button
                type="button"
                className="aorb-mini-btn danger aorb-action-btn-fixed"
                disabled={disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  onRequestStop(agent);
                }}
              >
                <Square size={10} /> STOP
              </button>
            )}
            {policy.showResume && (
              <button
                type="button"
                className="aorb-mini-btn aorb-action-btn-fixed"
                disabled={disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  onResume(agent);
                }}
              >
                <Play size={10} /> RESUME
              </button>
            )}
            {policy.showRetry && agent.currentTaskId && onRetryTask && (
              <button
                type="button"
                className="aorb-mini-btn aorb-action-btn-fixed"
                disabled={disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  onRetryTask(agent.currentTaskId!);
                }}
              >
                <RotateCcw size={10} /> RETRY
              </button>
            )}
            {policy.showApproval && onOpenApproval && (
              <button
                type="button"
                className="aorb-mini-btn aorb-action-btn-fixed"
                disabled={disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenApproval(agent);
                }}
              >
                APPROVE
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
);

OrbitAgentCard.displayName = 'OrbitAgentCard';
