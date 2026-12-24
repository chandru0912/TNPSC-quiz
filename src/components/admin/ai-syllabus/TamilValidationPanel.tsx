import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Loader2,
  RefreshCw,
  Check,
  X,
  Edit3,
  BookOpen,
  ShieldCheck,
  SplitSquareHorizontal,
} from 'lucide-react';
import type { CanonicalUnitDraft } from './types';
import { apiFetch } from '../../../utils/api';

interface DiffSegment {
  type: 'equal' | 'removed' | 'added';
  text: string;
}

interface DetectedErrorItem {
  type: string;
  severity: 'critical' | 'major' | 'minor';
  original: string;
  suggestion: string;
  explanation: string;
}

export interface TamilStagingRow {
  id: number;
  record_type: string;
  record_id: string;
  exam_id: string | null;
  subject_id: string | null;
  standard_number: number | null;
  unit_number: number | null;
  unit_id: number | null;
  lesson_id: string | null;
  english_reference: string | null;
  original_tamil: string;
  corrected_tamil: string;
  diff_segments_json: DiffSegment[];
  detected_errors_json: DetectedErrorItem[];
  textbook_reference: string | null;
  ai_provider: string | null;
  ai_model: string | null;
  confidence_score: number;
  validation_status: string;
  admin_status: string;
  reviewed_by: string | null;
  validated_at: string;
}

interface ValidationMetrics {
  totalChecked: number;
  unitsChecked: number;
  topicsChecked: number;
  lessonsChecked: number;
  translationsChecked: number;
  spellingMistakesFound: number;
  correctionsSuggested: number;
  correctedCount: number;
  pendingReviewCount: number;
  rejectedCount: number;
  validationStatus: string;
}

interface DraftFinding {
  draftKey: string;
  recordType: string;
  unitIndex: number;
  unitTitle: string;
  lessonIndex?: number;
  lessonTitle?: string;
  topicIndex?: number;
  standardNumber?: number;
  result: {
    original_text: string;
    corrected_text: string;
    detected_errors: DetectedErrorItem[];
    confidence_score: number;
    validation_status: string;
    textbook_reference?: string | null;
    provider_used?: string;
    model_used?: string;
    diff_segments: DiffSegment[];
    needs_change: boolean;
  };
}

interface TamilValidationPanelProps {
  examId?: string;
  draftUnits?: CanonicalUnitDraft[];
  onApplyDraftFix?: (finding: DraftFinding, correctedText: string) => void;
  onBulkApplyDraftFixes?: (findings: DraftFinding[]) => void;
  onDatabaseUpdated?: () => void;
  compactMode?: boolean;
}

const RECORD_TYPE_LABELS: Record<string, string> = {
  unit_title: 'Unit Name',
  unit_description: 'Unit Description',
  unit_topic: 'Unit Topic',
  lesson_title: 'Lesson Name',
  lesson_description: 'Lesson Description',
  topic_name: 'Specific Topic',
  topic_description: 'Topic Description',
  translation_ta: 'Tamil Translation',
  draft_unit_title: 'Draft Unit Name',
  draft_unit_description: 'Draft Unit Description',
  draft_unit_topic: 'Draft Unit Topic',
  draft_lesson_title: 'Draft Lesson Name',
  draft_topic_name: 'Draft Topic Name',
};

export const TamilValidationPanel: React.FC<TamilValidationPanelProps> = ({
  examId: propExamId = 'all',
  draftUnits = [],
  onApplyDraftFix,
  onBulkApplyDraftFixes,
  onDatabaseUpdated,
  compactMode = false,
}) => {
  const [viewMode, setViewMode] = useState<'database' | 'draft'>(
    draftUnits.length > 0 && compactMode ? 'draft' : 'database'
  );
  const [filterExam, setFilterExam] = useState<string>(propExamId || 'all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [compareSideBySide, setCompareSideBySide] = useState<boolean>(true);

  const [rows, setRows] = useState<TamilStagingRow[]>([]);
  const [metrics, setMetrics] = useState<ValidationMetrics | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const [draftFindings, setDraftFindings] = useState<DraftFinding[]>([]);
  const [draftMetrics, setDraftMetrics] = useState<any | null>(null);

  const [loading, setLoading] = useState<boolean>(false);
  const [scanning, setScanning] = useState<boolean>(false);
  const [bulkBusy, setBulkBusy] = useState<boolean>(false);
  const [busyRowId, setBusyRowId] = useState<number | null>(null);
  const [editingRowId, setEditingRowId] = useState<number | null>(null);
  const [manualDraftText, setManualDraftText] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const fetchStaging = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterExam && filterExam !== 'all') qs.set('examId', filterExam);
      if (filterStatus && filterStatus !== 'all') qs.set('status', filterStatus);
      const res = await apiFetch(`/api/study-management/ai-import/tamil-validation/staging?${qs.toString()}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setRows(data.rows || []);
        setMetrics(data.metrics || null);
      }
    } catch (e: any) {
      setStatusBanner({ type: 'error', text: e?.message || 'Failed to load Tamil validation records.' });
    } finally {
      setLoading(false);
    }
  }, [filterExam, filterStatus]);

  useEffect(() => {
    fetchStaging();
  }, [fetchStaging]);

  const handleRunScan = async (useAi: boolean) => {
    setScanning(true);
    setStatusBanner(null);
    try {
      if (viewMode === 'draft' && draftUnits.length > 0) {
        const res = await apiFetch('/api/study-management/ai-import/tamil-validation/validate-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ examId: filterExam || 'group1', units: draftUnits, useAi }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || 'Draft Tamil validation failed.');
        setDraftFindings(data.findings || []);
        setDraftMetrics(data.metrics || null);
        setStatusBanner({
          type: 'success',
          text: `Checked ${data.findings?.length || 0} draft Tamil items (${data.metrics?.correctionsSuggested || 0} corrections suggested).`,
        });
      } else {
        const res = await apiFetch('/api/study-management/ai-import/tamil-validation/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            examId: filterExam,
            includeClean: false,
            useAi,
            limitPerCategory: 100,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || 'Tamil spelling scan failed.');
        setRows(data.rows || []);
        setMetrics(data.metrics || null);
        setStatusBanner({
          type: 'success',
          text: `${useAi ? 'NVIDIA NIM Two-Stage Validation' : 'Tamil Spelling Check'} scanned ${data.scanned?.total || 0} records: ${data.correctionsSuggested || 0} corrections suggested.`,
        });
      }
    } catch (err: any) {
      setStatusBanner({ type: 'error', text: err?.message || 'Validation failed.' });
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (compactMode && draftUnits.length > 0) {
      handleRunScan(false);
    }
  }, [compactMode, draftUnits.length]);

  const handleApproveRow = async (row: TamilStagingRow, overrideText?: string) => {
    setBusyRowId(row.id);
    setStatusBanner(null);
    try {
      const res = await apiFetch(`/api/study-management/ai-import/tamil-validation/${row.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(overrideText !== undefined ? { correctedText: overrideText } : {}),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Approval failed.');
      setEditingRowId(null);
      await fetchStaging();
      onDatabaseUpdated?.();
      setStatusBanner({
        type: 'success',
        text: `Approved & safely updated "${RECORD_TYPE_LABELS[row.record_type] || row.record_type}" #${row.record_id}.`,
      });
    } catch (err: any) {
      setStatusBanner({ type: 'error', text: err?.message || 'Could not approve correction.' });
    } finally {
      setBusyRowId(null);
    }
  };

  const handleRejectRow = async (row: TamilStagingRow) => {
    setBusyRowId(row.id);
    setStatusBanner(null);
    try {
      const res = await apiFetch(`/api/study-management/ai-import/tamil-validation/${row.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Rejected in Admin Tamil Validation review' }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Rejection failed.');
      await fetchStaging();
      setStatusBanner({ type: 'info', text: `Kept original Tamil text for #${row.record_id}.` });
    } catch (err: any) {
      setStatusBanner({ type: 'error', text: err?.message || 'Rejection failed.' });
    } finally {
      setBusyRowId(null);
    }
  };

  const handleRevalidateRow = async (row: TamilStagingRow, customText?: string) => {
    setBusyRowId(row.id);
    setStatusBanner(null);
    try {
      const res = await apiFetch(`/api/study-management/ai-import/tamil-validation/${row.id}/revalidate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(customText !== undefined ? { manualText: customText } : {}),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Revalidation failed.');
      if (data.row && customText !== undefined) {
        setManualDraftText(data.row.corrected_tamil || customText);
      }
      await fetchStaging();
      setStatusBanner({
        type: 'success',
        text: `Revalidated with ${data.row?.ai_model || 'NVIDIA NIM'} (${data.row?.confidence_score || 0}% confidence).`,
      });
    } catch (err: any) {
      setStatusBanner({ type: 'error', text: err?.message || 'Revalidation failed.' });
    } finally {
      setBusyRowId(null);
    }
  };

  const handleBulkApprove = async () => {
    const pendingRows = rows.filter((r) => r.admin_status === 'pending' && r.original_tamil !== r.corrected_tamil);
    const targetIds = selectedIds.size > 0 ? Array.from(selectedIds) : pendingRows.map((r) => r.id);
    if (targetIds.length === 0) {
      setStatusBanner({ type: 'info', text: 'No pending corrections selected for bulk approval.' });
      return;
    }
    setBulkBusy(true);
    setStatusBanner(null);
    try {
      const res = await apiFetch('/api/study-management/ai-import/tamil-validation/bulk-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: targetIds }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Bulk approval failed.');
      setSelectedIds(new Set());
      await fetchStaging();
      onDatabaseUpdated?.();
      setStatusBanner({
        type: 'success',
        text: `Bulk approved and safely published ${data.approvedCount} Tamil correction(s)${data.failed?.length ? ` (${data.failed.length} failed)` : ''}.`,
      });
    } catch (err: any) {
      setStatusBanner({ type: 'error', text: err?.message || 'Bulk approval failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const renderDiffText = (segments: DiffSegment[], side: 'left' | 'right', fallback: string) => {
    if (!Array.isArray(segments) || segments.length === 0) {
      return <span>{fallback}</span>;
    }
    return segments.map((seg, i) => {
      if (side === 'left' && seg.type === 'added') return null;
      if (side === 'right' && seg.type === 'removed') return null;
      if (seg.type === 'removed') {
        return (
          <mark
            key={i}
            style={{
              background: 'rgba(239, 68, 68, 0.28)',
              color: '#fecaca',
              textDecoration: 'line-through',
              padding: '0 3px',
              borderRadius: '3px',
            }}
          >
            {seg.text}
          </mark>
        );
      }
      if (seg.type === 'added') {
        return (
          <mark
            key={i}
            style={{
              background: 'rgba(16, 185, 129, 0.28)',
              color: '#a7f3d0',
              fontWeight: 700,
              padding: '0 3px',
              borderRadius: '3px',
            }}
          >
            {seg.text}
          </mark>
        );
      }
      return <span key={i}>{seg.text}</span>;
    });
  };

  const pendingActionableCount = rows.filter(
    (r) => r.admin_status === 'pending' && r.original_tamil !== r.corrected_tamil
  ).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Header & Controls */}
      <div
        style={{
          background: 'rgba(15, 23, 42, 0.85)',
          border: '1px solid rgba(168, 85, 247, 0.3)',
          borderRadius: '12px',
          padding: '1rem 1.15rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.85rem',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <ShieldCheck size={18} style={{ color: '#c084fc' }} />
            <div>
              <h4 style={{ margin: 0, fontSize: '0.95rem', color: '#f8fafc', fontWeight: 700 }}>
                Tamil Content Validation & Samacheer Kalvi Proofreader (NVIDIA NIM)
              </h4>
              <span style={{ fontSize: '0.73rem', color: '#94a3b8' }}>
                Preserves all English content, hierarchy IDs, Lesson Mappings & Question Bank links. Only approves validated Tamil corrections.
              </span>
            </div>
          </div>

          {draftUnits.length > 0 && (
            <div style={{ display: 'flex', gap: '0.35rem', background: 'rgba(30,41,59,0.7)', padding: '0.25rem', borderRadius: '8px' }}>
              <button
                type="button"
                onClick={() => setViewMode('draft')}
                className="asw-btn-ghost"
                style={{
                  padding: '0.3rem 0.65rem',
                  fontSize: '0.75rem',
                  background: viewMode === 'draft' ? 'rgba(99,102,241,0.3)' : 'transparent',
                  color: viewMode === 'draft' ? '#fff' : '#94a3b8',
                }}
              >
                Import Draft ({draftUnits.length} Units)
              </button>
              <button
                type="button"
                onClick={() => setViewMode('database')}
                className="asw-btn-ghost"
                style={{
                  padding: '0.3rem 0.65rem',
                  fontSize: '0.75rem',
                  background: viewMode === 'database' ? 'rgba(99,102,241,0.3)' : 'transparent',
                  color: viewMode === 'database' ? '#fff' : '#94a3b8',
                }}
              >
                Database Staging
              </button>
            </div>
          )}
        </div>

        {/* 7 Required Metrics */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.5rem' }}>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#38bdf8' }}>
              {viewMode === 'draft' ? draftMetrics?.unitsChecked ?? 0 : metrics?.unitsChecked ?? 0}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8' }}>Total Units Checked</div>
          </div>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#818cf8' }}>
              {viewMode === 'draft'
                ? (draftMetrics?.topicsChecked ?? 0) + (draftMetrics?.lessonsChecked ?? 0)
                : (metrics?.topicsChecked ?? 0) + (metrics?.lessonsChecked ?? 0) + (metrics?.translationsChecked ?? 0)}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8' }}>Total Topics Checked</div>
          </div>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#f87171' }}>
              {viewMode === 'draft' ? draftMetrics?.spellingMistakesFound ?? 0 : metrics?.spellingMistakesFound ?? 0}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8' }}>Spelling Mistakes Found</div>
          </div>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#fbbf24' }}>
              {viewMode === 'draft' ? draftMetrics?.correctionsSuggested ?? 0 : metrics?.correctionsSuggested ?? 0}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8' }}>Corrections Suggested</div>
          </div>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#34d399' }}>
              {viewMode === 'draft' ? draftMetrics?.cleanCount ?? 0 : metrics?.correctedCount ?? 0}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8' }}>Corrected Topics</div>
          </div>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#c084fc' }}>
              {viewMode === 'draft' ? draftMetrics?.pendingReviewCount ?? 0 : metrics?.pendingReviewCount ?? 0}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8' }}>Pending Review</div>
          </div>
          <div style={{ background: 'rgba(30, 41, 59, 0.65)', padding: '0.55rem', borderRadius: '8px', textAlign: 'center', border: '1px solid rgba(148,163,184,0.15)' }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#a7f3d0', marginTop: '0.2rem', textTransform: 'uppercase' }}>
              {viewMode === 'draft' ? draftMetrics?.validationStatus || 'pending' : metrics?.validationStatus || 'ready'}
            </div>
            <div style={{ fontSize: '0.67rem', color: '#94a3b8', marginTop: '0.15rem' }}>Validation Status</div>
          </div>
        </div>

        {/* Action Toolbar */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
            {viewMode === 'database' && (
              <>
                <select
                  value={filterExam}
                  onChange={(e) => setFilterExam(e.target.value)}
                  className="asw-select"
                  style={{ padding: '0.35rem 0.6rem', fontSize: '0.76rem', minWidth: '130px' }}
                >
                  <option value="all">All Groups</option>
                  <option value="group1">TNPSC Group 1</option>
                  <option value="group2">TNPSC Group 2</option>
                  <option value="group2a">TNPSC Group 2A</option>
                  <option value="group4">TNPSC Group 4</option>
                </select>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="asw-select"
                  style={{ padding: '0.35rem 0.6rem', fontSize: '0.76rem', minWidth: '130px' }}
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending Review</option>
                  <option value="published">Approved / Published</option>
                  <option value="rejected">Rejected</option>
                </select>
              </>
            )}

            <button
              type="button"
              onClick={() => handleRunScan(false)}
              disabled={scanning}
              className="asw-btn-ghost"
              style={{ padding: '0.4rem 0.75rem', fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: '0.35rem', borderColor: 'rgba(56,189,248,0.4)', color: '#7dd3fc' }}
            >
              {scanning ? <Loader2 size={14} className="spin-icon" /> : <RefreshCw size={14} />}
              <span>Check Tamil Spelling</span>
            </button>

            <button
              type="button"
              onClick={() => handleRunScan(true)}
              disabled={scanning}
              className="asw-btn-primary"
              style={{ padding: '0.4rem 0.8rem', fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: '0.35rem', background: 'linear-gradient(135deg,#7c3aed,#4f46e5)' }}
            >
              {scanning ? <Loader2 size={14} className="spin-icon" /> : <Sparkles size={14} />}
              <span>Auto Correct (NVIDIA NIM)</span>
            </button>

            <button
              type="button"
              onClick={() => setCompareSideBySide((v) => !v)}
              className="asw-btn-ghost"
              style={{ padding: '0.4rem 0.75rem', fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
            >
              <SplitSquareHorizontal size={14} />
              <span>{compareSideBySide ? 'Side-by-Side Compare: ON' : 'Compare Original and Corrected Text'}</span>
            </button>
          </div>

          {viewMode === 'database' ? (
            <button
              type="button"
              onClick={handleBulkApprove}
              disabled={bulkBusy || (pendingActionableCount === 0 && selectedIds.size === 0)}
              className="asw-btn-primary"
              style={{ padding: '0.4rem 0.85rem', fontSize: '0.76rem', background: '#10b981', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
            >
              {bulkBusy ? <Loader2 size={14} className="spin-icon" /> : <CheckCircle2 size={14} />}
              <span>
                Bulk Approve ({selectedIds.size > 0 ? `${selectedIds.size} Selected` : pendingActionableCount})
              </span>
            </button>
          ) : (
            onBulkApplyDraftFixes &&
            draftFindings.some((f) => f.result.needs_change) && (
              <button
                type="button"
                onClick={() => onBulkApplyDraftFixes(draftFindings.filter((f) => f.result.needs_change))}
                className="asw-btn-primary"
                style={{ padding: '0.4rem 0.85rem', fontSize: '0.76rem', background: '#10b981', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <CheckCircle2 size={14} />
                <span>Bulk Apply Draft Corrections</span>
              </button>
            )
          )}
        </div>

        {statusBanner && (
          <div
            style={{
              padding: '0.55rem 0.8rem',
              borderRadius: '8px',
              fontSize: '0.78rem',
              background:
                statusBanner.type === 'error'
                  ? 'rgba(239,68,68,0.15)'
                  : statusBanner.type === 'success'
                  ? 'rgba(16,185,129,0.15)'
                  : 'rgba(56,189,248,0.15)',
              color:
                statusBanner.type === 'error' ? '#fca5a5' : statusBanner.type === 'success' ? '#6ee7b7' : '#bae6fd',
              border: '1px solid rgba(148,163,184,0.2)',
            }}
          >
            {statusBanner.text}
          </div>
        )}
      </div>

      {/* Results List */}
      {viewMode === 'draft' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', maxHeight: compactMode ? '280px' : '420px', overflowY: 'auto' }}>
          {draftFindings.filter((f) => f.result.needs_change).length === 0 ? (
            <div style={{ padding: '1rem', textAlign: 'center', background: 'rgba(15,23,42,0.5)', borderRadius: '10px', color: '#94a3b8', fontSize: '0.82rem' }}>
              {draftFindings.length > 0
                ? '✓ All scanned Tamil draft items passed spelling & terminology validation.'
                : 'Click "Check Tamil Spelling" or "Auto Correct (NVIDIA NIM)" to validate draft Tamil units & topics.'}
            </div>
          ) : (
            draftFindings
              .filter((f) => f.result.needs_change)
              .map((f) => (
                <div
                  key={f.draftKey}
                  style={{
                    background: 'rgba(15,23,42,0.75)',
                    border: '1px solid rgba(251,191,36,0.35)',
                    borderRadius: '10px',
                    padding: '0.8rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.55rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#fbbf24' }}>
                      {RECORD_TYPE_LABELS[f.recordType] || f.recordType} • {f.unitTitle}
                      {f.standardNumber ? ` (Std ${f.standardNumber})` : ''}
                    </span>
                    {onApplyDraftFix && (
                      <button
                        type="button"
                        onClick={() => onApplyDraftFix(f, f.result.corrected_text)}
                        className="asw-btn-primary"
                        style={{ padding: '0.25rem 0.65rem', fontSize: '0.72rem', background: '#10b981' }}
                      >
                        Apply to Import Draft
                      </button>
                    )}
                  </div>
                  {compareSideBySide && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                      <div style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', borderRadius: '8px', padding: '0.55rem', fontSize: '0.8rem' }}>
                        <div style={{ fontSize: '0.66rem', color: '#fca5a5', fontWeight: 700, marginBottom: '0.25rem' }}>ORIGINAL TAMIL TEXT</div>
                        {renderDiffText(f.result.diff_segments, 'left', f.result.original_text)}
                      </div>
                      <div style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '8px', padding: '0.55rem', fontSize: '0.8rem' }}>
                        <div style={{ fontSize: '0.66rem', color: '#6ee7b7', fontWeight: 700, marginBottom: '0.25rem' }}>CORRECTED TAMIL TEXT</div>
                        {renderDiffText(f.result.diff_segments, 'right', f.result.corrected_text)}
                      </div>
                    </div>
                  )}
                </div>
              ))
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', maxHeight: compactMode ? '320px' : '460px', overflowY: 'auto' }}>
          {loading ? (
            <div style={{ padding: '1.5rem', textAlign: 'center', color: '#94a3b8' }}>
              <Loader2 size={18} className="spin-icon" /> Loading staged Tamil records...
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: '1.25rem', textAlign: 'center', background: 'rgba(15,23,42,0.55)', borderRadius: '10px', color: '#94a3b8', fontSize: '0.82rem' }}>
              No staged Tamil corrections yet. Click <strong>Check Tamil Spelling</strong> or <strong>Auto Correct (NVIDIA NIM)</strong> above to inspect your syllabus & translations safely.
            </div>
          ) : (
            rows.map((row) => {
              const isEditing = editingRowId === row.id;
              const isBusy = busyRowId === row.id;
              const isSelected = selectedIds.has(row.id);

              return (
                <div
                  key={row.id}
                  style={{
                    background: 'rgba(15, 23, 42, 0.8)',
                    border: `1px solid ${
                      row.admin_status === 'published'
                        ? 'rgba(16, 185, 129, 0.35)'
                        : row.admin_status === 'rejected'
                        ? 'rgba(148, 163, 184, 0.25)'
                        : 'rgba(251, 191, 36, 0.4)'
                    }`,
                    borderRadius: '10px',
                    padding: '0.85rem 1rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.6rem',
                  }}
                >
                  {/* Row Metadata Header */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {row.admin_status === 'pending' && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(row.id)) next.delete(row.id);
                              else next.add(row.id);
                              return next;
                            });
                          }}
                        />
                      )}
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '0.15rem 0.45rem', borderRadius: '5px', background: 'rgba(99,102,241,0.22)', color: '#a5b4fc' }}>
                        {RECORD_TYPE_LABELS[row.record_type] || row.record_type} #{row.record_id}
                      </span>
                      {row.exam_id && (
                        <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                          {row.exam_id.toUpperCase()} {row.subject_id ? `• ${row.subject_id}` : ''}{' '}
                          {row.standard_number ? `• Std ${row.standard_number}` : ''}
                        </span>
                      )}
                      {row.ai_model && (
                        <span style={{ fontSize: '0.68rem', color: '#c4b5fd', background: 'rgba(139,92,246,0.16)', padding: '0.12rem 0.4rem', borderRadius: '4px' }}>
                          {row.ai_model} ({row.confidence_score}%)
                        </span>
                      )}
                    </div>

                    <span
                      style={{
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        padding: '0.15rem 0.5rem',
                        borderRadius: '5px',
                        background:
                          row.admin_status === 'published'
                            ? 'rgba(16,185,129,0.2)'
                            : row.admin_status === 'rejected'
                            ? 'rgba(148,163,184,0.2)'
                            : 'rgba(245,158,11,0.2)',
                        color:
                          row.admin_status === 'published'
                            ? '#6ee7b7'
                            : row.admin_status === 'rejected'
                            ? '#cbd5e1'
                            : '#fcd34d',
                      }}
                    >
                      {row.admin_status}
                    </span>
                  </div>

                  {/* Read-only English Reference */}
                  {row.english_reference && (
                    <div style={{ fontSize: '0.74rem', color: '#cbd5e1', background: 'rgba(30,41,59,0.55)', padding: '0.35rem 0.6rem', borderRadius: '6px' }}>
                      <strong style={{ color: '#94a3b8' }}>English Source (Preserved):</strong> {row.english_reference}
                    </div>
                  )}

                  {/* Textbook Provenance */}
                  {row.textbook_reference && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.7rem', color: '#7dd3fc' }}>
                      <BookOpen size={12} />
                      <span>{row.textbook_reference}</span>
                    </div>
                  )}

                  {/* Side-by-Side Comparison or Manual Editor */}
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontSize: '0.72rem', color: '#fbbf24', fontWeight: 600 }}>
                        Edit Corrected Tamil Text Manually:
                      </label>
                      <textarea
                        value={manualDraftText}
                        onChange={(e) => setManualDraftText(e.target.value)}
                        rows={3}
                        className="asw-textarea"
                        style={{ width: '100%', fontSize: '0.86rem', padding: '0.55rem' }}
                      />
                      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => handleRevalidateRow(row, manualDraftText)}
                          disabled={isBusy}
                          className="asw-btn-ghost"
                          style={{ padding: '0.3rem 0.65rem', fontSize: '0.73rem' }}
                        >
                          Revalidate Edited Text
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApproveRow(row, manualDraftText)}
                          disabled={isBusy}
                          className="asw-btn-primary"
                          style={{ padding: '0.3rem 0.7rem', fontSize: '0.73rem', background: '#10b981' }}
                        >
                          Save & Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingRowId(null)}
                          className="asw-btn-ghost"
                          style={{ padding: '0.3rem 0.6rem', fontSize: '0.73rem' }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    compareSideBySide && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                        <div
                          style={{
                            background: 'rgba(239, 68, 68, 0.08)',
                            border: '1px solid rgba(239, 68, 68, 0.25)',
                            borderRadius: '8px',
                            padding: '0.6rem 0.75rem',
                            fontSize: '0.84rem',
                            lineHeight: 1.55,
                            color: '#f8fafc',
                          }}
                        >
                          <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#fca5a5', marginBottom: '0.3rem' }}>
                            LEFT: ORIGINAL TAMIL TEXT
                          </div>
                          {renderDiffText(row.diff_segments_json, 'left', row.original_tamil)}
                        </div>

                        <div
                          style={{
                            background: 'rgba(16, 185, 129, 0.08)',
                            border: '1px solid rgba(16, 185, 129, 0.28)',
                            borderRadius: '8px',
                            padding: '0.6rem 0.75rem',
                            fontSize: '0.84rem',
                            lineHeight: 1.55,
                            color: '#f8fafc',
                          }}
                        >
                          <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#6ee7b7', marginBottom: '0.3rem' }}>
                            RIGHT: CORRECTED TAMIL TEXT
                          </div>
                          {renderDiffText(row.diff_segments_json, 'right', row.corrected_tamil)}
                        </div>
                      </div>
                    )
                  )}

                  {/* Detected Error Explanations */}
                  {Array.isArray(row.detected_errors_json) && row.detected_errors_json.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                      {row.detected_errors_json.slice(0, 3).map((err, eIdx) => (
                        <div key={eIdx} style={{ fontSize: '0.71rem', color: '#fcd34d', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                          <AlertTriangle size={11} />
                          <span>[{err.type}] {err.explanation}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Row Actions */}
                  {!isEditing && (
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', paddingTop: '0.25rem' }}>
                      <button
                        type="button"
                        onClick={() => handleApproveRow(row)}
                        disabled={isBusy || row.admin_status === 'published'}
                        className="asw-btn-primary"
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.72rem', background: '#10b981', display: 'flex', alignItems: 'center', gap: '0.3rem' }}
                      >
                        {isBusy ? <Loader2 size={12} className="spin-icon" /> : <Check size={12} />}
                        <span>Approve Corrections</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRejectRow(row)}
                        disabled={isBusy || row.admin_status === 'rejected'}
                        className="asw-btn-ghost"
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.72rem', color: '#fca5a5', borderColor: 'rgba(239,68,68,0.35)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}
                      >
                        <X size={12} />
                        <span>Reject Corrections</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingRowId(row.id);
                          setManualDraftText(row.corrected_tamil);
                        }}
                        disabled={isBusy}
                        className="asw-btn-ghost"
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}
                      >
                        <Edit3 size={12} />
                        <span>Edit Manually</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRevalidateRow(row)}
                        disabled={isBusy}
                        className="asw-btn-ghost"
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}
                      >
                        <RefreshCw size={12} />
                        <span>Revalidate</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
