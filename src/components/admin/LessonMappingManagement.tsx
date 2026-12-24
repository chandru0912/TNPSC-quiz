import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Sparkles,
  BookOpen,
  Layers,
  Filter,
  PlayCircle,
  RotateCcw,
  ShieldCheck,
  Clock,
  SlidersHorizontal,
  FileText,
  Square,
} from 'lucide-react';
import { apiFetch, parseApiResponse } from '../../utils/api';

interface CandidateMatch {
  textbookId: number;
  bookName: string;
  lessonTitle: string;
  matchedPages?: number[];
  similarityScore: number;
  strategy: string;
  reason: string;
}

interface TextbookOption {
  id: number;
  standard: number;
  subject: string;
  medium: string;
  term: string | null;
  volume: string | null;
  book_name: string;
  content_rows: number;
}

interface LessonMappingItem {
  id: number;
  tnpsc_group: string;
  subject: string;
  tnpsc_unit: string;
  standard: number;
  medium: string;
  term: string | null;
  volume: string | null;
  syllabus_lesson_id: string | null;
  textbook_id: number | null;
  textbook_name: string | null;
  textbook_subject: string | null;
  textbook_indexing_status: string | null;
  lesson_number: string;
  lesson_title: string;
  matched_topics: string[];
  textbook_page_reference: string | null;
  source_page_start: number | null;
  source_page_end: number | null;
  matched_pages: number[];
  match_strategy: string;
  similarity_score: number;
  candidate_matches: CandidateMatch[];
  mapping_status: string;
  verification_status: string;
  failure_reason?: string | null;
  review_notes: string | null;
  reviewed_by: string | null;
  updated_at: string;
}

interface MappingStatistics {
  totalSyllabusTopics: number;
  totalSyllabusLessons: number;
  totalMappings: number;
  successfullyMapped: number;
  pendingMappings: number;
  failedMappings: number;
  manuallyVerified: number;
  autoVerified?: number;
  aiSuggested: number;
  unmappedLessons?: number;
  brokenReferences?: number;
  byGroup: Record<string, { total: number; mapped: number; pending: number; failed: number }>;
}

interface ExtractionProgressState {
  totalActivePdfs: number;
  extractedPdfs: number;
  pendingPdfs: number;
  blockingPendingPdfs: number;
  failedPdfs: number;
  totalExtractedPages: number;
  activeJob: {
    jobId: string;
    status: string;
    totalItems: number;
    processedItems: number;
    succeededItems: number;
    failedItems: number;
    summary?: {
      currentBookName?: string;
      pagesProcessed?: number;
      mappingsCompleted?: number;
      mappingsNeedsReview?: number;
      remainingPdfs?: number;
    };
  } | null;
}

interface LessonMappingManagementProps {
  token: string;
}

const GROUPS = [
  { value: 'all', label: 'All TNPSC Groups' },
  { value: 'group1', label: 'TNPSC Group 1' },
  { value: 'group2', label: 'TNPSC Group 2' },
  { value: 'group2a', label: 'TNPSC Group 2A' },
  { value: 'group4', label: 'TNPSC Group 4' },
];

const SUBJECTS = [
  { value: 'all', label: 'All Subjects' },
  { value: 'General Studies', label: 'General Studies' },
  { value: 'General Tamil', label: 'General Tamil' },
  { value: 'Aptitude', label: 'Aptitude & Mental Ability' },
  { value: 'General English', label: 'General English' },
];

const STANDARDS = ['all', '6', '7', '8', '9', '10', '11', '12'];
const MEDIUMS = ['all', 'English', 'Tamil'];
const TERMS = ['all', 'Term 1', 'Term 2', 'Term 3', 'Full Year', 'Volume 1', 'Volume 2'];
const STATUSES = [
  { value: 'all', label: 'All Statuses' },
  { value: 'FULLY MAPPED', label: 'Fully Mapped' },
  { value: 'PENDING_EXTRACTION', label: 'Pending Extraction' },
  { value: 'NEEDS_MANUAL_REVIEW', label: 'Needs Manual Review' },
  { value: 'FAILED', label: 'Failed' },
];
const VERIFICATION_STATUSES = [
  { value: 'all', label: 'All Verifications' },
  { value: 'MANUALLY_VERIFIED', label: 'Manually Verified' },
  { value: 'VERIFIED', label: 'Auto Verified' },
  { value: 'AI_SUGGESTED', label: 'AI-Suggested' },
  { value: 'PENDING_REVIEW', label: 'Pending Review' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'FAILED', label: 'Failed' },
];
const PAGE_SIZE = 50;

export const LessonMappingManagement: React.FC<LessonMappingManagementProps> = ({ token }) => {
  const [items, setItems] = useState<LessonMappingItem[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<MappingStatistics | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters
  const [group, setGroup] = useState('all');
  const [subject, setSubject] = useState('all');
  const [standard, setStandard] = useState('all');
  const [medium, setMedium] = useState('all');
  const [term, setTerm] = useState('all');
  const [unit, setUnit] = useState('');
  const [status, setStatus] = useState('all');
  const [verificationStatus, setVerificationStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);

  // Manual review / override editor modal state
  const [editingItem, setEditingItem] = useState<LessonMappingItem | null>(null);
  const [availableTextbooks, setAvailableTextbooks] = useState<TextbookOption[]>([]);
  const [overrideTextbookId, setOverrideTextbookId] = useState<string>('');
  const [overridePageStart, setOverridePageStart] = useState<string>('');
  const [overridePageEnd, setOverridePageEnd] = useState<string>('');
  const [overrideNotes, setOverrideNotes] = useState<string>('');
  const [extractionProgress, setExtractionProgress] = useState<ExtractionProgressState | null>(null);
  const stopExtractionRef = useRef(false);

  const fetchMappings = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (group !== 'all') qs.set('group', group);
      if (subject !== 'all') qs.set('subject', subject);
      if (standard !== 'all') qs.set('standard', standard);
      if (medium !== 'all') qs.set('medium', medium);
      if (term !== 'all') qs.set('term', term);
      if (unit.trim()) qs.set('unit', unit.trim());
      if (status !== 'all') qs.set('status', status);
      if (verificationStatus !== 'all') qs.set('verificationStatus', verificationStatus);
      if (search.trim()) qs.set('search', search.trim());
      qs.set('limit', String(PAGE_SIZE));
      qs.set('offset', String(offset));

      const [res, progRes] = await Promise.all([
        apiFetch(`/api/admin/lesson-mappings?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        apiFetch('/api/admin/lesson-mappings/extraction-progress', {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      const parsed = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(parsed.data?.message || 'Failed to load lesson mappings.');
      }
      setItems(Array.isArray(parsed.data?.items) ? parsed.data.items : []);
      setTotal(Number(parsed.data?.total || 0));
      setStats(parsed.data?.statistics || null);

      const progParsed = await parseApiResponse(progRes);
      if (progRes.ok && progParsed.data) {
        setExtractionProgress({
          totalActivePdfs: Number(progParsed.data.totalActivePdfs || 0),
          extractedPdfs: Number(progParsed.data.extractedPdfs || 0),
          pendingPdfs: Number(progParsed.data.pendingPdfs || 0),
          blockingPendingPdfs: Number(progParsed.data.blockingPendingPdfs || 0),
          failedPdfs: Number(progParsed.data.failedPdfs || 0),
          totalExtractedPages: Number(progParsed.data.totalExtractedPages || 0),
          activeJob: progParsed.data.activeJob || null,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to load lesson mappings.' });
    } finally {
      setLoading(false);
    }
  }, [token, group, subject, standard, medium, term, unit, status, verificationStatus, search, offset]);

  useEffect(() => {
    void fetchMappings();
  }, [fetchMappings]);

  const handleBulkValidate = async () => {
    setActionLoading('bulk');
    setBanner(null);
    try {
      const res = await apiFetch('/api/admin/lesson-mappings/bulk-validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          group: group !== 'all' ? group : undefined,
          subject: subject !== 'all' ? subject : undefined,
          standard: standard !== 'all' ? Number(standard) : undefined,
          medium: medium !== 'all' ? medium : 'all',
          limit: 150,
        }),
      });
      const parsed = await parseApiResponse(res);
      if (!res.ok) throw new Error(parsed.data?.message || 'Bulk validation failed.');
      const s = parsed.data?.summary || {};
      setBanner({
        type: 'success',
        text: `Bulk validation processed ${s.processed ?? 0} lessons: ${s.mapped ?? 0} mapped, ${s.pending ?? 0} pending/extraction, ${s.failed ?? 0} failed.`,
      });
      await fetchMappings();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Bulk validation failed.' });
    } finally {
      setActionLoading(null);
    }
  };

  const handleExtractPendingPdfs = async () => {
    stopExtractionRef.current = false;
    setActionLoading('extract');
    setBanner(null);
    let currentJobId: string | undefined =
      extractionProgress?.activeJob?.status === 'PROCESSING'
        ? extractionProgress.activeJob.jobId
        : undefined;
    let totalExtracted = 0;
    let totalPages = 0;
    let totalMapped = 0;

    try {
      while (!stopExtractionRef.current) {
        const res = await apiFetch('/api/admin/lesson-mappings/extract-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            mode: 'blocking_first',
            batchSize: 2,
            concurrency: 2,
            jobId: currentJobId,
            processAllPages: true,
          }),
        });
        const parsed = await parseApiResponse(res);
        if (!res.ok) throw new Error(parsed.data?.message || 'PDF extraction batch failed.');
        const r = parsed.data?.result || {};
        currentJobId = r.jobId || currentJobId;
        totalExtracted += Number(r.succeededPdfs || 0);
        totalPages += Number(r.pagesProcessed || 0);
        totalMapped += Number(r.mappingsCompleted || 0);

        setBanner({
          type: 'success',
          text: r.hasMore
            ? `Extracted ${totalExtracted} PDF(s) (${totalPages} pages, ${totalMapped} newly mapped). ${r.remainingPdfs ?? 0} unextracted PDF(s) remaining...`
            : `PDF extraction & re-mapping complete: ${totalExtracted} PDF(s), ${totalPages} pages processed, ${totalMapped} mappings completed.`,
        });
        await fetchMappings();
        if (!r.hasMore || Number(r.processedPdfs || 0) === 0) break;
      }
      if (stopExtractionRef.current) {
        setBanner({
          type: 'success',
          text: `Paused cleanly after extracting ${totalExtracted} PDF(s) (${totalPages} pages). Resume anytime with saved checkpoint.`,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'PDF extraction failed.' });
    } finally {
      setActionLoading(null);
    }
  };

  const handleReEvaluatePending = async () => {
    setActionLoading('reeval');
    setBanner(null);
    try {
      const res = await apiFetch('/api/admin/lesson-mappings/re-evaluate-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          group: group !== 'all' ? group : undefined,
          includeRetryableFailed: true,
          limit: 1500,
        }),
      });
      const parsed = await parseApiResponse(res);
      if (!res.ok) throw new Error(parsed.data?.message || 'Re-evaluation failed.');
      const s = parsed.data?.summary || {};
      setBanner({
        type: 'success',
        text: `Re-evaluated ${s.evaluated ?? 0} mapping(s): ${s.mapped ?? 0} fully mapped, ${s.needsReview ?? 0} moved to manual review, ${s.stillPending ?? 0} awaiting extraction.`,
      });
      await fetchMappings();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Re-evaluation failed.' });
    } finally {
      setActionLoading(null);
    }
  };

  const handleRerunFailed = async () => {
    setActionLoading('rerun');
    setBanner(null);
    try {
      const res = await apiFetch('/api/admin/lesson-mappings/rerun-failed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          group: group !== 'all' ? group : undefined,
          standard: standard !== 'all' ? Number(standard) : undefined,
          limit: 150,
        }),
      });
      const parsed = await parseApiResponse(res);
      if (!res.ok) throw new Error(parsed.data?.message || 'Failed to re-run mappings.');
      const s = parsed.data?.summary || {};
      setBanner({
        type: 'success',
        text: `Re-ran ${s.rerun ?? 0} mappings: ${s.resolved ?? 0} mapped, ${s.pending ?? 0} pending extraction/review, ${s.stillFailed ?? 0} still failed.`,
      });
      await fetchMappings();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to re-run mappings.' });
    } finally {
      setActionLoading(null);
    }
  };

  const openManualReview = async (item: LessonMappingItem) => {
    setEditingItem(item);
    setOverrideTextbookId(item.textbook_id ? String(item.textbook_id) : '');
    setOverridePageStart(item.source_page_start ? String(item.source_page_start) : '');
    setOverridePageEnd(item.source_page_end ? String(item.source_page_end) : '');
    setOverrideNotes(item.review_notes || '');
    try {
      const qs = new URLSearchParams({ standard: String(item.standard) });
      const res = await apiFetch(`/api/admin/lesson-mappings/textbooks?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const parsed = await parseApiResponse(res);
      if (res.ok && Array.isArray(parsed.data?.textbooks)) {
        setAvailableTextbooks(parsed.data.textbooks);
      } else {
        setAvailableTextbooks([]);
      }
    } catch {
      setAvailableTextbooks([]);
    }
  };

  const handleSaveManualOverride = async () => {
    if (!editingItem) return;
    if (!overrideTextbookId) {
      setBanner({ type: 'error', text: 'Select a valid Textbook from Textbook Management before saving.' });
      return;
    }
    setActionLoading(`approve-${editingItem.id}`);
    setBanner(null);
    try {
      const res = await apiFetch(`/api/admin/lesson-mappings/${editingItem.id}/approve`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          textbookId: Number(overrideTextbookId),
          sourcePageStart: overridePageStart ? Number(overridePageStart) : undefined,
          sourcePageEnd: overridePageEnd ? Number(overridePageEnd) : undefined,
          reviewNotes: overrideNotes.trim() || undefined,
        }),
      });
      const parsed = await parseApiResponse(res);
      if (!res.ok) throw new Error(parsed.data?.message || 'Manual verification failed.');
      setBanner({ type: 'success', text: `Mapping #${editingItem.id} updated and marked MANUALLY_VERIFIED.` });
      setEditingItem(null);
      await fetchMappings();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Manual verification failed.' });
    } finally {
      setActionLoading(null);
    }
  };

  const handleApprove = async (id: number) => {
    setActionLoading(`approve-${id}`);
    setBanner(null);
    try {
      const res = await apiFetch(`/api/admin/lesson-mappings/${id}/approve`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      });
      const parsed = await parseApiResponse(res);
      if (!res.ok) throw new Error(parsed.data?.message || 'Approval failed.');
      setBanner({ type: 'success', text: `Mapping #${id} approved and marked MANUALLY_VERIFIED.` });
      await fetchMappings();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Approval failed.' });
    } finally {
      setActionLoading(null);
    }
  };

  const handleReject = async (id: number) => {
    setActionLoading(`reject-${id}`);
    setBanner(null);
    try {
      const res = await apiFetch(`/api/admin/lesson-mappings/${id}/reject`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reviewNotes: 'Flagged for manual remapping from Admin Lesson Mapping Management.' }),
      });
      const parsed = await parseApiResponse(res);
      if (!res.ok) throw new Error(parsed.data?.message || 'Rejection failed.');
      setBanner({ type: 'success', text: `Mapping #${id} rejected and queued for manual review.` });
      await fetchMappings();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Rejection failed.' });
    } finally {
      setActionLoading(null);
    }
  };

  const badgeStyle = (st: string): React.CSSProperties => {
    const up = (st || '').toUpperCase();
    if (up === 'FULLY MAPPED' || up === 'VERIFIED' || up === 'MANUALLY_VERIFIED') {
      return { background: 'rgba(16,185,129,0.16)', color: '#6ee7b7', border: '1px solid rgba(16,185,129,0.35)' };
    }
    if (up === 'AI_SUGGESTED' || up === 'PENDING_EXTRACTION' || up === 'PENDING_REVIEW' || up === 'NEEDS_MANUAL_REVIEW') {
      return { background: 'rgba(245,158,11,0.16)', color: '#fcd34d', border: '1px solid rgba(245,158,11,0.35)' };
    }
    return { background: 'rgba(239,68,68,0.16)', color: '#fca5a5', border: '1px solid rgba(239,68,68,0.35)' };
  };

  const cardStyle: React.CSSProperties = {
    background: 'rgba(15, 23, 42, 0.72)',
    border: '1px solid rgba(148, 163, 184, 0.18)',
    borderRadius: '14px',
    padding: '1rem 1.15rem',
  };

  const selectStyle: React.CSSProperties = {
    background: 'rgba(15, 23, 42, 0.9)',
    border: '1px solid rgba(148, 163, 184, 0.25)',
    borderRadius: '8px',
    color: '#e2e8f0',
    padding: '0.5rem 0.7rem',
    fontSize: '0.84rem',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', color: '#e2e8f0' }}>
      {/* Header */}
      <div style={{ ...cardStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <Layers size={20} color="#38bdf8" />
            Unified TNPSC Lesson Mapping Management
          </h2>
          <p style={{ margin: '0.3rem 0 0', fontSize: '0.86rem', color: '#94a3b8' }}>
            Group 1, Group 2, Group 2A &amp; Group 4 • Exact, Normalized, Fuzzy &amp; Semantic Textbook Mapping Engine
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          {actionLoading === 'extract' ? (
            <button
              type="button"
              onClick={() => {
                stopExtractionRef.current = true;
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                padding: '0.55rem 0.95rem',
                borderRadius: '9px',
                border: '1px solid rgba(239,68,68,0.45)',
                background: 'rgba(239,68,68,0.2)',
                color: '#fca5a5',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '0.84rem',
              }}
            >
              <Square size={15} />
              Pause PDF Extraction
            </button>
          ) : (
            <button
              type="button"
              onClick={handleExtractPendingPdfs}
              disabled={actionLoading !== null}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                padding: '0.55rem 0.95rem',
                borderRadius: '9px',
                border: '1px solid rgba(16,185,129,0.45)',
                background: 'rgba(16,185,129,0.18)',
                color: '#6ee7b7',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '0.84rem',
              }}
            >
              <FileText size={16} />
              Extract Pending PDFs &amp; Re-Map
            </button>
          )}
          <button
            type="button"
            onClick={handleReEvaluatePending}
            disabled={actionLoading !== null}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              padding: '0.55rem 0.95rem',
              borderRadius: '9px',
              border: '1px solid rgba(168,85,247,0.45)',
              background: 'rgba(168,85,247,0.16)',
              color: '#d8b4fe',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.84rem',
            }}
          >
            <Sparkles size={16} />
            {actionLoading === 'reeval' ? 'Re-evaluating...' : 'Re-evaluate Pending'}
          </button>
          <button
            type="button"
            onClick={handleBulkValidate}
            disabled={actionLoading !== null}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              padding: '0.55rem 0.95rem',
              borderRadius: '9px',
              border: '1px solid rgba(56,189,248,0.45)',
              background: 'rgba(14,165,233,0.2)',
              color: '#7dd3fc',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.84rem',
            }}
          >
            <PlayCircle size={16} />
            {actionLoading === 'bulk' ? 'Validating...' : 'Bulk Validate & Map'}
          </button>
          <button
            type="button"
            onClick={handleRerunFailed}
            disabled={actionLoading !== null}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              padding: '0.55rem 0.95rem',
              borderRadius: '9px',
              border: '1px solid rgba(245,158,11,0.4)',
              background: 'rgba(245,158,11,0.14)',
              color: '#fcd34d',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.84rem',
            }}
          >
            <RotateCcw size={16} />
            {actionLoading === 'rerun' ? 'Re-running...' : 'Re-run Failed Mappings'}
          </button>
          <button
            type="button"
            onClick={() => void fetchMappings()}
            disabled={loading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              padding: '0.55rem 0.85rem',
              borderRadius: '9px',
              border: '1px solid rgba(148,163,184,0.28)',
              background: 'rgba(30,41,59,0.7)',
              color: '#cbd5e1',
              cursor: 'pointer',
              fontSize: '0.84rem',
            }}
          >
            <RefreshCw size={15} className={loading ? 'spinning' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          role="alert"
          style={{
            padding: '0.75rem 1rem',
            borderRadius: '10px',
            fontSize: '0.86rem',
            background: banner.type === 'success' ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.15)',
            border: banner.type === 'success' ? '1px solid rgba(16,185,129,0.35)' : '1px solid rgba(239,68,68,0.35)',
            color: banner.type === 'success' ? '#6ee7b7' : '#fca5a5',
          }}
        >
          {banner.text}
        </div>
      )}

      {/* Statistics KPI Grid */}
      {stats && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '0.85rem' }}>
          {[
            {
              label: 'Total Syllabus Topics',
              value: stats.totalSyllabusTopics,
              sub: `${stats.totalSyllabusLessons.toLocaleString()} lessons • ${stats.totalMappings.toLocaleString()} tracked`,
              icon: <BookOpen size={16} color="#38bdf8" />,
            },
            {
              label: 'Successfully Mapped',
              value: stats.successfullyMapped,
              sub: `${stats.autoVerified ?? 0} auto • ${stats.manuallyVerified} manual`,
              icon: <CheckCircle2 size={16} color="#34d399" />,
            },
            {
              label: 'Pending Mappings',
              value: stats.pendingMappings,
              sub: 'Awaiting extraction or review',
              icon: <Clock size={16} color="#fbbf24" />,
            },
            {
              label: 'Failed Mappings',
              value: stats.failedMappings,
              sub: stats.brokenReferences ? `${stats.brokenReferences} broken ref(s)` : 'Requires textbook or review',
              icon: <AlertTriangle size={16} color="#f87171" />,
            },
            {
              label: 'Manually Verified',
              value: stats.manuallyVerified,
              sub: 'Protected from overwrite',
              icon: <ShieldCheck size={16} color="#a78bfa" />,
            },
            {
              label: 'AI-Suggested',
              value: stats.aiSuggested,
              sub: 'Tagged across pending & mapped',
              icon: <Sparkles size={16} color="#22d3ee" />,
            },
          ].map((kpi) => (
            <div key={kpi.label} style={cardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#94a3b8', fontSize: '0.78rem' }}>
                <span>{kpi.label}</span>
                {kpi.icon}
              </div>
              <div style={{ marginTop: '0.45rem', fontSize: '1.45rem', fontWeight: 700, color: '#f8fafc' }}>
                {kpi.value.toLocaleString()}
              </div>
              <div style={{ marginTop: '0.2rem', fontSize: '0.72rem', color: '#64748b' }}>
                {kpi.sub}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Textbook PDF Extraction & Re-Mapping Progress */}
      {extractionProgress && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.86rem', fontWeight: 600, color: '#f8fafc' }}>
              <FileText size={16} color="#34d399" />
              Textbook PDF Extraction Coverage
            </div>
            <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', fontSize: '0.78rem', color: '#94a3b8' }}>
              <span>
                Completed PDFs: <strong style={{ color: '#6ee7b7' }}>{extractionProgress.extractedPdfs}</strong> / {extractionProgress.totalActivePdfs}
              </span>
              <span>
                Remaining PDFs: <strong style={{ color: '#fcd34d' }}>{extractionProgress.pendingPdfs}</strong> ({extractionProgress.blockingPendingPdfs} blocking mappings)
              </span>
              <span>
                Failed PDFs: <strong style={{ color: extractionProgress.failedPdfs > 0 ? '#fca5a5' : '#94a3b8' }}>{extractionProgress.failedPdfs}</strong>
              </span>
              <span>
                Extracted Pages: <strong style={{ color: '#7dd3fc' }}>{extractionProgress.totalExtractedPages.toLocaleString()}</strong>
              </span>
            </div>
          </div>
          <div style={{ height: '7px', borderRadius: '999px', background: 'rgba(148,163,184,0.16)', overflow: 'hidden' }}>
            <div
              style={{
                height: '100%',
                width: `${extractionProgress.totalActivePdfs > 0 ? Math.min(100, Math.round((extractionProgress.extractedPdfs / extractionProgress.totalActivePdfs) * 100)) : 0}%`,
                background: 'linear-gradient(90deg, #10b981, #38bdf8)',
                transition: 'width 0.3s ease',
              }}
            />
          </div>
          {extractionProgress.activeJob && (
            <div style={{ fontSize: '0.75rem', color: '#94a3b8', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
              <span>
                Job <code>{extractionProgress.activeJob.jobId}</code> ({extractionProgress.activeJob.status}): {extractionProgress.activeJob.processedItems}/{extractionProgress.activeJob.totalItems} PDFs processed ({extractionProgress.activeJob.succeededItems} ok, {extractionProgress.activeJob.failedItems} failed)
              </span>
              {extractionProgress.activeJob.summary?.currentBookName && (
                <span>Last/Current: {extractionProgress.activeJob.summary.currentBookName}</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Filter Bar */}
      <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.82rem', color: '#94a3b8', fontWeight: 600 }}>
          <Filter size={14} /> Filter Mappings
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.65rem' }}>
          <select value={group} onChange={(e) => { setGroup(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by TNPSC Group">
            {GROUPS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
          </select>
          <select value={subject} onChange={(e) => { setSubject(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by Subject">
            {SUBJECTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select value={standard} onChange={(e) => { setStandard(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by Standard">
            {STANDARDS.map((s) => <option key={s} value={s}>{s === 'all' ? 'All Standards (6–12)' : `Standard ${s}`}</option>)}
          </select>
          <select value={medium} onChange={(e) => { setMedium(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by Medium">
            {MEDIUMS.map((m) => <option key={m} value={m}>{m === 'all' ? 'All Mediums' : `${m} Medium`}</option>)}
          </select>
          <select value={term} onChange={(e) => { setTerm(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by Term or Volume">
            {TERMS.map((t) => <option key={t} value={t}>{t === 'all' ? 'All Terms / Volumes' : t}</option>)}
          </select>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by Status">
            {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select value={verificationStatus} onChange={(e) => { setVerificationStatus(e.target.value); setOffset(0); }} style={selectStyle} aria-label="Filter by Verification Status">
            {VERIFICATION_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <input
            type="text"
            value={unit}
            onChange={(e) => { setUnit(e.target.value); setOffset(0); }}
            placeholder="Filter by Unit..."
            style={selectStyle}
          />
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search size={14} style={{ position: 'absolute', left: '0.65rem', color: '#94a3b8' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setOffset(0); }}
              placeholder="Search lesson title..."
              style={{ ...selectStyle, paddingLeft: '2rem', width: '100%' }}
            />
          </div>
        </div>
      </div>

      {/* Mappings Table */}
      <div style={{ ...cardStyle, padding: 0, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid rgba(148,163,184,0.18)', textAlign: 'left', color: '#94a3b8' }}>
              <th style={{ padding: '0.85rem 1rem' }}>Group / Hierarchy</th>
              <th style={{ padding: '0.85rem 1rem' }}>Lesson &amp; Mapped Topics</th>
              <th style={{ padding: '0.85rem 1rem' }}>Textbook Source &amp; Pages</th>
              <th style={{ padding: '0.85rem 1rem' }}>Strategy / Score</th>
              <th style={{ padding: '0.85rem 1rem' }}>Status</th>
              <th style={{ padding: '0.85rem 1rem' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
                  {loading
                    ? 'Loading lesson mappings...'
                    : 'No lesson mappings match the current filters. Click "Bulk Validate & Map" to scan & map syllabus lessons.'}
                </td>
              </tr>
            ) : (
              items.map((item) => (
                <tr key={item.id} style={{ borderBottom: '1px solid rgba(148,163,184,0.1)' }}>
                  <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                    <div style={{ fontWeight: 700, color: '#7dd3fc', textTransform: 'uppercase' }}>{item.tnpsc_group}</div>
                    <div style={{ color: '#cbd5e1' }}>{item.subject}</div>
                    <div style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
                      Std {item.standard} • {item.medium} {item.term ? `• ${item.term}` : ''} {item.volume ? `• ${item.volume}` : ''}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.2rem' }}>{item.tnpsc_unit}</div>
                  </td>
                  <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top', maxWidth: '300px' }}>
                    <div style={{ fontWeight: 600, color: '#f8fafc' }}>
                      {item.lesson_number} — {item.lesson_title}
                    </div>
                    {Array.isArray(item.matched_topics) && item.matched_topics.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.35rem' }}>
                        {item.matched_topics.slice(0, 3).map((t, i) => (
                          <span
                            key={i}
                            style={{
                              fontSize: '0.72rem',
                              padding: '0.15rem 0.45rem',
                              borderRadius: '6px',
                              background: 'rgba(56,189,248,0.12)',
                              color: '#bae6fd',
                            }}
                          >
                            {t}
                          </span>
                        ))}
                        {item.matched_topics.length > 3 && (
                          <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>+{item.matched_topics.length - 3} more</span>
                        )}
                      </div>
                    )}
                    {(item.failure_reason || item.review_notes) && (
                      <div style={{ fontSize: '0.74rem', color: item.mapping_status === 'FAILED' ? '#fca5a5' : '#94a3b8', marginTop: '0.35rem' }}>
                        {item.failure_reason || item.review_notes}
                      </div>
                    )}
                    {Array.isArray(item.candidate_matches) && item.candidate_matches.length > 0 && (
                      <div style={{ fontSize: '0.72rem', color: '#38bdf8', marginTop: '0.3rem' }}>
                        {item.candidate_matches.length} candidate chapter match(es) — click Inspect to pick
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                    {item.textbook_id ? (
                      <>
                        <div style={{ fontWeight: 600, color: '#e2e8f0' }}>
                          #{item.textbook_id} {item.textbook_name || item.textbook_subject}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: '0.2rem' }}>
                          {item.source_page_start && item.source_page_end
                            ? `Pages ${item.source_page_start}–${item.source_page_end}`
                            : item.textbook_page_reference || 'PDF pages pending extraction'}
                        </div>
                      </>
                    ) : (
                      <span style={{ color: '#fca5a5', fontSize: '0.78rem' }}>No Textbook Linked</span>
                    )}
                  </td>
                  <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                    <div style={{ textTransform: 'capitalize', fontWeight: 600 }}>{item.match_strategy}</div>
                    <div style={{ fontSize: '0.76rem', color: '#94a3b8' }}>{Number(item.similarity_score || 0).toFixed(0)}% confidence</div>
                  </td>
                  <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', alignItems: 'flex-start' }}>
                      <span style={{ ...badgeStyle(item.mapping_status), padding: '0.18rem 0.5rem', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 600 }}>
                        {item.mapping_status}
                      </span>
                      <span style={{ ...badgeStyle(item.verification_status), padding: '0.15rem 0.45rem', borderRadius: '999px', fontSize: '0.7rem' }}>
                        {item.verification_status}
                      </span>
                    </div>
                  </td>
                  <td style={{ padding: '0.85rem 1rem', verticalAlign: 'top' }}>
                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => void openManualReview(item)}
                        disabled={actionLoading !== null}
                        title="Inspect Candidates / Override Textbook & Pages"
                        style={{
                          padding: '0.32rem 0.55rem',
                          borderRadius: '7px',
                          border: '1px solid rgba(56,189,248,0.4)',
                          background: 'rgba(56,189,248,0.14)',
                          color: '#7dd3fc',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.75rem',
                        }}
                      >
                        <SlidersHorizontal size={13} /> Inspect
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleApprove(item.id)}
                        disabled={!item.textbook_id || actionLoading !== null}
                        title="Approve & Mark Manually Verified"
                        style={{
                          padding: '0.32rem 0.55rem',
                          borderRadius: '7px',
                          border: '1px solid rgba(16,185,129,0.4)',
                          background: 'rgba(16,185,129,0.16)',
                          color: '#6ee7b7',
                          cursor: item.textbook_id ? 'pointer' : 'not-allowed',
                          opacity: item.textbook_id ? 1 : 0.45,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.75rem',
                        }}
                      >
                        <CheckCircle2 size={13} /> Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReject(item.id)}
                        disabled={actionLoading !== null}
                        title="Reject Mapping"
                        style={{
                          padding: '0.32rem 0.55rem',
                          borderRadius: '7px',
                          border: '1px solid rgba(239,68,68,0.4)',
                          background: 'rgba(239,68,68,0.14)',
                          color: '#fca5a5',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.75rem',
                        }}
                      >
                        <XCircle size={13} /> Reject
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        {total > 0 && (
          <div style={{ padding: '0.75rem 1rem', fontSize: '0.78rem', color: '#94a3b8', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <span>
              Showing {offset + 1}–{Math.min(offset + items.length, total)} of {total.toLocaleString()} mappings
            </span>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                type="button"
                disabled={offset === 0 || loading}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                style={{ ...selectStyle, cursor: offset === 0 ? 'not-allowed' : 'pointer', opacity: offset === 0 ? 0.45 : 1, padding: '0.32rem 0.7rem' }}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={offset + items.length >= total || loading}
                onClick={() => setOffset((o) => o + PAGE_SIZE)}
                style={{ ...selectStyle, cursor: offset + items.length >= total ? 'not-allowed' : 'pointer', opacity: offset + items.length >= total ? 0.45 : 1, padding: '0.32rem 0.7rem' }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Manual Review & Override Modal */}
      {editingItem && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '1rem',
          }}
        >
          <div style={{ ...cardStyle, width: '100%', maxWidth: '640px', maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#f8fafc' }}>
                  Manual Verification — #{editingItem.id} ({editingItem.tnpsc_group.toUpperCase()} • Std {editingItem.standard})
                </h3>
                <div style={{ fontSize: '0.82rem', color: '#94a3b8', marginTop: '0.2rem' }}>
                  {editingItem.lesson_number} — {editingItem.lesson_title}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                style={{ ...selectStyle, padding: '0.25rem 0.6rem', cursor: 'pointer' }}
              >
                Close
              </button>
            </div>

            {Array.isArray(editingItem.candidate_matches) && editingItem.candidate_matches.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                <div style={{ fontSize: '0.78rem', color: '#7dd3fc', fontWeight: 600 }}>Candidate Textbook Matches (click to apply):</div>
                {editingItem.candidate_matches.map((cm, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setOverrideTextbookId(String(cm.textbookId));
                      if (Array.isArray(cm.matchedPages) && cm.matchedPages.length > 0) {
                        setOverridePageStart(String(cm.matchedPages[0]));
                        setOverridePageEnd(String(cm.matchedPages[cm.matchedPages.length - 1]));
                      }
                      setOverrideNotes(cm.reason);
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '0.5rem 0.7rem',
                      borderRadius: '8px',
                      border: '1px solid rgba(56,189,248,0.28)',
                      background: 'rgba(30,41,59,0.75)',
                      color: '#e2e8f0',
                      cursor: 'pointer',
                      fontSize: '0.78rem',
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>
                      #{cm.textbookId} {cm.bookName} — “{cm.lessonTitle}” ({cm.similarityScore}%)
                    </div>
                    <div style={{ color: '#94a3b8', marginTop: '0.15rem' }}>{cm.reason}</div>
                  </button>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <label style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                Textbook Source (Std {editingItem.standard})
                <select
                  value={overrideTextbookId}
                  onChange={(e) => setOverrideTextbookId(e.target.value)}
                  style={{ ...selectStyle, width: '100%', marginTop: '0.25rem' }}
                >
                  <option value="">-- Select Textbook --</option>
                  {availableTextbooks.map((tb) => (
                    <option key={tb.id} value={tb.id}>
                      #{tb.id} • {tb.subject} ({tb.medium} {tb.term || ''}) — {tb.book_name} ({tb.content_rows} pages)
                    </option>
                  ))}
                </select>
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <label style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                  Start Page
                  <input
                    type="number"
                    min={1}
                    value={overridePageStart}
                    onChange={(e) => setOverridePageStart(e.target.value)}
                    placeholder="e.g. 5"
                    style={{ ...selectStyle, width: '100%', marginTop: '0.25rem' }}
                  />
                </label>
                <label style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                  End Page
                  <input
                    type="number"
                    min={1}
                    value={overridePageEnd}
                    onChange={(e) => setOverridePageEnd(e.target.value)}
                    placeholder="e.g. 17"
                    style={{ ...selectStyle, width: '100%', marginTop: '0.25rem' }}
                  />
                </label>
              </div>

              <label style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                Review Notes
                <textarea
                  rows={2}
                  value={overrideNotes}
                  onChange={(e) => setOverrideNotes(e.target.value)}
                  placeholder="Optional admin verification notes..."
                  style={{ ...selectStyle, width: '100%', marginTop: '0.25rem', resize: 'vertical' }}
                />
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.35rem' }}>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                style={{ ...selectStyle, cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveManualOverride()}
                disabled={actionLoading !== null}
                style={{
                  padding: '0.5rem 0.9rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(16,185,129,0.45)',
                  background: 'rgba(16,185,129,0.2)',
                  color: '#6ee7b7',
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: '0.84rem',
                }}
              >
                Save &amp; Manually Verify
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LessonMappingManagement;
