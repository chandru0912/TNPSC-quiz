import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Edit3,
  Eye,
  FileJson,
  FileUp,
  Layers,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { notifyStudentSync } from '../../utils/studentSync';
import {
  normalizeExamGroupClient,
  parseTestBatchJson,
  toLegacyExamCategoryClient,
  type CanonicalExamGroup,
  type ParsedTestBatchValidation,
} from '../../utils/previousPaperRunnerUtils';
import {
  FALLBACK_DEMO_BATCHES,
  loadLocalTestBatches,
  saveLocalTestBatches,
  type TestBatchItem,
  type TestBatchTestItem,
} from '../../utils/testBatchStorage';
import './TestBatchManager.css';

interface TestBatchManagerProps {
  token: string;
}

const SAMPLE_BATCH_JSON = `{
  "batchTitle": "Unit V: Indian Polity & Constitution",
  "description": "Curated revision batch covering Fundamental Rights, Parliament, and Constitutional Bodies (supports A–E options, dropped & multi-answer keys).",
  "exam_group": "group_4",
  "unit_code": "Unit V",
  "unit_title": "Indian Polity & Constitution",
  "order_index": 5,
  "medium": "Bilingual",
  "testTitle": "Revision Test 1: Fundamental Rights",
  "subject": "Indian Polity",
  "durationMinutes": 20,
  "marksPerQuestion": 1.5,
  "questions": [
    {
      "id": 1,
      "subject": "Indian Polity",
      "question": "Which Part of the Indian Constitution deals with Fundamental Rights?",
      "question_ta": "இந்திய அரசியலமைப்பின் எந்தப் பகுதி அடிப்படை உரிமைகளைப் பற்றிக் கூறுகிறது?",
      "options": ["Part II", "Part III", "Part IV", "Part IVA", "Answer not known"],
      "options_ta": ["பகுதி II", "பகுதி III", "பகுதி IV", "பகுதி IVA", "விடை தெரியவில்லை"],
      "correctAnswer": "B",
      "explanation": "Part III (Articles 12 to 35) contains the Fundamental Rights.",
      "explanation_ta": "பகுதி III (சட்டப்பிரிவுகள் 12 முதல் 35 வரை) அடிப்படை உரிமைகளை உள்ளடக்கியது."
    },
    {
      "id": 2,
      "subject": "Indian Polity",
      "question": "Sample multi-answer question: Which Articles relate to Fundamental Rights?",
      "options": ["Article 14", "Article 19", "Article 300A", "Article 324"],
      "correctAnswer": "A",
      "accepted_answers": ["A", "B"],
      "key_status": "multi_answer",
      "explanation": "Both Article 14 and Article 19 are Fundamental Rights under Part III."
    },
    {
      "id": 3,
      "subject": "General Science",
      "question": "Sample dropped question (full mark credited per final TNPSC key).",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswer": 0,
      "key_status": "dropped",
      "explanation": "Demonstrates dropped question key metadata."
    }
  ]
}`;

export const TestBatchManager: React.FC<TestBatchManagerProps> = ({ token }) => {
  const [batches, setBatches] = useState<TestBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [expandedBatchIds, setExpandedBatchIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<{ type: 'batch' | 'test'; id: string | number } | null>(null);

  // Batch Create / Edit Modal
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [editingBatch, setEditingBatch] = useState<TestBatchItem | null>(null);
  const [batchTitle, setBatchTitle] = useState('');
  const [batchDescription, setBatchDescription] = useState('');
  const [batchExamGroup, setBatchExamGroup] = useState<CanonicalExamGroup>('group_4');
  const [batchUnitCode, setBatchUnitCode] = useState('');
  const [batchUnitTitle, setBatchUnitTitle] = useState('');
  const [batchOrderIndex, setBatchOrderIndex] = useState('');
  const [batchMedium, setBatchMedium] = useState('English');
  const [batchStatus, setBatchStatus] = useState<'draft' | 'published'>('published');
  const [syncingMockTests, setSyncingMockTests] = useState(false);

  // Test Edit Modal (metadata + raw questions JSON)
  const [editingTest, setEditingTest] = useState<TestBatchTestItem | null>(null);
  const [editTestTitle, setEditTestTitle] = useState('');
  const [editTestSubject, setEditTestSubject] = useState('');
  const [editTestDuration, setEditTestDuration] = useState(20);
  const [editTestMpq, setEditTestMpq] = useState(1.5);
  const [editTestJson, setEditTestJson] = useState('');
  const [editTestError, setEditTestError] = useState<string | null>(null);

  // JSON Import Studio (Paste Raw JSON OR Upload .json File)
  const [showJsonImporter, setShowJsonImporter] = useState(false);
  const [jsonInputMode, setJsonInputMode] = useState<'paste' | 'file'>('paste');
  const [rawJsonText, setRawJsonText] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [targetBatchMode, setTargetBatchMode] = useState<'new' | 'existing'>('new');
  const [selectedExistingBatchId, setSelectedExistingBatchId] = useState<string>('');
  const [overrideBatchTitle, setOverrideBatchTitle] = useState('');
  const [overrideTestTitle, setOverrideTestTitle] = useState('');
  const [overrideExamGroup, setOverrideExamGroup] = useState<CanonicalExamGroup | ''>('');
  const [overrideUnitCode, setOverrideUnitCode] = useState('');
  const [overrideUnitTitle, setOverrideUnitTitle] = useState('');
  const [overrideOrderIndex, setOverrideOrderIndex] = useState('');
  const [overrideSubject, setOverrideSubject] = useState('');
  const [overrideDuration, setOverrideDuration] = useState('');
  const [overrideMpq, setOverrideMpq] = useState('1.5');
  const [savingImport, setSavingImport] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 4000);
  }, []);

  const loadBatches = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/admin/test-batches', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.status === 'success' && Array.isArray(json.data)) {
        setBatches(json.data);
        saveLocalTestBatches(json.data);
        setLoading(false);
        return;
      }
    } catch {
      // Fallback to local storage
    }
    const local = loadLocalTestBatches();
    setBatches(local.length > 0 ? local : FALLBACK_DEMO_BATCHES);
    setLoading(false);
  }, [token]);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  const jsonValidation = useMemo<{
    result: ParsedTestBatchValidation | null;
    error: string | null;
  }>(() => {
    if (!rawJsonText.trim()) return { result: null, error: null };
    try {
      const parsed = parseTestBatchJson(rawJsonText, {
        ...(overrideBatchTitle.trim() ? { batchTitle: overrideBatchTitle.trim() } : {}),
        ...(overrideTestTitle.trim() ? { testTitle: overrideTestTitle.trim() } : {}),
        ...(overrideExamGroup ? { examGroup: overrideExamGroup } : {}),
        ...(overrideUnitCode.trim() ? { unitCode: overrideUnitCode.trim() } : {}),
        ...(overrideUnitTitle.trim() ? { unitTitle: overrideUnitTitle.trim() } : {}),
        ...(overrideOrderIndex && Number(overrideOrderIndex) > 0
          ? { orderIndex: Number(overrideOrderIndex) }
          : {}),
        ...(overrideSubject.trim() ? { subject: overrideSubject.trim() } : {}),
        ...(overrideDuration && Number(overrideDuration) > 0
          ? { durationMinutes: Number(overrideDuration) }
          : {}),
        ...(overrideMpq && Number(overrideMpq) > 0
          ? { marksPerQuestion: Number(overrideMpq) }
          : {}),
      });
      return { result: parsed, error: null };
    } catch (err: any) {
      return { result: null, error: err?.message || 'Invalid JSON schema.' };
    }
  }, [
    rawJsonText,
    overrideBatchTitle,
    overrideTestTitle,
    overrideExamGroup,
    overrideUnitCode,
    overrideUnitTitle,
    overrideOrderIndex,
    overrideSubject,
    overrideDuration,
    overrideMpq,
  ]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setRawJsonText(String(reader.result || ''));
    };
    reader.readAsText(file);
  };

  const handleOpenCreateBatch = () => {
    setEditingBatch(null);
    setBatchTitle('');
    setBatchDescription('');
    setBatchExamGroup('group_4');
    setBatchUnitCode('');
    setBatchUnitTitle('');
    setBatchOrderIndex('');
    setBatchMedium('English');
    setBatchStatus('published');
    setBatchModalOpen(true);
  };

  const handleOpenEditBatch = (batch: TestBatchItem) => {
    setEditingBatch(batch);
    setBatchTitle(batch.title);
    setBatchDescription(batch.description || '');
    setBatchExamGroup(normalizeExamGroupClient(batch.examGroup || batch.examCategory));
    setBatchUnitCode(batch.unitCode || '');
    setBatchUnitTitle(batch.unitTitle || '');
    setBatchOrderIndex(batch.orderIndex != null && batch.orderIndex > 0 ? String(batch.orderIndex) : '');
    setBatchMedium(batch.medium || 'English');
    setBatchStatus(batch.status);
    setBatchModalOpen(true);
  };

  const handleSyncMockTests = async () => {
    setSyncingMockTests(true);
    try {
      const res = await apiFetch('/api/admin/test-batches/sync-mock-tests', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.status === 'success') {
        const d = json.data || {};
        await loadBatches();
        notifyStudentSync();
        showNotice(
          'success',
          `Synced ${d.migratedTests ?? 0} unit-wise mock test(s) across ${d.migratedBatches ?? 0} new unit batch(es).`
        );
      } else {
        showNotice('error', json?.message || 'Unable to sync unit-wise mock tests.');
      }
    } catch (err: any) {
      showNotice('error', err?.message || 'Network error while syncing mock tests.');
    } finally {
      setSyncingMockTests(false);
    }
  };

  const handleSaveBatchModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchTitle.trim()) {
      showNotice('error', 'Batch title is required.');
      return;
    }

    const parsedOrder = batchOrderIndex.trim() ? Number(batchOrderIndex) : undefined;
    const payload = {
      title: batchTitle.trim(),
      description: batchDescription.trim(),
      examGroup: batchExamGroup,
      exam_group: batchExamGroup,
      examCategory: toLegacyExamCategoryClient(batchExamGroup),
      unitCode: batchUnitCode.trim() || null,
      unit_code: batchUnitCode.trim() || null,
      unitTitle: batchUnitTitle.trim() || null,
      unit_title: batchUnitTitle.trim() || null,
      ...(parsedOrder && Number.isFinite(parsedOrder) ? { orderIndex: parsedOrder, order_index: parsedOrder } : {}),
      medium: batchMedium,
      status: batchStatus,
    };

    try {
      const url = editingBatch ? `/api/admin/test-batches/${editingBatch.id}` : '/api/admin/test-batches';
      const method = editingBatch ? 'PUT' : 'POST';
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.status === 'success') {
        setBatchModalOpen(false);
        await loadBatches();
        notifyStudentSync();
        showNotice('success', editingBatch ? 'Test batch updated.' : 'New test batch created.');
        return;
      }
      showNotice('error', json?.message || 'Unable to save batch.');
    } catch {
      // Offline fallback persistence
      const local = loadLocalTestBatches();
      const updated = editingBatch
        ? local.map((b) => (String(b.id) === String(editingBatch.id) ? { ...b, ...payload } : b))
        : [{ id: `local-batch-${Date.now()}`, ...payload, isDemo: false, tests: [] }, ...local];
      saveLocalTestBatches(updated);
      setBatches(updated);
      setBatchModalOpen(false);
      notifyStudentSync();
      showNotice('success', 'Saved test batch to browser storage.');
    }
  };

  const handleToggleBatchStatus = async (batch: TestBatchItem) => {
    const nextStatus: 'draft' | 'published' = batch.status === 'published' ? 'draft' : 'published';
    try {
      const res = await apiFetch(`/api/admin/test-batches/${batch.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        await loadBatches();
        notifyStudentSync();
        showNotice('success', `Batch ${nextStatus === 'published' ? 'published to Student Panel' : 'moved to draft'}.`);
        return;
      }
    } catch {
      // Offline fallback
    }
    const updated = batches.map((b) => (String(b.id) === String(batch.id) ? { ...b, status: nextStatus } : b));
    saveLocalTestBatches(updated);
    setBatches(updated);
    notifyStudentSync();
    showNotice('success', `Batch status updated to ${nextStatus}.`);
  };

  const handleToggleTestStatus = async (test: TestBatchTestItem) => {
    const nextStatus: 'draft' | 'published' = test.status === 'published' ? 'draft' : 'published';
    try {
      const res = await apiFetch(`/api/admin/test-batches/tests/${test.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        await loadBatches();
        notifyStudentSync();
        showNotice('success', `Test ${nextStatus === 'published' ? 'published' : 'unpublished'}.`);
        return;
      }
    } catch {
      // Offline fallback
    }
    const updated = batches.map((b) => ({
      ...b,
      tests: b.tests.map((t) => (String(t.id) === String(test.id) ? { ...t, status: nextStatus } : t)),
    }));
    saveLocalTestBatches(updated);
    setBatches(updated);
    notifyStudentSync();
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteId) return;
    const { type, id } = confirmDeleteId;
    setConfirmDeleteId(null);

    try {
      const url =
        type === 'batch' ? `/api/admin/test-batches/${id}` : `/api/admin/test-batches/tests/${id}`;
      const res = await apiFetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        await loadBatches();
        notifyStudentSync();
        showNotice('success', type === 'batch' ? 'Batch deleted.' : 'Test deleted.');
        return;
      }
    } catch {
      // Offline fallback
    }

    const updated =
      type === 'batch'
        ? batches.filter((b) => String(b.id) !== String(id))
        : batches.map((b) => ({ ...b, tests: b.tests.filter((t) => String(t.id) !== String(id)) }));
    saveLocalTestBatches(updated);
    setBatches(updated);
    notifyStudentSync();
    showNotice('success', 'Deleted.');
  };

  const handleOpenEditTest = (test: TestBatchTestItem) => {
    setEditingTest(test);
    setEditTestTitle(test.title);
    setEditTestSubject(test.subject);
    setEditTestDuration(test.durationMinutes);
    setEditTestMpq(test.marksPerQuestion);
    setEditTestJson(JSON.stringify(test.questions || [], null, 2));
    setEditTestError(null);
  };

  const handleSaveEditTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTest) return;
    try {
      const parsed = parseTestBatchJson(editTestJson, {
        testTitle: editTestTitle,
        subject: editTestSubject,
        durationMinutes: editTestDuration,
        marksPerQuestion: editTestMpq,
      });
      const qs = parsed.tests[0]?.questions || [];
      const res = await apiFetch(`/api/admin/test-batches/tests/${editingTest.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: editTestTitle.trim(),
          subject: editTestSubject.trim(),
          durationMinutes: Number(editTestDuration) || 20,
          marksPerQuestion: Number(editTestMpq) || 1.5,
          questions: qs,
        }),
      });
      if (res.ok) {
        setEditingTest(null);
        await loadBatches();
        notifyStudentSync();
        showNotice('success', 'Batch test & questions updated.');
        return;
      }
      const errJson = await res.json().catch(() => null);
      setEditTestError(errJson?.message || 'Failed to update test.');
    } catch (err: any) {
      setEditTestError(err?.message || 'Invalid JSON format.');
    }
  };

  const handleImportSubmit = async (publishImmediately: boolean) => {
    if (!jsonValidation.result || jsonValidation.error) {
      showNotice('error', jsonValidation.error || 'Please paste or upload valid JSON first.');
      return;
    }

    const parsed = jsonValidation.result;
    setSavingImport(true);
    try {
      if (targetBatchMode === 'existing' && selectedExistingBatchId) {
        for (const t of parsed.tests) {
          const res = await apiFetch(`/api/admin/test-batches/${selectedExistingBatchId}/tests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              ...t,
              status: publishImmediately ? 'published' : 'draft',
            }),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => null);
            throw new Error(errJson?.message || 'Failed to add test to existing batch.');
          }
        }
        if (publishImmediately) {
          await apiFetch(`/api/admin/test-batches/${selectedExistingBatchId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ status: 'published' }),
          });
        }
      } else {
        const res = await apiFetch('/api/admin/test-batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            title: parsed.batchTitle,
            description: parsed.batchDescription,
            examCategory: parsed.examCategory,
            examGroup: parsed.examGroup,
            exam_group: parsed.examGroup,
            unitCode: parsed.unitCode,
            unit_code: parsed.unitCode,
            unitNumber: parsed.unitNumber,
            unit_number: parsed.unitNumber,
            unitTitle: parsed.unitTitle,
            unit_title: parsed.unitTitle,
            unitTitleTa: parsed.unitTitleTa,
            orderIndex: parsed.orderIndex,
            order_index: parsed.orderIndex,
            medium: parsed.medium,
            status: publishImmediately ? 'published' : 'draft',
            tests: parsed.tests.map((t) => ({
              ...t,
              status: publishImmediately ? 'published' : 'draft',
            })),
          }),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          throw new Error(errJson?.message || 'Failed to save imported Test Batch.');
        }
      }

      setRawJsonText('');
      setUploadedFileName(null);
      setOverrideBatchTitle('');
      setOverrideTestTitle('');
      setOverrideExamGroup('');
      setOverrideUnitCode('');
      setOverrideUnitTitle('');
      setOverrideOrderIndex('');
      setShowJsonImporter(false);
      await loadBatches();
      notifyStudentSync();
      showNotice(
        'success',
        publishImmediately
          ? `Imported & published ${parsed.totalQuestions} questions to Student Test Batch!`
          : `Saved ${parsed.totalQuestions} questions as Draft Test Batch.`
      );
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to import JSON.');
    } finally {
      setSavingImport(false);
    }
  };

  const stats = useMemo(() => {
    const published = batches.filter((b) => b.status === 'published').length;
    const totalTests = batches.reduce((acc, b) => acc + (b.tests?.length || 0), 0);
    const totalQuestions = batches.reduce(
      (acc, b) => acc + (b.tests || []).reduce((s, t) => s + (t.totalQuestions || 0), 0),
      0
    );
    return { total: batches.length, published, draft: batches.length - published, totalTests, totalQuestions };
  }, [batches]);

  return (
    <div className="tbm-root">
      {toast && (
        <div className={`tbm-toast ${toast.type}`} role="status">
          {toast.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Top Metrics & Actions Bar */}
      <div className="tbm-toolbar glass">
        <div className="tbm-stats-row">
          <div className="tbm-stat-chip">
            <span>Total Batches</span>
            <strong>{stats.total}</strong>
          </div>
          <div className="tbm-stat-chip">
            <span>Published</span>
            <strong className="green">{stats.published}</strong>
          </div>
          <div className="tbm-stat-chip">
            <span>Tests</span>
            <strong>{stats.totalTests}</strong>
          </div>
          <div className="tbm-stat-chip">
            <span>Total MCQs</span>
            <strong className="gold">{stats.totalQuestions}</strong>
          </div>
        </div>

        <div className="tbm-actions-row">
          <button
            type="button"
            className="tbm-btn tbm-btn-secondary"
            disabled={syncingMockTests}
            onClick={() => void handleSyncMockTests()}
          >
            <RefreshCw size={15} className={syncingMockTests ? 'spinning' : ''} />
            <span>{syncingMockTests ? 'Syncing...' : 'Sync Unit-wise Mock Tests'}</span>
          </button>
          <button
            type="button"
            className="tbm-btn tbm-btn-secondary"
            onClick={() => setShowJsonImporter((v) => !v)}
          >
            <FileJson size={16} />
            <span>{showJsonImporter ? 'Close JSON Importer' : 'Import JSON Batch / Test'}</span>
          </button>
          <button type="button" className="tbm-btn tbm-btn-primary" onClick={handleOpenCreateBatch}>
            <Plus size={16} />
            <span>Create Test Batch</span>
          </button>
        </div>
      </div>

      {/* JSON Paste & Upload Importer (Reusing PYP JSON pattern) */}
      {showJsonImporter && (
        <section className="tbm-importer glass">
          <div className="tbm-importer-head">
            <div>
              <h3>JSON Test Batch &amp; Question Importer</h3>
              <p>
                Paste raw JSON or upload a <code>.json</code> file. Supports optional <code>exam_group</code> (<code>group_1</code> | <code>group_2_2a</code> | <code>group_4</code>), <code>unit_code</code>, <code>unit_title</code>, <code>order_index</code>, A–E options (E = Answer not known), and <code>key_status</code> (<code>dropped</code> | <code>multi_answer</code>).
              </p>
            </div>
            <button
              type="button"
              className="tbm-btn tbm-btn-ghost"
              onClick={() => {
                setJsonInputMode('paste');
                setRawJsonText(SAMPLE_BATCH_JSON);
              }}
            >
              Load Sample JSON
            </button>
          </div>

          <div className="tbm-importer-meta-grid">
            <label className="tbm-field">
              <span>Destination</span>
              <select
                value={targetBatchMode}
                onChange={(e) => setTargetBatchMode(e.target.value as 'new' | 'existing')}
              >
                <option value="new">Create New Test Batch</option>
                <option value="existing" disabled={batches.length === 0}>
                  Add Test to Existing Batch
                </option>
              </select>
            </label>

            {targetBatchMode === 'existing' ? (
              <label className="tbm-field">
                <span>Select Existing Batch</span>
                <select
                  value={selectedExistingBatchId}
                  onChange={(e) => setSelectedExistingBatchId(e.target.value)}
                >
                  <option value="">-- Choose Batch --</option>
                  {batches.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.title} ({b.status})
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="tbm-field">
                <span>Batch Title (optional override)</span>
                <input
                  type="text"
                  value={overrideBatchTitle}
                  onChange={(e) => setOverrideBatchTitle(e.target.value)}
                  placeholder="From JSON or enter custom batch title"
                />
              </label>
            )}

            <label className="tbm-field">
              <span>Test Title (optional override)</span>
              <input
                type="text"
                value={overrideTestTitle}
                onChange={(e) => setOverrideTestTitle(e.target.value)}
                placeholder="e.g. Revision Test 1"
              />
            </label>

            <label className="tbm-field">
              <span>Exam Group (override optional)</span>
              <select
                value={overrideExamGroup}
                onChange={(e) => setOverrideExamGroup(e.target.value as CanonicalExamGroup | '')}
              >
                <option value="">Use JSON exam_group (default group_4)</option>
                <option value="group_1">TNPSC Group 1 (group_1)</option>
                <option value="group_2_2a">TNPSC Group 2 &amp; 2A (group_2_2a)</option>
                <option value="group_4">TNPSC Group 4 (group_4)</option>
                <option value="all">All Groups (all)</option>
              </select>
            </label>

            <label className="tbm-field">
              <span>Unit Code / Title (optional)</span>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  type="text"
                  value={overrideUnitCode}
                  onChange={(e) => setOverrideUnitCode(e.target.value)}
                  placeholder="Unit V"
                  style={{ maxWidth: '105px' }}
                />
                <input
                  type="text"
                  value={overrideUnitTitle}
                  onChange={(e) => setOverrideUnitTitle(e.target.value)}
                  placeholder="Indian Polity"
                />
              </div>
            </label>

            <label className="tbm-field">
              <span>Order Index (optional)</span>
              <input
                type="number"
                min={1}
                value={overrideOrderIndex}
                onChange={(e) => setOverrideOrderIndex(e.target.value)}
                placeholder="Auto"
              />
            </label>

            <label className="tbm-field">
              <span>Subject (optional)</span>
              <input
                type="text"
                value={overrideSubject}
                onChange={(e) => setOverrideSubject(e.target.value)}
                placeholder="General Studies"
              />
            </label>

            <label className="tbm-field">
              <span>Duration (mins) / Marks per Q</span>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  type="number"
                  min={5}
                  value={overrideDuration}
                  onChange={(e) => setOverrideDuration(e.target.value)}
                  placeholder="Auto"
                />
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  value={overrideMpq}
                  onChange={(e) => setOverrideMpq(e.target.value)}
                  placeholder="1.5"
                />
              </div>
            </label>
          </div>

          <div className="tbm-input-mode-tabs">
            <button
              type="button"
              className={`tbm-mode-tab ${jsonInputMode === 'paste' ? 'active' : ''}`}
              onClick={() => setJsonInputMode('paste')}
            >
              <ClipboardPaste size={15} />
              <span>Paste Raw JSON</span>
            </button>
            <button
              type="button"
              className={`tbm-mode-tab ${jsonInputMode === 'file' ? 'active' : ''}`}
              onClick={() => {
                setJsonInputMode('file');
                fileInputRef.current?.click();
              }}
            >
              <FileUp size={15} />
              <span>Upload .json File {uploadedFileName ? `(${uploadedFileName})` : ''}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleFileUpload}
            />
          </div>

          <textarea
            className="tbm-json-textarea"
            rows={10}
            value={rawJsonText}
            onChange={(e) => setRawJsonText(e.target.value)}
            placeholder='Paste your JSON array or batch object here... e.g. { "title": "...", "questions": [ { "id": 1, "question": "...", "options": ["A","B","C","D"], "correctAnswer": "B", "explanation": "..." } ] }'
          />

          {jsonValidation.error && (
            <div className="tbm-validation-error" role="alert">
              <AlertTriangle size={16} />
              <span>{jsonValidation.error}</span>
            </div>
          )}

          {jsonValidation.result && (
            <div className="tbm-validation-preview">
              <div className="tbm-preview-counts">
                <span className="ok">
                  <CheckCircle2 size={15} /> Validated: {jsonValidation.result.tests.length} Test(s),{' '}
                  {jsonValidation.result.totalQuestions} MCQs
                </span>
                <span>Exam: {jsonValidation.result.examGroup}</span>
                {jsonValidation.result.unitCode && (
                  <span>
                    Unit: {jsonValidation.result.unitCode}
                    {jsonValidation.result.unitTitle ? ` (${jsonValidation.result.unitTitle})` : ''}
                  </span>
                )}
                <span>Order: #{jsonValidation.result.orderIndex || 'Auto'}</span>
                <span>Bilingual TA: {jsonValidation.result.bilingualCount}</span>
                {jsonValidation.result.droppedCount > 0 && (
                  <span>Dropped: {jsonValidation.result.droppedCount}</span>
                )}
                {jsonValidation.result.multiAnswerCount > 0 && (
                  <span>Multi-Key: {jsonValidation.result.multiAnswerCount}</span>
                )}
                <span>Batch: {jsonValidation.result.batchTitle}</span>
              </div>

              {jsonValidation.result.tests[0]?.questions.slice(0, 3).map((q, idx) => (
                <div key={idx} className="tbm-preview-q">
                  <strong>
                    Q{q.questionNumber} ({q.subject}):
                  </strong>{' '}
                  {q.questionText}
                  <div className="tbm-preview-opts">
                    {q.options.map((opt, oi) => (
                      <span key={oi} className={oi === q.correctAnswer ? 'correct' : ''}>
                        {String.fromCharCode(65 + oi)}. {opt}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="tbm-importer-footer">
            <button
              type="button"
              className="tbm-btn tbm-btn-secondary"
              disabled={!jsonValidation.result || savingImport}
              onClick={() => void handleImportSubmit(false)}
            >
              Save as Draft
            </button>
            <button
              type="button"
              className="tbm-btn tbm-btn-primary"
              disabled={!jsonValidation.result || savingImport}
              onClick={() => void handleImportSubmit(true)}
            >
              <Send size={15} />
              <span>{savingImport ? 'Saving...' : 'Save & Publish to Student Panel'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Existing Test Batches List */}
      {loading && batches.length === 0 ? (
        <div className="tbm-empty glass">Loading Test Batches...</div>
      ) : batches.length === 0 ? (
        <div className="tbm-empty glass">No Test Batches found. Click "Create Test Batch" or "Import JSON".</div>
      ) : (
        <div className="tbm-batches-list">
          {batches.map((batch) => {
            const isExpanded = expandedBatchIds[String(batch.id)] ?? true;
            return (
              <div key={batch.id} className="tbm-batch-card glass">
                <div className="tbm-batch-head">
                  <div className="tbm-batch-info">
                    <div className="tbm-badges">
                      <span className={`tbm-status-pill ${batch.status}`}>
                        {batch.status === 'published' ? 'Published' : 'Draft'}
                      </span>
                      <span className="tbm-meta-tag">
                        {(batch.examGroup || batch.examCategory).toUpperCase()}
                      </span>
                      {batch.unitCode && <span className="tbm-meta-tag">{batch.unitCode}</span>}
                      {batch.orderIndex != null && batch.orderIndex > 0 && (
                        <span className="tbm-meta-tag">Order #{batch.orderIndex}</span>
                      )}
                      <span className="tbm-meta-tag">{batch.medium}</span>
                      {batch.isDemo && <span className="tbm-demo-tag">Preloaded Demo</span>}
                    </div>
                    <h4>
                      <Layers size={16} />
                      <span>{batch.title}</span>
                    </h4>
                    {batch.description && <p>{batch.description}</p>}
                  </div>

                  <div className="tbm-batch-controls">
                    <button
                      type="button"
                      className="tbm-btn tbm-btn-sm tbm-btn-secondary"
                      onClick={() => void handleToggleBatchStatus(batch)}
                    >
                      <Eye size={14} />
                      <span>{batch.status === 'published' ? 'Unpublish' : 'Publish'}</span>
                    </button>
                    <button
                      type="button"
                      className="tbm-btn tbm-btn-sm tbm-btn-secondary"
                      onClick={() => handleOpenEditBatch(batch)}
                    >
                      <Edit3 size={14} />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      className="tbm-btn tbm-btn-sm tbm-btn-danger"
                      onClick={() => setConfirmDeleteId({ type: 'batch', id: batch.id })}
                    >
                      <Trash2 size={14} />
                    </button>
                    <button
                      type="button"
                      className="tbm-btn tbm-btn-sm tbm-btn-ghost"
                      onClick={() =>
                        setExpandedBatchIds((prev) => ({
                          ...prev,
                          [String(batch.id)]: !isExpanded,
                        }))
                      }
                      aria-label={isExpanded ? 'Collapse batch tests' : 'Expand batch tests'}
                    >
                      {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="tbm-tests-box">
                    <div className="tbm-tests-box-head">
                      <span>Tests in this Batch ({batch.tests?.length || 0})</span>
                      <button
                        type="button"
                        className="tbm-link-btn"
                        onClick={() => {
                          setTargetBatchMode('existing');
                          setSelectedExistingBatchId(String(batch.id));
                          setShowJsonImporter(true);
                        }}
                      >
                        <Plus size={13} /> Add JSON Test to Batch
                      </button>
                    </div>

                    {(!batch.tests || batch.tests.length === 0) ? (
                      <div className="tbm-no-tests">No tests in this batch yet.</div>
                    ) : (
                      <div className="tbm-tests-rows">
                        {batch.tests.map((test) => (
                          <div key={test.id} className="tbm-test-row">
                            <div className="tbm-test-meta">
                              <strong>
                                {test.orderIndex && test.orderIndex > 0 ? `#${test.orderIndex} ` : ''}
                                {test.title}
                              </strong>
                              <span>
                                {test.subject}
                                {test.unitCode ? ` • ${test.unitCode}` : ''}
                                {test.sourceType === 'mock_test' ? ' • Migrated Mock Test' : ''}
                                {' • '}
                                {test.totalQuestions} Qs • {test.durationMinutes} mins • {test.totalMarks} marks
                              </span>
                            </div>
                            <div className="tbm-test-actions">
                              <span className={`tbm-status-pill ${test.status}`}>
                                {test.status === 'published' ? 'Published' : 'Draft'}
                              </span>
                              <button
                                type="button"
                                className="tbm-btn tbm-btn-sm tbm-btn-secondary"
                                onClick={() => void handleToggleTestStatus(test)}
                              >
                                {test.status === 'published' ? 'Unpublish' : 'Publish'}
                              </button>
                              <button
                                type="button"
                                className="tbm-btn tbm-btn-sm tbm-btn-secondary"
                                onClick={() => handleOpenEditTest(test)}
                              >
                                <Edit3 size={13} /> Edit JSON
                              </button>
                              <button
                                type="button"
                                className="tbm-btn tbm-btn-sm tbm-btn-danger"
                                onClick={() => setConfirmDeleteId({ type: 'test', id: test.id })}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Batch Modal */}
      {batchModalOpen && (
        <div className="tbm-modal-backdrop">
          <form className="tbm-modal glass" onSubmit={handleSaveBatchModal}>
            <div className="tbm-modal-head">
              <h3>{editingBatch ? 'Edit Test Batch' : 'Create New Test Batch'}</h3>
              <button type="button" onClick={() => setBatchModalOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="tbm-modal-body">
              <label className="tbm-field">
                <span>Batch Title *</span>
                <input
                  type="text"
                  required
                  value={batchTitle}
                  onChange={(e) => setBatchTitle(e.target.value)}
                  placeholder="e.g. TNPSC Group 2 Prelims Batch 2026"
                />
              </label>
              <label className="tbm-field">
                <span>Description</span>
                <textarea
                  rows={3}
                  value={batchDescription}
                  onChange={(e) => setBatchDescription(e.target.value)}
                  placeholder="Syllabus focus, schedule, or instructions..."
                />
              </label>
              <div className="tbm-importer-meta-grid">
                <label className="tbm-field">
                  <span>Exam Group</span>
                  <select
                    value={batchExamGroup}
                    onChange={(e) => setBatchExamGroup(e.target.value as CanonicalExamGroup)}
                  >
                    <option value="group_1">TNPSC Group 1 (group_1)</option>
                    <option value="group_2_2a">TNPSC Group 2 &amp; 2A (group_2_2a)</option>
                    <option value="group_4">TNPSC Group 4 (group_4)</option>
                    <option value="all">All TNPSC Groups (all)</option>
                  </select>
                </label>
                <label className="tbm-field">
                  <span>Unit Code</span>
                  <input
                    type="text"
                    value={batchUnitCode}
                    onChange={(e) => setBatchUnitCode(e.target.value)}
                    placeholder="e.g. Unit V"
                  />
                </label>
                <label className="tbm-field">
                  <span>Unit Title</span>
                  <input
                    type="text"
                    value={batchUnitTitle}
                    onChange={(e) => setBatchUnitTitle(e.target.value)}
                    placeholder="e.g. Indian Polity & Constitution"
                  />
                </label>
                <label className="tbm-field">
                  <span>Order Index</span>
                  <input
                    type="number"
                    min={1}
                    value={batchOrderIndex}
                    onChange={(e) => setBatchOrderIndex(e.target.value)}
                    placeholder="e.g. 5"
                  />
                </label>
                <label className="tbm-field">
                  <span>Medium</span>
                  <select value={batchMedium} onChange={(e) => setBatchMedium(e.target.value)}>
                    <option value="English">English</option>
                    <option value="Tamil">Tamil</option>
                    <option value="Bilingual">Bilingual</option>
                  </select>
                </label>
                <label className="tbm-field">
                  <span>Visibility Status</span>
                  <select
                    value={batchStatus}
                    onChange={(e) => setBatchStatus(e.target.value as 'draft' | 'published')}
                  >
                    <option value="published">Published (Visible to Students)</option>
                    <option value="draft">Draft (Hidden)</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="tbm-modal-foot">
              <button
                type="button"
                className="tbm-btn tbm-btn-secondary"
                onClick={() => setBatchModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="tbm-btn tbm-btn-primary">
                Save Batch
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Test Metadata + Questions JSON Modal */}
      {editingTest && (
        <div className="tbm-modal-backdrop">
          <form className="tbm-modal tbm-modal-lg glass" onSubmit={handleSaveEditTest}>
            <div className="tbm-modal-head">
              <h3>Edit Test &amp; Questions JSON</h3>
              <button type="button" onClick={() => setEditingTest(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="tbm-modal-body">
              <div className="tbm-importer-meta-grid">
                <label className="tbm-field">
                  <span>Test Title</span>
                  <input
                    type="text"
                    required
                    value={editTestTitle}
                    onChange={(e) => setEditTestTitle(e.target.value)}
                  />
                </label>
                <label className="tbm-field">
                  <span>Subject</span>
                  <input
                    type="text"
                    required
                    value={editTestSubject}
                    onChange={(e) => setEditTestSubject(e.target.value)}
                  />
                </label>
                <label className="tbm-field">
                  <span>Duration (mins)</span>
                  <input
                    type="number"
                    min={1}
                    value={editTestDuration}
                    onChange={(e) => setEditTestDuration(Number(e.target.value))}
                  />
                </label>
                <label className="tbm-field">
                  <span>Marks / Question</span>
                  <input
                    type="number"
                    step="0.5"
                    min={0.5}
                    value={editTestMpq}
                    onChange={(e) => setEditTestMpq(Number(e.target.value))}
                  />
                </label>
              </div>
              <label className="tbm-field">
                <span>Questions JSON Array</span>
                <textarea
                  rows={12}
                  className="tbm-json-textarea"
                  value={editTestJson}
                  onChange={(e) => setEditTestJson(e.target.value)}
                />
              </label>
              {editTestError && (
                <div className="tbm-validation-error">
                  <AlertTriangle size={15} />
                  <span>{editTestError}</span>
                </div>
              )}
            </div>
            <div className="tbm-modal-foot">
              <button
                type="button"
                className="tbm-btn tbm-btn-secondary"
                onClick={() => setEditingTest(null)}
              >
                Cancel
              </button>
              <button type="submit" className="tbm-btn tbm-btn-primary">
                Save Test Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDeleteId && (
        <div className="tbm-modal-backdrop">
          <div className="tbm-modal tbm-modal-sm glass">
            <div className="tbm-modal-head">
              <h3>Confirm Delete</h3>
              <button type="button" onClick={() => setConfirmDeleteId(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="tbm-modal-body">
              <p>
                Are you sure you want to permanently delete this{' '}
                {confirmDeleteId.type === 'batch' ? 'Test Batch and all tests inside it' : 'Test'}?
              </p>
            </div>
            <div className="tbm-modal-foot">
              <button
                type="button"
                className="tbm-btn tbm-btn-secondary"
                onClick={() => setConfirmDeleteId(null)}
              >
                Cancel
              </button>
              <button type="button" className="tbm-btn tbm-btn-danger" onClick={() => void handleConfirmDelete()}>
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TestBatchManager;
