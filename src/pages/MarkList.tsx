import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileText,
  Filter,
  History,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Target,
  Trophy,
  X,
  XCircle,
  MinusCircle,
} from 'lucide-react'
import { apiFetch } from '../utils/api'
import { subscribeStudentSync } from '../utils/studentSync'
import { useStudyTimeTracker } from '../hooks/useStudyTimeTracker'
import { useStudentAuth } from '../context/StudentAuthContext'
import { AwardShieldLogo, type AchievementAwardResult, type AchievementAwardTier } from '../components/exam/AchievementAwards'
import './MarkList.css'

type SourceTypeKey = 'samacheer' | 'current_affairs' | 'test_batch' | 'mock_test' | 'pyq'
type MarkListChipKey = 'all' | 'mcq_practice' | 'current_affairs' | 'previous_paper' | 'mock_test' | 'test_batch'

interface AttemptItem {
  id: number
  attemptUuid: string | null
  testId: string | null
  testKey: string
  testTitle: string
  resultCategory: 'mcq_practice' | 'previous_paper' | 'mock_test'
  sourceType?: SourceTypeKey
  sourceLabel?: string
  sourceShortLabel?: string
  moduleSourceLabel?: string
  subSourceLabel?: string | null
  isTestBatch?: boolean
  testBatchOrigin?: 'module' | 'subscription' | null
  currentAffairsDate?: string | null
  batchId?: string | null
  testCategory?: 'lesson_wise' | 'unit_wise' | 'full_length' | null
  testCategoryLabel?: string | null
  assessmentType: string
  groupId: string
  groupLabel: string
  subjectId: string | null
  subjectLabel: string
  standardId: number | null
  unitId: number | null
  lessonId: string | null
  lessonTitle: string | null
  examName: string | null
  examYear: number | null
  attemptNumber: number
  totalQuestions: number
  attemptedQuestions: number
  correctAnswers: number
  incorrectAnswers: number
  unansweredQuestions: number
  unansweredECount?: number
  droppedCount?: number
  multiAnswerCount?: number
  marksObtained: number
  maxMarks: number
  negativeMarks: number
  percentage: number
  accuracy: number
  awardType: AchievementAwardResult
  grade: string | null
  rank: number | null
  totalParticipants: number | null
  percentile: number | null
  timeSpentSeconds: number
  date: string
  completedAt: string
}

interface GroupedTestResult {
  testKey: string
  testId: string | null
  testTitle: string
  resultCategory: 'mcq_practice' | 'previous_paper' | 'mock_test'
  sourceType?: SourceTypeKey
  sourceLabel?: string
  sourceShortLabel?: string
  moduleSourceLabel?: string
  subSourceLabel?: string | null
  isTestBatch?: boolean
  testBatchOrigin?: 'module' | 'subscription' | null
  currentAffairsDate?: string | null
  batchId?: string | null
  testCategory?: 'lesson_wise' | 'unit_wise' | 'full_length' | null
  testCategoryLabel?: string | null
  groupId: string
  groupLabel: string
  subjectId: string | null
  subjectLabel: string
  standardId: number | null
  unitId: number | null
  lessonId: string | null
  lessonTitle: string | null
  examName: string | null
  examYear: number | null
  totalAttempts: number
  firstAttemptDate: string
  latestAttempt: AttemptItem
  bestAttempt: AttemptItem
  rank: number | null
  totalParticipants: number | null
  percentile: number | null
  attempts: AttemptItem[]
}

interface SourceComparisonRow {
  sourceType: SourceTypeKey
  label: string
  shortLabel: string
  testsCount: number
  totalAttempts: number
  firstAttemptAverage: number
  bestAttemptAverage: number
  latestAttemptAverage: number
  averagePercentage: number
  bestPercentage: number
  latestPercentage: number
  accuracy: number
  improvement: number
  historicalAverage: number
  recentAverage: number
  recentDelta: number
  isOverlapping: boolean
  overlapCount: number
}

interface MarkListResponse {
  summary: {
    totalTestsCompleted: number
    uniqueTestsCompleted: number
    totalQuestionsAttempted: number
    overallMarksObtained: number
    overallMaxMarks: number
    overallAccuracy: number
    firstAttemptAverage?: number
    bestAttemptAverage?: number
    latestAttemptAverage?: number
    overallImprovement?: number
    totalAwardsEarned: number
    goldCount: number
    platinumCount: number
    silverCount: number
    mcqPracticeCount: number
    previousPapersCount: number
    mockTestsCount?: number
    currentAffairsCount?: number
    testBatchCount?: number
  }
  sourceComparison?: SourceComparisonRow[]
  counts: {
    all: number
    mcq_practice: number
    current_affairs?: number
    previous_paper: number
    mock_test: number
    test_batch?: number
  }
  sourceCounts?: {
    all: number
    samacheer: number
    current_affairs: number
    test_batch: number
    mock_test?: number
    pyq: number
  }
  availableFilters: {
    groups: { id: string; label: string }[]
    subjects: string[]
    standards: number[]
    units: number[]
    lessons: string[]
    years: number[]
    testCategories?: { id: string; label: string }[]
  }
  allResults?: GroupedTestResult[]
  mcqPracticeResults: GroupedTestResult[]
  previousPaperResults: GroupedTestResult[]
  mockTestResults?: GroupedTestResult[]
  currentAffairsResults?: GroupedTestResult[]
  testBatchResults?: GroupedTestResult[]
}

interface DetailedQuestionResponse {
  index: number
  questionId: number | string | null
  questionText: string
  options: string[]
  subject: string | null
  topic: string | null
  explanation?: string | null
  selectedOption: number | null
  selectedOptionLabel?: string
  correctAnswer: number | null
  acceptedAnswers?: number[]
  keyStatus?: 'valid' | 'dropped' | 'multi_answer'
  isOptionE?: boolean
  isDropped?: boolean
  isMultiAnswer?: boolean
  status: 'correct' | 'incorrect' | 'unanswered' | 'option_e' | 'dropped'
  isCorrect: boolean
  marksAwarded: number
}

interface DetailedScorecard {
  id: number
  testName: string
  attemptNumber: number
  resultCategory: 'mcq_practice' | 'previous_paper' | 'mock_test'
  sourceType?: SourceTypeKey
  sourceLabel?: string
  batchId?: string | null
  testCategory?: 'lesson_wise' | 'unit_wise' | 'full_length' | null
  testCategoryLabel?: string | null
  negativeMarks?: number
  groupLabel: string
  subjectLabel: string
  standardId: number | null
  unitId: number | null
  lessonTitle: string | null
  examYear: number | null
  totalQuestions: number
  attemptedQuestions: number
  correctAnswers: number
  incorrectAnswers: number
  unansweredQuestions: number
  marksObtained: number
  maxMarks: number
  percentage: number
  accuracyPercentage: number
  timeSpentSeconds: number
  awardType: AchievementAwardResult
  grade: string | null
  rank: number | null
  totalParticipants?: number | null
  percentile?: number | null
  date: string
  breakdown?: {
    totalQuestions: number
    correct: number
    wrong: number
    skippedBlank: number
    optionE: number
    skippedOrE: number
    dropped: number
    multiAnswer: number
    negativeMarks: number
  }
  questionResponses: DetailedQuestionResponse[]
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0))
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

function toRomanUnit(unitId: number): string {
  const map: Record<number, string> = {
    1: 'Unit I',
    2: 'Unit II',
    3: 'Unit III',
    4: 'Unit IV',
    5: 'Unit V',
    6: 'Unit VI',
    7: 'Unit VII',
    8: 'Unit VIII',
    9: 'Unit IX',
    10: 'Unit X',
  }
  return map[unitId] || `Unit ${unitId}`
}

function optionLetter(idx: number | null): string {
  if (idx === null || idx < 0) return 'Skipped'
  if (idx === 4) return 'E (Answer not known)'
  return String.fromCharCode(65 + idx)
}

export const MarkList: React.FC = () => {
  useStudyTimeTracker()
  const { isAuthenticated, token } = useStudentAuth()

  const [activeFilterChip, setActiveFilterChip] = useState<MarkListChipKey>('all')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [sortBy, setSortBy] = useState<'newest' | 'highest' | 'title'>('newest')
  const [selectedTestCategory, setSelectedTestCategory] = useState<string>('all')
  const [selectedGroup, setSelectedGroup] = useState<string>('all')
  const [selectedSubject, setSelectedSubject] = useState<string>('all')
  const [selectedStandard, setSelectedStandard] = useState<string>('all')
  const [selectedUnit, setSelectedUnit] = useState<string>('all')
  const [selectedLesson, setSelectedLesson] = useState<string>('')
  const [selectedYear, setSelectedYear] = useState<string>('all')
  const [fromDate, setFromDate] = useState<string>('')
  const [toDate, setToDate] = useState<string>('')

  const [data, setData] = useState<MarkListResponse | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [expandedTestKeys, setExpandedTestKeys] = useState<Record<string, boolean>>({})

  const [detailModalOpen, setDetailModalOpen] = useState<boolean>(false)
  const [detailLoading, setDetailLoading] = useState<boolean>(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [selectedDetail, setSelectedDetail] = useState<DetailedScorecard | null>(null)

  const fetchMarkList = useCallback(async () => {
    if (!isAuthenticated || !token || token === 'preview_admin_token') {
      setData(null)
      setErrorMsg(null)
      setIsLoading(false)
      return
    }
    setIsLoading(true)
    setErrorMsg(null)
    try {
      const params = new URLSearchParams()
      if (activeFilterChip !== 'all') params.set('sourceType', activeFilterChip)
      if (selectedTestCategory !== 'all') params.set('testCategory', selectedTestCategory)
      if (selectedGroup !== 'all') params.set('group', selectedGroup)
      if (selectedSubject !== 'all') params.set('subject', selectedSubject)
      if (selectedStandard !== 'all') params.set('standard', selectedStandard)
      if (selectedUnit !== 'all') params.set('unit', selectedUnit)
      if (selectedLesson.trim()) params.set('lesson', selectedLesson.trim())
      if (selectedYear !== 'all') params.set('year', selectedYear)
      if (fromDate) params.set('from', fromDate)
      if (toDate) params.set('to', toDate)

      const res = await apiFetch(`/api/student/mark-list?${params.toString()}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.status !== 'success') {
        setErrorMsg(json.message || 'Unable to load your mark list right now.')
        return
      }
      setData(json.data as MarkListResponse)
    } catch (err: any) {
      setErrorMsg(err?.message || 'Network error while loading your mark list.')
    } finally {
      setIsLoading(false)
    }
  }, [
    isAuthenticated,
    token,
    activeFilterChip,
    selectedTestCategory,
    selectedGroup,
    selectedSubject,
    selectedStandard,
    selectedUnit,
    selectedLesson,
    selectedYear,
    fromDate,
    toDate,
  ])

  useEffect(() => {
    void fetchMarkList()
  }, [fetchMarkList])

  useEffect(() => {
    return subscribeStudentSync(() => {
      void fetchMarkList()
    })
  }, [fetchMarkList])

  const openAttemptDetail = async (attemptId: number) => {
    setDetailModalOpen(true)
    setDetailLoading(true)
    setDetailError(null)
    setSelectedDetail(null)
    try {
      const res = await apiFetch(`/api/student/mark-list/${attemptId}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.status !== 'success') {
        setDetailError(json.message || 'Could not load detailed result.')
        return
      }
      setSelectedDetail(json.data as DetailedScorecard)
    } catch (err: any) {
      setDetailError(err?.message || 'Failed to load detailed result.')
    } finally {
      setDetailLoading(false)
    }
  }

  const toggleHistory = (key: string) => {
    setExpandedTestKeys((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const resetFilters = () => {
    setActiveFilterChip('all')
    setSearchQuery('')
    setSortBy('newest')
    setSelectedTestCategory('all')
    setSelectedGroup('all')
    setSelectedSubject('all')
    setSelectedStandard('all')
    setSelectedUnit('all')
    setSelectedLesson('')
    setSelectedYear('all')
    setFromDate('')
    setToDate('')
  }

  const hasActiveFilters =
    activeFilterChip !== 'all' ||
    searchQuery.trim() !== '' ||
    sortBy !== 'newest' ||
    selectedTestCategory !== 'all' ||
    selectedGroup !== 'all' ||
    selectedSubject !== 'all' ||
    selectedStandard !== 'all' ||
    selectedUnit !== 'all' ||
    selectedLesson.trim() !== '' ||
    selectedYear !== 'all' ||
    fromDate !== '' ||
    toDate !== ''

  const summary = data?.summary || {
    totalTestsCompleted: 0,
    uniqueTestsCompleted: 0,
    totalQuestionsAttempted: 0,
    overallMarksObtained: 0,
    overallMaxMarks: 0,
    overallAccuracy: 0,
    firstAttemptAverage: 0,
    bestAttemptAverage: 0,
    latestAttemptAverage: 0,
    overallImprovement: 0,
    totalAwardsEarned: 0,
    goldCount: 0,
    platinumCount: 0,
    silverCount: 0,
    mcqPracticeCount: 0,
    previousPapersCount: 0,
    mockTestsCount: 0,
  }

  const counts = data?.counts || {
    all: 0,
    mcq_practice: 0,
    current_affairs: 0,
    previous_paper: 0,
    mock_test: 0,
    test_batch: 0,
  }
  const sourceCounts = data?.sourceCounts || {
    all: counts.all,
    samacheer: counts.mcq_practice,
    current_affairs: counts.current_affairs ?? 0,
    test_batch: counts.test_batch ?? 0,
    mock_test: counts.mock_test,
    pyq: counts.previous_paper,
  }
  const chipCounts = {
    all: counts.all,
    mcq_practice: sourceCounts.samacheer ?? counts.mcq_practice,
    current_affairs: sourceCounts.current_affairs ?? counts.current_affairs ?? 0,
    previous_paper: sourceCounts.pyq ?? counts.previous_paper,
    mock_test: sourceCounts.mock_test ?? counts.mock_test,
    test_batch: sourceCounts.test_batch ?? counts.test_batch ?? 0,
  }
  const availableFilters = data?.availableFilters || {
    groups: [],
    subjects: [],
    standards: [],
    units: [],
    lessons: [],
    years: [],
    testCategories: [],
  }

  const filterAndSort = useCallback(
    (list: GroupedTestResult[]) => {
      const q = searchQuery.trim().toLowerCase()
      const filtered = q
        ? list.filter(
            (item) =>
              item.testTitle.toLowerCase().includes(q) ||
              item.subjectLabel.toLowerCase().includes(q) ||
              (item.sourceLabel || '').toLowerCase().includes(q) ||
              (item.subSourceLabel || '').toLowerCase().includes(q) ||
              (item.lessonTitle || '').toLowerCase().includes(q)
          )
        : list
      const copy = [...filtered]
      if (sortBy === 'highest') {
        copy.sort((a, b) => b.latestAttempt.percentage - a.latestAttempt.percentage)
      } else if (sortBy === 'title') {
        copy.sort((a, b) => a.testTitle.localeCompare(b.testTitle))
      } else {
        copy.sort(
          (a, b) =>
            new Date(b.latestAttempt.completedAt).getTime() - new Date(a.latestAttempt.completedAt).getTime() ||
            b.latestAttempt.id - a.latestAttempt.id
        )
      }
      return copy
    },
    [searchQuery, sortBy]
  )

  const unifiedResults = useMemo(() => {
    if (data?.allResults) return filterAndSort(data.allResults)
    const fallbackCombined = [
      ...(data?.mcqPracticeResults || []),
      ...(data?.previousPaperResults || []),
      ...(data?.mockTestResults || []),
      ...(data?.currentAffairsResults || []),
      ...(data?.testBatchResults || []),
    ]
    return filterAndSort(fallbackCombined)
  }, [data, filterAndSort])

  const exportCsv = () => {
    const rows = unifiedResults
    const header = ['Source', 'Exam / Test Title', 'Date', 'Total Questions', 'Attempted', 'Correct', 'Wrong', 'Unanswered/Option E', 'Score', 'Max Marks', 'Percentage', 'Accuracy', 'Dropped', 'Multi-Answer']
    const csvLines = [
      header.join(','),
      ...rows.map((r) => {
        const a = r.latestAttempt
        return [
          `"${(r.sourceLabel || r.sourceShortLabel || r.resultCategory).replace(/"/g, '""')}"`,
          `"${r.testTitle.replace(/"/g, '""')}"`,
          `"${a.date}"`,
          a.totalQuestions,
          a.attemptedQuestions,
          a.correctAnswers,
          a.incorrectAnswers,
          a.unansweredQuestions + (a.unansweredECount || 0),
          a.marksObtained,
          a.maxMarks,
          `${a.percentage}%`,
          `${a.accuracy}%`,
          a.droppedCount || 0,
          a.multiAnswerCount || 0,
        ].join(',')
      }),
    ]
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tnpsc-mark-list-${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const renderAwardBadge = (awardType: AchievementAwardResult) => {
    if (!awardType || awardType === 'NONE') return null
    const tier: AchievementAwardTier = awardType
    const label =
      tier === 'GOLD'
        ? 'Gold Award'
        : tier === 'PLATINUM'
          ? 'Platinum Award'
          : 'Silver Award'
    return (
      <span className={`ml-award-pill ml-award-${tier.toLowerCase()}`}>
        <AwardShieldLogo tier={tier} size={18} />
        <span>{label}</span>
      </span>
    )
  }

  const renderResultCard = (item: GroupedTestResult) => {
    const latest = item.latestAttempt
    const best = item.bestAttempt
    const expandKey = `${item.sourceType || item.resultCategory}::${item.testKey}`
    const isExpanded = Boolean(expandedTestKeys[expandKey])
    const isPreviousPaper = item.sourceType === 'pyq' || item.resultCategory === 'previous_paper'
    const isCurrentAffairs = item.sourceType === 'current_affairs'
    const isTestBatch = Boolean(item.isTestBatch || item.sourceType === 'test_batch')
    const isMockTest = item.sourceType === 'mock_test' || (!isTestBatch && item.resultCategory === 'mock_test')
    const sourceBadgeText =
      item.sourceLabel ||
      item.sourceShortLabel ||
      (isTestBatch
        ? 'Test Batch'
        : isCurrentAffairs
          ? 'Current Affairs'
          : isPreviousPaper
            ? 'Previous Year Paper'
            : isMockTest
              ? 'Mock Test'
              : 'MCQ Practice')
    const sourceClass = isTestBatch
      ? 'cat-batch'
      : isCurrentAffairs
        ? 'cat-ca'
        : isPreviousPaper
          ? 'cat-pyp'
          : isMockTest
            ? 'cat-mock'
            : 'cat-mcq'

    const hierarchyParts: string[] = isCurrentAffairs
      ? ['Current Affairs', ...(item.currentAffairsDate ? [`Date: ${item.currentAffairsDate}`] : [])]
      : [item.groupLabel]
    if (!isCurrentAffairs) {
      if (!isPreviousPaper) {
        if (item.subjectLabel) hierarchyParts.push(item.subjectLabel)
        if (item.standardId) hierarchyParts.push(`${item.standardId}th Standard`)
        if (item.unitId) hierarchyParts.push(toRomanUnit(item.unitId))
        if (item.lessonTitle && item.lessonTitle !== item.testTitle) hierarchyParts.push(item.lessonTitle)
      } else {
        if (item.examName && item.examName !== item.groupLabel) hierarchyParts.push(item.examName)
        if (item.examYear) hierarchyParts.push(`${item.examYear} Exam`)
        if (item.subjectLabel) hierarchyParts.push(item.subjectLabel)
      }
    }

    return (
      <article key={expandKey} className="ml-result-card glass">
        <div className="ml-card-top">
          <div className="ml-card-header-left">
            <div className="ml-category-row">
              <span className={`ml-cat-tag ${sourceClass}`}>
                {sourceBadgeText}
              </span>
              {item.subSourceLabel && (
                <span className="ml-subcat-pill">{item.subSourceLabel}</span>
              )}
              {!item.subSourceLabel && item.testCategoryLabel && (
                <span className="ml-subcat-pill">{item.testCategoryLabel}</span>
              )}
              {item.examYear && <span className="ml-year-pill">{item.examYear}</span>}
              <span className="ml-date-pill">
                <Calendar size={13} />
                <span>{latest.date}</span>
              </span>
              {latest.timeSpentSeconds > 0 && (
                <span className="ml-date-pill">
                  <Clock size={13} />
                  <span>{formatDuration(latest.timeSpentSeconds)}</span>
                </span>
              )}
              <span className="ml-attempts-pill">
                <History size={13} />
                <span>
                  Attempt #{latest.attemptNumber}
                  {item.totalAttempts > 1 ? ` · ${item.totalAttempts} Total` : ''}
                </span>
              </span>
            </div>

            <div className="ml-hierarchy-trail" aria-label="Test hierarchy">
              {hierarchyParts.join(' → ')}
            </div>

            <h3 className="ml-card-title">{item.testTitle}</h3>
          </div>

          <div className="ml-card-header-right">
            {renderAwardBadge(latest.awardType)}
            {item.rank !== null && item.totalParticipants !== null && (
              <div className="ml-rank-pill" title="Calculated among students who completed this test">
                <Trophy size={14} />
                <span>
                  Rank <strong>#{item.rank}</strong> / {item.totalParticipants}
                  {item.percentile !== null ? ` (${item.percentile}%ile)` : ''}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Core Score & Question Breakdown */}
        <div className="ml-metrics-grid">
          <div className="ml-metric-box">
            <span className="ml-metric-label">Total Questions</span>
            <strong className="ml-metric-val">{latest.totalQuestions}</strong>
          </div>
          <div className="ml-metric-box">
            <span className="ml-metric-label">Attempted</span>
            <strong className="ml-metric-val">{latest.attemptedQuestions}</strong>
          </div>
          <div className="ml-metric-box metric-correct">
            <span className="ml-metric-label">Correct</span>
            <strong className="ml-metric-val">{latest.correctAnswers}</strong>
          </div>
          <div className="ml-metric-box metric-wrong">
            <span className="ml-metric-label">Wrong</span>
            <strong className="ml-metric-val">{latest.incorrectAnswers}</strong>
          </div>
          <div className="ml-metric-box metric-unanswered">
            <span className="ml-metric-label">
              {latest.unansweredECount ? `Skipped / E (${latest.unansweredECount})` : 'Unanswered'}
            </span>
            <strong className="ml-metric-val">
              {latest.unansweredQuestions}
            </strong>
          </div>
          <div className="ml-metric-box metric-marks">
            <span className="ml-metric-label">Marks Obtained</span>
            <strong className="ml-metric-val">
              {latest.marksObtained} / {latest.maxMarks}
            </strong>
          </div>
          <div className="ml-metric-box metric-pct">
            <span className="ml-metric-label">Percentage</span>
            <strong className="ml-metric-val">{latest.percentage}%</strong>
          </div>
          <div className="ml-metric-box metric-acc">
            <span className="ml-metric-label">Accuracy</span>
            <strong className="ml-metric-val">{latest.accuracy}%</strong>
          </div>
          {(isPreviousPaper || isMockTest) && latest.negativeMarks > 0 && (
            <div className="ml-metric-box metric-wrong">
              <span className="ml-metric-label">Negative Marks</span>
              <strong className="ml-metric-val">-{latest.negativeMarks}</strong>
            </div>
          )}
        </div>

        {/* Latest vs Best Comparison + Actions */}
        <div className="ml-card-footer">
          <div className="ml-attempt-badges">
            <span className="ml-attempt-tag latest">
              Latest (Attempt #{latest.attemptNumber}): <strong>{latest.marksObtained}/{latest.maxMarks} ({latest.percentage}%)</strong>
            </span>
            {item.totalAttempts > 1 && (
              <span className="ml-attempt-tag best">
                Best (Attempt #{best.attemptNumber}): <strong>{best.marksObtained}/{best.maxMarks} ({best.percentage}%)</strong>
              </span>
            )}
          </div>

          <div className="ml-card-actions">
            {item.totalAttempts > 1 && (
              <button
                type="button"
                className="ml-btn ml-btn-secondary"
                onClick={() => toggleHistory(expandKey)}
              >
                <History size={15} />
                <span>{isExpanded ? 'Hide History' : `Attempt History (${item.totalAttempts})`}</span>
                {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
            )}
            <button
              type="button"
              className="ml-btn ml-btn-primary"
              onClick={() => void openAttemptDetail(latest.id)}
            >
              <Eye size={15} />
              <span>View Result</span>
            </button>
          </div>
        </div>

        {/* Expandable Individual Attempt History */}
        {isExpanded && item.attempts.length > 0 && (
          <div className="ml-history-panel">
            <div className="ml-history-header">
              <span>Complete Attempt History (First Attempt: {item.firstAttemptDate})</span>
            </div>
            <div className="ml-history-list">
              {item.attempts.map((att) => {
                const isLatest = att.id === latest.id
                const isBest = att.id === best.id
                return (
                  <div key={att.id} className="ml-history-row">
                    <div className="ml-history-row-left">
                      <span className="ml-history-attempt-num">Attempt #{att.attemptNumber}</span>
                      {isLatest && <span className="ml-mini-tag tag-latest">Latest</span>}
                      {isBest && <span className="ml-mini-tag tag-best">Best</span>}
                      <span className="ml-history-date">{att.date}</span>
                    </div>
                    <div className="ml-history-row-mid">
                      <span>Marks: <strong>{att.marksObtained}/{att.maxMarks}</strong></span>
                      <span>Score: <strong>{att.percentage}%</strong></span>
                      <span>Accuracy: <strong className="text-green">{att.accuracy}%</strong></span>
                      {renderAwardBadge(att.awardType)}
                    </div>
                    <button
                      type="button"
                      className="ml-btn ml-btn-sm ml-btn-primary"
                      onClick={() => void openAttemptDetail(att.id)}
                    >
                      <Eye size={13} />
                      <span>View</span>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </article>
    )
  }

  return (
    <div className="marklist-page">
      <div className="marklist-container">
        {/* Page Header */}
        <header className="marklist-header">
          <div>
            <h1 className="marklist-title">
              <FileText size={30} />
              <span>
                Student <span className="gradient-text">Mark List</span>
              </span>
            </h1>
            <p className="marklist-subtitle">
              All your test results sorted latest first across MCQ Practice, Current Affairs, Previous Year Papers, Mock Tests, and Test Batch
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ml-btn ml-btn-secondary"
              onClick={exportCsv}
              disabled={unifiedResults.length === 0}
            >
              <Download size={15} />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              className="ml-btn ml-btn-secondary"
              onClick={() => void fetchMarkList()}
              disabled={isLoading}
            >
              <RefreshCw size={15} className={isLoading ? 'ml-spin' : ''} />
              <span>Refresh Results</span>
            </button>
          </div>
        </header>

        {/* Top Summary Statistics */}
        <section className="ml-summary-grid" aria-label="Overall examination summary">
          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-purple">
              <Layers size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Total Tests Completed</span>
              <strong className="ml-summary-value">{summary.totalTestsCompleted}</strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-blue">
              <BookOpen size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Questions Attempted</span>
              <strong className="ml-summary-value">{summary.totalQuestionsAttempted}</strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-gold">
              <Trophy size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Overall Marks</span>
              <strong className="ml-summary-value">
                {summary.overallMarksObtained} / {summary.overallMaxMarks}
              </strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-green">
              <Target size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Overall Accuracy</span>
              <strong className="ml-summary-value text-green">{summary.overallAccuracy}%</strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-purple">
              <History size={20} />
            </div>
            <div>
              <span className="ml-summary-label">First Attempt Avg</span>
              <strong className="ml-summary-value">{summary.firstAttemptAverage ?? 0}%</strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-gold">
              <Trophy size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Best Attempt Avg</span>
              <strong className="ml-summary-value text-green">{summary.bestAttemptAverage ?? 0}%</strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-blue">
              <Target size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Latest Attempt Avg</span>
              <strong className="ml-summary-value">{summary.latestAttemptAverage ?? 0}%</strong>
            </div>
          </div>

          <div className="ml-summary-card glass">
            <div className="ml-summary-icon icon-gold">
              <Award size={20} />
            </div>
            <div>
              <span className="ml-summary-label">Total Awards Earned</span>
              <strong className="ml-summary-value">{summary.totalAwardsEarned}</strong>
              <div className="ml-summary-awards-row" aria-label="Award breakdown">
                <span
                  className="ml-summary-award-item tier-gold"
                  title="Gold Award"
                  aria-label={`Gold Award: ${summary.goldCount}`}
                >
                  <AwardShieldLogo tier="GOLD" size={15} showLabel={false} />
                  <span>× {summary.goldCount}</span>
                </span>
                <span
                  className="ml-summary-award-item tier-platinum"
                  title="Platinum Award"
                  aria-label={`Platinum Award: ${summary.platinumCount}`}
                >
                  <AwardShieldLogo tier="PLATINUM" size={15} showLabel={false} />
                  <span>× {summary.platinumCount}</span>
                </span>
                <span
                  className="ml-summary-award-item tier-silver"
                  title="Silver Award"
                  aria-label={`Silver Award: ${summary.silverCount}`}
                >
                  <AwardShieldLogo tier="SILVER" size={15} showLabel={false} />
                  <span>× {summary.silverCount}</span>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Source-wise Average Comparison Table (All 5 Sources) */}
        {data?.sourceComparison && data.sourceComparison.length > 0 && (
          <section className="ml-source-table-card glass" aria-label="Source-wise average comparison">
            <div className="ml-source-table-head">
              <div>
                <h2 className="ml-source-table-title">Source-wise Average Comparison</h2>
                <p className="ml-source-table-sub">
                  First, Best, and Latest attempt averages across all 5 sources. Overall totals count each attempt strictly once.
                </p>
              </div>
              {data.sourceComparison.some((s) => s.isOverlapping) && (
                <span className="ml-overlap-note">
                  Test Batch includes plan-covered attempts (overlapping view — never double-counted in Overall)
                </span>
              )}
            </div>
            <div className="ml-source-table-wrap">
              <table className="ml-source-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>First Attempt Avg %</th>
                    <th>Best Attempt Avg %</th>
                    <th>Latest Attempt Avg %</th>
                    <th>Total Attempts</th>
                    <th>Improvement %</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sourceComparison.map((row) => {
                    const chipMap: Record<SourceTypeKey, MarkListChipKey> = {
                      samacheer: 'mcq_practice',
                      mock_test: 'mock_test',
                      current_affairs: 'current_affairs',
                      pyq: 'previous_paper',
                      test_batch: 'test_batch',
                    }
                    const targetChip = chipMap[row.sourceType]
                    const isActive = activeFilterChip === targetChip
                    const impClass =
                      row.improvement > 0 ? 'imp-pos' : row.improvement < 0 ? 'imp-neg' : 'imp-flat'
                    return (
                      <tr
                        key={row.sourceType}
                        className={isActive ? 'active-row' : ''}
                        onClick={() => setActiveFilterChip(isActive ? 'all' : targetChip)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setActiveFilterChip(isActive ? 'all' : targetChip)
                          }
                        }}
                      >
                        <td className="src-name-cell">
                          <strong>{row.label}</strong>
                          {row.isOverlapping && (
                            <span className="ml-overlap-badge" title={`${row.overlapCount} overlapping plan-covered attempt(s)`}>
                              Overlapping ({row.overlapCount})
                            </span>
                          )}
                        </td>
                        <td>{row.firstAttemptAverage}%</td>
                        <td className="text-green"><strong>{row.bestAttemptAverage}%</strong></td>
                        <td><strong>{row.latestAttemptAverage}%</strong></td>
                        <td>{row.totalAttempts}</td>
                        <td>
                          <span className={`ml-imp-pill ${impClass}`}>
                            {row.improvement > 0 ? '+' : ''}
                            {row.improvement}%
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Single Unified Row of Source Filter Chips */}
        <div className="ml-filter-chips-bar glass" role="tablist" aria-label="Filter results by source">
          {[
            { id: 'all' as const, label: 'All', count: chipCounts.all },
            { id: 'mcq_practice' as const, label: 'MCQ Practice', count: chipCounts.mcq_practice },
            { id: 'current_affairs' as const, label: 'Current Affairs', count: chipCounts.current_affairs },
            { id: 'previous_paper' as const, label: 'Previous Papers', count: chipCounts.previous_paper },
            { id: 'mock_test' as const, label: 'Mock Tests', count: chipCounts.mock_test },
            { id: 'test_batch' as const, label: 'Test Batch', count: chipCounts.test_batch },
          ].map((chip) => (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={activeFilterChip === chip.id}
              className={`ml-filter-chip ${activeFilterChip === chip.id ? 'active' : ''}`}
              onClick={() => setActiveFilterChip(chip.id)}
            >
              <span>{chip.label}</span>
              <span className="ml-tab-count">{chip.count}</span>
            </button>
          ))}
        </div>

        {/* Result Filter Bar */}
        <section className="ml-filters-bar glass" aria-label="Filter results">
          <div className="ml-filters-title">
            <Filter size={15} />
            <span>Filter Results</span>
            {hasActiveFilters && (
              <button type="button" className="ml-reset-btn" onClick={resetFilters}>
                <RotateCcw size={13} />
                <span>Reset</span>
              </button>
            )}
          </div>

          <div className="ml-filters-grid">
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search size={14} style={{ position: 'absolute', left: '0.7rem', color: 'rgba(226,232,240,0.55)', pointerEvents: 'none' }} />
              <input
                type="text"
                className="ml-filter-input"
                style={{ paddingLeft: '2rem', width: '100%' }}
                placeholder="Search title, subject, source..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search mark list results"
              />
            </div>

            <select
              className="ml-filter-input"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'newest' | 'highest' | 'title')}
              aria-label="Sort mark list results"
            >
              <option value="newest">Sort: Newest First</option>
              <option value="highest">Sort: Highest Score</option>
              <option value="title">Sort: Exam / Title A–Z</option>
            </select>

            <select
              className="ml-filter-input"
              value={selectedGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
              aria-label="Filter by TNPSC Group"
            >
              <option value="all">All TNPSC Groups</option>
              {availableFilters.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>

            <select
              className="ml-filter-input"
              value={selectedSubject}
              onChange={(e) => setSelectedSubject(e.target.value)}
              aria-label="Filter by Subject"
            >
              <option value="all">All Subjects</option>
              {availableFilters.subjects.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>

            <select
              className="ml-filter-input"
              value={selectedStandard}
              onChange={(e) => setSelectedStandard(e.target.value)}
              aria-label="Filter by Standard"
            >
              <option value="all">All Standards</option>
              {availableFilters.standards.map((std) => (
                <option key={std} value={String(std)}>
                  {std}th Standard
                </option>
              ))}
            </select>

            <select
              className="ml-filter-input"
              value={selectedUnit}
              onChange={(e) => setSelectedUnit(e.target.value)}
              aria-label="Filter by Unit"
            >
              <option value="all">All Units</option>
              {availableFilters.units.map((u) => (
                <option key={u} value={String(u)}>
                  {toRomanUnit(u)}
                </option>
              ))}
            </select>

            <input
              type="text"
              className="ml-filter-input"
              placeholder="Filter by Lesson..."
              value={selectedLesson}
              onChange={(e) => setSelectedLesson(e.target.value)}
              aria-label="Filter by Lesson"
            />

            <select
              className="ml-filter-input"
              value={selectedTestCategory}
              onChange={(e) => setSelectedTestCategory(e.target.value)}
              aria-label="Filter by Test Category"
            >
              <option value="all">All Test Categories</option>
              <option value="lesson_wise">Lesson-wise Test</option>
              <option value="unit_wise">Unit-wise Test</option>
              <option value="full_length">Full-length Mock Test</option>
            </select>

            <select
              className="ml-filter-input"
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              aria-label="Filter by Examination Year"
            >
              <option value="all">All Exam Years</option>
              {availableFilters.years.map((yr) => (
                <option key={yr} value={String(yr)}>
                  {yr}
                </option>
              ))}
            </select>

            <input
              type="date"
              className="ml-filter-input"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              aria-label="From date"
              title="From Date"
            />

            <input
              type="date"
              className="ml-filter-input"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              aria-label="To date"
              title="To Date"
            />
          </div>
        </section>

        {/* Loading / Error State */}
        {errorMsg && (
          <div className="ml-error-banner glass">
            <XCircle size={18} />
            <span>{errorMsg}</span>
          </div>
        )}

        {isLoading ? (
          <div className="ml-loading-box glass">
            <Loader2 size={28} className="ml-spin" />
            <span>Loading your examination results...</span>
          </div>
        ) : (
          <div className="ml-sections-stack">
            <section className="ml-results-section" aria-label="All Results">
              <div className="ml-section-heading">
                <h2>
                  <BookOpen size={20} />
                  <span>
                    {activeFilterChip === 'all'
                      ? 'All Results'
                      : activeFilterChip === 'mcq_practice'
                        ? 'MCQ Practice Results'
                        : activeFilterChip === 'current_affairs'
                          ? 'Current Affairs Results'
                          : activeFilterChip === 'previous_paper'
                            ? 'Previous Papers Results'
                            : activeFilterChip === 'mock_test'
                              ? 'Mock Test Results'
                              : 'Test Batch Results'}
                  </span>
                </h2>
                <span className="ml-section-badge">{unifiedResults.length} Results</span>
              </div>

              {unifiedResults.length > 0 ? (
                <div className="ml-cards-list">{unifiedResults.map(renderResultCard)}</div>
              ) : (
                <div className="ml-empty-box glass">
                  <p>
                    {!isAuthenticated || !token || token === 'preview_admin_token'
                      ? 'No submitted test results to display. Sign in and complete a test in MCQ Practice, Current Affairs, Previous Year Papers, Mock Tests, or Test Batch to see your real scorecards here.'
                      : 'No completed test results match your current filter.'}
                  </p>
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Detailed Result Modal */}
      {detailModalOpen && (
        <div
          className="ml-modal-backdrop"
          onClick={() => setDetailModalOpen(false)}
          role="presentation"
        >
          <div
            className="ml-modal-card glass"
            role="dialog"
            aria-modal="true"
            aria-label="Detailed Test Result"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ml-modal-header">
              <div>
                <h2 className="ml-modal-title">
                  {selectedDetail?.testName || 'Examination Result Details'}
                </h2>
                {selectedDetail && (
                  <p className="ml-modal-sub">
                    {selectedDetail.groupLabel} · {selectedDetail.subjectLabel}
                    {selectedDetail.testCategoryLabel ? ` · ${selectedDetail.testCategoryLabel}` : ''}
                    {selectedDetail.examYear ? ` · ${selectedDetail.examYear}` : ''} · Attempt #{selectedDetail.attemptNumber} · {selectedDetail.date}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="ml-modal-close"
                onClick={() => setDetailModalOpen(false)}
                aria-label="Close result details"
              >
                <X size={18} />
              </button>
            </div>

            {detailLoading ? (
              <div className="ml-modal-loading">
                <Loader2 size={26} className="ml-spin" />
                <span>Loading detailed scorecard...</span>
              </div>
            ) : detailError ? (
              <div className="ml-error-banner">{detailError}</div>
            ) : selectedDetail ? (
              <div className="ml-modal-body">
                <div className="ml-detail-badges-row">
                  {renderAwardBadge(selectedDetail.awardType)}
                  {selectedDetail.rank !== null && selectedDetail.totalParticipants !== null && (
                    <span className="ml-rank-pill">
                      <Trophy size={14} />
                      <span>
                        Rank <strong>#{selectedDetail.rank}</strong> / {selectedDetail.totalParticipants}
                        {selectedDetail.percentile !== null ? ` (${selectedDetail.percentile}%ile)` : ''}
                      </span>
                    </span>
                  )}
                  <span className="ml-date-pill">
                    <Clock size={14} />
                    <span>Time Taken: {formatDuration(selectedDetail.timeSpentSeconds)}</span>
                  </span>
                </div>

                <div className="ml-detail-stats-grid">
                  <div className="ml-metric-box">
                    <span className="ml-metric-label">Total Questions</span>
                    <strong className="ml-metric-val">{selectedDetail.breakdown?.totalQuestions ?? selectedDetail.totalQuestions}</strong>
                  </div>
                  <div className="ml-metric-box metric-correct">
                    <span className="ml-metric-label">Correct</span>
                    <strong className="ml-metric-val">{selectedDetail.breakdown?.correct ?? selectedDetail.correctAnswers}</strong>
                  </div>
                  <div className="ml-metric-box metric-wrong">
                    <span className="ml-metric-label">Wrong</span>
                    <strong className="ml-metric-val">{selectedDetail.breakdown?.wrong ?? selectedDetail.incorrectAnswers}</strong>
                  </div>
                  <div className="ml-metric-box metric-unanswered">
                    <span className="ml-metric-label">
                      Skipped / Option E {(selectedDetail.breakdown?.optionE ?? 0) > 0 ? `(E: ${selectedDetail.breakdown?.optionE})` : ''}
                    </span>
                    <strong className="ml-metric-val">{selectedDetail.breakdown?.skippedOrE ?? selectedDetail.unansweredQuestions}</strong>
                  </div>
                  {((selectedDetail.breakdown?.dropped ?? 0) > 0 || (selectedDetail.breakdown?.multiAnswer ?? 0) > 0) && (
                    <div className="ml-metric-box" style={{ borderColor: 'rgba(251, 191, 36, 0.35)' }}>
                      <span className="ml-metric-label">Dropped / Multi-Key</span>
                      <strong className="ml-metric-val">
                        {selectedDetail.breakdown?.dropped ?? 0} / {selectedDetail.breakdown?.multiAnswer ?? 0}
                      </strong>
                    </div>
                  )}
                  <div className="ml-metric-box metric-marks">
                    <span className="ml-metric-label">Marks Obtained</span>
                    <strong className="ml-metric-val">
                      {selectedDetail.marksObtained} / {selectedDetail.maxMarks}
                    </strong>
                  </div>
                  <div className="ml-metric-box metric-pct">
                    <span className="ml-metric-label">Percentage</span>
                    <strong className="ml-metric-val">{selectedDetail.percentage}%</strong>
                  </div>
                  <div className="ml-metric-box metric-acc">
                    <span className="ml-metric-label">Accuracy</span>
                    <strong className="ml-metric-val">{selectedDetail.accuracyPercentage}%</strong>
                  </div>
                  {(selectedDetail.negativeMarks ?? 0) > 0 && (
                    <div className="ml-metric-box metric-wrong">
                      <span className="ml-metric-label">Negative Marks</span>
                      <strong className="ml-metric-val">-{selectedDetail.negativeMarks}</strong>
                    </div>
                  )}
                </div>

                {selectedDetail.questionResponses.length > 0 && (
                  <div className="ml-review-section">
                    <h3>Question-Level Review ({selectedDetail.questionResponses.length})</h3>
                    <div className="ml-review-list">
                      {selectedDetail.questionResponses.map((qr) => (
                        <div key={qr.index} className={`ml-review-item status-${qr.status}`}>
                          <div className="ml-review-top">
                            <span className="ml-review-qnum">Q{qr.index}</span>
                            <span className={`ml-review-status status-${qr.status}`}>
                              {qr.status === 'correct' && <CheckCircle2 size={14} />}
                              {qr.status === 'incorrect' && <XCircle size={14} />}
                              {(qr.status === 'unanswered' || qr.status === 'option_e') && <MinusCircle size={14} />}
                              {qr.status === 'dropped' && <Award size={14} />}
                              <span>
                                {qr.status === 'correct'
                                  ? 'Correct'
                                  : qr.status === 'incorrect'
                                    ? 'Incorrect'
                                    : qr.status === 'option_e'
                                      ? 'Option E (Answer not known)'
                                      : qr.status === 'dropped'
                                        ? 'Dropped in Final Key'
                                        : 'Unanswered'}
                              </span>
                            </span>
                            {qr.isMultiAnswer && (
                              <span className="ml-subcat-pill">Multi-Answer Key</span>
                            )}
                            <span className="ml-review-marks">
                              Marks: <strong>{qr.marksAwarded >= 0 ? `+${qr.marksAwarded}` : qr.marksAwarded}</strong>
                            </span>
                          </div>

                          <p className="ml-review-question">{qr.questionText}</p>

                          <div className="ml-review-answers">
                            <span>
                              Your Answer:{' '}
                              <strong>
                                {qr.selectedOption !== null && qr.selectedOption !== 4 && qr.options[qr.selectedOption]
                                  ? `${optionLetter(qr.selectedOption)}) ${qr.options[qr.selectedOption]}`
                                  : qr.selectedOptionLabel || optionLetter(qr.selectedOption)}
                              </strong>
                            </span>
                            {qr.correctAnswer !== null && !qr.isDropped && (
                              <span className="text-green">
                                Correct Answer:{' '}
                                <strong>
                                  {qr.isMultiAnswer && qr.acceptedAnswers && qr.acceptedAnswers.length > 1
                                    ? qr.acceptedAnswers.map((ans) => optionLetter(ans)).join(' / ')
                                    : qr.options[qr.correctAnswer]
                                      ? `${optionLetter(qr.correctAnswer)}) ${qr.options[qr.correctAnswer]}`
                                      : optionLetter(qr.correctAnswer)}
                                </strong>
                              </span>
                            )}
                          </div>

                          {qr.explanation && (
                            <div className="ml-review-explanation">
                              <strong>Explanation:</strong> {qr.explanation}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

export default MarkList
