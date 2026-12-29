import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  ChevronRight,
  GraduationCap,
  Layers,
  Play,
} from 'lucide-react'
import { useStudyTimeTracker } from '../hooks/useStudyTimeTracker'
import { useIsMobileViewport } from '../hooks/useIsMobileViewport'
import { useStudentAuth } from '../context/StudentAuthContext'
import { apiFetch } from '../utils/api'
import { subscribeStudentSync } from '../utils/studentSync'
import {
  STANDARDS,
  getSubjectsForGroup,
} from '../data/unifiedSyllabusRegistry'
import {
  dynamicSyllabusService,
  type DynamicUnit,
} from '../services/dynamicSyllabusService'
import { LessonAwardSummaryBar } from '../components/exam/AchievementAwards'
import {
  normalizeExamGroupClient,
  parseUnitNumberClient,
  type CanonicalExamGroup,
} from '../utils/previousPaperRunnerUtils'
import {
  fetchPublishedTestBatches,
  type TestBatchItem,
  type TestBatchTestItem,
} from '../utils/testBatchStorage'
import './MCQPractice.css'
import './MockTests.css'
import './TestBatch.css'

type TnpscGroupTab = 'group1' | 'group2_2a' | 'group4'

interface FlattenedBatchTest extends TestBatchTestItem {
  batchTitle: string
  batchExamGroup: CanonicalExamGroup
  batchUnitNumber: number | null
  batchUnitCode: string | null
  batchUnitTitle: string | null
  batchUnitTitleTa: string | null
  batchMedium: string
  batchIsDemo: boolean
}

const GROUPS: { id: TnpscGroupTab; name: string }[] = [
  { id: 'group1', name: 'TNPSC Group 1' },
  { id: 'group2_2a', name: 'TNPSC Group 2 & 2A' },
  { id: 'group4', name: 'TNPSC Group 4 & VAO' },
]

const mapGroupToRegistryKey = (grp: TnpscGroupTab): 'group1' | 'group2' | 'group4' => {
  if (grp === 'group2_2a') return 'group2'
  if (grp === 'group4') return 'group4'
  return 'group1'
}

const mapGroupTabToCanonical = (grp: TnpscGroupTab): CanonicalExamGroup => {
  if (grp === 'group2_2a') return 'group_2_2a'
  if (grp === 'group4') return 'group_4'
  return 'group_1'
}

const parseInitialGroupParam = (raw: string | null): TnpscGroupTab => {
  const norm = normalizeExamGroupClient(raw)
  if (norm === 'group_2_2a') return 'group2_2a'
  if (norm === 'group_4') return 'group4'
  return 'group1'
}

const parseStdNum = (std?: string | null): number | null => {
  if (!std) return null
  const m = String(std).match(/\d+/)
  return m ? Number(m[0]) : null
}

const matchesSubjectSlug = (testSubj: string | undefined | null, slug: string): boolean => {
  const t = String(testSubj || '').toLowerCase().trim()
  if (!t || t === 'all') return true
  if (slug === 'aptitude') return t.includes('aptitude') || t.includes('mental')
  if (slug === 'general-tamil') return t.includes('tamil')
  if (slug === 'general-english') return t.includes('english')
  return (
    t.includes('general studies') ||
    t === 'general-studies' ||
    t === 'gs' ||
    t.includes('science') ||
    t.includes('geography') ||
    t.includes('history') ||
    t.includes('polity') ||
    t.includes('economy') ||
    t.includes('national movement') ||
    t.includes('current') ||
    t.includes('heritage') ||
    t.includes('administration')
  )
}

const matchesGroupTab = (itemGroup: CanonicalExamGroup, tab: TnpscGroupTab): boolean => {
  if (itemGroup === 'all') return true
  return itemGroup === mapGroupTabToCanonical(tab)
}

function calculateSafeProgress(completed: number, available: number): number {
  if (!Number.isFinite(available) || available <= 0) return 0
  const safeCompleted = Math.max(0, Math.min(completed, available))
  return Math.round((safeCompleted / available) * 100)
}

function formatCleanTestTitle(test: FlattenedBatchTest): string {
  let cleaned = String(test.title || '').trim()
  cleaned = cleaned
    .replace(/^TNPSC\s+Group\s+[\w\s&/]+?\s*[—–\-:]\s*/i, '')
    .replace(/^\d+(?:st|nd|rd|th)\s*(?:Std|Standard)\s*[—–\-:]?\s*/i, '')
    .replace(/^Unit\s+[IVX0-9]+\s*[—–\-:]\s*/i, '')
    .replace(/\s+(?:Lesson-wise|Unit-wise)\s+Test$/i, '')
    .trim()
  return cleaned || String(test.title || 'Test').trim()
}

function sortByOrderIndex(a: FlattenedBatchTest, b: FlattenedBatchTest): number {
  const oa = a.orderIndex && a.orderIndex > 0 ? a.orderIndex : 9999
  const ob = b.orderIndex && b.orderIndex > 0 ? b.orderIndex : 9999
  if (oa !== ob) return oa - ob
  return Number(a.id) - Number(b.id)
}

const TestBatch = () => {
  useStudyTimeTracker()
  const isMobile = useIsMobileViewport(767)
  const navigate = useNavigate()
  const { isAuthenticated, isLoading: authLoading } = useStudentAuth()
  const [searchParams, setSearchParams] = useSearchParams()

  const [selectedGroup, setSelectedGroup] = useState<TnpscGroupTab>(() =>
    parseInitialGroupParam(searchParams.get('group') || searchParams.get('exam'))
  )
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>(
    () => searchParams.get('subject') || 'general-studies'
  )
  const [selectedStandardId, setSelectedStandardId] = useState<number>(() => {
    const s = Number(searchParams.get('standard'))
    return Number.isInteger(s) && s >= 6 && s <= 12 ? s : 6
  })
  const [selectedUnitId, setSelectedUnitId] = useState<number | null>(() => {
    const u = Number(searchParams.get('unit'))
    return Number.isInteger(u) && u > 0 ? u : null
  })

  const [batches, setBatches] = useState<TestBatchItem[]>([])
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [dynamicUnits, setDynamicUnits] = useState<DynamicUnit[]>([])
  const [isUnitsLoading, setIsUnitsLoading] = useState<boolean>(true)
  const [unitsCountByStandard, setUnitsCountByStandard] = useState<Record<number, number>>({})
  const [syllabusSyncTick, setSyllabusSyncTick] = useState(0)
  const [progressLoading, setProgressLoading] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean(localStorage.getItem('tnpsc_student_token'))
  )
  const [mockSummary, setMockSummary] = useState<{
    byTestId: Record<string, any>
    unitWiseByTestId?: Record<string, any>
    lessonWiseByTestId?: Record<string, any>
    allByTestId?: Record<string, any>
    inProgressTestIds?: number[]
  } | null>(null)

  const registryGroup = mapGroupToRegistryKey(selectedGroup)
  const stepParam = searchParams.get('step')
  const isUnitTestsView = stepParam === 'unit_tests' && selectedUnitId !== null
  const isMobileUnitsPage = isMobile && stepParam === 'units' && !isUnitTestsView

  // Keep state synced with URL Back/Forward navigation
  useEffect(() => {
    const qGroup = searchParams.get('group') || searchParams.get('exam')
    setSelectedGroup(parseInitialGroupParam(qGroup))

    const qSub = searchParams.get('subject')
    setSelectedSubjectId(qSub || 'general-studies')

    const qStd = Number(searchParams.get('standard'))
    setSelectedStandardId(Number.isInteger(qStd) && qStd >= 6 && qStd <= 12 ? qStd : 6)

    const qUnit = Number(searchParams.get('unit'))
    setSelectedUnitId(Number.isInteger(qUnit) && qUnit > 0 ? qUnit : null)
  }, [searchParams])

  const pushRoute = (
    overrides: {
      group?: TnpscGroupTab
      subject?: string
      standard?: number
      unit?: number | null
      step?: 'units' | 'unit_tests' | null
    },
    options?: { replace?: boolean }
  ) => {
    const next = new URLSearchParams()
    next.set('group', overrides.group ?? selectedGroup)
    next.set('subject', overrides.subject ?? selectedSubjectId)
    next.set('standard', String(overrides.standard ?? selectedStandardId))
    const nextStep =
      overrides.step !== undefined
        ? overrides.step
        : stepParam === 'units' || stepParam === 'unit_tests'
          ? stepParam
          : null
    if (nextStep === 'units' || nextStep === 'unit_tests') {
      next.set('step', nextStep)
    }
    const nextUnit = overrides.unit !== undefined ? overrides.unit : selectedUnitId
    if (nextUnit && nextUnit > 0) {
      next.set('unit', String(nextUnit))
    }
    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, options)
    }
  }

  const loadBatches = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const data = await fetchPublishedTestBatches()
      setBatches(data)
    } catch {
      setBatches([])
      setErrorMsg('Unable to load published Test Batches.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadBatches()
    const unsubSyl = dynamicSyllabusService.subscribe(() => setSyllabusSyncTick((t) => t + 1))
    const unsubStu = subscribeStudentSync(() => {
      setSyllabusSyncTick((t) => t + 1)
      void loadBatches()
    })
    return () => {
      unsubSyl()
      unsubStu()
    }
  }, [loadBatches])

  // Load units for active (group, subject, standard) from Study Materials syllabus
  useEffect(() => {
    let mounted = true
    setIsUnitsLoading(true)
    dynamicSyllabusService
      .getUnits(registryGroup, selectedSubjectId, selectedStandardId, { allowEmpty: true })
      .then((units) => {
        if (mounted) {
          setDynamicUnits(units)
          setIsUnitsLoading(false)
        }
      })
      .catch(() => {
        if (mounted) {
          setDynamicUnits([])
          setIsUnitsLoading(false)
        }
      })
    return () => {
      mounted = false
    }
  }, [registryGroup, selectedSubjectId, selectedStandardId, syllabusSyncTick])

  // Load unit counts for all 7 standards (6th–12th)
  useEffect(() => {
    let mounted = true
    const stdIds = STANDARDS.map((s) => s.id)
    Promise.all(
      stdIds.map(async (stdId) => {
        const units = await dynamicSyllabusService.getUnits(registryGroup, selectedSubjectId, stdId, {
          allowEmpty: true,
        })
        return [stdId, units.length] as const
      })
    )
      .then((entries) => {
        if (mounted) {
          setUnitsCountByStandard(Object.fromEntries(entries))
        }
      })
      .catch(() => {
        if (mounted) setUnitsCountByStandard({})
      })
    return () => {
      mounted = false
    }
  }, [registryGroup, selectedSubjectId, syllabusSyncTick])

  // Load student progress summary (supports both legacy mockTestId & tb-<id> attempts)
  useEffect(() => {
    if (authLoading) return
    let mounted = true
    const token = localStorage.getItem('tnpsc_student_token')
    if (!isAuthenticated || !token) {
      setMockSummary(null)
      setProgressLoading(false)
      return
    }
    setProgressLoading(true)
    apiFetch(`/api/student/syllabus-progress/mock-tests?groupId=${encodeURIComponent(registryGroup)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (mounted && json?.status === 'success') {
          setMockSummary(json.data || null)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setProgressLoading(false)
      })
    return () => {
      mounted = false
    }
  }, [registryGroup, syllabusSyncTick, isAuthenticated, authLoading])

  // Flatten published Test Batches into ordered unit-wise test records
  const allFlattenedTests = useMemo<FlattenedBatchTest[]>(() => {
    const out: FlattenedBatchTest[] = []
    for (const batch of batches) {
      if (batch.status && batch.status !== 'published') continue
      const bGroup = normalizeExamGroupClient(batch.examGroup || batch.examCategory)
      for (const t of batch.tests || []) {
        if (t.status && t.status !== 'published') continue
        out.push({
          ...t,
          batchTitle: batch.title,
          batchExamGroup: bGroup,
          batchUnitNumber: batch.unitNumber ?? parseUnitNumberClient(batch.unitCode || batch.title),
          batchUnitCode: batch.unitCode ?? null,
          batchUnitTitle: batch.unitTitle ?? null,
          batchUnitTitleTa: batch.unitTitleTa ?? null,
          batchMedium: batch.medium || 'English',
          batchIsDemo: Boolean(batch.isDemo),
        })
      }
    }
    return out
  }, [batches])

  const registrySubjects = useMemo(() => getSubjectsForGroup(registryGroup), [registryGroup])

  const activeSubjectObj = useMemo(
    () => registrySubjects.find((s) => s.id === selectedSubjectId) || registrySubjects[0] || null,
    [registrySubjects, selectedSubjectId]
  )

  const registryUnits = useMemo(() => {
    return dynamicUnits.map((u) => {
      const unitNum = Number(u.unit_number)
      return {
        id: unitNum,
        unitNumber: u.unitNumber || u.unit_code || `Unit ${unitNum}`,
        title: u.title,
        subjectName: u.subjectName || u.subject_name || selectedSubjectId,
      }
    })
  }, [dynamicUnits, selectedSubjectId])

  const activeUnitObj = useMemo(
    () => registryUnits.find((u) => u.id === selectedUnitId) || null,
    [registryUnits, selectedUnitId]
  )

  const getTestProgress = useCallback(
    (test: FlattenedBatchTest) => {
      const tbKey = `tb-${test.id}`
      const idKey = String(test.id)
      const legacyKey = test.legacyMockTestId != null ? String(test.legacyMockTestId) : null
      return (
        mockSummary?.allByTestId?.[tbKey] ||
        mockSummary?.byTestId?.[tbKey] ||
        (legacyKey
          ? mockSummary?.unitWiseByTestId?.[legacyKey] ||
            mockSummary?.lessonWiseByTestId?.[legacyKey] ||
            mockSummary?.allByTestId?.[legacyKey] ||
            mockSummary?.byTestId?.[legacyKey]
          : null) ||
        mockSummary?.allByTestId?.[idKey] ||
        mockSummary?.byTestId?.[idKey] ||
        null
      )
    },
    [mockSummary]
  )

  const getTestsForUnit = useCallback(
    (unitNum: number, stdId: number): FlattenedBatchTest[] => {
      return allFlattenedTests
        .filter((t) => {
          if (!matchesGroupTab(t.batchExamGroup, selectedGroup)) return false
          if (!matchesSubjectSlug(t.subject, selectedSubjectId)) return false
          const tStd = parseStdNum(t.standard)
          if (tStd !== null && tStd !== stdId) return false
          const tUnit = t.unitNumber ?? parseUnitNumberClient(t.unitCode) ?? t.batchUnitNumber
          return tUnit === unitNum
        })
        .sort(sortByOrderIndex)
    },
    [allFlattenedTests, selectedGroup, selectedSubjectId]
  )

  const unitTestsList = useMemo(() => {
    if (!selectedUnitId) return []
    return getTestsForUnit(selectedUnitId, selectedStandardId)
  }, [getTestsForUnit, selectedUnitId, selectedStandardId])

  const handleGroupChange = (grp: TnpscGroupTab) => {
    const nextReg = mapGroupToRegistryKey(grp)
    const nextSubs = getSubjectsForGroup(nextReg)
    const nextSub = nextSubs.some((s) => s.id === selectedSubjectId)
      ? selectedSubjectId
      : nextSubs[0]?.id || 'general-studies'
    setSelectedGroup(grp)
    setSelectedSubjectId(nextSub)
    setSelectedUnitId(null)
    pushRoute({ group: grp, subject: nextSub, standard: 6, unit: null, step: null })
  }

  const handleSubjectChange = (subId: string) => {
    setSelectedSubjectId(subId)
    setSelectedUnitId(null)
    pushRoute({ subject: subId, standard: selectedStandardId, unit: null, step: null })
  }

  return (
    <div className="practice">
      <div className="practice-container">
        <div className="practice-header">
          <h1 className="practice-title">
            <Layers size={32} />
            <span>
              Test <span className="gradient-text">Batch</span>
            </span>
          </h1>
        </div>

        {errorMsg && (
          <div
            style={{
              padding: '0.85rem 1.1rem',
              borderRadius: '12px',
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(248, 113, 113, 0.35)',
              color: '#fca5a5',
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <AlertCircle size={18} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Exam Selector Pills ONLY (No "Unit Wise Test" / "Full-Length" sub-mode toggle) */}
        {!isUnitTestsView && !isMobileUnitsPage && (
          <div className="practice-categories glass">
            {GROUPS.map((grp) => (
              <button
                key={grp.id}
                type="button"
                className={`practice-category-tab ${selectedGroup === grp.id ? 'active' : ''}`}
                onClick={() => handleGroupChange(grp.id)}
              >
                {grp.name}
              </button>
            ))}
          </div>
        )}

        {/* Breadcrumb on Unit Tests View & Mobile Unit Selection Page */}
        {(isUnitTestsView || isMobileUnitsPage) && (
          <div className="practice-breadcrumb-row">
            <nav className="practice-breadcrumb glass" aria-label="Test batch syllabus breadcrumb">
              <button
                type="button"
                className="breadcrumb-crumb"
                onClick={() => {
                  setSelectedUnitId(null)
                  pushRoute({ step: null, unit: null })
                }}
              >
                {GROUPS.find((g) => g.id === selectedGroup)?.name}
              </button>
              {activeSubjectObj && (
                <>
                  <ChevronRight size={14} className="breadcrumb-sep" />
                  <button
                    type="button"
                    className="breadcrumb-crumb"
                    onClick={() => {
                      setSelectedUnitId(null)
                      pushRoute({ step: null, unit: null })
                    }}
                  >
                    {activeSubjectObj.name}
                  </button>
                </>
              )}
              <ChevronRight size={14} className="breadcrumb-sep" />
              <button
                type="button"
                className={`breadcrumb-crumb ${isMobileUnitsPage ? 'current' : ''}`}
                onClick={() => {
                  setSelectedUnitId(null)
                  pushRoute({ step: isMobile ? 'units' : null, unit: null })
                }}
              >
                {`${selectedStandardId}th Standard`}
              </button>
              {isUnitTestsView && (
                <>
                  <ChevronRight size={14} className="breadcrumb-sep" />
                  <span className="breadcrumb-crumb current">
                    {activeUnitObj
                      ? `${activeUnitObj.unitNumber} – ${activeUnitObj.title}`
                      : `Unit ${selectedUnitId}`}
                  </span>
                </>
              )}
            </nav>
          </div>
        )}

        {!isUnitTestsView ? (
          <div className="hierarchy-navigator">
            {isMobileUnitsPage && (
              <div className="page-step-back-row">
                <button
                  type="button"
                  className="back-btn glass"
                  onClick={() => {
                    setSelectedUnitId(null)
                    pushRoute({ step: null, unit: null })
                  }}
                >
                  <ArrowLeft size={16} />
                  <span>Back to Standards</span>
                </button>
              </div>
            )}

            {/* Section 1: Select Subject */}
            {!isMobileUnitsPage && (
              <section className="hierarchy-section glass compact-subjects-section">
                <div className="hierarchy-section-header compact-header">
                  <span className="hierarchy-step-badge">Subject</span>
                  <h3>Select Subject</h3>
                </div>
                <div className="compact-subject-grid">
                  {registrySubjects.map((sub) => {
                    const isActiveSub = selectedSubjectId === sub.id
                    const subTestCount = allFlattenedTests.filter((t) => {
                      if (!matchesGroupTab(t.batchExamGroup, selectedGroup)) return false
                      return matchesSubjectSlug(t.subject, sub.id)
                    }).length
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        className={`compact-subject-card ${isActiveSub ? 'selected' : ''}`}
                        onClick={() => handleSubjectChange(sub.id)}
                      >
                        <div className="compact-subject-left">
                          <BookOpen size={15} className="compact-subject-icon" />
                          <span className="compact-subject-title">{sub.name}</span>
                        </div>
                        <span className={`compact-count-badge ${subTestCount > 0 ? 'has-qs' : ''}`}>
                          {subTestCount} {subTestCount === 1 ? 'Test' : 'Tests'}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Section 2: Samacheer Kalvi Standard Mapping (6th–12th) */}
            {!isMobileUnitsPage && (
              <section className="classes-top-section glass">
                <div className="classes-section-header">
                  <div className="classes-heading-group">
                    <div className="classes-title-badge">
                      <GraduationCap size={16} />
                      <span>Samacheer Kalvi Standard Mapping</span>
                    </div>
                    <h2 className="classes-main-heading">
                      {activeSubjectObj?.name || 'General Studies'} — Select Standard
                    </h2>
                  </div>
                  <span className="classes-count-badge">{STANDARDS.length} Standards</span>
                </div>

                <div className="class-cards-grid">
                  {STANDARDS.map((cls) => {
                    const unitCount = unitsCountByStandard[cls.id] ?? 0
                    const isActiveStd = selectedStandardId === cls.id
                    const stdTestCount = allFlattenedTests.filter((t) => {
                      if (!matchesGroupTab(t.batchExamGroup, selectedGroup)) return false
                      if (!matchesSubjectSlug(t.subject, selectedSubjectId)) return false
                      const tStd = parseStdNum(t.standard)
                      return tStd === null || tStd === cls.id
                    }).length

                    const handlePickStandard = () => {
                      setSelectedStandardId(cls.id)
                      setSelectedUnitId(null)
                      if (isMobile) {
                        pushRoute({ standard: cls.id, step: 'units', unit: null })
                        window.scrollTo({ top: 0, behavior: 'auto' })
                      } else {
                        pushRoute({ standard: cls.id, step: null, unit: null })
                      }
                    }

                    return (
                      <div
                        key={cls.id}
                        role="button"
                        tabIndex={0}
                        className={`class-card glass ${isActiveStd ? 'active-standard' : ''}`}
                        onClick={handlePickStandard}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            handlePickStandard()
                          }
                        }}
                      >
                        <div className="class-card-top">
                          <span className="class-num-badge">{cls.id}th</span>
                          <span className="class-badge-samacheer">Samacheer Kalvi</span>
                        </div>

                        <div className="class-card-main">
                          <div className="class-icon-circle">
                            <GraduationCap size={20} />
                          </div>
                          <h3 className="class-card-title">{cls.label}</h3>
                          <p className="class-card-desc">
                            {`${unitCount} ${unitCount === 1 ? 'Unit' : 'Units'} • ${stdTestCount} ${stdTestCount === 1 ? 'Test' : 'Tests'}`}
                          </p>
                        </div>

                        <div className="class-card-cta">
                          <span>{isActiveStd ? 'Selected' : 'Select'}</span>
                          <ChevronRight size={14} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Section 3: Select Unit — {Standard} ({Subject}) */}
            {(!isMobile || isMobileUnitsPage) && (
              <section className="hierarchy-section glass unified-units-section">
                <div className="hierarchy-section-header">
                  <span className="hierarchy-step-badge">{selectedStandardId}th Standard</span>
                  <h3>
                    Select Unit — {selectedStandardId}th Standard ({activeSubjectObj?.name || 'General Studies'})
                  </h3>
                </div>
                {isUnitsLoading && registryUnits.length === 0 ? (
                  <p className="hierarchy-empty-note">Loading units from Study Materials...</p>
                ) : registryUnits.length > 0 ? (
                  <div className="hierarchy-card-grid">
                    {registryUnits.map((u) => {
                      const unitTests = getTestsForUnit(u.id, selectedStandardId)
                      const availableTestsCount = unitTests.length
                      const publishedUnitQuestionsCount = unitTests.reduce(
                        (sum, t) => sum + Number(t.totalQuestions || 0),
                        0
                      )
                      const completedTestsCount =
                        availableTestsCount > 0
                          ? unitTests.filter((t) => (getTestProgress(t)?.totalAttempts ?? 0) > 0).length
                          : 0
                      const pct = calculateSafeProgress(completedTestsCount, availableTestsCount)

                      const handleOpenUnitTests = () => {
                        setErrorMsg(null)
                        setSelectedUnitId(u.id)
                        pushRoute({ unit: u.id, step: 'unit_tests' })
                        window.scrollTo({ top: 0, behavior: 'auto' })
                      }

                      return (
                        <div
                          key={u.id}
                          role="button"
                          tabIndex={0}
                          className="hierarchy-card unit-clickable-card"
                          aria-label={`Open ${u.unitNumber} – ${u.title} test batch tests`}
                          onClick={handleOpenUnitTests}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              handleOpenUnitTests()
                            }
                          }}
                        >
                          <div className="hierarchy-card-top">
                            <span className="hierarchy-unit-num">{u.unitNumber}</span>
                            <span className={`hierarchy-count-pill ${publishedUnitQuestionsCount > 0 ? 'has-qs' : ''}`}>
                              {availableTestsCount > 0
                                ? `${publishedUnitQuestionsCount} ${publishedUnitQuestionsCount === 1 ? 'Question' : 'Questions'}`
                                : '0 Tests'}
                            </span>
                          </div>
                          <span className="hierarchy-card-title">{u.title}</span>
                          <div className="unit-card-progress-summary">
                            <div className="unit-progress-metrics">
                              <span>
                                Available Tests: <strong>{availableTestsCount}</strong>
                              </span>
                              <span>
                                Completed: <strong>{completedTestsCount}</strong>
                              </span>
                              <span className="unit-progress-pct">
                                Progress: <strong>{pct}%</strong>
                              </span>
                            </div>
                            <div className="unit-progress-track" aria-label={`Unit progress ${pct}%`}>
                              <div className="unit-progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                          <div className="unit-card-open-cue">
                            <span>
                              {availableTestsCount > 0
                                ? `View ${availableTestsCount} ${availableTestsCount === 1 ? 'Test' : 'Tests'}`
                                : 'No published tests available for this unit yet.'}
                            </span>
                            <ChevronRight size={15} />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : errorMsg ? (
                  <p className="hierarchy-empty-note" style={{ color: '#fca5a5' }}>
                    {errorMsg}
                  </p>
                ) : (
                  <p className="hierarchy-empty-note">
                    No units mapped in Study Materials for {selectedStandardId}th Standard ({activeSubjectObj?.name}).
                  </p>
                )}
              </section>
            )}
          </div>
        ) : (
          /* DEDICATED UNIT TESTS VIEW (Exact orderIndex order preserved, direct Start Exam + Practice) */
          <div className="hierarchy-navigator">
            <div className="page-step-back-row">
              <button
                type="button"
                className="back-btn glass"
                onClick={() => {
                  setSelectedUnitId(null)
                  pushRoute({ step: isMobile ? 'units' : null, unit: null })
                }}
              >
                <ArrowLeft size={16} />
                <span>Back to Units</span>
              </button>
            </div>

            <section className="hierarchy-section glass">
              <div
                className="hierarchy-section-header"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <span className="hierarchy-step-badge">
                    {activeUnitObj?.unitNumber || `Unit ${selectedUnitId}`} • {selectedStandardId}th Standard
                  </span>
                  <h3>
                    {activeUnitObj
                      ? `${activeUnitObj.unitNumber} – ${activeUnitObj.title}`
                      : `Unit ${selectedUnitId}`}{' '}
                    ({activeSubjectObj?.name || 'General Studies'})
                  </h3>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span className={`hierarchy-count-pill ${unitTestsList.length > 0 ? 'has-qs' : ''}`}>
                    {unitTestsList.length} {unitTestsList.length === 1 ? 'Test' : 'Tests'} Available
                  </span>
                  {unitTestsList.length > 0 && (
                    <span className="hierarchy-count-pill">
                      {unitTestsList.reduce((sum, t) => sum + Number(t.totalQuestions || 0), 0)} Questions
                    </span>
                  )}
                </div>
              </div>

              {loading ? (
                <p className="hierarchy-empty-note">Loading tests for this unit...</p>
              ) : unitTestsList.length === 0 ? (
                <div className="unit-tests-empty-state">
                  <Layers size={28} style={{ color: '#f59e0b', marginBottom: '0.5rem' }} />
                  <h4>No published tests available for this unit yet.</h4>
                  <p>
                    Unit-wise Mock Tests and Admin JSON Test Batch uploads assigned to this unit will appear here automatically.
                  </p>
                </div>
              ) : (
                <div className="unit-tests-grid">
                  {unitTestsList.map((test, idx) => {
                    const tProg = getTestProgress(test)
                    const isInProg =
                      test.legacyMockTestId != null &&
                      Boolean(mockSummary?.inProgressTestIds?.includes(test.legacyMockTestId))
                    const attempts = Number(tProg?.totalAttempts ?? 0)
                    const latestScore = tProg?.latestAttemptScore ?? tProg?.latestPercentage ?? null
                    const bestScore = tProg?.bestAttemptScore ?? tProg?.bestPercentage ?? null
                    const accuracy = tProg?.averageAttemptScore ?? bestScore ?? null
                    const isStatusLoading = isAuthenticated && (authLoading || (progressLoading && !mockSummary))
                    const status: 'completed' | 'in_progress' | 'not_started' =
                      attempts > 0 ? 'completed' : isInProg ? 'in_progress' : 'not_started'
                    const statusLabel = isStatusLoading
                      ? 'Loading...'
                      : status === 'completed'
                        ? 'Completed'
                        : status === 'in_progress'
                          ? 'In Progress'
                          : 'Not Started'
                    const cleanTitle = formatCleanTestTitle(test)

                    return (
                      <div key={test.id} className={`unit-test-card glass lesson-status-${status}`}>
                        <div className="unit-test-card-head">
                          <span className="hierarchy-unit-num">
                            Test {test.orderIndex && test.orderIndex > 0 ? test.orderIndex : idx + 1}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                            {test.sourceType === 'mock_test' && (
                              <span className="tb-source-mini">Unit Mock</span>
                            )}
                            <span className={`lesson-status-badge status-${isStatusLoading ? 'loading' : status}`}>
                              {statusLabel}
                            </span>
                            {status === 'completed' && (
                              <span className="retake-available-badge">Retake Available</span>
                            )}
                          </div>
                        </div>

                        <h4 className="unit-test-card-title">{cleanTitle}</h4>

                        <div className="unit-test-metrics-row">
                          <span>
                            <strong>{test.totalQuestions}</strong> Questions
                          </span>
                          <span>
                            <strong>{test.totalMarks}</strong> Marks
                          </span>
                          <span>
                            <strong>{test.durationMinutes}</strong> Mins
                          </span>
                          <span>
                            Medium: <strong>{test.medium || test.batchMedium}</strong>
                          </span>
                        </div>

                        {attempts > 0 && (
                          <div className="unit-test-progress-strip">
                            <span>
                              Attempts: <strong>{attempts}</strong>
                            </span>
                            {latestScore !== null && (
                              <span>
                                Latest: <strong>{Math.round(Number(latestScore))}%</strong>
                              </span>
                            )}
                            {bestScore !== null && (
                              <span>
                                Best: <strong style={{ color: '#34d399' }}>{Math.round(Number(bestScore))}%</strong>
                              </span>
                            )}
                            {accuracy !== null && (
                              <span>
                                Accuracy: <strong>{Math.round(Number(accuracy))}%</strong>
                              </span>
                            )}
                          </div>
                        )}

                        <div className="unit-test-card-footer tb-dual-action-footer">
                          <LessonAwardSummaryBar
                            goldCount={tProg?.goldCount ?? 0}
                            platinumCount={tProg?.platinumCount ?? 0}
                            silverCount={tProg?.silverCount ?? 0}
                            compact
                            showTotal={false}
                            hideZero
                          />
                          <div className="tb-dual-action-btns">
                            <button
                              type="button"
                              className="table-action-btn tb-practice-btn"
                              disabled={test.totalQuestions === 0}
                              onClick={() => navigate(`/test-batch/practice/${test.id}`)}
                            >
                              <BookOpen size={14} />
                              <span>Practice</span>
                            </button>
                            <button
                              type="button"
                              className="table-action-btn table-action-primary hierarchy-start-btn"
                              disabled={test.totalQuestions === 0}
                              onClick={() => navigate(`/test-batch/test/${test.id}`)}
                            >
                              <Play size={14} fill="currentColor" />
                              <span>
                                {status === 'in_progress'
                                  ? 'Continue'
                                  : status === 'completed'
                                    ? 'Retake Exam'
                                    : 'Start Exam'}
                              </span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}

export default TestBatch
