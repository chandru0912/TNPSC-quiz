import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileJson,
  FolderTree,
  Layers,
  Loader2,
  MapPin,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Table,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react'
import { apiFetch } from '../../utils/api'

export interface SyllabusCatalogNode {
  examGroup: string
  subjectId: string
  subjectName: string
  standard: number
  unitId: number
  syllabusUnitId: number
  unitTitle: string
  lessonId: string
  lessonNumber: string
  lessonTitle: string
  topics: string[]
}

export interface SyllabusDestinationRef {
  examGroup: string
  subjectId: string
  subjectName: string
  standard: number
  unitId: number
  syllabusUnitId: number | null
  unitTitle: string
  lessonId: string | null
  lessonNumber: string
  lessonTitle: string
  topic: string
  availableTopics?: string[]
}

export interface CandidateMappingOption extends SyllabusDestinationRef {
  confidence: number
  reason: string
}

export interface BulkAnalyzedQuestion {
  questionKey: string
  sourceOrder: number
  sourceQuestionId: string
  questionNumber: string
  questionText: string
  options: [string, string, string, string]
  optionA: string
  optionB: string
  optionC: string
  optionD: string
  correctAnswer: number | null
  correctAnswerLetter: 'A' | 'B' | 'C' | 'D' | null
  explanation: string
  difficulty: 'Easy' | 'Medium' | 'Hard'
  language: 'english' | 'tamil' | 'bilingual'
  mappingStatus: 'MAPPED' | 'MANUAL_REVIEW' | 'UNMAPPED' | 'INVALID'
  mappingConfidence: number
  mappingReason: string
  destination: SyllabusDestinationRef | null
  validationStatus: 'valid' | 'duplicate' | 'invalid' | 'needs_review'
  duplicateInfo: {
    isDuplicate: boolean
    reason: string | null
    method: string | null
    matchedQuestion: string | null
    inBatchFile?: string | null
  } | null
  issues: string[]
  warnings: string[]
  approvedForImport: boolean
  importedQuestionId: number | null
}

export interface BulkAnalyzedFileRecord {
  fileId: string
  uploadOrder: number
  filename: string
  byteSize: number
  mappingStatus: 'MAPPED' | 'MANUAL_REVIEW' | 'UNMAPPED' | 'INVALID'
  importStatus: 'PENDING' | 'IMPORTING' | 'COMPLETED' | 'PARTIAL' | 'FAILED'
  mappingConfidence: number
  mappingStrategy: string
  mappingExplanation: string
  conflicts: string[]
  isSplitAcrossLessons: boolean
  primaryDestination: SyllabusDestinationRef | null
  candidates: CandidateMappingOption[]
  lessonGroups: Array<{
    groupKey: string
    destination: SyllabusDestinationRef | null
    mappingStatus: string
    questionCount: number
    validCount: number
    duplicateCount: number
    invalidCount: number
    reviewCount: number
  }>
  stats: {
    detectedQuestions: number
    validQuestions: number
    invalidQuestions: number
    missingAnswers: number
    missingOptions: number
    duplicateQuestions: number
    reviewQuestions: number
  }
  errors: string[]
  warnings: string[]
  questions: BulkAnalyzedQuestion[]
  importResult: {
    importedCount: number
    updatedCount: number
    skippedDuplicates: number
    invalidSkipped: number
    reviewSkipped: number
    savedIds: number[]
    error: string | null
    importedAt: string | null
  }
}

export interface UnitGroupedBucket {
  unitKey: string
  examGroup: string
  subjectId: string
  subjectName: string
  standard: number
  unitId: number
  unitTitle: string
  lessons: Array<{
    lessonKey: string
    lessonId: string | null
    lessonNumber: string
    lessonTitle: string
    topics: string[]
    fileIds: string[]
    filenames: string[]
    totalQuestions: number
    validQuestions: number
    duplicateQuestions: number
    invalidQuestions: number
    reviewQuestions: number
    importedQuestions: number
    mappingStatus: string
  }>
  totalQuestions: number
  validQuestions: number
  importedQuestions: number
}

export interface BulkSessionSnapshot {
  sessionId: string
  status: string
  summary: {
    fullImportMode?: boolean
    totalFiles: number
    analyzedFiles: number
    mappedFiles: number
    manualReviewFiles: number
    unmappedFiles: number
    invalidFiles: number
    totalQuestions: number
    readyToImportQuestions: number
    mappingReviewQuestions: number
    validQuestions: number
    invalidQuestions: number
    missingAnswers: number
    missingOptions: number
    duplicateQuestions: number
    reviewQuestions: number
    filesProcessed: number
    questionsImported: number
    questionsRejected: number
    questionsSkipped: number
    duplicatesSkipped: number
    failedFiles: number
  }
  unitGroups: UnitGroupedBucket[]
  files: BulkAnalyzedFileRecord[]
}

interface QueuedLocalFile {
  localId: string
  filename: string
  byteSize: number
  content: string
}

interface Props {
  token: string
  defaultContext: {
    category?: string
    subject?: string
    classId?: number
    unitId?: number
    medium?: 'English' | 'Tamil' | 'Bilingual'
    difficulty?: 'Easy' | 'Medium' | 'Hard'
    targetSystem?: 'study_materials' | 'main_practice'
    sourceReference?: string
  }
  onSavedToQuestionBank?: (insertedIds: number[], insertedCount: number) => void
  onViewInQuestionBank?: () => void
}

const MAX_FILES_PER_CHUNK = 2
const MAX_CHUNK_BYTES = 1.5 * 1024 * 1024

export const BulkUnitJsonImportPanel: React.FC<Props> = ({
  token,
  defaultContext,
  onSavedToQuestionBank,
  onViewInQuestionBank,
}) => {
  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token])
  const multiInputRef = useRef<HTMLInputElement | null>(null)
  const replaceInputRef = useRef<HTMLInputElement | null>(null)

  const [dragOver, setDragOver] = useState(false)
  const [fullImportMode, setFullImportMode] = useState<boolean>(true)
  const [queuedFiles, setQueuedFiles] = useState<QueuedLocalFile[]>([])
  const [replaceTargetId, setReplaceTargetId] = useState<{ kind: 'queued' | 'analyzed'; id: string } | null>(null)

  const [session, setSession] = useState<BulkSessionSnapshot | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzeProgress, setAnalyzeProgress] = useState<{ done: number; total: number } | null>(null)
  const [importing, setImporting] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const [previewTab, setPreviewTab] = useState<'files' | 'units'>('files')
  const [expandedFileIds, setExpandedFileIds] = useState<Set<string>>(new Set())
  const [questionFilterByFile, setQuestionFilterByFile] = useState<Record<string, 'all' | 'valid' | 'duplicate' | 'invalid' | 'needs_review'>>({})

  // Manual mapping state
  const [syllabusCatalog, setSyllabusCatalog] = useState<SyllabusCatalogNode[]>([])
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const [editingMappingFileId, setEditingMappingFileId] = useState<string | null>(null)
  const [editingQuestionKeys, setEditingQuestionKeys] = useState<string[] | undefined>(undefined)
  const [manualGroup, setManualGroup] = useState<string>(defaultContext.category || 'group1')
  const [manualSubject, setManualSubject] = useState<string>('general-studies')
  const [manualStandard, setManualStandard] = useState<number>(defaultContext.classId || 7)
  const [manualUnitId, setManualUnitId] = useState<number>(defaultContext.unitId || 1)
  const [manualLessonId, setManualLessonId] = useState<string>('')
  const [manualTopic, setManualTopic] = useState<string>('')
  const [savingManualMap, setSavingManualMap] = useState(false)

  const ensureCatalogLoaded = useCallback(async () => {
    if (catalogLoaded) return
    try {
      const res = await apiFetch('/api/questions/bulk-json-import/syllabus-catalog', { headers: authHeaders })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.status === 'success' && Array.isArray(json.data)) {
        setSyllabusCatalog(json.data)
        setCatalogLoaded(true)
      }
    } catch {
      // ignore catalog load failure
    }
  }, [authHeaders, catalogLoaded])

  const handleFilesPicked = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const incoming = Array.from(fileList).filter((f) => f.name.toLowerCase().endsWith('.json'))
    if (incoming.length === 0) {
      setNotice({ type: 'error', text: 'Only .json files are accepted for Bulk Unit-wise JSON Import.' })
      return
    }

    const loaded: QueuedLocalFile[] = []
    for (const file of incoming) {
      if (file.size > 5 * 1024 * 1024) {
        setNotice({ type: 'error', text: `File "${file.name}" exceeds the 5 MB per-file limit and was skipped.` })
        continue
      }
      const content = await file.text()
      loaded.push({
        localId: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        filename: file.name,
        byteSize: file.size,
        content,
      })
    }

    if (replaceTargetId && replaceTargetId.kind === 'queued' && loaded.length > 0) {
      setQueuedFiles((prev) =>
        prev.map((q) => (q.localId === replaceTargetId.id ? { ...loaded[0], localId: q.localId } : q))
      )
      setReplaceTargetId(null)
    } else if (replaceTargetId && replaceTargetId.kind === 'analyzed' && session && loaded.length > 0) {
      setAnalyzing(true)
      try {
        const res = await apiFetch(`/api/questions/bulk-json-import/sessions/${session.sessionId}/files/${replaceTargetId.id}`, {
          method: 'PUT',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: loaded[0].filename,
            byteSize: loaded[0].byteSize,
            content: loaded[0].content,
          }),
        })
        const json = await res.json().catch(() => ({}))
        if (res.ok && json.status === 'success') {
          setSession(json.data)
          setNotice({ type: 'success', text: `Replaced file with "${loaded[0].filename}" and re-analyzed syllabus mapping.` })
        } else {
          setNotice({ type: 'error', text: json.message || 'Failed to replace file.' })
        }
      } finally {
        setAnalyzing(false)
        setReplaceTargetId(null)
      }
    } else {
      setQueuedFiles((prev) => {
        const existingNames = new Set(prev.map((p) => p.filename.toLowerCase()))
        const deduped = loaded.filter((l) => !existingNames.has(l.filename.toLowerCase()))
        return [...prev, ...deduped]
      })
      setNotice({ type: 'success', text: `Added ${loaded.length} JSON file(s) to queue. Click "Analyze All Files" to map onto the syllabus.` })
    }

    if (multiInputRef.current) multiInputRef.current.value = ''
    if (replaceInputRef.current) replaceInputRef.current.value = ''
  }

  const handleAnalyzeAllFiles = async () => {
    const filesToSend = queuedFiles
    if (filesToSend.length === 0) {
      setNotice({ type: 'error', text: 'Select or drop one or more .json files first.' })
      return
    }
    setAnalyzing(true)
    setNotice(null)
    setAnalyzeProgress({ done: 0, total: filesToSend.length })

    try {
      void ensureCatalogLoaded()

      let activeSessionId = session?.sessionId || null
      if (!activeSessionId || session?.status === 'completed') {
        const createRes = await apiFetch('/api/questions/bulk-json-import/sessions', {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          timeoutMs: 90000,
          body: JSON.stringify({ defaultContext: { ...defaultContext, fullImportMode } }),
        })
        const createJson = await createRes.json().catch(() => ({}))
        if (!createRes.ok || createJson.status !== 'success') {
          setNotice({ type: 'error', text: createJson.message || 'Failed to create analysis session.' })
          return
        }
        activeSessionId = createJson.data.sessionId
      }

      // Chunk files so every POST fits safely inside Express 10 MB payload limit
      const chunks: QueuedLocalFile[][] = []
      let currentChunk: QueuedLocalFile[] = []
      let currentBytes = 0
      for (const f of filesToSend) {
        if (currentChunk.length >= MAX_FILES_PER_CHUNK || (currentChunk.length > 0 && currentBytes + f.byteSize > MAX_CHUNK_BYTES)) {
          chunks.push(currentChunk)
          currentChunk = []
          currentBytes = 0
        }
        currentChunk.push(f)
        currentBytes += f.byteSize
      }
      if (currentChunk.length > 0) chunks.push(currentChunk)

      let processedFilesCount = 0
      let latestSnapshot: BulkSessionSnapshot | null = null

      for (const chunk of chunks) {
        const res = await apiFetch(`/api/questions/bulk-json-import/sessions/${activeSessionId}/files`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          timeoutMs: 90000,
          body: JSON.stringify({
            files: chunk.map((f) => ({ filename: f.filename, content: f.content, byteSize: f.byteSize })),
          }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok || json.status !== 'success') {
          setNotice({ type: 'error', text: json.message || 'Failed while analyzing a file chunk.' })
          return
        }
        latestSnapshot = json.data
        processedFilesCount += chunk.length
        setAnalyzeProgress({ done: processedFilesCount, total: filesToSend.length })
      }

      if (latestSnapshot) {
        setSession(latestSnapshot)
        setQueuedFiles([])
        setNotice({
          type: 'success',
          text: `Analyzed ${latestSnapshot.summary.totalFiles} file(s): ${latestSnapshot.summary.readyToImportQuestions} of ${latestSnapshot.summary.totalQuestions} question(s) ready to import across ${latestSnapshot.unitGroups.length} syllabus unit(s).`,
        })
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Error analyzing JSON files.' })
    } finally {
      setAnalyzing(false)
      setAnalyzeProgress(null)
    }
  }

  const handleRemoveAnalyzedFile = async (fileId: string) => {
    if (!session) return
    const res = await apiFetch(`/api/questions/bulk-json-import/sessions/${session.sessionId}/files/${fileId}`, {
      method: 'DELETE',
      headers: authHeaders,
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok && json.status === 'success') {
      setSession(json.data)
    }
  }

  const openManualMappingModal = (file: BulkAnalyzedFileRecord, specificQuestionKeys?: string[]) => {
    void ensureCatalogLoaded()
    const seed = file.primaryDestination || file.candidates[0]
    setEditingMappingFileId(file.fileId)
    setEditingQuestionKeys(specificQuestionKeys)
    setManualGroup(seed?.examGroup || defaultContext.category || 'group1')
    setManualSubject(seed?.subjectId || 'general-studies')
    setManualStandard(seed?.standard || defaultContext.classId || 7)
    setManualUnitId(seed?.unitId || defaultContext.unitId || 1)
    setManualLessonId(seed?.lessonId || '')
    setManualTopic(seed?.topic || '')
  }

  // Cascade options for manual mapping editor
  const filteredByGroupSubjStdUnit = useMemo(() => {
    const groupSet = manualGroup === 'group2a' ? new Set(['group2a', 'group2']) : new Set([manualGroup])
    return syllabusCatalog.filter(
      (n) =>
        groupSet.has(n.examGroup) &&
        n.subjectId === manualSubject &&
        n.standard === Number(manualStandard)
    )
  }, [syllabusCatalog, manualGroup, manualSubject, manualStandard])

  const availableUnitsForManual = useMemo(() => {
    const map = new Map<number, string>()
    for (const n of filteredByGroupSubjStdUnit) {
      if (!map.has(n.unitId)) map.set(n.unitId, n.unitTitle)
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0])
  }, [filteredByGroupSubjStdUnit])

  const availableLessonsForManual = useMemo(
    () => filteredByGroupSubjStdUnit.filter((n) => n.unitId === Number(manualUnitId)),
    [filteredByGroupSubjStdUnit, manualUnitId]
  )

  const selectedManualLessonNode = useMemo(
    () => availableLessonsForManual.find((l) => l.lessonId === manualLessonId) || availableLessonsForManual[0] || null,
    [availableLessonsForManual, manualLessonId]
  )

  useEffect(() => {
    if (availableUnitsForManual.length > 0 && !availableUnitsForManual.some(([uid]) => uid === Number(manualUnitId))) {
      setManualUnitId(availableUnitsForManual[0][0])
    }
  }, [availableUnitsForManual, manualUnitId])

  useEffect(() => {
    if (availableLessonsForManual.length > 0 && !availableLessonsForManual.some((l) => l.lessonId === manualLessonId)) {
      const first = availableLessonsForManual[0]
      setManualLessonId(first.lessonId)
      setManualTopic(first.topics[0] || first.lessonTitle)
    }
  }, [availableLessonsForManual, manualLessonId])

  const applyManualMappingDestination = async (dest: SyllabusDestinationRef) => {
    if (!session || !editingMappingFileId) return
    setSavingManualMap(true)
    try {
      const res = await apiFetch(
        `/api/questions/bulk-json-import/sessions/${session.sessionId}/files/${editingMappingFileId}/mapping`,
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            destination: dest,
            applyToAllQuestions: !editingQuestionKeys,
            questionKeys: editingQuestionKeys,
          }),
        }
      )
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.status === 'success') {
        setSession(json.data)
        setEditingMappingFileId(null)
        setEditingQuestionKeys(undefined)
        setNotice({
          type: 'success',
          text: `Updated manual mapping → Std ${dest.standard} • Unit ${dest.unitId} • ${dest.lessonTitle}.`,
        })
      } else {
        setNotice({ type: 'error', text: json.message || 'Failed to apply manual mapping.' })
      }
    } finally {
      setSavingManualMap(false)
    }
  }

  const handleImportAllApproved = async (retryFailedOnly = false) => {
    if (!session || importing || retrying) return
    if (retryFailedOnly) setRetrying(true)
    else setImporting(true)
    setNotice(null)

    const allSavedIds: number[] = []
    let totalCommitted = 0
    try {
      while (true) {
        const endpoint = retryFailedOnly
          ? `/api/questions/bulk-json-import/sessions/${session.sessionId}/retry-failed`
          : `/api/questions/bulk-json-import/sessions/${session.sessionId}/import-next`

        const res = await apiFetch(endpoint, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          timeoutMs: 90000,
          body: JSON.stringify({ batchFileLimit: 4 }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok || json.status !== 'success') {
          setNotice({ type: 'error', text: json.message || 'Import batch failed.' })
          break
        }

        const processed: any[] = json.data?.processedInBatch || []
        const latestSession: BulkSessionSnapshot = json.data?.session
        if (latestSession) setSession(latestSession)

        for (const p of processed) {
          totalCommitted += Number(p.importedCount || 0) + Number(p.updatedCount || 0)
        }
        if (latestSession) {
          for (const f of latestSession.files) {
            for (const sid of f.importResult?.savedIds || []) allSavedIds.push(sid)
          }
        }

        if (processed.length === 0) break
        const hasMore = retryFailedOnly
          ? latestSession.files.some((f) => f.importStatus === 'FAILED' || f.importStatus === 'PARTIAL')
          : latestSession.files.some((f) => f.importStatus === 'PENDING')
        if (!hasMore || retryFailedOnly) break
      }

      if (totalCommitted > 0) {
        onSavedToQuestionBank?.(Array.from(new Set(allSavedIds)), totalCommitted)
        setNotice({
          type: 'success',
          text: isFullImportActive
            ? `Successfully imported ${totalCommitted} question(s) into Question Bank Staging (0 rejected, 0 skipped).`
            : `Imported ${totalCommitted} approved MCQ(s) into Question Bank Staging.`,
        })
      } else if (session) {
        setNotice({
          type: 'success',
          text: 'Import completed. All records in this batch are already persisted in Question Bank Staging.',
        })
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Import failed unexpectedly.' })
    } finally {
      setImporting(false)
      setRetrying(false)
    }
  }

  const handleDownloadReport = async (format: 'json' | 'csv') => {
    if (!session) return
    const res = await apiFetch(`/api/questions/bulk-json-import/sessions/${session.sessionId}/report?format=${format}`, {
      headers: authHeaders,
    })
    if (!res.ok) {
      setNotice({ type: 'error', text: 'Failed to generate import completion report.' })
      return
    }
    const blob = format === 'csv'
      ? new Blob([await res.text()], { type: 'text/csv;charset=utf-8' })
      : new Blob([JSON.stringify((await res.json()).data, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `tnpsc-bulk-import-report-${session.sessionId}.${format}`
    a.click()
    URL.revokeObjectURL(url)
  }

  const toggleExpandFile = (fileId: string) => {
    setExpandedFileIds((prev) => {
      const next = new Set(prev)
      if (next.has(fileId)) next.delete(fileId)
      else next.add(fileId)
      return next
    })
  }

  const statusBadgeStyle = (status: string): React.CSSProperties => {
    if (status === 'MAPPED' || status === 'COMPLETED') {
      return { background: 'rgba(16,185,129,0.18)', color: '#6ee7b7', border: '1px solid rgba(52,211,153,0.4)' }
    }
    if (status === 'MANUAL_REVIEW' || status === 'PARTIAL') {
      return { background: 'rgba(245,158,11,0.18)', color: '#fcd34d', border: '1px solid rgba(251,191,36,0.4)' }
    }
    if (status === 'UNMAPPED') {
      return { background: 'rgba(168,85,247,0.18)', color: '#e9d5ff', border: '1px solid rgba(192,132,252,0.4)' }
    }
    return { background: 'rgba(239,68,68,0.18)', color: '#fca5a5', border: '1px solid rgba(248,113,113,0.4)' }
  }

  const editingFile = session?.files.find((f) => f.fileId === editingMappingFileId) || null
  const isFullImportActive = session ? session.summary.fullImportMode !== false : fullImportMode
  const pendingToImportCount = session
    ? session.files.filter(
        (f) =>
          f.importStatus === 'PENDING' &&
          (isFullImportActive ? f.stats.detectedQuestions > 0 : f.stats.validQuestions > 0)
      ).length
    : 0
  const failedOrPartialCount = session
    ? session.files.filter((f) => f.importStatus === 'FAILED' || f.importStatus === 'PARTIAL').length
    : 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <input
        ref={multiInputRef}
        type="file"
        accept=".json,application/json"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => void handleFilesPicked(e.target.files)}
      />
      <input
        ref={replaceInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => void handleFilesPicked(e.target.files)}
      />

      {notice && (
        <div
          style={{
            padding: '0.68rem 0.9rem',
            borderRadius: '10px',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            fontSize: '0.82rem',
            background: notice.type === 'success' ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)',
            border: `1px solid ${notice.type === 'success' ? 'rgba(52,211,153,0.4)' : 'rgba(248,113,113,0.4)'}`,
            color: notice.type === 'success' ? '#6ee7b7' : '#fca5a5',
          }}
        >
          {notice.type === 'success' ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* MULTI-FILE DROPZONE */}
      <div
        className={`pypm-dropzone ${dragOver ? 'is-dragover' : ''} ${queuedFiles.length > 0 || session ? 'has-file' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          setReplaceTargetId(null)
          void handleFilesPicked(e.dataTransfer.files)
        }}
      >
        <Layers size={32} style={{ color: session ? '#34d399' : '#c084fc' }} />
        <div style={{ fontSize: '0.94rem', fontWeight: 700, color: '#f8fafc' }}>
          Bulk Unit-wise JSON Import — Upload 10, 15, 20, 50+ Lesson JSON Files at Once
        </div>
        <div style={{ fontSize: '0.78rem', color: '#94a3b8', maxWidth: '720px', textAlign: 'center' }}>
          Automatically maps uploaded records across{' '}
          <strong style={{ color: '#e2e8f0' }}>Exam Group → Subject → Standard → Unit → Lesson → Topic</strong>,
          preserves original question data (including duplicates &amp; incomplete records), and imports 100% into Question Bank staging.
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.32rem 0.72rem',
            borderRadius: '999px',
            background: fullImportMode ? 'rgba(16,185,129,0.16)' : 'rgba(15,23,42,0.7)',
            border: `1px solid ${fullImportMode ? 'rgba(52,211,153,0.45)' : 'rgba(148,163,184,0.28)'}`,
            color: fullImportMode ? '#6ee7b7' : '#cbd5e1',
            fontSize: '0.76rem',
            fontWeight: 700,
            cursor: 'pointer',
            marginTop: '0.2rem',
          }}
        >
          <input
            type="checkbox"
            checked={fullImportMode}
            onChange={async (e) => {
              const nextVal = e.target.checked
              setFullImportMode(nextVal)
              if (session?.sessionId) {
                const res = await apiFetch(`/api/questions/bulk-json-import/sessions/${session.sessionId}/mode`, {
                  method: 'PATCH',
                  headers: { ...authHeaders, 'Content-Type': 'application/json' },
                  body: JSON.stringify({ fullImportMode: nextVal }),
                })
                const json = await res.json().catch(() => ({}))
                if (res.ok && json.status === 'success') setSession(json.data)
              }
            }}
          />
          <span>Import All Questions – Full Import Mode (0% Filtering / 0% Rejection)</span>
        </label>

        <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
          <button
            type="button"
            className="pypm-btn pypm-btn-purple pypm-btn-sm"
            onClick={() => {
              setReplaceTargetId(null)
              multiInputRef.current?.click()
            }}
          >
            <Upload size={14} /> Select Multiple JSON Files
          </button>

          {queuedFiles.length > 0 && (
            <>
              <button
                type="button"
                className="pypm-btn pypm-btn-primary pypm-btn-sm"
                disabled={analyzing}
                onClick={() => void handleAnalyzeAllFiles()}
              >
                {analyzing ? <Loader2 size={14} className="pypm-spin" /> : <Sparkles size={14} />}
                <span>
                  {analyzing && analyzeProgress
                    ? `Analyzing ${analyzeProgress.done}/${analyzeProgress.total} Files...`
                    : `Analyze All Files (${queuedFiles.length})`}
                </span>
              </button>
              <button
                type="button"
                className="pypm-btn pypm-btn-danger pypm-btn-sm"
                disabled={analyzing}
                onClick={() => setQueuedFiles([])}
              >
                <Trash2 size={13} /> Clear Queue
              </button>
            </>
          )}

          {session && (
            <button
              type="button"
              className="pypm-btn pypm-btn-secondary pypm-btn-sm"
              onClick={() => {
                setSession(null)
                setQueuedFiles([])
                setExpandedFileIds(new Set())
                setEditingMappingFileId(null)
                setNotice(null)
              }}
            >
              <RefreshCw size={13} /> Start New Batch
            </button>
          )}
        </div>
      </div>

      {/* QUEUED FILES PRE-ANALYSIS LIST */}
      {queuedFiles.length > 0 && (
        <div
          style={{
            padding: '0.75rem 0.9rem',
            borderRadius: '12px',
            background: 'rgba(15,23,42,0.75)',
            border: '1px solid rgba(168,85,247,0.32)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
          }}
        >
          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#e9d5ff' }}>
            Queued JSON Files Ready for Automatic Analysis ({queuedFiles.length})
          </div>
          <div style={{ maxHeight: '180px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.32rem' }}>
            {queuedFiles.map((qf, idx) => (
              <div
                key={qf.localId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  padding: '0.38rem 0.6rem',
                  borderRadius: '8px',
                  background: 'rgba(2,6,23,0.6)',
                  fontSize: '0.77rem',
                }}
              >
                <span style={{ color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong style={{ color: '#94a3b8' }}>#{idx + 1}</strong> {qf.filename}{' '}
                  <span style={{ color: '#64748b' }}>({(qf.byteSize / 1024).toFixed(1)} KB)</span>
                </span>
                <span style={{ display: 'inline-flex', gap: '0.35rem', flexShrink: 0 }}>
                  <button
                    type="button"
                    className="pypm-btn pypm-btn-secondary pypm-btn-sm"
                    style={{ padding: '0.2rem 0.45rem', fontSize: '0.72rem' }}
                    onClick={() => {
                      setReplaceTargetId({ kind: 'queued', id: qf.localId })
                      replaceInputRef.current?.click()
                    }}
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    className="pypm-btn pypm-btn-danger pypm-btn-sm"
                    style={{ padding: '0.2rem 0.45rem', fontSize: '0.72rem' }}
                    onClick={() => setQueuedFiles((prev) => prev.filter((x) => x.localId !== qf.localId))}
                  >
                    Remove
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ANALYZED SESSION PREVIEW DASHBOARD */}
      {session && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Simplified Full-Import KPI Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.55rem' }}>
            {[
              { label: 'Total Uploaded Files', value: session.summary.totalFiles, color: '#e2e8f0' },
              { label: 'Total Analyzed Files', value: session.summary.analyzedFiles, color: '#38bdf8' },
              { label: 'Total Questions Detected', value: session.summary.totalQuestions, color: '#38bdf8' },
              { label: 'Total Questions Ready to Import', value: session.summary.readyToImportQuestions, color: '#34d399' },
              { label: 'Total Questions Imported', value: session.summary.questionsImported, color: '#6ee7b7' },
              {
                label: 'Mapping Review Required',
                value: session.summary.manualReviewFiles + session.summary.unmappedFiles,
                color: session.summary.manualReviewFiles + session.summary.unmappedFiles > 0 ? '#fbbf24' : '#64748b',
              },
            ].map((stat) => (
              <div key={stat.label} className="pypm-preview-stat">
                <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>{stat.label}</div>
                <div style={{ fontSize: '1.12rem', fontWeight: 800, color: stat.color }}>{stat.value}</div>
              </div>
            ))}
          </div>

          {/* Real-time Import Progress & Action Bar */}
          <div
            style={{
              padding: '0.85rem 1rem',
              borderRadius: '12px',
              background: 'rgba(15,23,42,0.88)',
              border: '1px solid rgba(99,102,241,0.35)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem',
            }}
          >
            <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', fontSize: '0.8rem', color: '#cbd5e1' }}>
              <span>
                Files processed:{' '}
                <strong style={{ color: '#38bdf8' }}>
                  {session.summary.filesProcessed}/{session.summary.totalFiles}
                </strong>
              </span>
              <span>
                Detected: <strong style={{ color: '#e2e8f0' }}>{session.summary.totalQuestions}</strong>
              </span>
              <span>
                Ready to import: <strong style={{ color: '#34d399' }}>{session.summary.readyToImportQuestions}</strong>
              </span>
              <span>
                Questions imported: <strong style={{ color: '#6ee7b7' }}>{session.summary.questionsImported}</strong>
              </span>
              <span>
                Mapping review files: <strong style={{ color: '#fbbf24' }}>{session.summary.manualReviewFiles + session.summary.unmappedFiles}</strong>
              </span>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {failedOrPartialCount > 0 && (
                <button
                  type="button"
                  className="pypm-btn pypm-btn-purple pypm-btn-sm"
                  disabled={importing || retrying}
                  onClick={() => void handleImportAllApproved(true)}
                >
                  {retrying ? <Loader2 size={14} className="pypm-spin" /> : <RotateCcw size={14} />}
                  <span>Retry Failed Files ({failedOrPartialCount})</span>
                </button>
              )}

              <button
                type="button"
                className="pypm-btn pypm-btn-primary"
                disabled={importing || retrying || pendingToImportCount === 0}
                onClick={() => void handleImportAllApproved(false)}
              >
                {importing ? <Loader2 size={15} className="pypm-spin" /> : <Sparkles size={15} />}
                <span>
                  {importing
                    ? `Importing (${session.summary.filesProcessed}/${session.summary.totalFiles})...`
                    : isFullImportActive
                      ? `IMPORT ALL QUESTIONS (${session.summary.readyToImportQuestions})`
                      : `IMPORT ALL APPROVED QUESTIONS (${session.summary.validQuestions})`}
                </span>
              </button>
            </div>
          </div>

          {/* Preview Tab Switcher: File-wise Table vs Unit-wise Tree */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'inline-flex', gap: '4px', padding: '3px', borderRadius: '9px', background: 'rgba(2,6,23,0.7)', border: '1px solid rgba(148,163,184,0.2)' }}>
              <button
                type="button"
                className={`pypm-btn pypm-btn-sm ${previewTab === 'files' ? 'pypm-btn-purple' : 'pypm-btn-secondary'}`}
                onClick={() => setPreviewTab('files')}
              >
                <Table size={13} /> File-wise Breakdown ({session.files.length})
              </button>
              <button
                type="button"
                className={`pypm-btn pypm-btn-sm ${previewTab === 'units' ? 'pypm-btn-purple' : 'pypm-btn-secondary'}`}
                onClick={() => setPreviewTab('units')}
              >
                <FolderTree size={13} /> Unit-wise Syllabus Grouping ({session.unitGroups.length} Units)
              </button>
            </div>

            {session.summary.filesProcessed > 0 && (
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <button type="button" className="pypm-btn pypm-btn-secondary pypm-btn-sm" onClick={() => void handleDownloadReport('json')}>
                  <Download size={13} /> Report JSON
                </button>
                <button type="button" className="pypm-btn pypm-btn-secondary pypm-btn-sm" onClick={() => void handleDownloadReport('csv')}>
                  <Download size={13} /> Report CSV
                </button>
                {onViewInQuestionBank && session.summary.questionsImported > 0 && (
                  <button type="button" className="pypm-btn pypm-btn-purple pypm-btn-sm" onClick={onViewInQuestionBank}>
                    <ExternalLink size={13} /> View in Question Bank Staging
                  </button>
                )}
              </div>
            )}
          </div>

          {/* MANUAL MAPPING INLINE PANEL */}
          {editingFile && (
            <div
              style={{
                padding: '0.9rem',
                borderRadius: '12px',
                background: 'rgba(30,27,75,0.65)',
                border: '1px solid rgba(192,132,252,0.55)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.75rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#e9d5ff', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <MapPin size={16} />
                  <span>
                    Manual Syllabus Mapping: <strong style={{ color: '#fff' }}>{editingFile.filename}</strong>
                    {editingQuestionKeys ? ` (${editingQuestionKeys.length} selected question)` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="pypm-btn pypm-btn-secondary pypm-btn-sm"
                  onClick={() => {
                    setEditingMappingFileId(null)
                    setEditingQuestionKeys(undefined)
                  }}
                >
                  Close
                </button>
              </div>

              {editingFile.candidates.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <div style={{ fontSize: '0.74rem', color: '#cbd5e1', fontWeight: 600 }}>AI Ranked Syllabus Candidates:</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                    {editingFile.candidates.slice(0, 4).map((cand, idx) => (
                      <button
                        key={`${cand.lessonId || idx}`}
                        type="button"
                        className="pypm-btn pypm-btn-secondary pypm-btn-sm"
                        disabled={savingManualMap}
                        onClick={() => void applyManualMappingDestination(cand)}
                        style={{ fontSize: '0.74rem', textAlign: 'left' }}
                      >
                        <span>
                          {cand.examGroup.toUpperCase()} · Std {cand.standard} · Unit {cand.unitId} ·{' '}
                          <strong>{cand.lessonNumber} {cand.lessonTitle}</strong> ({cand.confidence}%)
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem' }}>
                <select className="pypm-input" value={manualGroup} onChange={(e) => setManualGroup(e.target.value)}>
                  <option value="group1">TNPSC Group 1</option>
                  <option value="group2">TNPSC Group 2</option>
                  <option value="group2a">TNPSC Group 2A</option>
                  <option value="group4">TNPSC Group 4</option>
                </select>
                <select className="pypm-input" value={manualSubject} onChange={(e) => setManualSubject(e.target.value)}>
                  <option value="general-studies">General Studies</option>
                  <option value="aptitude">Aptitude &amp; Mental Ability</option>
                  <option value="general-tamil">General Tamil</option>
                  <option value="general-english">General English</option>
                </select>
                <select className="pypm-input" value={manualStandard} onChange={(e) => setManualStandard(Number(e.target.value))}>
                  {[6, 7, 8, 9, 10, 11, 12].map((s) => (
                    <option key={s} value={s}>{s}th Standard</option>
                  ))}
                </select>
                <select className="pypm-input" value={manualUnitId} onChange={(e) => setManualUnitId(Number(e.target.value))}>
                  {availableUnitsForManual.length === 0 ? (
                    <option value={1}>Unit 1</option>
                  ) : (
                    availableUnitsForManual.map(([uid, utitle]) => (
                      <option key={uid} value={uid}>Unit {uid}: {utitle}</option>
                    ))
                  )}
                </select>
                <select className="pypm-input" value={manualLessonId} onChange={(e) => setManualLessonId(e.target.value)}>
                  {availableLessonsForManual.length === 0 ? (
                    <option value="">-- No lessons in selection --</option>
                  ) : (
                    availableLessonsForManual.map((l) => (
                      <option key={l.lessonId} value={l.lessonId}>
                        {l.lessonNumber ? `${l.lessonNumber} ` : ''}{l.lessonTitle}
                      </option>
                    ))
                  )}
                </select>
                {selectedManualLessonNode && selectedManualLessonNode.topics.length > 0 ? (
                  <select className="pypm-input" value={manualTopic} onChange={(e) => setManualTopic(e.target.value)}>
                    {selectedManualLessonNode.topics.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="pypm-input"
                    value={manualTopic}
                    onChange={(e) => setManualTopic(e.target.value)}
                    placeholder="Topic name"
                  />
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="pypm-btn pypm-btn-primary pypm-btn-sm"
                  disabled={savingManualMap || !selectedManualLessonNode}
                  onClick={() => {
                    if (!selectedManualLessonNode) return
                    void applyManualMappingDestination({
                      examGroup: manualGroup,
                      subjectId: selectedManualLessonNode.subjectId,
                      subjectName: selectedManualLessonNode.subjectName,
                      standard: selectedManualLessonNode.standard,
                      unitId: selectedManualLessonNode.unitId,
                      syllabusUnitId: selectedManualLessonNode.syllabusUnitId,
                      unitTitle: selectedManualLessonNode.unitTitle,
                      lessonId: selectedManualLessonNode.lessonId,
                      lessonNumber: selectedManualLessonNode.lessonNumber,
                      lessonTitle: selectedManualLessonNode.lessonTitle,
                      topic: manualTopic || selectedManualLessonNode.topics[0] || selectedManualLessonNode.lessonTitle,
                      availableTopics: selectedManualLessonNode.topics,
                    })
                  }}
                >
                  {savingManualMap ? <Loader2 size={14} className="pypm-spin" /> : <CheckCircle2 size={14} />}
                  <span>Apply Manual Syllabus Mapping</span>
                </button>
              </div>
            </div>
          )}

          {/* FILE-WISE BREAKDOWN TABLE */}
          {previewTab === 'files' && (
            <div style={{ overflowX: 'auto', borderRadius: '12px', border: '1px solid rgba(148,163,184,0.2)', background: 'rgba(2,6,23,0.75)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: 'rgba(15,23,42,0.95)', color: '#cbd5e1', borderBottom: '1px solid rgba(148,163,184,0.2)' }}>
                    <th style={{ padding: '0.6rem 0.65rem' }}>JSON File</th>
                    <th style={{ padding: '0.6rem 0.5rem' }}>Standard</th>
                    <th style={{ padding: '0.6rem 0.5rem' }}>Subject</th>
                    <th style={{ padding: '0.6rem 0.5rem' }}>Unit</th>
                    <th style={{ padding: '0.6rem 0.5rem' }}>Lesson</th>
                    <th style={{ padding: '0.6rem 0.5rem' }}>Topic</th>
                    <th style={{ padding: '0.6rem 0.5rem', textAlign: 'right' }}>Questions</th>
                    <th style={{ padding: '0.6rem 0.5rem' }}>Status</th>
                    <th style={{ padding: '0.6rem 0.65rem', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {session.files.map((file) => {
                    const dest = file.primaryDestination
                    const isExpanded = expandedFileIds.has(file.fileId)
                    const activeQFilter = questionFilterByFile[file.fileId] || 'all'
                    const filteredQuestions = file.questions.filter((q) =>
                      activeQFilter === 'all' ? true : q.validationStatus === activeQFilter
                    )

                    return (
                      <React.Fragment key={file.fileId}>
                        <tr style={{ borderBottom: '1px solid rgba(148,163,184,0.12)', color: '#e2e8f0' }}>
                          <td style={{ padding: '0.55rem 0.65rem', fontWeight: 600 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                              <button
                                type="button"
                                onClick={() => toggleExpandFile(file.fileId)}
                                style={{ background: 'none', border: 'none', color: '#c084fc', cursor: 'pointer', padding: 0 }}
                                title="Expand questions preview"
                              >
                                {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                              </button>
                              <FileJson size={14} style={{ color: '#38bdf8', flexShrink: 0 }} />
                              <span style={{ wordBreak: 'break-word' }}>{file.filename}</span>
                            </div>
                            {file.isSplitAcrossLessons && (
                              <div style={{ fontSize: '0.68rem', color: '#38bdf8', marginLeft: '1.3rem' }}>
                                Split across {file.lessonGroups.length} lesson/topic groups
                              </div>
                            )}
                            {file.conflicts.length > 0 && (
                              <div style={{ fontSize: '0.68rem', color: '#fcd34d', marginLeft: '1.3rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                                <AlertTriangle size={11} /> {file.conflicts[0]}
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '0.55rem 0.5rem' }}>{dest ? `${dest.standard}th` : '—'}</td>
                          <td style={{ padding: '0.55rem 0.5rem' }}>{dest ? dest.subjectName : '—'}</td>
                          <td style={{ padding: '0.55rem 0.5rem' }}>
                            {dest ? `Unit ${dest.unitId}` : '—'}
                          </td>
                          <td style={{ padding: '0.55rem 0.5rem', maxWidth: '210px' }}>
                            {dest ? (
                              <span>
                                {dest.lessonNumber ? `Lesson ${dest.lessonNumber} · ` : ''}
                                {dest.lessonTitle}
                              </span>
                            ) : (
                              <span style={{ color: '#f87171' }}>Unmapped</span>
                            )}
                          </td>
                          <td style={{ padding: '0.55rem 0.5rem', maxWidth: '180px' }}>{dest?.topic || '—'}</td>
                          <td style={{ padding: '0.55rem 0.5rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <strong>{file.stats.detectedQuestions}</strong>
                            <div style={{ fontSize: '0.66rem', color: '#94a3b8' }}>
                              <span style={{ color: '#34d399' }}>
                                {isFullImportActive ? `${file.stats.detectedQuestions} ready` : `${file.stats.validQuestions} ok`}
                              </span>
                            </div>
                          </td>
                          <td style={{ padding: '0.55rem 0.5rem' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', alignItems: 'flex-start' }}>
                              <span
                                style={{
                                  ...statusBadgeStyle(file.mappingStatus),
                                  padding: '0.15rem 0.45rem',
                                  borderRadius: '999px',
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                }}
                              >
                                {file.mappingStatus} ({file.mappingConfidence}%)
                              </span>
                              {file.importStatus !== 'PENDING' && (
                                <span
                                  style={{
                                    ...statusBadgeStyle(file.importStatus),
                                    padding: '0.12rem 0.42rem',
                                    borderRadius: '999px',
                                    fontSize: '0.64rem',
                                    fontWeight: 700,
                                  }}
                                >
                                  {file.importStatus}: {file.importResult.importedCount + file.importResult.updatedCount} imported
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '0.55rem 0.65rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: '0.3rem' }}>
                              <button
                                type="button"
                                className="pypm-btn pypm-btn-secondary pypm-btn-sm"
                                style={{ padding: '0.22rem 0.48rem', fontSize: '0.7rem' }}
                                onClick={() => openManualMappingModal(file)}
                              >
                                Map
                              </button>
                              <button
                                type="button"
                                className="pypm-btn pypm-btn-secondary pypm-btn-sm"
                                style={{ padding: '0.22rem 0.48rem', fontSize: '0.7rem' }}
                                onClick={() => {
                                  setReplaceTargetId({ kind: 'analyzed', id: file.fileId })
                                  replaceInputRef.current?.click()
                                }}
                              >
                                Replace
                              </button>
                              <button
                                type="button"
                                className="pypm-btn pypm-btn-danger pypm-btn-sm"
                                style={{ padding: '0.22rem 0.48rem', fontSize: '0.7rem' }}
                                onClick={() => void handleRemoveAnalyzedFile(file.fileId)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr>
                            <td colSpan={9} style={{ padding: '0.75rem', background: 'rgba(15,23,42,0.65)' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                                  <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                                    {file.mappingExplanation}
                                  </div>
                                  <div style={{ display: 'inline-flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                                    {(['all', 'valid', 'duplicate', 'invalid', 'needs_review'] as const).map((flt) => (
                                      <button
                                        key={flt}
                                        type="button"
                                        className={`pypm-btn pypm-btn-sm ${activeQFilter === flt ? 'pypm-btn-purple' : 'pypm-btn-secondary'}`}
                                        style={{ padding: '0.18rem 0.5rem', fontSize: '0.68rem' }}
                                        onClick={() => setQuestionFilterByFile((prev) => ({ ...prev, [file.fileId]: flt }))}
                                      >
                                        {flt.replace('_', ' ').toUpperCase()}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <div style={{ maxHeight: '280px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                                  {filteredQuestions.slice(0, 60).map((q) => (
                                    <div
                                      key={q.questionKey}
                                      style={{
                                        padding: '0.55rem 0.7rem',
                                        borderRadius: '8px',
                                        background: 'rgba(2,6,23,0.8)',
                                        border: `1px solid ${
                                          q.validationStatus === 'valid'
                                            ? 'rgba(52,211,153,0.28)'
                                            : q.validationStatus === 'duplicate'
                                              ? 'rgba(192,132,252,0.35)'
                                              : 'rgba(251,191,36,0.35)'
                                        }`,
                                        fontSize: '0.75rem',
                                      }}
                                    >
                                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                                        <div style={{ fontWeight: 700, color: '#f8fafc' }}>
                                          Q{q.questionNumber}: {q.questionText || '(Empty)'}
                                        </div>
                                        <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                                          <span style={{ fontSize: '0.68rem', color: q.validationStatus === 'valid' ? '#34d399' : q.validationStatus === 'duplicate' ? '#c084fc' : '#fbbf24', fontWeight: 700 }}>
                                            {q.validationStatus.toUpperCase()}
                                            {q.importedQuestionId ? ` · Staged #${q.importedQuestionId}` : ''}
                                          </span>
                                          {q.validationStatus === 'needs_review' && (
                                            <button
                                              type="button"
                                              className="pypm-btn pypm-btn-secondary pypm-btn-sm"
                                              style={{ padding: '0.12rem 0.4rem', fontSize: '0.66rem' }}
                                              onClick={() => openManualMappingModal(file, [q.questionKey])}
                                            >
                                              Map Q
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                      <div style={{ color: '#94a3b8', marginTop: '0.2rem' }}>
                                        A) {q.optionA || '—'} · B) {q.optionB || '—'} · C) {q.optionC || '—'} · D) {q.optionD || '—'} ·{' '}
                                        <strong style={{ color: '#34d399' }}>Ans: {q.correctAnswerLetter || 'Missing'}</strong>
                                      </div>
                                      {q.destination && (
                                        <div style={{ color: '#7dd3fc', fontSize: '0.7rem', marginTop: '0.2rem' }}>
                                          Destination: {q.destination.examGroup.toUpperCase()} → {q.destination.subjectName} → Std {q.destination.standard} → Unit {q.destination.unitId} → {q.destination.lessonNumber} {q.destination.lessonTitle} → {q.destination.topic}
                                        </div>
                                      )}
                                      {q.issues.length > 0 && (
                                        <div style={{ color: '#fca5a5', fontSize: '0.7rem', marginTop: '0.2rem' }}>
                                          {q.issues.join(' · ')}
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* UNIT-WISE SYLLABUS HIERARCHY GROUPING VIEW */}
          {previewTab === 'units' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {session.unitGroups.map((ug) => (
                <div
                  key={ug.unitKey}
                  style={{
                    padding: '0.8rem 0.95rem',
                    borderRadius: '12px',
                    background: 'rgba(15,23,42,0.85)',
                    border: '1px solid rgba(148,163,184,0.22)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#f8fafc' }}>
                      {ug.standard === 999 ? 'Unmapped Queue' : `${ug.examGroup.toUpperCase()} · ${ug.subjectName} · Std ${ug.standard} · Unit ${ug.unitId}: ${ug.unitTitle}`}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                      Lessons: <strong style={{ color: '#e2e8f0' }}>{ug.lessons.length}</strong> · Questions:{' '}
                      <strong style={{ color: '#38bdf8' }}>{ug.totalQuestions}</strong> · Valid:{' '}
                      <strong style={{ color: '#34d399' }}>{ug.validQuestions}</strong> · Imported:{' '}
                      <strong style={{ color: '#6ee7b7' }}>{ug.importedQuestions}</strong>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {ug.lessons.map((l) => (
                      <div
                        key={l.lessonKey}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '0.4rem',
                          padding: '0.45rem 0.65rem',
                          borderRadius: '8px',
                          background: 'rgba(2,6,23,0.65)',
                          fontSize: '0.75rem',
                        }}
                      >
                        <div>
                          <strong style={{ color: '#e9d5ff' }}>
                            {l.lessonNumber !== '-' ? `Lesson ${l.lessonNumber}: ` : ''}
                            {l.lessonTitle}
                          </strong>
                          <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                            Topics: {l.topics.join(' · ') || '—'} | Files: {l.filenames.join(', ')}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '0.6rem', fontSize: '0.72rem', alignItems: 'center' }}>
                          <span style={{ color: '#38bdf8' }}>{l.totalQuestions} Qs</span>
                          <span style={{ color: '#34d399' }}>{l.validQuestions} valid</span>
                          {l.duplicateQuestions > 0 && <span style={{ color: '#c084fc' }}>{l.duplicateQuestions} dup</span>}
                          {l.reviewQuestions > 0 && <span style={{ color: '#fbbf24' }}>{l.reviewQuestions} review</span>}
                          <span style={{ color: '#6ee7b7', fontWeight: 700 }}>{l.importedQuestions} imported</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* IMPORT COMPLETION REPORT CARD */}
          {session.summary.filesProcessed > 0 && (
            <div
              style={{
                padding: '0.95rem 1.05rem',
                borderRadius: '12px',
                background: 'linear-gradient(155deg, rgba(16,185,129,0.12) 0%, rgba(15,23,42,0.92) 100%)',
                border: '1px solid rgba(52,211,153,0.4)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.7rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#6ee7b7', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <CheckCircle2 size={17} /> Import Completion Report ({session.sessionId})
                </div>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button type="button" className="pypm-btn pypm-btn-secondary pypm-btn-sm" onClick={() => void handleDownloadReport('json')}>
                    <Download size={13} /> Download JSON
                  </button>
                  <button type="button" className="pypm-btn pypm-btn-secondary pypm-btn-sm" onClick={() => void handleDownloadReport('csv')}>
                    <Download size={13} /> Download CSV
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem', fontSize: '0.78rem', color: '#e2e8f0' }}>
                <span>Total Questions Detected: <strong>{session.summary.totalQuestions}</strong></span>
                <span>Total Questions Imported: <strong style={{ color: '#6ee7b7' }}>{session.summary.questionsImported}</strong></span>
                <span>Total Questions Rejected: <strong style={{ color: '#94a3b8' }}>{session.summary.questionsRejected}</strong></span>
                <span>Total Questions Skipped: <strong style={{ color: '#94a3b8' }}>{session.summary.questionsSkipped}</strong></span>
                <span>Total Files Processed: <strong style={{ color: '#38bdf8' }}>{session.summary.filesProcessed}</strong></span>
                <span>Mapping Review Files: <strong style={{ color: '#fbbf24' }}>{session.summary.manualReviewFiles + session.summary.unmappedFiles}</strong></span>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', fontSize: '0.72rem' }}>
                {session.unitGroups
                  .filter((ug) => ug.standard !== 999)
                  .map((ug) => (
                    <span
                      key={`rpt_${ug.unitKey}`}
                      style={{
                        padding: '0.24rem 0.6rem',
                        borderRadius: '8px',
                        background: 'rgba(2,6,23,0.75)',
                        border: '1px solid rgba(52,211,153,0.28)',
                        color: '#cbd5e1',
                      }}
                    >
                      Std {ug.standard} Unit {ug.unitId}: <strong style={{ color: '#6ee7b7' }}>{ug.importedQuestions} imported</strong> / {ug.lessons.length} lesson(s)
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
