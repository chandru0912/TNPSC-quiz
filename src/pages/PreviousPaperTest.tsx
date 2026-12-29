import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  BookOpen,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eraser,
  FileText,
  Grid,
  Languages,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { apiFetch } from '../utils/api'
import { useStudentAuth } from '../context/StudentAuthContext'
import { useStudyMaterialsLanguage } from '../context/StudyMaterialsLanguageContext'
import { useStudyTimeTracker } from '../hooks/useStudyTimeTracker'
import { useMcqTranslations } from '../hooks/useMcqTranslations'
import { notifyStudentSync } from '../utils/studentSync'
import { buildAuthRedirectUrl, savePostLoginRedirect } from '../utils/authRedirect'
import { QuestionPalette, type QuestionPaletteStatus } from '../components/exam/QuestionPalette'
import {
  AwardCelebrationModal,
  AwardShieldLogo,
  type AchievementAwardResult,
} from '../components/exam/AchievementAwards'
import {
  clearCustomExamProgress,
  clearPracticeProgress,
  computeExamGrade,
  getCustomPaperSetById,
  loadCustomExamProgress,
  loadPracticeProgress,
  saveCustomExamProgress,
  savePracticeProgress,
  type CustomPaperSet,
  type PracticeQuestionState,
} from '../utils/previousPaperRunnerUtils'
import { findLocalTestBatchTest } from '../utils/testBatchStorage'
import { readBrowserTranslationCache } from '../hooks/useMcqTranslations'
import './PreviousPaperTest.css'

interface PreviousPaperTestProps {
  mode?: 'exam' | 'practice'
  isCustom?: boolean
  source?: 'previous-papers' | 'test-batch'
}

interface PaperMeta {
  id: number | string
  year: number
  exam: string
  category: string
  subjects: string
  totalQuestions: number
  durationMinutes: number
  marksPerQuestion: number
  totalMarks: number
}

interface RunnerQuestion {
  id: number | string
  questionNumber: number
  subject: string
  topic?: string | null
  questionText: string
  options: string[]
  optionE?: string
  optionETa?: string
  keyStatus?: 'valid' | 'dropped' | 'multi_answer'
  acceptedAnswers?: number[]
  questionTa?: string
  question_ta?: string
  optionsTa?: string[]
  options_ta?: string[]
  explanation_ta?: string | null
  translations?: {
    ta?: {
      question?: string
      options?: string[]
      explanation?: string | null
    }
  }
  // Only populated client-side for Custom JSON sets (never exposed pre-answer in UI)
  _customCorrectAnswer?: number
  _customExplanation?: string | null
  _customExplanationTa?: string | null
}

interface ExamAnswerState {
  selectedOption: number | null
  isMarkedForReview: boolean
  isVisited: boolean
}

interface SessionResultData {
  sessionId: number | string
  status: string
  submittedAt: string
  paper: {
    id: number | string
    year: number
    exam: string
    category: string
    subjects: string
  }
  summary: {
    totalQuestions: number
    attemptedQuestions: number
    correctAnswers: number
    incorrectAnswers: number
    unansweredQuestions: number
    unansweredECount?: number
    droppedCount?: number
    multiAnswerCount?: number
    score: number
    maxScore: number
    percentage: number
    accuracy: number
    awardType?: AchievementAwardResult
    timeSpentSeconds: number
  }
  reviewQuestions: {
    id: number | string
    questionNumber: number
    subject: string
    topic?: string | null
    questionText: string
    options: string[]
    optionE?: string
    optionETa?: string
    selectedOption: number | null
    correctAnswer: number
    acceptedAnswers?: number[]
    keyStatus?: 'valid' | 'dropped' | 'multi_answer'
    isDropped?: boolean
    isMultiAnswer?: boolean
    isOptionE?: boolean
    isCorrect: boolean
    explanation?: string | null
    explanationSource?: string
    answerStatus?: string
    questionTa?: string
    optionsTa?: string[]
    explanationTa?: string | null
  }[]
}

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':')
}

function formatDurationHuman(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

interface RunnerCachedTranslation {
  taQuestion?: string
  taOptions?: { A: string; B: string; C: string; D: string }
  taExplanation?: string
}

function toTaOptionsMap(opts?: string[] | null): RunnerCachedTranslation['taOptions'] | undefined {
  if (!Array.isArray(opts) || opts.length !== 4) return undefined
  return {
    A: String(opts[0] ?? ''),
    B: String(opts[1] ?? ''),
    C: String(opts[2] ?? ''),
    D: String(opts[3] ?? ''),
  }
}

function fromTaOptionsMap(
  taOpts: RunnerCachedTranslation['taOptions'] | undefined,
  fallback: string[]
): string[] {
  if (!taOpts) return fallback
  return [
    taOpts.A || fallback[0] || '',
    taOpts.B || fallback[1] || '',
    taOpts.C || fallback[2] || '',
    taOpts.D || fallback[3] || '',
  ]
}

const PreviousPaperTest = ({
  mode = 'exam',
  isCustom = false,
  source = 'previous-papers',
}: PreviousPaperTestProps) => {
  useStudyTimeTracker()
  const { paperId = '' } = useParams<{ paperId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const isTestBatchSource = source === 'test-batch'
  const listBackRoute = isTestBatchSource ? '/test-batch' : '/previous-papers'
  const progressStorageKey = isTestBatchSource ? `tb_${paperId}` : paperId
  const { token, student } = useStudentAuth()
  const { getCachedTranslation } = useStudyMaterialsLanguage()

  const activeMode: 'exam' | 'practice' =
    mode === 'practice' || searchParams.get('mode') === 'practice' ? 'practice' : 'exam'
  const isCustomPaper = isCustom || paperId.startsWith('custom-')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [paper, setPaper] = useState<PaperMeta | null>(null)
  const [sessionId, setSessionId] = useState<number | string | null>(null)
  const [questions, setQuestions] = useState<RunnerQuestion[]>([])

  // Exam mode state
  const [examAnswers, setExamAnswers] = useState<Record<number, ExamAnswerState>>({})
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0)
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [showLeaveModal, setShowLeaveModal] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [resultData, setResultData] = useState<SessionResultData | null>(null)
  const [celebrationState, setCelebrationState] = useState<{
    awardType: AchievementAwardResult
    percentage: number
    title?: string
  } | null>(null)
  const [showReviewAll, setShowReviewAll] = useState(false)
  const [examAttemptNonce, setExamAttemptNonce] = useState(0)

  // Practice mode state (strictly separate from Exam state)
  const [practiceAnswers, setPracticeAnswers] = useState<Record<number, PracticeQuestionState>>({})
  const [practiceVisited, setPracticeVisited] = useState<Record<number, boolean>>({})
  const [checkingQuestion, setCheckingQuestion] = useState(false)

  const [currentQNum, setCurrentQNum] = useState<number>(1)
  const [isPaletteOpenMobile, setIsPaletteOpenMobile] = useState(false)
  // Runner-scoped language toggle: synchronous Map<`${questionId}:${lang}`, ...> + React state mirror
  const [runnerLang, setRunnerLang] = useState<'en' | 'ta'>('en')
  const [runnerTranslationCache, setRunnerTranslationCache] = useState<
    Record<string | number, RunnerCachedTranslation>
  >({})
  const syncTranslationMapRef = useRef<Map<string, RunnerCachedTranslation>>(new Map())
  const translationAbortRef = useRef<AbortController | null>(null)
  const prefetchAbortRef = useRef<AbortController | null>(null)
  const translationReqIdRef = useRef(0)
  const [isGuestTranslating, setIsGuestTranslating] = useState(false)

  const autoSubmittedRef = useRef(false)
  const customExamStartedAtRef = useRef<number>(Date.now())
  const resultSessionParam = searchParams.get('resultSession')

  const handleLanguageChange = (lang: 'en' | 'ta') => {
    if (lang === 'en') {
      translationReqIdRef.current += 1
      translationAbortRef.current?.abort()
      translationAbortRef.current = null
      setIsGuestTranslating(false)
    }
    setRunnerLang(lang)
  }

  // Only invoke DB MCQ translator when authenticated on a DB Previous Paper
  const numericDbQuestions = useMemo(
    () => (!isCustomPaper && !isTestBatchSource && token ? questions.filter((q) => typeof q.id === 'number') : []),
    [isCustomPaper, isTestBatchSource, token, questions]
  )

  const { translations: pypTranslations, isActiveQuestionTranslating } = useMcqTranslations(
    numericDbQuestions,
    runnerLang,
    Math.max(0, currentQNum - 1),
    '/api/previous-papers/translate'
  )

  // Redirect to login ONLY for unauthenticated DB Previous Paper Exam Mode
  useEffect(() => {
    if (activeMode === 'exam' && !isCustomPaper && !isTestBatchSource && !token) {
      const query = searchParams.toString()
      const target = `/previous-papers/test/${paperId}${query ? `?${query}` : ''}`
      savePostLoginRedirect(target)
      navigate(buildAuthRedirectUrl('login', target), { replace: true, state: { from: target } })
    }
  }, [activeMode, isCustomPaper, isTestBatchSource, token, paperId, searchParams, navigate])

  // Load either Practice Mode or Exam Mode for Test Batch / DB / Custom JSON paper
  useEffect(() => {
    if (!paperId) return
    if (activeMode === 'exam' && !isCustomPaper && !isTestBatchSource && !token) {
      setLoading(false)
      return
    }

    let cancelled = false
    const init = async () => {
      try {
        setLoading(true)
        setError(null)
        setResultData(null)
        setShowReviewAll(false)
        autoSubmittedRef.current = false

        if (isTestBatchSource) {
          let batchPayload: { paper: PaperMeta; questions: RunnerQuestion[] } | null = null
          try {
            const tbRes = await apiFetch(`/api/test-batches/tests/${paperId}`)
            const tbJson = await tbRes.json().catch(() => null)
            if (tbRes.ok && tbJson?.status === 'success' && tbJson.data) {
              batchPayload = tbJson.data
            }
          } catch {
            // Fall through to localStorage fallback
          }

          if (!batchPayload) {
            const localMatch = findLocalTestBatchTest(paperId)
            if (localMatch && Array.isArray(localMatch.test.questions)) {
              batchPayload = {
                paper: {
                  id: localMatch.test.id,
                  year: localMatch.test.year || 2025,
                  exam: localMatch.batch.title,
                  category: localMatch.batch.examCategory,
                  subjects: localMatch.test.title,
                  totalQuestions: localMatch.test.questions.length,
                  durationMinutes: localMatch.test.durationMinutes,
                  marksPerQuestion: localMatch.test.marksPerQuestion,
                  totalMarks: localMatch.test.totalMarks,
                },
                questions: localMatch.test.questions.map((q, idx) => ({
                  id: q.id ?? idx + 1,
                  questionNumber: idx + 1,
                  subject: q.subject || localMatch.test.subject || 'General Studies',
                  topic: q.topic || null,
                  questionText: q.questionText,
                  options: q.options,
                  optionE: q.optionE,
                  optionETa: q.optionETa,
                  keyStatus: q.keyStatus,
                  acceptedAnswers: q.acceptedAnswers,
                  questionTa: q.questionTa,
                  optionsTa: q.optionsTa,
                  _customCorrectAnswer: q.correctAnswer,
                  _customExplanation: q.explanation ?? null,
                  _customExplanationTa: q.explanationTa ?? null,
                })),
              }
            }
          }

          if (cancelled) return
          if (!batchPayload) {
            setError('Unable to load this Test Batch test.')
            setLoading(false)
            return
          }

          setPaper(batchPayload.paper)
          setQuestions(batchPayload.questions || [])
          if (activeMode === 'practice') {
            const saved = loadPracticeProgress(progressStorageKey)
            const initialQ =
              saved?.currentQNum && saved.currentQNum <= batchPayload.questions.length ? saved.currentQNum : 1
            setPracticeAnswers(saved?.answers || {})
            setPracticeVisited({ [initialQ]: true })
            setCurrentQNum(initialQ)
            setSessionId(`tb-practice-${paperId}`)
          } else {
            const savedExam = loadCustomExamProgress(progressStorageKey)
            const durationSec = Math.max(60, (batchPayload.paper.durationMinutes || 15) * 60)
            const now = Date.now()
            const activeState =
              savedExam && !savedExam.submittedResult && savedExam.expiresAt > now
                ? savedExam
                : {
                    startedAt: now,
                    expiresAt: now + durationSec * 1000,
                    currentQNum: 1,
                    answers: { 1: { selectedOption: null, isMarkedForReview: false, isVisited: true } },
                    submittedResult: null,
                  }
            customExamStartedAtRef.current = activeState.startedAt
            saveCustomExamProgress(progressStorageKey, activeState)
            setExamAnswers(activeState.answers)
            setCurrentQNum(activeState.currentQNum || 1)
            setRemainingSeconds(Math.max(1, Math.floor((activeState.expiresAt - now) / 1000)))
            setSessionId(`tb-exam-${paperId}`)
          }
          setLoading(false)
          return
        }

        if (isCustomPaper) {
          const customSet: CustomPaperSet | null = getCustomPaperSetById(paperId)
          if (!customSet) {
            if (!cancelled) {
              setError('Custom JSON question set was not found in browser storage.')
              setLoading(false)
            }
            return
          }

          const mappedQuestions: RunnerQuestion[] = customSet.items.map((item, idx) => ({
            id: item.id ?? idx + 1,
            questionNumber: idx + 1,
            subject: item.subject || 'General Studies',
            topic: item.topic || null,
            questionText: item.questionText,
            options: item.options,
            questionTa: item.questionTa,
            optionsTa: item.optionsTa,
            _customCorrectAnswer: item.correctAnswer,
            _customExplanation: item.explanation ?? null,
            _customExplanationTa: item.explanationTa ?? null,
          }))

          const meta: PaperMeta = {
            id: customSet.id,
            year: customSet.year,
            exam: customSet.exam,
            category: customSet.category,
            subjects: customSet.subjects,
            totalQuestions: mappedQuestions.length,
            durationMinutes: customSet.durationMinutes,
            marksPerQuestion: customSet.marksPerQuestion,
            totalMarks: customSet.totalMarks,
          }

          if (cancelled) return
          setPaper(meta)
          setQuestions(mappedQuestions)

          if (activeMode === 'practice') {
            const saved = loadPracticeProgress(paperId)
            const initialQ =
              saved?.currentQNum && saved.currentQNum <= mappedQuestions.length ? saved.currentQNum : 1
            setPracticeAnswers(saved?.answers || {})
            setPracticeVisited({ [initialQ]: true })
            setCurrentQNum(initialQ)
            setSessionId(`practice-${paperId}`)
          } else {
            const savedExam = loadCustomExamProgress(paperId)
            const durationSec = Math.max(60, customSet.durationMinutes * 60)
            if (savedExam?.submittedResult && resultSessionParam) {
              const review = buildCustomExamResult(meta, mappedQuestions, savedExam.answers, savedExam.submittedResult)
              setResultData(review)
              setSessionId(`custom-exam-${paperId}`)
              setLoading(false)
              return
            }

            const now = Date.now()
            const activeState =
              savedExam && !savedExam.submittedResult && savedExam.expiresAt > now
                ? savedExam
                : {
                    startedAt: now,
                    expiresAt: now + durationSec * 1000,
                    currentQNum: 1,
                    answers: { 1: { selectedOption: null, isMarkedForReview: false, isVisited: true } },
                    submittedResult: null,
                  }

            customExamStartedAtRef.current = activeState.startedAt
            saveCustomExamProgress(paperId, activeState)
            setExamAnswers(activeState.answers)
            setCurrentQNum(activeState.currentQNum || 1)
            setRemainingSeconds(Math.max(1, Math.floor((activeState.expiresAt - now) / 1000)))
            setSessionId(`custom-exam-${paperId}`)
          }

          setLoading(false)
          return
        }

        // PRACTICE MODE (DB Paper)
        if (activeMode === 'practice') {
          const pRes = await apiFetch(`/api/previous-papers/${paperId}/practice`)
          const pJson = await pRes.json().catch(() => null)
          if (cancelled) return

          if (!pRes.ok || pJson?.status !== 'success' || !pJson.data) {
            setError(pJson?.message || 'Unable to load practice questions for this paper.')
            setLoading(false)
            return
          }

          const loadedQuestions: RunnerQuestion[] = pJson.data.questions || []
          const saved = loadPracticeProgress(paperId)
          const initialQ =
            saved?.currentQNum && saved.currentQNum <= loadedQuestions.length ? saved.currentQNum : 1

          setPaper(pJson.data.paper)
          setQuestions(loadedQuestions)
          setPracticeAnswers(saved?.answers || {})
          setPracticeVisited({ [initialQ]: true })
          setCurrentQNum(initialQ)
          setSessionId(`practice-${paperId}`)
          setLoading(false)
          return
        }

        // EXAM MODE (DB Paper)
        if (resultSessionParam) {
          const rRes = await apiFetch(`/api/previous-papers/sessions/${resultSessionParam}/result`, {
            headers: { Authorization: `Bearer ${token}` },
          })
          const rJson = await rRes.json().catch(() => null)
          if (!cancelled && rRes.ok && rJson?.status === 'success' && rJson.data) {
            setResultData(rJson.data)
            setLoading(false)
            return
          }
        }

        const res = await apiFetch(`/api/previous-papers/${paperId}/start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        })
        const json = await res.json().catch(() => null)
        if (cancelled) return

        if (!res.ok || json?.status !== 'success' || !json.data) {
          setError(json?.message || 'Unable to load previous year paper examination.')
          setLoading(false)
          return
        }

        const d = json.data
        setPaper(d.paper)
        setSessionId(d.session.id)
        setQuestions(d.questions || [])
        setRemainingSeconds(Number(d.session.remainingSeconds) || 0)

        const initialAnswers: Record<number, ExamAnswerState> = d.answers || {}
        const startQ = Number(d.session.currentQuestion) || 1
        if (!initialAnswers[startQ]) {
          initialAnswers[startQ] = { selectedOption: null, isMarkedForReview: false, isVisited: true }
        } else {
          initialAnswers[startQ] = { ...initialAnswers[startQ], isVisited: true }
        }
        setExamAnswers(initialAnswers)
        setCurrentQNum(startQ)
        setLoading(false)
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || 'Network error while loading paper.')
          setLoading(false)
        }
      }
    }

    void init()
    return () => {
      cancelled = true
    }
  }, [paperId, activeMode, isCustomPaper, isTestBatchSource, progressStorageKey, token, resultSessionParam, examAttemptNonce])

  const currentQuestion = useMemo(
    () => questions.find((q) => q.questionNumber === currentQNum) || questions[0] || null,
    [questions, currentQNum]
  )

  const currentPracticeState: PracticeQuestionState = currentQuestion
    ? practiceAnswers[currentQuestion.questionNumber] || {
        selectedOption: null,
        locked: false,
        isCorrect: null,
        correctAnswer: null,
        explanation: null,
        showExplanation: false,
      }
    : {
        selectedOption: null,
        locked: false,
        isCorrect: null,
        correctAnswer: null,
        explanation: null,
        showExplanation: false,
      }

  const currentExamAnswerState: ExamAnswerState = currentQuestion
    ? examAnswers[currentQuestion.questionNumber] || {
        selectedOption: null,
        isMarkedForReview: false,
        isVisited: true,
      }
    : { selectedOption: null, isMarkedForReview: false, isVisited: false }

  const warmSyncCacheForQuestions = useCallback(
    (qs: RunnerQuestion[]) => {
      const map = syncTranslationMapRef.current
      const dbBrowserCache = readBrowserTranslationCache('/api/previous-papers/translate')
      for (const q of qs) {
        const keyEn = `${q.id}:en`
        if (!map.has(keyEn)) {
          map.set(keyEn, {
            taQuestion: q.questionText,
            taOptions: toTaOptionsMap(q.options),
            taExplanation: q._customExplanation || undefined,
          })
        }

        const keyTa = `${q.id}:ta`
        const existingTa = map.get(keyTa) || {}
        const dbCached = typeof q.id === 'number' ? dbBrowserCache[q.id] : undefined
        const bundledStem =
          q.questionTa ||
          q.question_ta ||
          q.translations?.ta?.question ||
          dbCached?.question ||
          getCachedTranslation(q.questionText) ||
          undefined
        const bundledOptsRaw =
          q.optionsTa || q.options_ta || q.translations?.ta?.options || dbCached?.options
        const bundledOpts =
          bundledOptsRaw && bundledOptsRaw.length === 4
            ? toTaOptionsMap(bundledOptsRaw)
            : (() => {
                const cachedOpts = q.options.map((o) => getCachedTranslation(o) || '')
                return cachedOpts.every(Boolean) ? toTaOptionsMap(cachedOpts) : undefined
              })()
        const bundledExp =
          q._customExplanationTa ||
          q.explanation_ta ||
          q.translations?.ta?.explanation ||
          dbCached?.explanation ||
          (q._customExplanation ? getCachedTranslation(q._customExplanation) : undefined) ||
          undefined

        if (bundledStem || bundledOpts || bundledExp) {
          map.set(keyTa, {
            taQuestion: existingTa.taQuestion || bundledStem,
            taOptions: existingTa.taOptions || bundledOpts,
            taExplanation: existingTa.taExplanation || bundledExp,
          })
        }
      }
    },
    [getCachedTranslation]
  )

  useEffect(() => {
    if (questions.length > 0) {
      warmSyncCacheForQuestions(questions)
    }
  }, [questions, warmSyncCacheForQuestions])

  // Sync authenticated MCQ translations (stem, options A-D, explanation) into Map + state cache
  useEffect(() => {
    if (!currentQuestion) return
    if (typeof currentQuestion.id !== 'number') return
    const tr = pypTranslations[currentQuestion.id]
    if (!tr) return
    const nextTaOptions = toTaOptionsMap(tr.options)
    const entry: RunnerCachedTranslation = {
      taQuestion: tr.question,
      taOptions: nextTaOptions,
      taExplanation: tr.explanation,
    }
    syncTranslationMapRef.current.set(`${currentQuestion.id}:ta`, entry)
    if (runnerLang !== 'ta') return
    setRunnerTranslationCache((prev) => {
      const existing = prev[currentQuestion.id]
      if (
        existing?.taQuestion === entry.taQuestion &&
        existing?.taExplanation === entry.taExplanation &&
        existing?.taOptions?.A === nextTaOptions?.A &&
        existing?.taOptions?.B === nextTaOptions?.B &&
        existing?.taOptions?.C === nextTaOptions?.C &&
        existing?.taOptions?.D === nextTaOptions?.D
      ) {
        return prev
      }
      return { ...prev, [currentQuestion.id]: entry }
    })
  }, [runnerLang, currentQuestion, pypTranslations])

  // Zero-latency synchronous Map check + AbortController-guarded fetch ONLY if uncached
  useEffect(() => {
    if (runnerLang !== 'ta' || !currentQuestion) return

    const qId = currentQuestion.id
    const mapKey = `${qId}:ta`
    const mapEntry = syncTranslationMapRef.current.get(mapKey) || {}
    const stateEntry = runnerTranslationCache[qId] || {}

    const rawExplanation =
      currentPracticeState.locked && currentPracticeState.explanation
        ? currentPracticeState.explanation
        : null

    const taQuestion =
      mapEntry.taQuestion ||
      stateEntry.taQuestion ||
      currentQuestion.questionTa ||
      currentQuestion.question_ta ||
      currentQuestion.translations?.ta?.question ||
      getCachedTranslation(currentQuestion.questionText) ||
      undefined

    const taOptions =
      mapEntry.taOptions ||
      stateEntry.taOptions ||
      toTaOptionsMap(
        currentQuestion.optionsTa ||
          currentQuestion.options_ta ||
          currentQuestion.translations?.ta?.options
      ) ||
      (() => {
        const cachedOpts = currentQuestion.options.map((opt) => getCachedTranslation(opt) || '')
        return cachedOpts.every(Boolean) ? toTaOptionsMap(cachedOpts) : undefined
      })()

    const taExplanation = rawExplanation
      ? mapEntry.taExplanation ||
        stateEntry.taExplanation ||
        currentQuestion._customExplanationTa ||
        currentQuestion.explanation_ta ||
        currentQuestion.translations?.ta?.explanation ||
        getCachedTranslation(rawExplanation) ||
        undefined
      : undefined

    const resolvedEntry: RunnerCachedTranslation = { taQuestion, taOptions, taExplanation }
    if (taQuestion || taOptions || taExplanation) {
      syncTranslationMapRef.current.set(mapKey, resolvedEntry)
    }

    const needsQuestion = !taQuestion
    const needsOptions = !taOptions
    const needsExplanation = Boolean(rawExplanation) && !taExplanation

    if (!needsQuestion && !needsOptions && !needsExplanation) {
      // Ensure React state has the synchronous Map hit if not yet mirrored
      if (
        stateEntry.taQuestion !== taQuestion ||
        stateEntry.taExplanation !== taExplanation ||
        stateEntry.taOptions?.A !== taOptions?.A
      ) {
        setRunnerTranslationCache((prev) => ({ ...prev, [qId]: resolvedEntry }))
      }
      return
    }

    if (!isCustomPaper && token) return

    const textsToTranslate: string[] = []
    if (needsQuestion) textsToTranslate.push(currentQuestion.questionText)
    if (needsOptions) {
      for (const opt of currentQuestion.options) {
        if (!getCachedTranslation(opt) && !textsToTranslate.includes(opt)) {
          textsToTranslate.push(opt)
        }
      }
    }
    if (needsExplanation && rawExplanation) textsToTranslate.push(rawExplanation)

    if (textsToTranslate.length === 0) return

    translationAbortRef.current?.abort()
    const controller = new AbortController()
    translationAbortRef.current = controller
    const reqId = ++translationReqIdRef.current
    setIsGuestTranslating(true)

    const items = textsToTranslate.map((text, idx) => ({
      key: String(idx),
      text,
      type: text.length > 400 ? 'note_markdown' : 'ui',
    }))

    void apiFetch('/api/study-materials/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      timeoutMs: 20000,
      body: JSON.stringify({ items, targetLang: 'ta', sourceLang: 'en' }),
    })
      .then(async (res) => {
        if (!res.ok) return null
        return res.json().catch(() => null)
      })
      .then((data) => {
        if (controller.signal.aborted || reqId !== translationReqIdRef.current || !data?.translations) {
          return
        }
        const trByText: Record<string, string> = {}
        for (let idx = 0; idx < textsToTranslate.length; idx++) {
          const val = data.translations[String(idx)]
          if (typeof val === 'string' && val.trim()) {
            trByText[textsToTranslate[idx]] = val.trim()
          }
        }
        const mappedOpts = currentQuestion.options.map(
          (opt) => trByText[opt] || getCachedTranslation(opt) || opt
        )
        const completedEntry: RunnerCachedTranslation = {
          taQuestion: trByText[currentQuestion.questionText] || taQuestion,
          taOptions: toTaOptionsMap(mappedOpts) || taOptions,
          taExplanation:
            (rawExplanation ? trByText[rawExplanation] : undefined) || taExplanation,
        }
        syncTranslationMapRef.current.set(mapKey, completedEntry)
        setRunnerTranslationCache((prev) => ({ ...prev, [qId]: completedEntry }))
      })
      .catch(() => {
        // Ignore abort / network cancellation errors cleanly without blocking UI
      })
      .finally(() => {
        if (reqId === translationReqIdRef.current) {
          setIsGuestTranslating(false)
        }
      })

    return () => {
      controller.abort()
    }
  }, [
    runnerLang,
    currentQuestion,
    isCustomPaper,
    token,
    currentPracticeState.locked,
    currentPracticeState.explanation,
    runnerTranslationCache,
    getCachedTranslation,
  ])

  // Low-priority background prefetch for adjacent window [currentIndex - 1, currentIndex + 1..2]
  useEffect(() => {
    if (activeMode !== 'practice' || questions.length === 0 || isCustomPaper || token) return
    const currentIndex = questions.findIndex((q) => q.questionNumber === currentQNum)
    if (currentIndex < 0) return

    const windowOffsets = [1, -1, 2]
    const candidates = windowOffsets
      .map((offset) => questions[currentIndex + offset])
      .filter((q): q is RunnerQuestion => {
        if (!q) return false
        const entry = syncTranslationMapRef.current.get(`${q.id}:ta`)
        return !entry?.taQuestion || !entry?.taOptions
      })

    if (candidates.length === 0) return

    let cancelled = false
    const controller = new AbortController()
    prefetchAbortRef.current?.abort()
    prefetchAbortRef.current = controller

    const runPrefetch = () => {
      if (cancelled || controller.signal.aborted) return
      const uniqueTexts: string[] = []
      for (const q of candidates) {
        if (!getCachedTranslation(q.questionText) && !uniqueTexts.includes(q.questionText)) {
          uniqueTexts.push(q.questionText)
        }
        for (const opt of q.options) {
          if (!getCachedTranslation(opt) && !uniqueTexts.includes(opt)) {
            uniqueTexts.push(opt)
          }
        }
      }
      if (uniqueTexts.length === 0) return

      const items = uniqueTexts.map((text, idx) => ({ key: String(idx), text, type: 'ui' }))
      void apiFetch('/api/study-materials/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        timeoutMs: 20000,
        body: JSON.stringify({ items, targetLang: 'ta', sourceLang: 'en' }),
      })
        .then(async (res) => (res.ok ? res.json().catch(() => null) : null))
        .then((data) => {
          if (cancelled || controller.signal.aborted || !data?.translations) return
          const trMap: Record<string, string> = {}
          for (let idx = 0; idx < uniqueTexts.length; idx++) {
            const v = data.translations[String(idx)]
            if (typeof v === 'string' && v.trim()) trMap[uniqueTexts[idx]] = v.trim()
          }
          for (const q of candidates) {
            const taQ = trMap[q.questionText] || getCachedTranslation(q.questionText) || undefined
            const mappedOpts = q.options.map((opt) => trMap[opt] || getCachedTranslation(opt) || opt)
            const prevEntry = syncTranslationMapRef.current.get(`${q.id}:ta`)
            syncTranslationMapRef.current.set(`${q.id}:ta`, {
              taQuestion: taQ || prevEntry?.taQuestion,
              taOptions: toTaOptionsMap(mappedOpts) || prevEntry?.taOptions,
              taExplanation: prevEntry?.taExplanation,
            })
          }
        })
        .catch(() => undefined)
    }

    const ric = (window as any).requestIdleCallback
    const handle =
      typeof ric === 'function'
        ? ric(runPrefetch, { timeout: 1500 })
        : window.setTimeout(runPrefetch, 250)

    return () => {
      cancelled = true
      controller.abort()
      if (typeof (window as any).cancelIdleCallback === 'function' && typeof ric === 'function') {
        ;(window as any).cancelIdleCallback(handle)
      } else {
        window.clearTimeout(handle)
      }
    }
  }, [activeMode, questions, currentQNum, isCustomPaper, token, getCachedTranslation])

  function buildCustomExamResult(
    meta: PaperMeta,
    qs: RunnerQuestion[],
    ansMap: Record<number, ExamAnswerState>,
    submittedMeta: { submittedAt: string; timeSpentSeconds: number }
  ): SessionResultData {
    let attemptedQuestions = 0
    let correctAnswers = 0
    let incorrectAnswers = 0
    let unansweredQuestions = 0
    let unansweredECount = 0
    let droppedCount = 0
    let multiAnswerCount = 0

    const reviewQuestions = qs.map((q) => {
      const sel = ansMap[q.questionNumber]?.selectedOption ?? null
      const correctIdx = q._customCorrectAnswer ?? 0
      const acceptedAnswers =
        Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0
          ? q.acceptedAnswers
          : [correctIdx]
      const keyStatus: 'valid' | 'dropped' | 'multi_answer' =
        q.keyStatus === 'dropped'
          ? 'dropped'
          : q.keyStatus === 'multi_answer' || acceptedAnswers.length > 1
          ? 'multi_answer'
          : 'valid'
      const isDropped = keyStatus === 'dropped'
      const isMultiAnswer = keyStatus === 'multi_answer'
      const isOptionE = sel === 4
      const isAttempted = sel !== null && sel >= 0 && sel <= 3

      if (isDropped) droppedCount++
      if (isMultiAnswer) multiAnswerCount++

      let isCorrect = false
      if (isDropped) {
        isCorrect = true
        correctAnswers++
      } else if (isOptionE) {
        unansweredECount++
      } else if (!isAttempted) {
        unansweredQuestions++
      } else {
        attemptedQuestions++
        isCorrect = acceptedAnswers.includes(sel)
        if (isCorrect) correctAnswers++
        else incorrectAnswers++
      }
      return {
        id: q.id,
        questionNumber: q.questionNumber,
        subject: q.subject,
        topic: q.topic,
        questionText: q.questionText,
        options: q.options,
        optionE: q.optionE,
        optionETa: q.optionETa,
        selectedOption: isOptionE ? 4 : isAttempted ? sel : null,
        correctAnswer: correctIdx,
        acceptedAnswers,
        keyStatus,
        isDropped,
        isMultiAnswer,
        isOptionE,
        isCorrect,
        explanation: q._customExplanation || null,
        questionTa: q.questionTa,
        optionsTa: q.optionsTa,
        explanationTa: q._customExplanationTa || null,
      }
    })

    const score = Number((correctAnswers * meta.marksPerQuestion).toFixed(2))
    const maxScore = Number((qs.length * meta.marksPerQuestion).toFixed(2))
    const percentage = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0
    const accuracy = attemptedQuestions > 0 ? Math.round((correctAnswers / attemptedQuestions) * 100) : 0
    const awardType: AchievementAwardResult =
      percentage >= 90 ? 'GOLD' : percentage >= 75 ? 'PLATINUM' : percentage >= 60 ? 'SILVER' : 'NONE'

    return {
      sessionId: `custom-exam-${meta.id}`,
      status: 'completed',
      submittedAt: submittedMeta.submittedAt,
      paper: {
        id: meta.id,
        year: meta.year,
        exam: meta.exam,
        category: meta.category,
        subjects: meta.subjects,
      },
      summary: {
        totalQuestions: qs.length,
        attemptedQuestions,
        correctAnswers,
        incorrectAnswers,
        unansweredQuestions,
        unansweredECount,
        droppedCount,
        multiAnswerCount,
        score,
        maxScore,
        percentage,
        accuracy,
        awardType,
        timeSpentSeconds: submittedMeta.timeSpentSeconds,
      },
      reviewQuestions,
    }
  }

  const submitExamination = useCallback(
    async (autoSubmitted = false) => {
      if (activeMode !== 'exam' || isSubmitting || resultData || !paper) return

      if (isTestBatchSource) {
        setIsSubmitting(true)
        const now = Date.now()
        const timeSpentSeconds = Math.max(1, Math.floor((now - customExamStartedAtRef.current) / 1000))
        const answersMap: Record<string, number | null> = {}
        for (const [k, st] of Object.entries(examAnswers)) {
          answersMap[k] = st.selectedOption
        }
        try {
          const res = await apiFetch(`/api/test-batches/tests/${paperId}/submit`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ answers: answersMap, timeSpentSeconds }),
          })
          const json = await res.json().catch(() => null)
          if (res.ok && json?.status === 'success' && json.data) {
            clearCustomExamProgress(progressStorageKey)
            setShowSubmitModal(false)
            setResultData(json.data)
            const resAward = json.data?.summary?.awardType as AchievementAwardResult | undefined
            if (resAward && resAward !== 'NONE') {
              setCelebrationState({
                awardType: resAward,
                percentage: Number(json.data?.summary?.percentage || 0),
                title: json.data?.paper?.subjects || paper.subjects,
              })
            }
            setSearchParams({ resultSession: 'batch' }, { replace: true })
            notifyStudentSync()
            setIsSubmitting(false)
            return
          }
        } catch {
          // Fall back to local grading if offline
        }
        clearCustomExamProgress(progressStorageKey)
        setShowSubmitModal(false)
        setResultData(
          buildCustomExamResult(paper, questions, examAnswers, {
            submittedAt: new Date(now).toISOString(),
            timeSpentSeconds,
          })
        )
        setSearchParams({ resultSession: 'batch' }, { replace: true })
        setIsSubmitting(false)
        return
      }

      if (isCustomPaper) {
        setIsSubmitting(true)
        const now = Date.now()
        const submittedMeta = {
          submittedAt: new Date(now).toISOString(),
          timeSpentSeconds: Math.max(1, Math.floor((now - customExamStartedAtRef.current) / 1000)),
        }
        const existing = loadCustomExamProgress(paperId)
        saveCustomExamProgress(paperId, {
          startedAt: customExamStartedAtRef.current,
          expiresAt: existing?.expiresAt || now,
          currentQNum,
          answers: examAnswers,
          submittedResult: submittedMeta,
        })
        setShowSubmitModal(false)
        setResultData(buildCustomExamResult(paper, questions, examAnswers, submittedMeta))
        setSearchParams({ resultSession: 'custom' }, { replace: true })
        setIsSubmitting(false)
        return
      }

      if (!sessionId || !token) return
      setIsSubmitting(true)
      try {
        const res = await apiFetch(`/api/previous-papers/sessions/${sessionId}/submit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ autoSubmitted }),
        })
        const json = await res.json().catch(() => null)
        if (res.ok && json?.status === 'success' && json.data) {
          setShowSubmitModal(false)
          setResultData(json.data)
          const resAward = json.data?.summary?.awardType as AchievementAwardResult | undefined
          if (resAward && resAward !== 'NONE') {
            setCelebrationState({
              awardType: resAward,
              percentage: Number(json.data?.summary?.percentage || 0),
              title: `${json.data?.paper?.exam || paper.exam} (${json.data?.paper?.year || paper.year})`,
            })
          }
          setSearchParams({ resultSession: String(sessionId) }, { replace: true })
          notifyStudentSync()
        } else {
          setError(json?.message || 'Failed to submit examination.')
        }
      } catch (err: any) {
        setError(err?.message || 'Network error while submitting examination.')
      } finally {
        setIsSubmitting(false)
      }
    },
    [
      activeMode,
      isSubmitting,
      resultData,
      paper,
      isCustomPaper,
      isTestBatchSource,
      progressStorageKey,
      paperId,
      currentQNum,
      examAnswers,
      questions,
      sessionId,
      token,
      setSearchParams,
    ]
  )

  // Countdown Timer (Exam Mode ONLY)
  useEffect(() => {
    if (activeMode !== 'exam' || !sessionId || resultData || loading) return
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          if (!autoSubmittedRef.current) {
            autoSubmittedRef.current = true
            void submitExamination(true)
          }
          return 0
        }
        return prev - 1
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [activeMode, sessionId, resultData, loading, submitExamination])

  // Browser reload protection during active DB exam
  useEffect(() => {
    if (activeMode !== 'exam' || isCustomPaper || isTestBatchSource || !sessionId || resultData) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [activeMode, isCustomPaper, isTestBatchSource, sessionId, resultData])

  const persistExamAnswer = useCallback(
    async (q: RunnerQuestion, nextState: ExamAnswerState, nextCurrentQNum?: number, nextMap?: Record<number, ExamAnswerState>) => {
      if (activeMode !== 'exam' || resultData) return

      if (isCustomPaper || isTestBatchSource) {
        const existing = loadCustomExamProgress(progressStorageKey)
        saveCustomExamProgress(progressStorageKey, {
          startedAt: existing?.startedAt || customExamStartedAtRef.current,
          expiresAt: existing?.expiresAt || Date.now() + 900_000,
          currentQNum: nextCurrentQNum ?? q.questionNumber,
          answers: nextMap || examAnswers,
          submittedResult: null,
        })
        return
      }

      if (!sessionId || !token) return
      try {
        const res = await apiFetch(`/api/previous-papers/sessions/${sessionId}/answer`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            questionId: q.id,
            questionNumber: q.questionNumber,
            selectedOption: nextState.selectedOption,
            isMarkedForReview: nextState.isMarkedForReview,
            isVisited: nextState.isVisited,
            currentQuestion: nextCurrentQNum ?? q.questionNumber,
          }),
        })
        const json = await res.json().catch(() => null)
        if (res.ok && typeof json?.remainingSeconds === 'number') {
          setRemainingSeconds(json.remainingSeconds)
        }
      } catch {
        // Answer remains in local state
      }
    },
    [activeMode, resultData, isCustomPaper, paperId, examAnswers, sessionId, token]
  )

  const examStats = useMemo(() => {
    let answered = 0
    let marked = 0
    let notAnswered = 0
    for (const q of questions) {
      const st = examAnswers[q.questionNumber]
      if (st?.isMarkedForReview) marked++
      if (st?.selectedOption !== null && st?.selectedOption !== undefined) answered++
      else if (st?.isVisited) notAnswered++
    }
    return {
      total: questions.length,
      answered,
      unanswered: Math.max(0, questions.length - answered),
      marked,
      notAnswered,
    }
  }, [questions, examAnswers])

  const practiceStats = useMemo(() => {
    let answered = 0
    let correct = 0
    let wrong = 0
    for (const q of questions) {
      const st = practiceAnswers[q.questionNumber]
      if (st?.locked) {
        answered++
        if (st.isCorrect) correct++
        else wrong++
      }
    }
    return {
      total: questions.length,
      answered,
      correct,
      wrong,
      remaining: Math.max(0, questions.length - answered),
      accuracy: answered > 0 ? Math.round((correct / answered) * 100) : 0,
    }
  }, [questions, practiceAnswers])

  const goToQuestion = (qNum: number) => {
    const target = questions.find((q) => q.questionNumber === qNum)
    if (!target) return
    setCurrentQNum(qNum)
    setIsPaletteOpenMobile(false)

    if (activeMode === 'practice') {
      setPracticeVisited((prev) => ({ ...prev, [qNum]: true }))
      savePracticeProgress(paperId, {
        answers: practiceAnswers,
        currentQNum: qNum,
        updatedAt: Date.now(),
      })
      return
    }

    const existing = examAnswers[qNum] || { selectedOption: null, isMarkedForReview: false, isVisited: true }
    const updated = { ...existing, isVisited: true }
    const nextMap = { ...examAnswers, [qNum]: updated }
    setExamAnswers(nextMap)
    void persistExamAnswer(target, updated, qNum, nextMap)
  }

  // PRACTICE MODE HANDLERS
  const handleSelectPracticeOption = async (optionIndex: number) => {
    if (!currentQuestion || currentPracticeState.locked || checkingQuestion) return
    const qNum = currentQuestion.questionNumber

    if (isCustomPaper) {
      const correctIdx = currentQuestion._customCorrectAnswer ?? 0
      const verifiedState: PracticeQuestionState = {
        selectedOption: optionIndex,
        locked: true,
        isCorrect: optionIndex === correctIdx,
        correctAnswer: correctIdx,
        explanation: currentQuestion._customExplanation || null,
        showExplanation: true,
      }
      const nextAnswers = { ...practiceAnswers, [qNum]: verifiedState }
      setPracticeAnswers(nextAnswers)
      savePracticeProgress(paperId, {
        answers: nextAnswers,
        currentQNum: qNum,
        updatedAt: Date.now(),
      })
      return
    }

    setCheckingQuestion(true)
    try {
      const checkEndpoint = isTestBatchSource
        ? `/api/test-batches/tests/${paperId}/practice/check`
        : `/api/previous-papers/${paperId}/practice/check`
      const res = await apiFetch(checkEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: currentQuestion.id, selectedOption: optionIndex }),
      })
      const json = await res.json().catch(() => null)
      if (res.ok && json?.status === 'success' && json.data) {
        const verified = json.data
        if (verified.explanation_ta && currentQuestion) {
          const mapKey = `${currentQuestion.id}:ta`
          const prevEntry = syncTranslationMapRef.current.get(mapKey) || {}
          const updatedEntry: RunnerCachedTranslation = {
            ...prevEntry,
            taExplanation: String(verified.explanation_ta),
          }
          syncTranslationMapRef.current.set(mapKey, updatedEntry)
          setRunnerTranslationCache((prev) => ({ ...prev, [currentQuestion.id]: updatedEntry }))
        }
        const verifiedState: PracticeQuestionState = {
          selectedOption: optionIndex,
          locked: true,
          isCorrect: Boolean(verified.isCorrect),
          correctAnswer: Number(verified.correctAnswer),
          acceptedAnswers: Array.isArray(verified.acceptedAnswers) ? verified.acceptedAnswers.map(Number) : [Number(verified.correctAnswer)],
          keyStatus: verified.keyStatus || 'valid',
          isOptionE: Boolean(verified.isOptionE),
          explanation: verified.explanation || null,
          explanationSource: verified.explanationSource || 'none',
          showExplanation: true,
        }
        const nextAnswers = { ...practiceAnswers, [qNum]: verifiedState }
        setPracticeAnswers(nextAnswers)
        savePracticeProgress(paperId, {
          answers: nextAnswers,
          currentQNum: qNum,
          updatedAt: Date.now(),
        })
      } else {
        setError(json?.message || 'Unable to verify selected option.')
      }
    } catch {
      setError('Network error while checking practice answer.')
    } finally {
      setCheckingQuestion(false)
    }
  }

  const handleToggleExplanation = () => {
    if (!currentQuestion || !currentPracticeState.locked) return
    const qNum = currentQuestion.questionNumber
    const nextAnswers: Record<number, PracticeQuestionState> = {
      ...practiceAnswers,
      [qNum]: {
        ...currentPracticeState,
        showExplanation: !currentPracticeState.showExplanation,
      },
    }
    setPracticeAnswers(nextAnswers)
    savePracticeProgress(paperId, {
      answers: nextAnswers,
      currentQNum: qNum,
      updatedAt: Date.now(),
    })
  }

  const handleRetryCurrentQuestion = () => {
    if (!currentQuestion) return
    const qNum = currentQuestion.questionNumber
    const nextAnswers = { ...practiceAnswers }
    delete nextAnswers[qNum]
    setPracticeAnswers(nextAnswers)
    savePracticeProgress(paperId, {
      answers: nextAnswers,
      currentQNum: qNum,
      updatedAt: Date.now(),
    })
  }

  const handleResetFullPractice = () => {
    clearPracticeProgress(paperId)
    setPracticeAnswers({})
    setPracticeVisited({ 1: true })
    setCurrentQNum(1)
  }

  // EXAM MODE HANDLERS
  const handleSelectExamOption = (optionIndex: number) => {
    if (!currentQuestion) return
    const nextState: ExamAnswerState = {
      ...currentExamAnswerState,
      selectedOption: optionIndex,
      isVisited: true,
    }
    const nextMap = { ...examAnswers, [currentQuestion.questionNumber]: nextState }
    setExamAnswers(nextMap)
    void persistExamAnswer(currentQuestion, nextState, currentQuestion.questionNumber, nextMap)
  }

  const handleClearResponse = () => {
    if (!currentQuestion) return
    const nextState: ExamAnswerState = {
      ...currentExamAnswerState,
      selectedOption: null,
      isVisited: true,
    }
    const nextMap = { ...examAnswers, [currentQuestion.questionNumber]: nextState }
    setExamAnswers(nextMap)
    void persistExamAnswer(currentQuestion, nextState, currentQuestion.questionNumber, nextMap)
  }

  const handleMarkForReview = () => {
    if (!currentQuestion) return
    const nextState: ExamAnswerState = {
      ...currentExamAnswerState,
      isMarkedForReview: !currentExamAnswerState.isMarkedForReview,
      isVisited: true,
    }
    const nextMap = { ...examAnswers, [currentQuestion.questionNumber]: nextState }
    setExamAnswers(nextMap)
    void persistExamAnswer(currentQuestion, nextState, currentQuestion.questionNumber, nextMap)
  }

  const handleSaveAndNext = () => {
    if (!currentQuestion) return
    const nextState: ExamAnswerState = {
      ...currentExamAnswerState,
      isVisited: true,
    }
    const nextNum = currentQuestion.questionNumber < questions.length ? currentQuestion.questionNumber + 1 : 1
    const nextQ = questions.find((q) => q.questionNumber === nextNum)
    const nextMap = { ...examAnswers, [currentQuestion.questionNumber]: nextState }
    if (nextQ) {
      const nextQExisting = nextMap[nextNum] || { selectedOption: null, isMarkedForReview: false, isVisited: true }
      nextMap[nextNum] = { ...nextQExisting, isVisited: true }
      setExamAnswers(nextMap)
      setCurrentQNum(nextNum)
      void persistExamAnswer(currentQuestion, nextState, nextNum, nextMap)
    } else {
      setExamAnswers(nextMap)
      void persistExamAnswer(currentQuestion, nextState, currentQuestion.questionNumber, nextMap)
    }
  }

  const handleRetakeExam = () => {
    if (isCustomPaper || isTestBatchSource) {
      clearCustomExamProgress(progressStorageKey)
    }
    setResultData(null)
    setShowReviewAll(false)
    setExamAnswers({})
    setCurrentQNum(1)
    setSearchParams({}, { replace: true })
    setExamAttemptNonce((n) => n + 1)
  }

  const handleSwitchMode = (targetMode: 'exam' | 'practice') => {
    if (isTestBatchSource) {
      navigate(targetMode === 'practice' ? `/test-batch/practice/${paperId}` : `/test-batch/test/${paperId}`)
      return
    }
    if (targetMode === 'practice') {
      navigate(`/previous-papers/practice/${paperId}`)
      return
    }
    if (isCustomPaper) {
      navigate(`/previous-papers/custom-exam/${paperId}`)
    } else {
      navigate(`/previous-papers/test/${paperId}`)
    }
  }

  if (activeMode === 'exam' && !isCustomPaper && !isTestBatchSource && !token) {
    return null
  }

  if (loading) {
    return (
      <div className="pyp-exam-page">
        <div className="pyp-loading-card glass">
          <Clock size={36} className="pyp-spin" />
          <p>
            {activeMode === 'practice'
              ? 'Loading interactive Practice Mode question set...'
              : 'Preparing your TNPSC examination session...'}
          </p>
        </div>
      </div>
    )
  }

  if (error && !resultData) {
    return (
      <div className="pyp-exam-page">
        <div className="pyp-auth-card glass">
          <AlertTriangle size={40} style={{ color: '#f87171' }} />
          <h2>Unable to Load Paper</h2>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => navigate(listBackRoute)}>
            {isTestBatchSource ? 'Back to Test Batch' : 'Back to Previous Year Papers'}
          </button>
        </div>
      </div>
    )
  }

  // EXAM RESULTS & GRADE SCREEN (revealed ONLY after submission)
  if (resultData) {
    const { summary, paper: resPaper, reviewQuestions } = resultData
    const gradeInfo = computeExamGrade(summary.percentage)
    const resolvedAward: AchievementAwardResult =
      summary.awardType === 'GOLD' ||
      summary.awardType === 'PLATINUM' ||
      summary.awardType === 'SILVER' ||
      summary.awardType === 'NONE'
        ? summary.awardType
        : summary.percentage >= 90
          ? 'GOLD'
          : summary.percentage >= 75
            ? 'PLATINUM'
            : summary.percentage >= 60
              ? 'SILVER'
              : 'NONE'

    return (
      <div className="pyp-exam-page">
        <div className="pyp-result-container">
          <div className="pyp-result-card glass">
            <div className="pyp-result-header">
              <div className="pyp-result-badge">
                <Award size={18} />
                <span>Examination Result</span>
              </div>
              <h1>{`${resPaper.exam} (${resPaper.year})`}</h1>
              <p>{resPaper.subjects}</p>
            </div>

            <div className="pyp-result-score-hero">
              <div className="pyp-score-main">
                <span className="pyp-score-val">{summary.score}</span>
                <span className="pyp-score-max">/ {summary.maxScore} Marks</span>
              </div>
              <div className="pyp-result-pills-row">
                <div className="pyp-score-pct-pill">{summary.percentage}% Score</div>
                <div className={`pyp-grade-badge tier-${gradeInfo.tier}`}>
                  <Award size={15} />
                  <span>Grade: {gradeInfo.grade} · {gradeInfo.label}</span>
                </div>
                {resolvedAward !== 'NONE' && (
                  <div
                    className={`pyp-grade-badge`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      borderColor: 'rgba(255, 215, 0, 0.45)',
                      background: 'rgba(255, 215, 0, 0.12)',
                      color: '#fde68a',
                    }}
                  >
                    <AwardShieldLogo tier={resolvedAward} size={18} showLabel={false} />
                    <span>
                      {resolvedAward === 'GOLD'
                        ? 'Gold Award'
                        : resolvedAward === 'PLATINUM'
                          ? 'Platinum Award'
                          : 'Silver Award'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="pyp-result-grid">
              <div className="pyp-stat-box info">
                <FileText size={20} />
                <div>
                  <strong>{summary.totalQuestions}</strong>
                  <span>Total Questions</span>
                </div>
              </div>
              <div className="pyp-stat-box info">
                <CheckCircle2 size={20} />
                <div>
                  <strong>{summary.attemptedQuestions}</strong>
                  <span>Attempted</span>
                </div>
              </div>
              <div className="pyp-stat-box correct">
                <CheckCircle2 size={20} />
                <div>
                  <strong>{summary.correctAnswers}</strong>
                  <span>Correct</span>
                </div>
              </div>
              <div className="pyp-stat-box wrong">
                <XCircle size={20} />
                <div>
                  <strong>{summary.incorrectAnswers}</strong>
                  <span>Incorrect</span>
                </div>
              </div>
              <div className="pyp-stat-box neutral">
                <FileText size={20} />
                <div>
                  <strong>{summary.unansweredQuestions}</strong>
                  <span>Skipped</span>
                </div>
              </div>
              <div className="pyp-stat-box info">
                <ShieldCheck size={20} />
                <div>
                  <strong>{summary.accuracy}%</strong>
                  <span>Accuracy</span>
                </div>
              </div>
              <div className="pyp-stat-box info">
                <Clock size={20} />
                <div>
                  <strong>{formatDurationHuman(summary.timeSpentSeconds)}</strong>
                  <span>Time Taken</span>
                </div>
              </div>
            </div>

            <div className="pyp-result-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowReviewAll((v) => !v)}
              >
                <FileText size={16} />
                <span>{showReviewAll ? 'Hide Answer Review' : 'Review All Answers'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRetakeExam}
              >
                <RotateCcw size={16} />
                <span>Retake Exam</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleSwitchMode('practice')}
              >
                <BookOpen size={16} />
                <span>Switch to Practice Mode</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => navigate(listBackRoute)}
              >
                <ArrowLeft size={16} />
                <span>{isTestBatchSource ? 'Back to Test Batch' : 'Back to Previous Year Papers'}</span>
              </button>
            </div>
          </div>

          {showReviewAll && (
            <div className="pyp-review-list">
              {reviewQuestions.map((rq) => {
                const rqCached = runnerTranslationCache[rq.id]
                const rqTr = runnerLang === 'ta' && typeof rq.id === 'number' ? pypTranslations[rq.id] : undefined
                const rqText =
                  runnerLang === 'ta'
                    ? rqCached?.taQuestion || rq.questionTa || rqTr?.question || rq.questionText
                    : rq.questionText
                const rqOpts =
                  runnerLang === 'ta'
                    ? rqCached?.taOptions
                      ? fromTaOptionsMap(rqCached.taOptions, rq.options)
                      : rq.optionsTa && rq.optionsTa.length === rq.options.length
                      ? rq.optionsTa
                      : rqTr?.options && rqTr.options.length === rq.options.length
                      ? rqTr.options
                      : rq.options
                    : rq.options
                const rqExplanation =
                  runnerLang === 'ta'
                    ? rqCached?.taExplanation || rq.explanationTa || rqTr?.explanation || rq.explanation
                    : rq.explanation

                return (
                  <div key={rq.id} className="pyp-review-item glass">
                    <div className="pyp-review-item-head">
                      <span className="pyp-q-badge">Q{rq.questionNumber} • {rq.subject}</span>
                      <span
                        className={`pyp-review-status ${
                          rq.isDropped || rq.keyStatus === 'dropped'
                            ? 'correct'
                            : rq.isOptionE || rq.selectedOption === 4
                            ? 'unanswered'
                            : rq.selectedOption === null
                            ? 'unanswered'
                            : rq.isCorrect
                            ? 'correct'
                            : 'wrong'
                        }`}
                      >
                        {rq.isDropped || rq.keyStatus === 'dropped'
                          ? 'Dropped (Full Mark)'
                          : rq.isOptionE || rq.selectedOption === 4
                          ? 'Option E (Not Known)'
                          : rq.selectedOption === null
                          ? 'Skipped'
                          : rq.isCorrect
                          ? rq.isMultiAnswer || rq.keyStatus === 'multi_answer'
                            ? 'Correct (Multi-Key)'
                            : 'Correct'
                          : 'Incorrect'}
                      </span>
                    </div>
                    <p className="pyp-review-qtext" data-no-translate="true">{rqText}</p>
                    <div className="pyp-review-opts" data-no-translate="true">
                      {rqOpts.map((opt, idx) => {
                        const accepted =
                          Array.isArray(rq.acceptedAnswers) && rq.acceptedAnswers.length > 0
                            ? rq.acceptedAnswers
                            : [rq.correctAnswer]
                        const isCorrectOpt = !(rq.isDropped || rq.keyStatus === 'dropped') && accepted.includes(idx)
                        const isStudentOpt = idx === rq.selectedOption
                        let cls = 'pyp-review-opt'
                        if (isCorrectOpt) cls += ' opt-correct'
                        else if (isStudentOpt) cls += ' opt-wrong'
                        return (
                          <div key={idx} className={cls}>
                            <span className="pyp-opt-letter">{String.fromCharCode(65 + idx)}</span>
                            <span>{opt}</span>
                            {isCorrectOpt && <span className="pyp-opt-tag">Correct Answer</span>}
                            {isStudentOpt && !isCorrectOpt && <span className="pyp-opt-tag">Your Answer</span>}
                          </div>
                        )
                      })}
                      {(isTestBatchSource || rq.isOptionE || rq.selectedOption === 4) && rqOpts.length < 5 && (
                        <div className={`pyp-review-opt ${rq.selectedOption === 4 ? 'opt-wrong' : ''}`}>
                          <span className="pyp-opt-letter">E</span>
                          <span>
                            {runnerLang === 'ta'
                              ? rq.optionETa || 'விடை தெரியவில்லை'
                              : rq.optionE || 'Answer not known'}
                          </span>
                          {rq.selectedOption === 4 && <span className="pyp-opt-tag">Your Answer</span>}
                        </div>
                      )}
                    </div>
                    {rqExplanation && (
                      <div className="pyp-review-explanation" data-no-translate="true">
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.3rem' }}>
                          <strong>Explanation:</strong>
                          {rq.explanationSource === 'ai_generated' && (
                            <span className="pyp-ai-exp-chip">
                              AI-Generated Study Explanation
                            </span>
                          )}
                        </div>
                        <span>{rqExplanation}</span>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        {celebrationState && (
          <AwardCelebrationModal
            isOpen={Boolean(celebrationState)}
            onClose={() => setCelebrationState(null)}
            awardType={celebrationState.awardType}
            percentage={celebrationState.percentage}
            title={celebrationState.title}
          />
        )}
      </div>
    )
  }

  const isWarning15 = activeMode === 'exam' && remainingSeconds > 300 && remainingSeconds <= 900
  const isWarning5 = activeMode === 'exam' && remainingSeconds > 0 && remainingSeconds <= 300

  // Resolve localized question stem, options A-D, & explanation synchronously from Map (0ms target)
  const getLocalizedQuestionView = (q: RunnerQuestion) => {
    if (runnerLang === 'en') {
      return {
        displayedText: q.questionText,
        displayedOpts: q.options,
        displayedExplanation:
          activeMode === 'practice' && currentPracticeState.locked
            ? currentPracticeState.explanation || null
            : null,
      }
    }

    const syncCached = syncTranslationMapRef.current.get(`${q.id}:ta`)
    const cached = syncCached || runnerTranslationCache[q.id]
    const dbTr = typeof q.id === 'number' ? pypTranslations[q.id] : undefined

    const displayedText =
      cached?.taQuestion ||
      q.questionTa ||
      q.question_ta ||
      q.translations?.ta?.question ||
      dbTr?.question ||
      getCachedTranslation(q.questionText) ||
      q.questionText

    const bundledOpts = q.optionsTa || q.options_ta || q.translations?.ta?.options
    const displayedOpts = cached?.taOptions
      ? fromTaOptionsMap(cached.taOptions, q.options)
      : bundledOpts && bundledOpts.length === q.options.length
      ? bundledOpts
      : dbTr?.options && dbTr.options.length === q.options.length
      ? dbTr.options
      : q.options.map((opt) => getCachedTranslation(opt) || opt)

    let displayedExplanation: string | null = null
    if (activeMode === 'practice' && currentPracticeState.locked) {
      const baseExp = currentPracticeState.explanation || null
      displayedExplanation =
        cached?.taExplanation ||
        q._customExplanationTa ||
        q.explanation_ta ||
        q.translations?.ta?.explanation ||
        dbTr?.explanation ||
        (baseExp ? getCachedTranslation(baseExp) || baseExp : null)
    }

    return { displayedText, displayedOpts, displayedExplanation }
  }

  return (
    <div className="pyp-exam-page">
      {/* Top Runner Header */}
      <header
        className="pyp-exam-topbar glass notranslate"
        translate="no"
        data-no-translate="true"
        lang="en"
      >
        <div className="pyp-topbar-left">
          <button
            type="button"
            className="pyp-leave-btn"
            onClick={() => (activeMode === 'practice' ? navigate(listBackRoute) : setShowLeaveModal(true))}
            title={
              activeMode === 'practice'
                ? isTestBatchSource
                  ? 'Back to Test Batch'
                  : 'Back to Previous Year Papers'
                : 'Leave active examination'
            }
          >
            <ArrowLeft size={16} />
            <span>{activeMode === 'practice' ? 'Back' : 'Exit'}</span>
          </button>
          <div>
            <div className="pyp-brand-line">
              <span className="pyp-hub-tag">TNPSC Aspirant Orbit</span>
              <span className={`pyp-mode-chip ${activeMode}`}>
                {activeMode === 'practice' ? 'Practice Mode' : '● Exam Mode'}
              </span>
            </div>
            <h1 className="pyp-exam-heading">
              {paper?.exam} ({paper?.year})
            </h1>
          </div>
        </div>

        <div className="pyp-topbar-meta">
          {activeMode === 'practice' ? (
            <>
              <div className="pyp-meta-pill">
                <span>Correct</span>
                <strong style={{ color: '#34d399' }}>{practiceStats.correct}</strong>
              </div>
              <div className="pyp-meta-pill">
                <span>Incorrect</span>
                <strong style={{ color: '#f87171' }}>{practiceStats.wrong}</strong>
              </div>
              <div className="pyp-meta-pill">
                <span>Accuracy</span>
                <strong>{practiceStats.accuracy}%</strong>
              </div>
              <button
                type="button"
                className="pyp-switch-mode-btn"
                onClick={() => handleSwitchMode('exam')}
                title="Switch to strict timed Exam Mode"
              >
                <Play size={14} />
                <span>Exam Mode</span>
              </button>
            </>
          ) : (
            <>
              <div className="pyp-meta-pill">
                <span>Questions</span>
                <strong>{paper?.totalQuestions || questions.length}</strong>
              </div>
              <div className="pyp-meta-pill">
                <span>Total Marks</span>
                <strong>{paper?.totalMarks || 300}</strong>
              </div>
              <div className={`pyp-timer-pill ${isWarning5 ? 'critical' : isWarning15 ? 'warning' : ''}`}>
                <Clock size={16} />
                <span>{formatTimer(remainingSeconds)}</span>
              </div>
            </>
          )}

          <div className="pyp-lang-switch" role="group" aria-label="Question language" data-no-translate="true">
            <Languages size={15} className="pyp-lang-icon" />
            <button
              type="button"
              className={`pyp-lang-btn ${runnerLang === 'en' ? 'active' : ''}`}
              aria-pressed={runnerLang === 'en'}
              onClick={() => handleLanguageChange('en')}
            >
              English
            </button>
            <button
              type="button"
              className={`pyp-lang-btn ${runnerLang === 'ta' ? 'active' : ''}`}
              aria-pressed={runnerLang === 'ta'}
              onClick={() => handleLanguageChange('ta')}
            >
              தமிழ்
            </button>
          </div>

          <button
            type="button"
            className="pyp-mobile-palette-toggle"
            onClick={() => setIsPaletteOpenMobile((v) => !v)}
          >
            <Grid size={16} />
            <span>Palette</span>
          </button>
        </div>
      </header>

      {/* Exam Mode Timer Warnings */}
      {isWarning15 && (
        <div className="pyp-timer-banner warning">
          <AlertTriangle size={16} />
          <span>15 Minutes Warning: Less than 15 minutes remaining. Review and save your answers.</span>
        </div>
      )}
      {isWarning5 && (
        <div className="pyp-timer-banner critical">
          <AlertTriangle size={16} />
          <span>Final Warning: Less than 5 minutes left! Test will auto-submit when the timer reaches 00:00:00.</span>
        </div>
      )}

      {/* Main Two-Column Runner Workspace */}
      <div className="pyp-exam-workspace">
        {/* LEFT: Question Panel */}
        <main className="pyp-question-panel glass">
          {currentQuestion && (() => {
            const { displayedText, displayedOpts, displayedExplanation } = getLocalizedQuestionView(currentQuestion)
            const isPracticeLocked = activeMode === 'practice' && currentPracticeState.locked

            return (
              <>
                <div className="pyp-q-header">
                  <span className="pyp-q-num-badge">
                    Question {currentQuestion.questionNumber} of {questions.length}
                  </span>
                  <span className="pyp-q-subject-tag">{currentQuestion.subject}</span>
                  {(isActiveQuestionTranslating || isGuestTranslating) && (
                    <span className="pyp-q-subject-tag" style={{ opacity: 0.85 }}>
                      Translating to Tamil…
                    </span>
                  )}
                  {activeMode === 'exam' && currentExamAnswerState.isMarkedForReview && (
                    <span className="pyp-q-review-tag">Marked for Review</span>
                  )}
                  {isPracticeLocked && (
                    <span
                      className={`pyp-practice-verdict-badge ${
                        currentPracticeState.isCorrect ? 'correct' : 'wrong'
                      }`}
                    >
                      {currentPracticeState.isCorrect ? (
                        <>
                          <CheckCircle2 size={14} /> Correct Answer
                        </>
                      ) : (
                        <>
                          <XCircle size={14} /> Incorrect
                        </>
                      )}
                    </span>
                  )}
                </div>

                <h2 className="pyp-q-text" data-no-translate="true">{displayedText}</h2>

                {activeMode === 'practice' ? (
                  <div className="pyp-options-list" role="radiogroup" aria-label={`Question ${currentQuestion.questionNumber} options`} data-no-translate="true">
                    {displayedOpts.map((opt, idx) => {
                      const isSelected = currentPracticeState.selectedOption === idx
                      const isCorrectOpt = isPracticeLocked && idx === currentPracticeState.correctAnswer
                      const isWrongSelected = isPracticeLocked && isSelected && !currentPracticeState.isCorrect

                      let cardClass = 'pyp-option-card'
                      if (isPracticeLocked) cardClass += ' is-locked'
                      if (isCorrectOpt) cardClass += ' opt-practice-correct'
                      else if (isWrongSelected) cardClass += ' opt-practice-wrong'
                      else if (isSelected) cardClass += ' selected'

                      return (
                        <button
                          key={idx}
                          type="button"
                          className={cardClass}
                          disabled={isPracticeLocked || checkingQuestion}
                          onClick={() => void handleSelectPracticeOption(idx)}
                        >
                          <span className="pyp-opt-letter">{String.fromCharCode(65 + idx)}</span>
                          <span className="pyp-opt-text">{opt}</span>
                          {isCorrectOpt && (
                            <span className="pyp-opt-status-icon correct">
                              <CheckCircle2 size={18} />
                            </span>
                          )}
                          {isWrongSelected && (
                            <span className="pyp-opt-status-icon wrong">
                              <XCircle size={18} />
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="pyp-options-list" role="radiogroup" aria-label={`Question ${currentQuestion.questionNumber} options`} data-no-translate="true">
                    {displayedOpts.map((opt, idx) => {
                      const isSelected = currentExamAnswerState.selectedOption === idx
                      return (
                        <label
                          key={idx}
                          className={`pyp-option-card ${isSelected ? 'exam-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name={`q-${currentQuestion.id}`}
                            checked={isSelected}
                            onChange={() => handleSelectExamOption(idx)}
                          />
                          <span className="pyp-opt-letter">{String.fromCharCode(65 + idx)}</span>
                          <span className="pyp-opt-text">{opt}</span>
                        </label>
                      )
                    })}
                    {isTestBatchSource && displayedOpts.length < 5 && (
                      <label
                        key="opt-e"
                        className={`pyp-option-card ${currentExamAnswerState.selectedOption === 4 ? 'exam-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`q-${currentQuestion.id}`}
                          checked={currentExamAnswerState.selectedOption === 4}
                          onChange={() => handleSelectExamOption(4)}
                        />
                        <span className="pyp-opt-letter">E</span>
                        <span className="pyp-opt-text">
                          {runnerLang === 'ta'
                            ? currentQuestion.optionETa || 'விடை தெரியவில்லை'
                            : currentQuestion.optionE || 'Answer not known'}
                        </span>
                      </label>
                    )}
                  </div>
                )}

                {/* Practice Mode Explanation Panel (STRICTLY revealed ONLY after user selects an option) */}
                {isPracticeLocked && (
                  <div className="pyp-practice-explanation-box" data-no-translate="true">
                    <div className="pyp-practice-exp-head">
                      <div>
                        <strong>
                          {currentPracticeState.keyStatus === 'dropped'
                            ? 'Dropped Question (Full Mark Credited)'
                            : currentPracticeState.acceptedAnswers && currentPracticeState.acceptedAnswers.length > 1
                            ? `Accepted Answers: ${currentPracticeState.acceptedAnswers
                                .map((i) => String.fromCharCode(65 + i))
                                .join(' / ')}`
                            : `Correct Answer: ${
                                currentPracticeState.correctAnswer !== null
                                  ? String.fromCharCode(65 + currentPracticeState.correctAnswer)
                                  : '—'
                              }`}
                        </strong>
                        {currentPracticeState.explanationSource === 'ai_generated' && (
                          <span className="pyp-ai-exp-chip">AI-Generated Explanation</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="pyp-toggle-exp-btn"
                        onClick={handleToggleExplanation}
                      >
                        {currentPracticeState.showExplanation ? (
                          <>
                            <ChevronUp size={15} /> Hide Explanation
                          </>
                        ) : (
                          <>
                            <ChevronDown size={15} /> Show Explanation
                          </>
                        )}
                      </button>
                    </div>
                    {currentPracticeState.showExplanation && (
                      <p className="pyp-practice-exp-body">
                        {displayedExplanation || 'Official explanation is not available for this question.'}
                      </p>
                    )}
                  </div>
                )}

                {/* Navigation Controls */}
                {activeMode === 'practice' ? (
                  <div className="pyp-q-controls">
                    <div className="pyp-q-controls-left">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={currentQuestion.questionNumber <= 1}
                        onClick={() => goToQuestion(currentQuestion.questionNumber - 1)}
                      >
                        <ArrowLeft size={16} />
                        <span>Previous</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!isPracticeLocked}
                        onClick={handleRetryCurrentQuestion}
                      >
                        <RotateCcw size={16} />
                        <span>Retry Question</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={practiceStats.answered === 0}
                        onClick={handleResetFullPractice}
                      >
                        <Eraser size={16} />
                        <span>Reset All</span>
                      </button>
                    </div>

                    <div className="pyp-q-controls-right">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() =>
                          goToQuestion(
                            currentQuestion.questionNumber < questions.length
                              ? currentQuestion.questionNumber + 1
                              : 1
                          )
                        }
                      >
                        <span>
                          {currentQuestion.questionNumber < questions.length ? 'Next' : 'First Question'}
                        </span>
                        <ArrowRight size={16} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="pyp-q-controls">
                    <div className="pyp-q-controls-left">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={currentQuestion.questionNumber <= 1}
                        onClick={() => goToQuestion(currentQuestion.questionNumber - 1)}
                      >
                        <ArrowLeft size={16} />
                        <span>Previous</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={handleClearResponse}
                        disabled={currentExamAnswerState.selectedOption === null}
                      >
                        <Eraser size={16} />
                        <span>Clear Response</span>
                      </button>
                      <button
                        type="button"
                        className={`btn ${currentExamAnswerState.isMarkedForReview ? 'pyp-review-active-btn' : 'btn-secondary'}`}
                        onClick={handleMarkForReview}
                      >
                        <Bookmark size={16} />
                        <span>{currentExamAnswerState.isMarkedForReview ? 'Unmark Review' : 'Mark for Review'}</span>
                      </button>
                    </div>

                    <div className="pyp-q-controls-right">
                      <button type="button" className="btn btn-primary" onClick={handleSaveAndNext}>
                        <span>Save &amp; Next</span>
                        <ArrowRight size={16} />
                      </button>
                      <button
                        type="button"
                        className="btn pyp-submit-trigger-btn"
                        onClick={() => setShowSubmitModal(true)}
                      >
                        <Send size={16} />
                        <span>Submit Exam</span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            )
          })()}
        </main>

        {/* RIGHT: Question Palette */}
        <QuestionPalette
          title={activeMode === 'practice' ? 'Practice Palette' : 'Question Palette'}
          subtitle={student?.fullName || (activeMode === 'practice' ? 'Interactive Practice' : 'Candidate')}
          mode={activeMode}
          items={questions.map((q) => {
            if (activeMode === 'practice') {
              const st = practiceAnswers[q.questionNumber]
              let status: QuestionPaletteStatus = 'not-visited'
              if (st?.locked) status = st.isCorrect ? 'correct' : 'wrong'
              else if (practiceVisited[q.questionNumber]) status = 'not-answered'
              return { id: q.id, number: q.questionNumber, status }
            }

            const st = examAnswers[q.questionNumber]
            const hasAns = st?.selectedOption !== null && st?.selectedOption !== undefined
            const isMarked = Boolean(st?.isMarkedForReview)
            let status: QuestionPaletteStatus = 'not-visited'
            if (hasAns && isMarked) status = 'answered-review'
            else if (isMarked) status = 'review'
            else if (hasAns) status = 'answered'
            else if (st?.isVisited) status = 'not-answered'
            return {
              id: q.id,
              number: q.questionNumber,
              status,
            }
          })}
          currentNumber={currentQNum}
          onSelectQuestion={(qNum) => goToQuestion(qNum)}
          isOpenMobile={isPaletteOpenMobile}
          onCloseMobile={() => setIsPaletteOpenMobile(false)}
          submitLabel="Submit Exam"
          showSubmit={activeMode === 'exam'}
          onSubmitClick={() => setShowSubmitModal(true)}
        />
      </div>

      {/* Submit Confirmation Modal (Exam Mode) */}
      {showSubmitModal && activeMode === 'exam' && (
        <div className="pyp-modal-backdrop">
          <div className="pyp-modal-card glass">
            <h3>Submit Examination?</h3>
            <p>Review your attempt summary before final submission. This action cannot be undone.</p>
            <div className="pyp-modal-summary">
              <div><span>Total Questions</span><strong>{examStats.total}</strong></div>
              <div><span>Answered</span><strong className="green">{examStats.answered}</strong></div>
              <div><span>Skipped</span><strong className="amber">{examStats.unanswered}</strong></div>
              <div><span>Marked for Review</span><strong className="purple">{examStats.marked}</strong></div>
            </div>
            <div className="pyp-modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setShowSubmitModal(false)} disabled={isSubmitting}>
                Continue Exam
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void submitExamination(false)} disabled={isSubmitting}>
                {isSubmitting ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Leave Confirmation Modal (Exam Mode) */}
      {showLeaveModal && activeMode === 'exam' && (
        <div className="pyp-modal-backdrop">
          <div className="pyp-modal-card glass">
            <h3>Leave Active Examination?</h3>
            <p>Your saved answers and remaining timer will stay preserved so you can resume this paper anytime before time expires.</p>
            <div className="pyp-modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setShowLeaveModal(false)}>
                Stay in Exam
              </button>
              <button type="button" className="btn btn-primary" onClick={() => navigate(listBackRoute)}>
                {isTestBatchSource ? 'Leave to Batches' : 'Leave to Papers'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default PreviousPaperTest
