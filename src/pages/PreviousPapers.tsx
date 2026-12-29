import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { FileText, Calendar, Play, Filter, BookOpen, Trash2 } from 'lucide-react'
import { useStudyTimeTracker } from '../hooks/useStudyTimeTracker'
import { apiFetch } from '../utils/api'
import { useStudentAuth } from '../context/StudentAuthContext'
import { buildAuthRedirectUrl, savePostLoginRedirect } from '../utils/authRedirect'
import { subscribeStudentSync } from '../utils/studentSync'
import {
  deleteCustomPaperSet,
  loadCustomPaperSets,
  loadSavedPypFilters,
  savePypFilters,
  type CustomPaperSet,
} from '../utils/previousPaperRunnerUtils'
import './PreviousPapers.css'

interface PaperItem {
  id: number | string
  year: number
  exam: string
  category: 'group1' | 'group2' | 'group2a' | 'group2_2a' | 'group4'
  subjects: string
  paperTitle?: string | null
  paperType?: string
  medium?: string
  questions: number
  durationMinutes?: number
  totalMarks?: number
  isCustom?: boolean
}

type CategoryFilter = 'all' | 'group1' | 'group2_2a' | 'group4'

const PreviousPapers = () => {
  useStudyTimeTracker()
  const navigate = useNavigate()
  const { isAuthenticated } = useStudentAuth()
  const initialFilters = useMemo(() => loadSavedPypFilters(), [])

  const [isMobileView, setIsMobileView] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 768px)').matches : false
  )
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>(() => {
    if (initialFilters?.category) return initialFilters.category
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches
      ? 'group1'
      : 'all'
  })

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(max-width: 768px)')
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobileView(e.matches)
      if (e.matches) {
        setSelectedCategory((prev) => (prev === 'all' ? 'group1' : prev))
      }
    }
    setIsMobileView(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const [selectedYear, setSelectedYear] = useState<string>(() => initialFilters?.year || 'all')
  const [selectedMedium, setSelectedMedium] = useState<string>(() => initialFilters?.medium || 'all')
  const [subjectSearch, setSubjectSearch] = useState<string>(() => initialFilters?.search || '')
  const [papers, setPapers] = useState<PaperItem[]>([])
  const [customSets, setCustomSets] = useState<CustomPaperSet[]>(() => loadCustomPaperSets())
  const [loading, setLoading] = useState<boolean>(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    savePypFilters({
      category: selectedCategory,
      year: selectedYear,
      medium: selectedMedium,
      search: subjectSearch,
    })
  }, [selectedCategory, selectedYear, selectedMedium, subjectSearch])

  const fetchPublishedPapers = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await apiFetch('/api/previous-papers')
      const json = await res.json().catch(() => ({}))
      if (res.ok && json?.status === 'success' && Array.isArray(json.data)) {
        setPapers(json.data)
      } else {
        setErrorMsg(json?.message || 'Unable to load published previous year papers.')
      }
    } catch {
      setErrorMsg('Network error while loading previous year papers.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchPublishedPapers()
    return subscribeStudentSync(() => {
      void fetchPublishedPapers()
    })
  }, [fetchPublishedPapers])

  const allPapers = useMemo<PaperItem[]>(() => [...customSets, ...papers], [customSets, papers])

  const categories: { id: CategoryFilter; name: string }[] = [
    { id: 'all', name: 'All Papers' },
    { id: 'group1', name: 'TNPSC Group 1' },
    { id: 'group2_2a', name: isMobileView ? 'TNPSC Group 2 & 2A' : 'TNPSC Group 2 and 2A' },
    { id: 'group4', name: 'TNPSC Group 4' },
  ]

  const visibleCategories = isMobileView
    ? categories.filter((c) => c.id !== 'all')
    : categories

  const availableYears = useMemo(
    () => Array.from(new Set(allPapers.map((p) => p.year))).sort((a, b) => b - a),
    [allPapers]
  )

  const filteredPapers = useMemo(() => {
    return allPapers.filter((paper) => {
      if (selectedCategory !== 'all') {
        if (selectedCategory === 'group2_2a') {
          if (paper.category !== 'group2' && paper.category !== 'group2a' && paper.category !== 'group2_2a') {
            return false
          }
        } else if (paper.category !== selectedCategory) {
          return false
        }
      }
      if (selectedYear !== 'all' && String(paper.year) !== selectedYear) return false
      if (selectedMedium !== 'all') {
        const med = String(paper.medium || 'English').toLowerCase()
        if (med !== selectedMedium.toLowerCase() && med !== 'bilingual') return false
      }
      if (subjectSearch.trim()) {
        const q = subjectSearch.trim().toLowerCase()
        const hay = `${paper.subjects || ''} ${paper.paperTitle || ''} ${paper.exam || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [allPapers, selectedCategory, selectedYear, selectedMedium, subjectSearch])

  const handleStartExam = (paper: PaperItem) => {
    if (paper.isCustom || String(paper.id).startsWith('custom-')) {
      navigate(`/previous-papers/custom-exam/${paper.id}`)
      return
    }
    const target = `/previous-papers/test/${paper.id}`
    const studentToken = localStorage.getItem('tnpsc_student_token')
    if (!isAuthenticated || !studentToken) {
      savePostLoginRedirect(target)
      navigate(buildAuthRedirectUrl('login', target), { state: { from: target } })
      return
    }
    navigate(target)
  }

  const handleStartPractice = (paper: PaperItem) => {
    navigate(`/previous-papers/practice/${paper.id}`)
  }

  const handleRemoveCustomSet = (id: string) => {
    setCustomSets(deleteCustomPaperSet(id))
  }

  return (
    <div className="papers">
      <div className="papers-container">
        <motion.div
          className="papers-header"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
        >
          <h1 className="papers-title">
            <FileText size={32} />
            <span>
              Previous Year <span className="gradient-text">Papers</span>
            </span>
          </h1>
          <p className="papers-subtitle">
            Practice full-length online examinations from official TNPSC Group 1, Group 2 and 2A, and Group 4 papers
          </p>
        </motion.div>

        {/* Category Filter Tabs */}
        <div className="papers-categories glass">
          {visibleCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`papers-tab ${cat.id === 'all' ? 'papers-tab-all' : ''} ${selectedCategory === cat.id ? 'active' : ''}`}
              onClick={() => setSelectedCategory(cat.id)}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {/* Secondary Filters: Year, Medium, Subject */}
        <div className="papers-filter-bar glass">
          <div className="papers-filter-label">
            <Filter size={15} />
            <span>Filter Papers</span>
          </div>
          <select
            value={selectedYear}
            onChange={(e) => setSelectedYear(e.target.value)}
            aria-label="Filter by Examination Year"
            className="papers-filter-control"
          >
            <option value="all">All Years</option>
            {availableYears.map((yr) => (
              <option key={yr} value={String(yr)}>
                {yr}
              </option>
            ))}
          </select>
          <select
            value={selectedMedium}
            onChange={(e) => setSelectedMedium(e.target.value)}
            aria-label="Filter by Medium"
            className="papers-filter-control"
          >
            <option value="all">All Mediums (Tamil &amp; English)</option>
            <option value="Tamil">Tamil Medium</option>
            <option value="English">English Medium</option>
          </select>
          <input
            type="text"
            value={subjectSearch}
            onChange={(e) => setSubjectSearch(e.target.value)}
            placeholder="Filter by subject or title..."
            aria-label="Filter by Subject"
            className="papers-filter-control"
          />
        </div>

        <div className="papers-table glass">
          <div className="papers-table-header">
            <div className="table-col">Year</div>
            <div className="table-col">Exam Stream</div>
            <div className="table-col">Subjects &amp; Paper Details</div>
            <div className="table-col">Questions</div>
            <div className="table-col actions-header-col">
              <span className="papers-actions-header-label">Actions</span>
            </div>
          </div>
          <AnimatePresence mode="wait">
            {loading && allPapers.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
                Loading published previous year papers...
              </div>
            ) : errorMsg && allPapers.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#fca5a5' }}>
                {errorMsg}
              </div>
            ) : filteredPapers.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
                No published previous year papers match your filters yet.
              </div>
            ) : (
              filteredPapers.map((paper, index) => (
                <motion.div
                  key={paper.id}
                  className="papers-table-row"
                  initial={{ opacity: 0, x: -15 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -15 }}
                  transition={{ duration: 0.35, delay: Math.min(index, 12) * 0.03 }}
                >
                  <div className="table-col">
                    <div className="year-badge">
                      <Calendar size={15} />
                      <span>{paper.year}</span>
                    </div>
                  </div>
                  <div className="table-col exam-name">
                    <span>{paper.exam}</span>
                    {paper.isCustom && <span className="papers-custom-badge">Custom JSON</span>}
                  </div>
                  <div className="table-col" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.25rem' }}>
                    <span>{paper.subjects}</span>
                    <span style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
                      {paper.medium || 'English'} Medium
                      {paper.durationMinutes ? ` · ${paper.durationMinutes} mins` : ''}
                      {paper.totalMarks ? ` · ${paper.totalMarks} marks` : ''}
                    </span>
                  </div>
                  <div className="table-col">{paper.questions} Qs</div>
                  <div className="table-col actions-col">
                    <button
                      type="button"
                      className="papers-start-exam-btn"
                      disabled={paper.questions === 0}
                      onClick={() => handleStartExam(paper)}
                      title={`Start online examination for ${paper.exam} (${paper.year})`}
                    >
                      <Play size={14} fill="currentColor" />
                      <span>Start Exam</span>
                    </button>
                    <button
                      type="button"
                      className="papers-practice-btn"
                      disabled={paper.questions === 0}
                      onClick={() => handleStartPractice(paper)}
                      title={`Practice ${paper.exam} (${paper.year}) with instant answers & explanations`}
                    >
                      <BookOpen size={14} />
                      <span>Practice</span>
                    </button>
                    {paper.isCustom && (
                      <button
                        type="button"
                        className="papers-remove-custom-btn"
                        onClick={() => handleRemoveCustomSet(String(paper.id))}
                        aria-label={`Remove ${paper.subjects}`}
                        title="Remove custom JSON set"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </motion.div>
              ))
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}

export default PreviousPapers
