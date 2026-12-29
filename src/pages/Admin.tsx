import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  apiFetch,
  getApiUrl,
  parseApiResponse,
  classifyApiError,
  classifyFetchFailure,
} from '../utils/api'
import { useScrollLock } from '../hooks/useScrollLock'
import {
  Shield,
  Search,
  Plus,
  Upload,
  Edit2,
  Trash2,
  CheckCircle,
  Clock,
  LogOut,
  RefreshCw,
  X,
  FileCheck,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Database,
  Layers,
  Sparkles,
  Bot,
  Check,
  RefreshCcw,
  Users,
  UserPlus,
  BookOpen,
  FileText,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  Key,
  Cpu,
  UploadCloud,
  Download,
  Target,
  Folder,
  Cloud,
  HardDrive,
  ExternalLink,
} from 'lucide-react'
import './Admin.css'
import { AdvancedAnalyticsDashboard } from '../components/analytics/AdvancedAnalyticsDashboard'
import { AdminSidebar, type AdminSectionType, type AnalyticsTabType } from '../components/admin/AdminSidebar'
import { AdminTopHeader } from '../components/admin/AdminTopHeader'
import { UnifiedDashboardOverview } from '../components/analytics/UnifiedDashboardOverview'
import { StudyMaterialsManagement } from '../components/admin/StudyMaterialsManagement'
import { TextbookIndexingControlCenter } from '../components/admin/TextbookIndexingControlCenter'
import { GoogleDriveTextbooksPanel } from '../components/admin/GoogleDriveTextbooksPanel'
import { GoogleDriveTextbooksTab } from '../components/admin/GoogleDriveTextbooksTab'
import { BulkMcqPastePanel } from '../components/admin/BulkMcqPastePanel'
import { AdminTranslationControlCenter } from '../components/admin/AdminTranslationControlCenter'
import { MockTestManagement } from '../components/admin/MockTestManagement'
import { MockTestMcqGenerator } from '../components/admin/MockTestMcqGenerator'
import { AdminHelpCenterPanel } from '../components/admin/AdminHelpCenterPanel'
import { AdminNotificationWidget } from '../components/admin/AdminNotificationWidget'
import { PreviousYearPapersManager } from '../components/admin/PreviousYearPapersManager'
import { TestBatchManager } from '../components/admin/TestBatchManager'
import { CurrentAffairsManager } from '../components/admin/CurrentAffairsManager'
import { PreviousPaperAiPdfGenerator } from '../components/admin/PreviousPaperAiPdfGenerator'
import { GradeAndProgressSettings } from '../components/admin/GradeAndProgressSettings'
import { NewStudentPage } from '../components/admin/pages/NewStudentPage'
import { RestoreStudentPage } from '../components/admin/pages/RestoreStudentPage'
import { StudentPerformancePage } from '../components/admin/pages/StudentPerformancePage'
import { SubscriptionOverviewPage } from '../components/admin/pages/SubscriptionOverviewPage'
import { StudentLoginHistoryPage } from '../components/admin/pages/StudentLoginHistoryPage'
import { StudentSubscriptionHistoryPage } from '../components/admin/pages/StudentSubscriptionHistoryPage'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { useStudentAuth } from '../context/StudentAuthContext'
import { GoogleDrivePdfViewer, type GoogleDriveMaterialItem } from '../components/GoogleDrivePdfViewer'
import { ExtractedPagesModal } from '../components/ExtractedPagesModal'
import { BulkPdfUploadModal } from '../components/BulkPdfUploadModal'
import { CloudAiGeneratorModal, type CloudAiMode } from '../components/CloudAiGeneratorModal'
import { AiAgentWorkflowCanvas } from '../components/admin/AiAgentWorkflowCanvas'
import { AiAutoPublishAgentModal } from '../components/admin/AiAutoPublishAgentModal'
import { LessonMappingManagement } from '../components/admin/LessonMappingManagement'
const AiAspirantOrbit = lazy(() => import('../components/admin/AiAspirantOrbit'))
const EliteMcqSkillSection = lazy(() => import('./Admin/sections/EliteMcqSkill/EliteMcqSkillSection'))
import { McqBackgroundMonitor } from '../components/McqBackgroundMonitor'
import { cleanTamilUnicodeText } from '../utils/tamilUnicodeCleaner'
import { TamilStudyNotesRenderer } from '../components/TamilStudyNotesRenderer'
import {
  SyllabusCascadeSelector,
  useSyllabusCascade,
} from '../components/SyllabusCascadeSelector'
import { dynamicSyllabusService } from '../services/dynamicSyllabusService'
import {
  TNPSC_GROUPS,
  STANDARDS,
  getSubjectsForGroup,
  getUnitsForSubjectStandard,
  getLessonsForSelection,
  getTopicsForSelection,
} from '../data/unifiedSyllabusRegistry'
import {
  STANDARDS_LIST,
  SAMACHEER_CATALOG,
  getSubjectsForStandard,
  getAllowedMediums,
  getAllowedTerms,
  generateSamacheerBookName,
  normalizeStandardId,
  type TnpscGroupId,
  type TextbookMedium,
  type StandardId,
} from '../data/samacheerTextbookCatalog'
import { compareLessons, compareTopics } from '../utils/naturalSort'

interface QuestionItem {
  id: number
  category: string
  unitId: number
  classId: number | null
  subject: string
  lessonTitle: string
  lessonId?: string | null
  topic: string | null
  difficulty: 'Easy' | 'Medium' | 'Hard'
  tag: string
  question: string
  options: string[]
  correctAnswer: number
  explanation: string
  sourceReference: string | null
  status: 'staging' | 'published' | 'archived'
  textbookId?: number | null
  sourcePage?: number | null
  verificationStatus?: 'verified' | 'needs_review' | 'rejected'
  createdAt?: string
}

interface TextbookItem {
  id: number
  groupId: string
  standard: number | string
  subject: string
  medium: 'Tamil' | 'English'
  term?: string | null
  bookName: string
  filePath: string
  fileSize: number
  pageCount: number
  status: 'uploaded' | 'processing' | 'completed' | 'failed'
  errorMessage?: string | null
  googleDriveFileId?: string | null
  unit?: number | null
  lesson?: string | null
  viewUrl?: string
  downloadUrl?: string
  createdAt?: string
  updatedAt?: string
  job?: {
    status: string
    progressPercent: number
    stepDescription: string
    totalPages: number
    processedPages: number
    errorMessage?: string
  }
}

interface AdminMetrics {
  totalQuestions: number
  stagingCount: number
  publishedCount: number
  pendingReviewCount?: number
  unitsCount?: number
  classesCount?: number
}

interface TextbookMetrics {
  totalTextbooks: number
  stagingCount: number
  publishedCount: number
  classesCovered: number
}

interface StudyNotesMetrics {
  totalNotes: number
  stagingCount: number
  publishedCount: number
  classesCovered: number
}

interface AdminUserItem {
  id: number
  username: string
  name: string
  role: string
  source: 'database' | 'env'
  createdAt?: string | null
}

const Admin = () => {
  const navigate = useNavigate()
  const location = useLocation()
  const mainContentRef = useRef<HTMLDivElement>(null)
  const { startStudentPreview } = useStudentAuth()
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [orbitFullScreen, setOrbitFullScreen] = useState(false)
  const [publishedMockTestsCount, setPublishedMockTestsCount] = useState(0)

  const rawPath = location.pathname.toLowerCase().replace(/\/+$/, '') || '/admin'

  const isControlCenter = rawPath === '/admin' || rawPath === '/admin/control-center'
  const isDashboard = rawPath === '/admin/dashboard'
  const isAnalyticsOverview = rawPath === '/admin/analytics/overview'
  const isTamilNaduMap = rawPath === '/admin/analytics/tamil-nadu-map'
  const isLiveMonitor = rawPath === '/admin/analytics/live-monitor'
  const isTraffic = rawPath === '/admin/analytics/traffic'
  const isSubscriptions = rawPath === '/admin/analytics/subscriptions'
  const isLoginHistory = rawPath === '/admin/analytics/login-history'
  const isSubscriptionHistory = rawPath === '/admin/analytics/subscription-history'
  const isNewStudent = rawPath === '/admin/analytics/new-student'
  const isRestoreStudent = rawPath === '/admin/analytics/restore-student'
  const isPerformance = rawPath === '/admin/analytics/student-performance'
  const isActiveReport = rawPath === '/admin/analytics/active-report'
  const isQuestions = rawPath === '/admin/question-bank'
  const isTextbooks = rawPath === '/admin/textbook-management'
  const isNotes = rawPath === '/admin/study-notes'
  const isStudyMaterialsManagement = rawPath === '/admin/study-materials-management'
  const isLessonMappings = rawPath === '/admin/lesson-mappings'
  const isMockTests = rawPath === '/admin/mock-tests'
  const isMockTestGenerator = rawPath === '/admin/mock-test-generator'
  const isTestBatches = rawPath === '/admin/test-batches'
  const isPreviousYearPapers = rawPath === '/admin/previous-year-papers'
  const isCurrentAffairs = rawPath === '/admin/current-affairs'
  const isHelpCenter = rawPath === '/admin/help-center'
  const isGdrive = rawPath === '/admin/google-drive'
  const isClaude = rawPath === '/admin/ai-private-hub'
  const isAiAgentWorkflow = rawPath === '/admin/ai-agent-workflow'
  const isAiAspirantOrbit = rawPath === '/admin/ai-aspirant-orbit'
  const isEliteMcqSkill = rawPath === '/admin/elite-mcq-skill'
  const isDashboardView = rawPath === '/admin/dashboard-view'

  // Reset application-level Orbit fullscreen if navigating away from AI Assistant Orbit
  useEffect(() => {
    if (!isAiAspirantOrbit && orbitFullScreen) {
      setOrbitFullScreen(false)
    }
  }, [isAiAspirantOrbit, orbitFullScreen])

  const resolvedSection: AdminSectionType =
    isStudyMaterialsManagement ? 'study-materials-management' :
    isLessonMappings ? 'lesson-mappings' :
    isTestBatches ? 'test-batches' :
    isPreviousYearPapers ? 'previous-year-papers' :
    isCurrentAffairs ? 'current-affairs' :
    isHelpCenter ? 'help-center' :
    isMockTestGenerator ? 'mock-test-generator' :
    isMockTests ? 'mock-tests' :
    isQuestions ? 'questions' :
    isTextbooks ? 'textbooks' :
    isNotes ? 'notes' :
    isGdrive ? 'gdrive' :
    isAiAgentWorkflow ? 'ai-agent-workflow' :
    isAiAspirantOrbit ? 'ai-aspirant-orbit' :
    isEliteMcqSkill ? 'elite-mcq-skill' :
    isClaude ? 'claude' :
    isDashboardView ? 'dashboard-view' :
    isControlCenter ? 'control-center' :
    isDashboard ? 'dashboard' : 'analytics'

  const resolvedAnalyticsTab: AnalyticsTabType =
    isTamilNaduMap ? 'geographic' :
    isLiveMonitor ? 'live' :
    isTraffic ? 'traffic' :
    isSubscriptions ? 'subscriptions' :
    isLoginHistory ? 'login-history' :
    isSubscriptionHistory ? 'subscription-history' :
    isNewStudent ? 'new-student' :
    isRestoreStudent ? 'restore-student' :
    isPerformance ? 'performance' :
    isActiveReport ? 'reports' : 'overview'

  // Scroll main viewport to top on path change without affecting left sidebar
  useEffect(() => {
    if (mainContentRef.current) {
      mainContentRef.current.scrollTo({ top: 0, behavior: 'instant' })
    }
  }, [rawPath])


  // Auth state
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('tnpsc_admin_token'))
  const [helpCenterUnread, setHelpCenterUnread] = useState<number>(0)

  useEffect(() => {
    if (!token) return
    let active = true
    const pollSupportBadge = async () => {
      try {
        const res = await apiFetch('/api/admin/support/stats', {
          headers: { Authorization: `Bearer ${token}` },
        })
        const json = await res.json().catch(() => null)
        if (active && res.ok && json?.status === 'success' && json.data) {
          setHelpCenterUnread(Number(json.data.unreadCount || 0))
        }
      } catch {
        // non-blocking
      }
    }
    void pollSupportBadge()
    const timer = window.setInterval(pollSupportBadge, 30000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [token])

  useEffect(() => {
    if (!token) return
    apiFetch('/api/admin/mock-tests', {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.status === 'success' && data?.data?.stats) {
          setPublishedMockTestsCount(Number(data.data.stats.publishedTests || 0))
        }
      })
      .catch(() => {})
  }, [token])
  const [adminUser, setAdminUser] = useState<{ id?: number; username: string; name?: string; role?: string } | null>(() => {
    try {
      const saved = localStorage.getItem('tnpsc_admin_user')
      return saved ? JSON.parse(saved) : null
    } catch {
      return null
    }
  })
  const [usernameInput, setUsernameInput] = useState('')
  const [passwordInput, setPasswordInput] = useState('')
  const [loginError, setLoginError] = useState('')
  const [isLoggingIn, setIsLoggingIn] = useState(false)

  // Multiple Admin Accounts Management Modal state
  const [isUsersModalOpen, setIsUsersModalOpen] = useState(false)
  const [adminUsersList, setAdminUsersList] = useState<AdminUserItem[]>([])
  const [isLoadingUsers, setIsLoadingUsers] = useState(false)
  const [newAdminUsername, setNewAdminUsername] = useState('')
  const [newAdminPassword, setNewAdminPassword] = useState('')
  const [newAdminName, setNewAdminName] = useState('')
  const [newAdminRole, setNewAdminRole] = useState<'admin' | 'editor' | 'reviewer' | 'super_admin'>('admin')
  const [isCreatingUser, setIsCreatingUser] = useState(false)
  const [userActionError, setUserActionError] = useState<string | null>(null)

  // Data & Filters
  const [questions, setQuestions] = useState<QuestionItem[]>([])
  const [metrics, setMetrics] = useState<AdminMetrics>({ totalQuestions: 0, stagingCount: 0, publishedCount: 0, pendingReviewCount: 0, unitsCount: 0, classesCount: 0 })
  const [textbookMetrics, setTextbookMetrics] = useState<TextbookMetrics>({ totalTextbooks: 0, stagingCount: 0, publishedCount: 0, classesCovered: 0 })
  const [notesMetrics, setNotesMetrics] = useState<StudyNotesMetrics>({ totalNotes: 0, stagingCount: 0, publishedCount: 0, classesCovered: 0 })
  const [filteredTotal, setFilteredTotal] = useState(0)
  const [isLoading, setIsLoading] = useState(false)
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<Set<number>>(new Set())
  const [isBulkDeleting, setIsBulkDeleting] = useState(false)
  const [deleteSelectedPreview, setDeleteSelectedPreview] = useState<{ ids: number[] } | null>(null)
  const [isBulkPublishModalOpen, setIsBulkPublishModalOpen] = useState(false)
  const [deleteFilteredPreview, setDeleteFilteredPreview] = useState<{
    mode: 'single_group' | 'all_groups'
    groupKey: string
    groupLabel: string
    matchingCount: number
    groupBreakdown: Record<string, number>
    activeFilters: Record<string, string>
    payload: Record<string, unknown>
    endpoint: string
  } | null>(null)
  const [isPreviewingFilteredDelete, setIsPreviewingFilteredDelete] = useState(false)
  const [confirmAllGroupsChecked, setConfirmAllGroupsChecked] = useState(false)
  const [isBulkPublishing, setIsBulkPublishing] = useState(false)
  const [isGeneratingExplanations, setIsGeneratingExplanations] = useState(false)
  const [isApplyingExplanations, setIsApplyingExplanations] = useState(false)
  const [isExplanationReviewModalOpen, setIsExplanationReviewModalOpen] = useState(false)
  const [explanationPreviewItems, setExplanationPreviewItems] = useState<Array<{
    questionId: number
    question: string
    correctOptionLetter: string
    correctOptionText: string
    explanationEn: string
    explanationTa: string
    sourceReference: string
    textbookId: number | null
    sourcePage: number | null
    hasSufficientTextbookContent: boolean
    limitationNote?: string
  }>>([])

  // Only explicitly selected STAGING questions are eligible for bulk publishing.
  const selectedStagingIds = questions
    .filter((q) => selectedQuestionIds.has(q.id) && q.status === 'staging')
    .map((q) => q.id)

  // Navigation Section (persists across page reloads and Google OAuth redirects)
  const [adminSection, setAdminSectionState] = useState<'questions' | 'textbooks' | 'notes' | 'gdrive' | 'claude'>(() => {
    if (typeof window !== 'undefined') {
      const search = window.location.search || ''
      if (search.includes('gdrive=') || search.includes('gdrive_error=')) {
        return 'gdrive'
      }
      const saved = sessionStorage.getItem('admin_active_section')
      if (saved === 'questions' || saved === 'textbooks' || saved === 'notes' || saved === 'gdrive' || saved === 'claude') {
        return saved
      }
    }
    return 'questions'
  })

  const setAdminSection = useCallback((sec: 'questions' | 'textbooks' | 'notes' | 'gdrive' | 'claude') => {
    setAdminSectionState(sec)
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('admin_active_section', sec)
    }
  }, [])

  // Claude AI Configuration state
  const [claudeStatus, setClaudeStatus] = useState<{
    configured: boolean
    model: string
    name: string
    maskedKey?: string
    connected?: boolean
    error?: string
  }>({
    configured: false,
    model: 'claude-3-5-sonnet-20241022',
    name: 'Anthropic Claude API',
  })
  const [claudeInputKey, setClaudeInputKey] = useState('')
  const [claudeInputModel, setClaudeInputModel] = useState('claude-3-5-sonnet-20241022')
  const [showClaudeKey, setShowClaudeKey] = useState(false)
  const [isTestingClaude, setIsTestingClaude] = useState(false)
  const [isSavingClaudeKey, setIsSavingClaudeKey] = useState(false)
  const [claudeTestResult, setClaudeTestResult] = useState<{
    tested: boolean
    success: boolean
    message: string
  } | null>(null)

  // Gemini AI Configuration state
  const [geminiStatus, setGeminiStatus] = useState<{
    configured: boolean
    model: string
    name: string
    maskedKey?: string
    connected?: boolean
    error?: string
  }>({
    configured: false,
    model: 'gemini-1.5-flash',
    name: 'Google Gemini AI',
  })
  const [geminiInputKey, setGeminiInputKey] = useState('')
  const [geminiInputModel, setGeminiInputModel] = useState('gemini-3.5-flash')
  const [showGeminiKey, setShowGeminiKey] = useState(false)
  const [isTestingGemini, setIsTestingGemini] = useState(false)
  const [isSavingGeminiKey, setIsSavingGeminiKey] = useState(false)
  const [geminiTestResult, setGeminiTestResult] = useState<{
    tested: boolean
    success: boolean
    message: string
  } | null>(null)

  // AI Active Provider & Tab states
  const [activeAiProvider, setActiveAiProvider] = useState<'claude' | 'gemini' | 'ollama' | 'nemotron'>('claude')
  const [selectedAiConfigTab, setSelectedAiConfigTab] = useState<'claude' | 'gemini' | 'ollama' | 'nemotron'>('claude')
  const [isSwitchingProvider, setIsSwitchingProvider] = useState(false)

  // Ollama Local AI Configuration state (localhost loopback)
  const isLocalhostUi =
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
  const [ollamaStatus, setOllamaStatus] = useState<{
    configured: boolean
    connected?: boolean
    model: string
    endpoint: string
    name: string
    installedModels: Array<{ name: string; parameterSize?: string; quantization?: string }>
  }>({
    configured: false,
    connected: false,
    model: 'qwen3:8b',
    endpoint: 'http://127.0.0.1:11434',
    name: 'Ollama Local AI',
    installedModels: [],
  })
  const [ollamaInputEndpoint, setOllamaInputEndpoint] = useState('http://127.0.0.1:11434')
  const [ollamaInputModel, setOllamaInputModel] = useState('qwen3:8b')
  const [isTestingOllama, setIsTestingOllama] = useState(false)
  const [isSavingOllamaConfig, setIsSavingOllamaConfig] = useState(false)
  const [ollamaTestResult, setOllamaTestResult] = useState<{
    tested: boolean
    success: boolean
    message: string
  } | null>(null)

  // NVIDIA Nemotron 3 Ultra Configuration state
  const [nemotronStatus, setNemotronStatus] = useState<{
    configured: boolean
    connected?: boolean
    model: string
    baseUrl: string
    name: string
    maskedKey?: string
  }>({
    configured: false,
    connected: false,
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    name: 'NVIDIA Nemotron 3 Ultra',
  })
  const [nemotronInputModel, setNemotronInputModel] = useState('nvidia/nemotron-3-ultra-550b-a55b')
  const [nemotronInputBaseUrl, setNemotronInputBaseUrl] = useState('https://integrate.api.nvidia.com/v1')
  const [nemotronInputKey, setNemotronInputKey] = useState('')
  const [showNemotronKey, setShowNemotronKey] = useState(false)
  const [isTestingNemotron, setIsTestingNemotron] = useState(false)
  const [isSavingNemotronConfig, setIsSavingNemotronConfig] = useState(false)
  const [nemotronTestResult, setNemotronTestResult] = useState<{
    tested: boolean
    success: boolean
    message: string
  } | null>(null)

  // Central AI Agent Registry state
  const [registeredAgents, setRegisteredAgents] = useState<any[]>([])
  const [agentDiagnostics, setAgentDiagnostics] = useState<{
    healthy: boolean
    totalRegistered: number
    expectedCount: number
    missingAgents: string[]
    duplicateAgents: string[]
    disabledAgents: string[]
    offlineAgents: string[]
    warnings: string[]
    checkedAt?: string
  } | null>(null)
  const [togglingAgentId, setTogglingAgentId] = useState<string | null>(null)
  const [registeredSkills, setRegisteredSkills] = useState<any[]>([])
  const [skillsDiagnostics, setSkillsDiagnostics] = useState<{
    healthy: boolean
    totalRegistered: number
    expectedCount: number
    missingSkills: string[]
    duplicateSkills: string[]
  } | null>(null)
  const [togglingSkillId, setTogglingSkillId] = useState<string | null>(null)
  const aiHubConfigRef = useRef<HTMLDivElement | null>(null)
  const aiHubLogsRef = useRef<HTMLDivElement | null>(null)

  const getRegisteredAgent = (agentId: 'claude' | 'gemini' | 'ollama' | 'nemotron') =>
    registeredAgents.find((a: any) => a.id === agentId || a.provider === agentId) || null

  const renderAgentRegistryControls = (
    agentId: 'claude' | 'gemini' | 'ollama' | 'nemotron',
    accent: { border: string; bg: string; text: string }
  ) => {
    const reg = getRegisteredAgent(agentId)
    const isEnabled = reg ? Boolean(reg.enabled) : true
    const workflowLabel =
      reg?.workflowStatus ||
      (!isEnabled
        ? 'DISABLED'
        : activeAiProvider === agentId
        ? 'ACTIVE_ENGINE'
        : agentId === 'ollama' && !isLocalhostUi
        ? 'LOCALHOST_ONLY'
        : 'STANDBY')
    const execLabel = reg?.lastExecutionStatus || 'IDLE'

    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.55rem',
          borderTop: '1px solid rgba(255,255,255,0.08)',
          paddingTop: '0.65rem',
          minWidth: 0,
        }}
      >
        {reg && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.28rem', fontSize: '0.75rem', color: '#94a3b8', minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
              <span>Category:</span>
              <span style={{ color: '#e2e8f0', textAlign: 'right', overflowWrap: 'anywhere' }}>{reg.category}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
              <span>Agent / Workflow:</span>
              <span style={{ color: isEnabled ? accent.text : '#f87171', fontWeight: 600, textAlign: 'right' }}>
                {reg.agentStatus || (isEnabled ? 'READY' : 'DISABLED')} • {workflowLabel}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
              <span>Last Execution:</span>
              <span style={{ color: execLabel === 'FAILED' ? '#f87171' : '#34d399', fontWeight: 600, textAlign: 'right' }}>
                {execLabel}
              </span>
            </div>
            <p style={{ margin: '0.15rem 0 0', fontSize: '0.73rem', lineHeight: 1.38, color: '#94a3b8', overflowWrap: 'anywhere' }}>
              {reg.description}
            </p>
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => {
              setSelectedAiConfigTab(agentId)
              aiHubConfigRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }}
            className="admin-btn admin-btn-secondary"
            style={{ fontSize: '0.72rem', padding: '0.3rem 0.55rem', flex: '1 1 auto' }}
          >
            Configure
          </button>
          <button
            type="button"
            onClick={() => handleToggleRegisteredAgent(agentId, !isEnabled)}
            disabled={togglingAgentId === agentId}
            className="admin-btn"
            style={{
              fontSize: '0.72rem',
              padding: '0.3rem 0.55rem',
              flex: '1 1 auto',
              background: isEnabled ? 'rgba(245, 158, 11, 0.14)' : accent.bg,
              border: `1px solid ${isEnabled ? 'rgba(245, 158, 11, 0.4)' : accent.border}`,
              color: isEnabled ? '#fcd34d' : accent.text,
            }}
          >
            {togglingAgentId === agentId ? 'Saving...' : isEnabled ? 'Disable' : 'Enable'}
          </button>
          <button
            type="button"
            onClick={() => {
              setHistoryProviderFilter(agentId)
              fetchAiHistory(agentId)
              aiHubLogsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }}
            className="admin-btn admin-btn-secondary"
            style={{ fontSize: '0.72rem', padding: '0.3rem 0.55rem', flex: '1 1 auto' }}
          >
            View Logs
          </button>
          <button
            type="button"
            onClick={() => navigate('/admin/ai-agent-workflow')}
            className="admin-btn admin-btn-secondary"
            style={{ fontSize: '0.72rem', padding: '0.3rem 0.55rem', flex: '1 1 auto' }}
          >
            Open Workflow
          </button>
        </div>
      </div>
    )
  }

  // AI Prompts Management state
  const [promptProvider, setPromptProvider] = useState<'claude' | 'gemini' | 'ollama' | 'nemotron'>('claude')
  const [selectedPromptType, setSelectedPromptType] = useState<'notes_system' | 'notes_template' | 'mcq_system' | 'mcq_template'>('notes_system')
  const [promptContent, setPromptContent] = useState('')
  const [promptVersion, setPromptVersion] = useState<number>(1)
  const [promptHistoryList, setPromptHistoryList] = useState<any[]>([])
  const [isLoadingPrompts, setIsLoadingPrompts] = useState(false)
  const [isSavingPrompt, setIsSavingPrompt] = useState(false)
  const [isRestoringPrompt, setIsRestoringPrompt] = useState(false)

  // AI Generation History state
  const [historyProviderFilter, setHistoryProviderFilter] = useState<'all' | 'claude' | 'gemini' | 'ollama' | 'nemotron'>('all')
  const [aiHistoryLogs, setAiHistoryLogs] = useState<any[]>([])
  const [isLoadingAiHistory, setIsLoadingAiHistory] = useState(false)

  // Google Drive state
  const [driveStatus, setDriveStatus] = useState<{
    connected: boolean
    driveConnected?: boolean
    driveApiVerified?: boolean
    folderAccessible?: boolean
    countsVisible?: boolean
    configured: boolean
    oauthStatus?: string
    oauthRequired?: boolean
    connectionState?: 'CONNECTED' | 'DISCONNECTED' | 'AUTHORIZATION_REQUIRED' | 'REAUTHORIZATION_REQUIRED' | 'REFRESH_FAILED' | 'DRIVE_PERMISSION_ERROR' | 'DRIVE_API_UNAVAILABLE' | 'INVALID_CLIENT_SECRET' | 'TOKEN_EXPIRED' | 'QUOTA_EXCEEDED' | 'API_ERROR' | 'CONNECTION_ERROR'
    errorSource?: 'database_quota' | 'google_drive_quota' | 'oauth' | 'client_secret' | 'config' | 'network' | 'unknown'
    remediationHint?: string
    email?: string
    folderName: string
    folderId?: string
    redirectUri?: string
    error?: string
    liveDrivePdfCount?: number
    liveDrivePdfCountAvailable?: boolean
    liveDriveStorageBytes?: number | null
    accessibleFilesCount?: number
    inaccessibleFilesCount?: number
    cachedMetadataCount?: number
    publishedMetadataCount?: number
    unavailableMetadataCount?: number
    cachedStorageBytes?: number
    lastSuccessfulSyncAt?: string | null
  }>({
    connected: false,
    driveConnected: false,
    driveApiVerified: false,
    folderAccessible: false,
    countsVisible: false,
    configured: true,
    connectionState: 'DISCONNECTED',
    folderName: 'TNPSC Study Hub Textbooks',
  })
  const isDriveVerifiedForTextbooks = Boolean(
    driveStatus.connected &&
      (driveStatus.driveApiVerified ?? driveStatus.folderAccessible !== false) &&
      driveStatus.countsVisible !== false
  )
  const [isCheckingDrive, setIsCheckingDrive] = useState(false)
  const [isConnectingDrive, setIsConnectingDrive] = useState(false)
  const [driveConnectionError, setDriveConnectionError] = useState<string | null>(null)
  const [driveMaterials, setDriveMaterials] = useState<GoogleDriveMaterialItem[]>([])
  const [driveLoading, setDriveLoading] = useState(false)
  const [driveSearch, setDriveSearch] = useState('')
  const [driveGroupFilter, setDriveGroupFilter] = useState('all')
  const [driveStandardFilter, setDriveStandardFilter] = useState('all')
  const [driveSubjectFilter, setDriveSubjectFilter] = useState('all')
  const [driveTermFilter, setDriveTermFilter] = useState('all')

  // Drive PDF Upload Modal state
  const [isDriveUploadModalOpen, setIsDriveUploadModalOpen] = useState(false)
  const [driveFile, setDriveFile] = useState<File | null>(null)
  const [driveUploadTitle, setDriveUploadTitle] = useState('')
  const [driveUploadTerm, setDriveUploadTerm] = useState('Term 1')
  const [isDriveUploading, setIsDriveUploading] = useState(false)
  const [driveUploadProgress, setDriveUploadProgress] = useState(0)
  const [driveUploadStep, setDriveUploadStep] = useState('')
  const [driveUploadError, setDriveUploadError] = useState<string | null>(null)

  // Drive PDF Viewer & Delete states
  const [viewingDriveMaterial, setViewingDriveMaterial] = useState<GoogleDriveMaterialItem | null>(null)
  const [deletingDriveMaterial, setDeletingDriveMaterial] = useState<GoogleDriveMaterialItem | null>(null)
  const [isDeletingDriveMaterial, setIsDeletingDriveMaterial] = useState(false)

  // Extracted PDF Pages Modal state & Overview
  const [viewingExtractedMaterial, setViewingExtractedMaterial] = useState<GoogleDriveMaterialItem | null>(null)
  const [extractionOverview, setExtractionOverview] = useState<{
    totalFiles: number
    totalPages: number
    extractedPages: number
    failedPages: number
    nativePages: number
    ocrPages: number
    completionPercentage: number
    statusBreakdown: {
      completed: number
      partiallyCompleted: number
      processing: number
      pending: number
      failed: number
    }
  } | null>(null)
  const [isExtractingAllPending, setIsExtractingAllPending] = useState(false)
  const [extractBatchStatusText, setExtractBatchStatusText] = useState<string>('')
  const [isRetryingAllFailed, setIsRetryingAllFailed] = useState(false)
  const stopExtractionRef = useRef(false)
  const [extractingMaterialId, setExtractingMaterialId] = useState<number | null>(null)
  const [isSyncingDrive, setIsSyncingDrive] = useState(false)
  const [driveTotalCount, setDriveTotalCount] = useState<number>(0)

  // Google Drive PDF Bulk Delete & Multi-selection states
  const [selectedDriveMaterialIds, setSelectedDriveMaterialIds] = useState<Set<number>>(new Set())
  const [isDeletingDriveBatch, setIsDeletingDriveBatch] = useState(false)
  const [showDeleteSelectedDriveModal, setShowDeleteSelectedDriveModal] = useState(false)
  const [showDeleteAllDriveModal, setShowDeleteAllDriveModal] = useState(false)

  // Shared 5-Dropdown Syllabus Cascade Selector for Google Drive upload
  const driveSyllabusCascade = useSyllabusCascade({
    allowAll: false,
    initialGroupId: 'group1',
    initialSubjectId: 'general-studies',
    initialClassId: 6,
    initialUnitId: 1,
  })

  // Textbook management state
  const [textbooksList, setTextbooksList] = useState<TextbookItem[]>([])
  const [textbooksLoading, setTextbooksLoading] = useState(false)
  const [textbookSearch, setTextbookSearch] = useState('')
  const [textbookMgmtSubTab, setTextbookMgmtSubTab] = useState<'drive_library' | 'ai_indexing'>('drive_library')
  const [textbookGroupFilter, setTextbookGroupFilter] = useState('all')
  const [textbookStandardFilter, setTextbookStandardFilter] = useState('all')
  const [textbookSubjectFilter, setTextbookSubjectFilter] = useState('all')
  const [textbookMediumFilter, setTextbookMediumFilter] = useState('all')
  const [textbookStatusFilter, setTextbookStatusFilter] = useState('all')
  const [textbookPage, setTextbookPage] = useState(1)
  const [textbookPageSize, setTextbookPageSize] = useState<number>(25)

  // Textbook Modals & Actions
  const [isUploadTextbookModalOpen, setIsUploadTextbookModalOpen] = useState(false)
  const [selectedTextbookDetail, setSelectedTextbookDetail] = useState<TextbookItem | null>(null)
  const [textbookExcerpts, setTextbookExcerpts] = useState<any[]>([])
  const [isLoadingExcerpts, setIsLoadingExcerpts] = useState(false)
  const [deletingTextbook, setDeletingTextbook] = useState<TextbookItem | null>(null)
  const [isDeletingTextbook, setIsDeletingTextbook] = useState(false)
  const [replacingTextbookId, setReplacingTextbookId] = useState<number | null>(null)

  // Textbook Bulk Delete & Multi-selection states
  const [selectedTextbookIds, setSelectedTextbookIds] = useState<Set<number>>(new Set())
  const [isDeletingTextbookBatch, setIsDeletingTextbookBatch] = useState(false)
  const [showDeleteSelectedTextbooksModal, setShowDeleteSelectedTextbooksModal] = useState(false)
  const [showDeleteAllTextbooksModal, setShowDeleteAllTextbooksModal] = useState(false)

  // Upload Form Fields (Samacheer Kalvi Dynamic Catalog)
  const [tbGroup, setTbGroup] = useState<TnpscGroupId>('group1')
  const [tbStandard, setTbStandard] = useState<StandardId>('6th')
  const [tbSubject, setTbSubject] = useState<string>('Tamil')
  const [tbMedium, setTbMedium] = useState<TextbookMedium>('Tamil')
  const [tbTerm, setTbTerm] = useState<string>('Term 1')
  const [tbUnit, setTbUnit] = useState<string>('')
  const [tbLesson, setTbLesson] = useState<string>('')
  const [tbBookName, setTbBookName] = useState<string>(
    'Samacheer Kalvi 6th Standard - Tamil - Term 1 - Tamil Medium'
  )
  const [tbIsCustomBookName, setTbIsCustomBookName] = useState<boolean>(false)
  const [tbFile, setTbFile] = useState<File | null>(null)
  const [tbUploading, setTbUploading] = useState(false)
  const [tbUploadProgress, setTbUploadProgress] = useState(0)
  const [tbUploadError, setTbUploadError] = useState<string | null>(null)

  // Dynamic cascading options for textbook upload modal
  const tbAvailableSubjects = useMemo(() => {
    return getSubjectsForStandard(tbStandard)
  }, [tbStandard])

  const tbSelectedSubjectObj = useMemo(() => {
    return (
      tbAvailableSubjects.find(
        (s) => s.name.toLowerCase() === tbSubject.toLowerCase() || s.id.toLowerCase() === tbSubject.toLowerCase()
      ) || tbAvailableSubjects[0]
    )
  }, [tbAvailableSubjects, tbSubject])

  const tbAvailableMediums = useMemo(() => {
    return getAllowedMediums(tbStandard, tbSelectedSubjectObj?.name || tbSubject)
  }, [tbStandard, tbSelectedSubjectObj, tbSubject])

  const tbAvailableTerms = useMemo(() => {
    return getAllowedTerms(tbStandard, tbSelectedSubjectObj?.name || tbSubject)
  }, [tbStandard, tbSelectedSubjectObj, tbSubject])

  // Live duplicate detection in current database textbooks
  const tbDuplicateInDb = useMemo(() => {
    if (!textbooksList || textbooksList.length === 0) return null
    const stdNum = parseInt(tbStandard, 10)
    return textbooksList.find(
      (t) =>
        t.groupId.toLowerCase() === tbGroup.toLowerCase() &&
        (t.standard === stdNum || String(t.standard) === tbStandard) &&
        t.subject.toLowerCase() === tbSubject.toLowerCase() &&
        t.medium.toLowerCase() === tbMedium.toLowerCase() &&
        (t.term || 'Full Year').toLowerCase() === tbTerm.toLowerCase() &&
        (!replacingTextbookId || t.id !== replacingTextbookId)
    )
  }, [textbooksList, tbGroup, tbStandard, tbSubject, tbMedium, tbTerm, replacingTextbookId])

  // Dynamic subjects for Textbook Management filter bar based on selected Group and Standard
  const textbookFilterSubjects = useMemo(() => {
    const subjectsSet = new Set<string>()

    if (textbookStandardFilter !== 'all') {
      const catalogSubs = getSubjectsForStandard(textbookStandardFilter)
      catalogSubs.forEach((s) => subjectsSet.add(s.name))
    } else {
      // All standards
      Object.values(SAMACHEER_CATALOG).forEach((entry) => {
        entry.subjects.forEach((s) => subjectsSet.add(s.name))
      })
    }

    // Also include any custom/existing subject from textbooksList matching current group & standard filters
    textbooksList.forEach((tb) => {
      const matchesGroup =
        textbookGroupFilter === 'all' || tb.groupId?.toLowerCase() === textbookGroupFilter.toLowerCase()
      const matchesStd =
        textbookStandardFilter === 'all' ||
        tb.standard === parseInt(textbookStandardFilter, 10) ||
        String(tb.standard).toLowerCase() === textbookStandardFilter.toLowerCase()
      if (matchesGroup && matchesStd && tb.subject && tb.subject.trim()) {
        subjectsSet.add(tb.subject.trim())
      }
    })

    return Array.from(subjectsSet).sort()
  }, [textbookGroupFilter, textbookStandardFilter, textbooksList])

  // Reset subject filter if selected subject is no longer available
  useEffect(() => {
    if (textbookSubjectFilter !== 'all' && !textbookFilterSubjects.includes(textbookSubjectFilter)) {
      setTextbookSubjectFilter('all')
    }
  }, [textbookFilterSubjects, textbookSubjectFilter])

  // Filtered textbooks memoized according to all active filter dropdowns and search query
  const filteredTextbooks = useMemo(() => {
    return textbooksList.filter((tb) => {
      // Group filter
      if (textbookGroupFilter !== 'all' && tb.groupId?.toLowerCase() !== textbookGroupFilter.toLowerCase()) {
        return false
      }
      // Standard filter
      if (textbookStandardFilter !== 'all') {
        const stdNum = parseInt(textbookStandardFilter, 10)
        if (tb.standard !== stdNum && String(tb.standard).toLowerCase() !== textbookStandardFilter.toLowerCase()) {
          return false
        }
      }
      // Subject filter
      if (
        textbookSubjectFilter !== 'all' &&
        tb.subject?.toLowerCase() !== textbookSubjectFilter.toLowerCase()
      ) {
        return false
      }
      // Medium filter
      if (
        textbookMediumFilter !== 'all' &&
        tb.medium?.toLowerCase() !== textbookMediumFilter.toLowerCase()
      ) {
        return false
      }
      // Status filter
      if (
        textbookStatusFilter !== 'all' &&
        tb.status?.toLowerCase() !== textbookStatusFilter.toLowerCase()
      ) {
        return false
      }
      // Search query
      if (textbookSearch.trim()) {
        const q = textbookSearch.toLowerCase()
        const matches =
          (tb.bookName && tb.bookName.toLowerCase().includes(q)) ||
          (tb.subject && tb.subject.toLowerCase().includes(q)) ||
          String(tb.standard).toLowerCase().includes(q) ||
          (tb.filePath && tb.filePath.toLowerCase().includes(q))
        if (!matches) return false
      }
      return true
    })
  }, [
    textbooksList,
    textbookGroupFilter,
    textbookStandardFilter,
    textbookSubjectFilter,
    textbookMediumFilter,
    textbookStatusFilter,
    textbookSearch,
  ])

  useEffect(() => {
    setTextbookPage(1)
  }, [
    textbookGroupFilter,
    textbookStandardFilter,
    textbookSubjectFilter,
    textbookMediumFilter,
    textbookStatusFilter,
    textbookSearch,
  ])

  const textbookTotalPages = Math.max(1, Math.ceil(filteredTextbooks.length / textbookPageSize))
  const pagedTextbooks = useMemo(() => {
    const currentPage = Math.min(textbookPage, textbookTotalPages)
    const start = (currentPage - 1) * textbookPageSize
    return filteredTextbooks.slice(start, start + textbookPageSize)
  }, [filteredTextbooks, textbookPage, textbookTotalPages, textbookPageSize])

  // Multi-selection handlers for Textbooks
  const handleToggleSelectTextbook = (id: number) => {
    setSelectedTextbookIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAllTextbooks = () => {
    if (selectedTextbookIds.size === filteredTextbooks.length && filteredTextbooks.length > 0) {
      setSelectedTextbookIds(new Set())
    } else {
      setSelectedTextbookIds(new Set(filteredTextbooks.map((tb) => tb.id)))
    }
  }

  // Notes management state
  const [notesList, setNotesList] = useState<any[]>([])
  const [notesLoading, setNotesLoading] = useState(false)
  const [notesSearchQuery, setNotesSearchQuery] = useState('')
  const [notesStatusFilter, setNotesStatusFilter] = useState<'all' | 'staging' | 'published'>('all')
  const [notesLanguageFilter, setNotesLanguageFilter] = useState<'all' | 'tamil' | 'english'>('all')
  const [selectedNoteIds, setSelectedNoteIds] = useState<Set<number>>(new Set())
  const [notesBulkDeleting, setNotesBulkDeleting] = useState(false)
  const [notesPage, setNotesPage] = useState(1)
  const notesPageSize = 25
  const [notesFilteredTotal, setNotesFilteredTotal] = useState(0)

  // 5-Tier Syllabus Cascade for Study Notes (Independent from Question Bank)
  const notesSyllabusCascade = useSyllabusCascade({
    allowAll: true,
    onChange: () => setNotesPage(1),
  })
  const {
    groupId: notesGroupFilter,
    subjectId: notesSubjectFilter,
    classId: notesStandardFilter,
    unitId: notesUnitFilter,
    lessonTitle: notesLessonFilter,
    selectedLessonObj: notesSelectedLessonObj,
  } = notesSyllabusCascade

  // Modals state for Study Notes
  const [isNotesEditModalOpen, setIsNotesEditModalOpen] = useState(false)
  const [editingNote, setEditingNote] = useState<any | null>(null)
  const [isDeletingNote, setIsDeletingNote] = useState<any | null>(null)
  const [previewingNote, setPreviewingNote] = useState<any | null>(null)
  const [isNotesBulkPublishModalOpen, setIsNotesBulkPublishModalOpen] = useState(false)
  const [isNotesBulkUploadModalOpen, setIsNotesBulkUploadModalOpen] = useState(false)
  const [notesBulkRawText, setNotesBulkRawText] = useState('')
  const [notesBulkParsedCount, setNotesBulkParsedCount] = useState<number | null>(null)
  const [notesBulkParseError, setNotesBulkParseError] = useState<string | null>(null)
  const [isNotesBulkUploading, setIsNotesBulkUploading] = useState(false)
  const [isNotesBulkPublishing, setIsNotesBulkPublishing] = useState(false)
  const [notesPreviewTab, setNotesPreviewTab] = useState<'edit' | 'preview'>('edit')
  const [isNotesModalExpanded, setIsNotesModalExpanded] = useState<boolean>(true)
  const [notesPdfFile, setNotesPdfFile] = useState<File | null>(null)
  const [notesPdfPreviewUrl, setNotesPdfPreviewUrl] = useState<string | null>(null)
  const [notesRemoveExistingPdf, setNotesRemoveExistingPdf] = useState<boolean>(false)
  const [isSavingNote, setIsSavingNote] = useState<boolean>(false)
  const [notesUploadProgress, setNotesUploadProgress] = useState<number>(0)
  const [showNotesPdfPreview, setShowNotesPdfPreview] = useState<boolean>(false)

  useEffect(() => {
    if (!notesPdfFile) {
      setNotesPdfPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(notesPdfFile)
    setNotesPdfPreviewUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [notesPdfFile])

  useEffect(() => {
    if (!showNotesPdfPreview || notesPdfFile || !editingNote?.id || !editingNote?.hasPdf || notesRemoveExistingPdf || !token) {
      return
    }
    let active = true
    let blobUrl: string | null = null
    apiFetch(`/api/notes/${editingNote.id}/pdf`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!active || !blob) return
        blobUrl = URL.createObjectURL(blob)
        setNotesPdfPreviewUrl(blobUrl)
      })
      .catch(() => undefined)
    return () => {
      active = false
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [showNotesPdfPreview, notesPdfFile, editingNote?.id, editingNote?.hasPdf, notesRemoveExistingPdf, token])

  // Filter Bar state (reuses cascading syllabus logic)
  const [targetSystemFilter, setTargetSystemFilter] = useState<'study_materials' | 'main_practice'>('study_materials')
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [verificationFilter, setVerificationFilter] = useState('all')
  const [difficultyFilter, setDifficultyFilter] = useState('all')
  const [page, setPage] = useState(1)
  const pageSize = 100

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, 250)
    return () => clearTimeout(timer)
  }, [searchQuery])

  const handleQbCascadeChange = useCallback(() => {
    setPage(1)
  }, [])

  const qbSyllabusCascade = useSyllabusCascade({
    allowAll: true,
    onChange: handleQbCascadeChange,
  })
  const {
    groupId: groupFilter,
    subjectId: subjectFilter,
    classId: standardFilter,
    unitId: unitFilter,
    lessonTitle: lessonFilter,
    selectedSubjectObj: qbSelectedSubjectObj,
    selectedLessonObj: qbSelectedLessonObj,
  } = qbSyllabusCascade
  const qbSubjectName = qbSelectedSubjectObj?.name || ''
  const qbLessonId = qbSelectedLessonObj?.id || ''

  // Modals state
  const [isAutoPublishAgentOpen, setIsAutoPublishAgentOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [editingQuestion, setEditingQuestion] = useState<Partial<QuestionItem> | null>(null)
  const [mcqModalMode, setMcqModalMode] = useState<'gemini_ai' | 'bulk_paste' | 'single'>('gemini_ai')
  const [isMcqModalExpanded, setIsMcqModalExpanded] = useState<boolean>(true)
  const [bulkPasteTerm, setBulkPasteTerm] = useState<string>('Term 1')
  const [bulkPasteLessonNumber, setBulkPasteLessonNumber] = useState<string>('')
  const [bulkPasteLanguage, setBulkPasteLanguage] = useState<'tamil' | 'english'>('english')
  const [isDeleting, setIsDeleting] = useState<QuestionItem | null>(null)
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false)
  const [bulkGroupId, setBulkGroupId] = useState<'group1' | 'group2' | 'group4'>('group1')
  const [bulkRawText, setBulkRawText] = useState('')
  const [bulkParsedCount, setBulkParsedCount] = useState<number | null>(null)
  const [bulkParseError, setBulkParseError] = useState<string | null>(null)
  const [isUploading, setIsUploading] = useState(false)

  // Claude AI Generator Modal state
  const [isCloudAiModalOpen, setIsCloudAiModalOpen] = useState(false)
  const [cloudAiModalMode, setCloudAiModalMode] = useState<CloudAiMode>('notes')

  // Dynamic syllabus state for Question Edit Modal (Single Source of Truth)
  const [qbModalUnits, setQbModalUnits] = useState<any[]>([])
  const [qbModalLessons, setQbModalLessons] = useState<any[]>([])
  const [qbModalTopics, setQbModalTopics] = useState<any[]>([])

  // Dynamic syllabus state for Study Notes Edit Modal (Single Source of Truth)
  const [notesModalUnits, setNotesModalUnits] = useState<any[]>([])
  const [notesModalLessons, setNotesModalLessons] = useState<any[]>([])
  const [notesModalTopics, setNotesModalTopics] = useState<any[]>([])

  // Fetch PostgreSQL dynamic syllabus items when Question Edit modal is open
  useEffect(() => {
    if (!isEditModalOpen || !editingQuestion) return
    let mounted = true
    const cat = editingQuestion.category || 'group1'
    const currentSubj = editingQuestion.subject || 'General Studies'
    const subjects = getSubjectsForGroup(cat as any)
    const matched = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
    const subSlug = matched?.id || 'general-studies'
    const std = editingQuestion.classId || 6

    dynamicSyllabusService.getUnits(cat, subSlug, std).then((units) => {
      if (!mounted) return
      setQbModalUnits(units)
    })

    dynamicSyllabusService.getLessons({
      examId: cat,
      subjectId: subSlug,
      standardNumber: std,
      unitNumber: editingQuestion.unitId || 1,
      unitId: editingQuestion.unitId || 1,
    }).then((lessons) => {
      if (!mounted) return
      setQbModalLessons([...lessons].sort(compareLessons))
    })

    if (editingQuestion.lessonId) {
      dynamicSyllabusService.getTopics(editingQuestion.lessonId).then((topics) => {
        if (!mounted) return
        setQbModalTopics([...topics].sort(compareTopics))
      })
    } else {
      setQbModalTopics([])
    }

    return () => {
      mounted = false
    }
  }, [
    isEditModalOpen,
    editingQuestion?.category,
    editingQuestion?.subject,
    editingQuestion?.classId,
    editingQuestion?.unitId,
    editingQuestion?.lessonId,
  ])

  // Fetch PostgreSQL dynamic syllabus items when Study Notes Edit modal is open
  useEffect(() => {
    if (!isNotesEditModalOpen || !editingNote) return
    let mounted = true
    const cat = editingNote.category || 'group2'
    const currentSubj = editingNote.subject || 'General Studies'
    const subjects = getSubjectsForGroup(cat as any)
    const matched = subjects.find((s: any) => s.name === currentSubj || s.id === currentSubj) || subjects[0]
    const subSlug = matched?.id || 'general-studies'
    const std = editingNote.classId || 6

    dynamicSyllabusService.getUnits(cat, subSlug, std).then((units) => {
      if (!mounted) return
      setNotesModalUnits(units)
    })

    dynamicSyllabusService.getLessons({
      examId: cat,
      subjectId: subSlug,
      standardNumber: std,
      unitNumber: editingNote.unitId || 1,
      unitId: editingNote.unitId || 1,
    }).then((lessons) => {
      if (!mounted) return
      setNotesModalLessons([...lessons].sort(compareLessons))
    })

    if (editingNote.lessonId) {
      dynamicSyllabusService.getTopics(editingNote.lessonId).then((topics) => {
        if (!mounted) return
        setNotesModalTopics([...topics].sort(compareTopics))
      })
    } else {
      setNotesModalTopics([])
    }

    return () => {
      mounted = false
    }
  }, [
    isNotesEditModalOpen,
    editingNote?.category,
    editingNote?.subject,
    editingNote?.classId,
    editingNote?.unitId,
    editingNote?.lessonId,
  ])

  const handleOpenCloudAiGenerator = (mode: CloudAiMode) => {
    setCloudAiModalMode(mode)
    setIsCloudAiModalOpen(true)
  }

  // Handle URL deep link query param ?openClaudeAi or ?openCloudAi=mcq | notes | true
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const openCloudAi = params.get('openClaudeAi') || params.get('openCloudAi')
    if (openCloudAi) {
      if (openCloudAi === 'mcq') {
        setCloudAiModalMode('mcq')
      } else {
        setCloudAiModalMode('notes')
      }
      setIsCloudAiModalOpen(true)
    }
  }, [])

  // Lock background page scrolling strictly when any admin modal is open
  const hasOpenAdminModal =
    isUsersModalOpen ||
    isEditModalOpen ||
    Boolean(isDeleting) ||
    Boolean(deletingTextbook) ||
    showDeleteSelectedTextbooksModal ||
    showDeleteAllTextbooksModal ||
    isBulkModalOpen ||
    isBulkPublishModalOpen ||
    isUploadTextbookModalOpen ||
    Boolean(selectedTextbookDetail) ||
    isCloudAiModalOpen ||
    isNotesEditModalOpen ||
    Boolean(previewingNote) ||
    Boolean(isDeletingNote) ||
    isNotesBulkPublishModalOpen ||
    isNotesBulkUploadModalOpen ||
    isDriveUploadModalOpen ||
    Boolean(viewingDriveMaterial) ||
    Boolean(viewingExtractedMaterial) ||
    Boolean(deletingDriveMaterial) ||
    showDeleteSelectedDriveModal ||
    showDeleteAllDriveModal
  useScrollLock(hasOpenAdminModal)

  // Login handler (single POST attempt with distinct error classification)
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoginError('')
    setIsLoggingIn(true)

    const cleanUser = usernameInput.trim().toLowerCase()
    const cleanPass = passwordInput.trim()

    if (!cleanUser || !cleanPass) {
      setLoginError('Username and password are required.')
      setIsLoggingIn(false)
      return
    }

    try {
      let res: Response | null = null
      let data: any = {}
      let rawText = ''

      try {
        res = await apiFetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: cleanUser, password: cleanPass }),
          timeoutMs: 25000,
          retryOnceOnTimeout: true,
        })
        rawText = await res.text().catch(() => '')
        if (rawText) {
          try {
            data = JSON.parse(rawText)
          } catch {
            data = {}
          }
        }
      } catch (requestErr: any) {
        console.warn('Admin login request failed:', requestErr)

        if (requestErr?.name === 'TimeoutError' || requestErr?.name === 'AbortError') {
          setLoginError(
            'Authentication request timed out. The backend server may be waking up from a cold start—please try again.'
          )
          return
        }

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setLoginError('Network failure: You appear to be offline. Please check your internet connection.')
          return
        }

        setLoginError(
          'Backend server is unreachable or unavailable. Please verify that the backend service is running and accessible.'
        )
        return
      }

      if (res && res.ok && data.token) {
        localStorage.setItem('tnpsc_admin_token', data.token)
        if (data.user) {
          localStorage.setItem('tnpsc_admin_user', JSON.stringify(data.user))
          setAdminUser(data.user)
        }
        setToken(data.token)
        setUsernameInput('')
        setPasswordInput('')
        showToast('success', `Signed in as ${data.user?.name || cleanUser}`)
        return
      }

      if (!res) {
        setLoginError(
          'Backend server is unreachable. Please verify network or backend server connection.'
        )
        return
      }

      if (res.status === 400) {
        setLoginError(data.message || 'Invalid login request: Username and password are required.')
        return
      }

      if (res.status === 401) {
        setLoginError(data.message || 'Unauthorized (401): Invalid admin username or password.')
        return
      }

      if (res.status === 403) {
        setLoginError(
          data.message || 'Forbidden (403): You do not have permission to access the Admin Portal.'
        )
        return
      }

      if (res.status === 404) {
        setLoginError(
          data.message ||
            'Authentication endpoint not found (404): Verify the backend API URL and /api/admin/login route.'
        )
        return
      }

      if (res.status === 408 || res.status === 504) {
        setLoginError(
          data.message || 'Request timeout (504): The authentication server took too long to respond.'
        )
        return
      }

      // Distinguish database connection failure from general 500/502/503 errors
      if (
        data.dbStatus === 'disconnected' ||
        (typeof data.message === 'string' && /database|postgres/i.test(data.message))
      ) {
        setLoginError(
          data.message ||
            'Database connection failure: Unable to reach PostgreSQL. Please verify database configuration and health.'
        )
        return
      }

      if (res.status === 502 || res.status === 503) {
        setLoginError(
          data.message ||
            `Service unavailable (${res.status}): The backend authentication service is temporarily unavailable.`
        )
        return
      }

      if (res.status === 500) {
        const vercelCrash = rawText.includes('FUNCTION_INVOCATION_FAILED')
          ? 'Backend serverless function failed during invocation (500).'
          : 'Internal server error (500) occurred on the backend authentication service.'
        setLoginError(data.message || vercelCrash)
        return
      }

      setLoginError(data.message || `Login failed (HTTP ${res.status}). Please try again.`)
    } catch (err: any) {
      console.error('Admin login error:', err)
      setLoginError('Unexpected error during authentication. Please try again.')
    } finally {
      setIsLoggingIn(false)
    }
  }

  const handleLogout = () => {
    localStorage.removeItem('tnpsc_admin_token')
    localStorage.removeItem('tnpsc_admin_user')
    setToken(null)
    setAdminUser(null)
    navigate('/owner-login', { replace: true })
  }

  // Fetch all admin accounts (DB + .env)
  const fetchAdminUsers = async () => {
    if (!token) return
    setIsLoadingUsers(true)
    setUserActionError(null)
    try {
      let res: Response | null = null
      let data: any = {}
      try {
        res = await apiFetch('/api/admin/users', {
          headers: { Authorization: `Bearer ${token}` },
        })
        data = await res.json().catch(() => ({}))
      } catch (err) {
        console.warn('Backend /api/admin/users unreachable, using standalone accounts:', err)
      }

      if (res && res.ok && data.users) {
        setAdminUsersList(data.users)
      } else {
        // Fallback for static hosts (Vercel)
        const defaultAccounts: AdminUserItem[] = [
          { id: 1, username: 'admin', name: 'Super Admin', role: 'super_admin', source: 'env' },
          { id: 2, username: 'content_admin', name: 'Content Administrator', role: 'admin', source: 'env' },
          { id: 3, username: 'reviewer', name: 'Syllabus Reviewer', role: 'reviewer', source: 'env' },
        ]
        const customRaw = localStorage.getItem('tnpsc_custom_admins')
        const custom: AdminUserItem[] = customRaw ? JSON.parse(customRaw) : []
        setAdminUsersList([...defaultAccounts, ...custom])
      }
    } catch {
      setUserActionError('Network error while loading admin accounts')
    } finally {
      setIsLoadingUsers(false)
    }
  }

  // Create a new admin account
  const handleCreateAdminUser = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!token) return
    setIsCreatingUser(true)
    setUserActionError(null)

    try {
      let res: Response | null = null
      let data: any = {}

      try {
        res = await apiFetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            username: newAdminUsername,
            password: newAdminPassword,
            name: newAdminName,
            role: newAdminRole,
          }),
        })
        data = await res.json().catch(() => ({}))
      } catch (err) {
        console.warn('Backend unreachable, saving admin locally:', err)
      }

      if (res && res.ok) {
        showToast('success', `Admin account "${newAdminUsername}" created successfully!`)
        setNewAdminUsername('')
        setNewAdminPassword('')
        setNewAdminName('')
        setNewAdminRole('admin')
        fetchAdminUsers()
      } else if (!res || res.status === 405 || res.status === 404) {
        // Save to localStorage in Vercel Standalone Mode
        const customRaw = localStorage.getItem('tnpsc_custom_admins')
        const custom: AdminUserItem[] = customRaw ? JSON.parse(customRaw) : []
        const newAcc: AdminUserItem = {
          id: Date.now(),
          username: newAdminUsername.toLowerCase().trim(),
          name: newAdminName.trim(),
          role: newAdminRole,
          source: 'database',
          createdAt: new Date().toISOString(),
        }
        localStorage.setItem('tnpsc_custom_admins', JSON.stringify([...custom, newAcc]))
        showToast('success', `Admin account "${newAdminUsername}" created (Vercel Standalone)!`)
        setNewAdminUsername('')
        setNewAdminPassword('')
        setNewAdminName('')
        setNewAdminRole('admin')
        fetchAdminUsers()
      } else {
        setUserActionError(data.message || 'Failed to create admin account')
      }
    } catch {
      setUserActionError('Network error while creating admin account')
    } finally {
      setIsCreatingUser(false)
    }
  }

  // Delete an admin account
  const handleDeleteAdminUser = async (id: number, username: string) => {
    if (!token) return
    if (!window.confirm(`Are you sure you want to delete admin account "${username}"?`)) return
    try {
      let res: Response | null = null

      try {
        res = await apiFetch(`/api/admin/users/${id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        })
      } catch (err) {
        console.warn('Backend unreachable, deleting locally:', err)
      }

      if (res && res.ok) {
        showToast('success', `Admin account "${username}" deleted`)
        fetchAdminUsers()
      } else {
        // Local removal for standalone mode
        const customRaw = localStorage.getItem('tnpsc_custom_admins')
        const custom: AdminUserItem[] = customRaw ? JSON.parse(customRaw) : []
        const filtered = custom.filter((c) => c.id !== id)
        localStorage.setItem('tnpsc_custom_admins', JSON.stringify(filtered))
        showToast('success', `Admin account "${username}" deleted`)
        fetchAdminUsers()
      }
    } catch {
      showToast('error', 'Network error while deleting admin account')
    }
  }

  // Auto-sync session user profile and handle expired/invalid tokens cleanly
  useEffect(() => {
    if (token) {
      apiFetch('/api/admin/verify', {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 10000,
      })
        .then(async (res) => {
          if (res.status === 401 || res.status === 403) {
            handleLogout()
            setLoginError('Your admin session has expired. Please sign in again.')
            return null
          }
          return res.json().catch(() => null)
        })
        .then((data) => {
          if (data && data.status === 'success' && data.user) {
            setAdminUser(data.user)
            localStorage.setItem('tnpsc_admin_user', JSON.stringify(data.user))
          }
        })
        .catch(() => {})
    }
  }, [token])

  const questionsAbortRef = useRef<AbortController | null>(null)
  const questionsReqSeqRef = useRef(0)

  // Fetch Questions (supports all 5 AI Generator syllabus filters + status, difficulty, search)
  const fetchQuestions = useCallback(async () => {
    if (!token) return
    questionsAbortRef.current?.abort()
    const controller = new AbortController()
    questionsAbortRef.current = controller
    const reqSeq = ++questionsReqSeqRef.current

    setIsLoading(true)
    try {
      const params = new URLSearchParams()
      if (debouncedSearchQuery.trim()) params.set('search', debouncedSearchQuery.trim())
      if (groupFilter !== 'all') params.set('category', groupFilter)
      if (subjectFilter !== 'all') {
        params.set('subject', qbSubjectName || subjectFilter)
      }
      if (standardFilter !== 'all') params.set('classId', String(standardFilter))
      if (unitFilter !== 'all') params.set('unitId', String(unitFilter))
      if (lessonFilter !== 'all' && lessonFilter.trim()) {
        params.set('lessonTitle', lessonFilter.trim())
        if (qbLessonId) {
          params.set('lessonId', qbLessonId)
        }
      }
      if (statusFilter !== 'all') params.set('status', statusFilter)
      if (verificationFilter !== 'all') params.set('verificationStatus', verificationFilter)
      if (difficultyFilter !== 'all') params.set('difficulty', difficultyFilter)
      params.set('limit', pageSize.toString())
      params.set('offset', ((page - 1) * pageSize).toString())

      let res: Response | null = null
      let data: any = null

      try {
        const endpoint = targetSystemFilter === 'study_materials'
          ? `/api/study-materials/questions/admin?${params.toString()}`
          : `/api/questions/admin?${params.toString()}`
        res = await apiFetch(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
        if (reqSeq !== questionsReqSeqRef.current) return
        if (res.status === 401 || res.status === 403) {
          handleLogout()
          return
        }
        if (res.ok) {
          data = await res.json()
        }
      } catch (e: any) {
        if (e?.name === 'AbortError' || controller.signal.aborted) return
        console.warn('Backend questions/admin unreachable, using local staged view:', e)
      }

      if (reqSeq !== questionsReqSeqRef.current) return

      if (data && data.status === 'success') {
        setQuestions(data.data)
        setMetrics(data.metrics)
        setFilteredTotal(data.filteredTotal)
      } else {
        // Fallback for static hosts (Vercel) when backend is not connected
        const localStagedRaw = localStorage.getItem('tnpsc_staged_questions')
        const localStaged: QuestionItem[] = localStagedRaw ? JSON.parse(localStagedRaw) : []
        const filteredLocal = localStaged.filter((q) => {
          if (groupFilter !== 'all' && q.category?.toLowerCase() !== groupFilter.toLowerCase()) {
            return false
          }
          if (subjectFilter !== 'all') {
            const targetSubj = (qbSubjectName || subjectFilter).toLowerCase()
            const qSubj = (q.subject || '').toLowerCase()
            if (targetSubj.includes('tamil')) {
              if (!qSubj.includes('tamil') && !qSubj.includes('தமிழ்')) return false
            } else if (targetSubj.includes('english')) {
              if (!qSubj.includes('english')) return false
            } else if (targetSubj.includes('aptitude')) {
              if (!qSubj.includes('aptitude')) return false
            } else if (qSubj !== targetSubj) {
              return false
            }
          }
          if (standardFilter !== 'all' && Number(q.classId) !== Number(standardFilter)) {
            return false
          }
          if (unitFilter !== 'all' && Number(q.unitId) !== Number(unitFilter)) {
            return false
          }
          if (
            lessonFilter !== 'all' &&
            lessonFilter.trim() &&
            (q.lessonTitle || '').trim().toLowerCase() !== lessonFilter.trim().toLowerCase()
          ) {
            return false
          }
          if (statusFilter !== 'all' && q.status !== statusFilter) {
            return false
          }
          if (verificationFilter === 'needs_review' && q.verificationStatus && q.verificationStatus !== 'needs_review') {
            return false
          }
          if ((verificationFilter === 'verified' || verificationFilter === 'rejected') && q.verificationStatus !== verificationFilter) {
            return false
          }
          if (difficultyFilter !== 'all' && q.difficulty !== difficultyFilter) {
            return false
          }
          if (debouncedSearchQuery.trim()) {
            const sq = debouncedSearchQuery.trim().toLowerCase()
            const matches =
              String(q.id) === sq ||
              (q.question || '').toLowerCase().includes(sq) ||
              (q.lessonTitle || '').toLowerCase().includes(sq) ||
              (q.subject || '').toLowerCase().includes(sq)
            if (!matches) return false
          }
          return true
        })
        setQuestions(filteredLocal)
        setMetrics({
          totalQuestions: localStaged.length,
          stagingCount: localStaged.filter((q) => q.status === 'staging').length,
          publishedCount: localStaged.filter((q) => q.status === 'published').length,
        })
        setFilteredTotal(filteredLocal.length)
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('Failed to load questions:', err)
      }
    } finally {
      if (reqSeq === questionsReqSeqRef.current) {
        setIsLoading(false)
      }
    }
  }, [
    token,
    debouncedSearchQuery,
    groupFilter,
    subjectFilter,
    qbSubjectName,
    standardFilter,
    unitFilter,
    lessonFilter,
    qbLessonId,
    statusFilter,
    verificationFilter,
    difficultyFilter,
    targetSystemFilter,
    page,
  ])

  const fetchNotes = useCallback(async () => {
    if (!token) return
    setNotesLoading(true)
    try {
      const params = new URLSearchParams()
      if (notesSearchQuery.trim()) params.set('search', notesSearchQuery.trim())
      if (notesGroupFilter !== 'all') params.set('category', notesGroupFilter)
      if (notesSubjectFilter !== 'all') params.set('subject', notesSubjectFilter)
      if (notesStandardFilter !== 'all') params.set('classId', String(notesStandardFilter))
      if (notesUnitFilter !== 'all') params.set('unitId', String(notesUnitFilter))
      if (notesSelectedLessonObj?.id) {
        params.set('lessonId', notesSelectedLessonObj.id)
      }
      if (notesLessonFilter !== 'all') params.set('lesson', notesLessonFilter)
      if (notesStatusFilter !== 'all') params.set('status', notesStatusFilter)
      if (notesLanguageFilter !== 'all') params.set('language', notesLanguageFilter)
      params.set('limit', String(notesPageSize))
      params.set('offset', String((notesPage - 1) * notesPageSize))

      const res = await apiFetch(`/api/notes/admin?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const data = await res.json()
      if (res.ok && data.status === 'success' && Array.isArray(data.data)) {
        setNotesList(data.data)
        setNotesFilteredTotal(data.total || 0)
        if (data.metrics) {
          setNotesMetrics(data.metrics)
        }
      } else {
        setNotesList([])
        setNotesFilteredTotal(0)
      }
    } catch (err) {
      console.error('Failed to fetch notes:', err)
      setNotesList([])
      setNotesFilteredTotal(0)
    } finally {
      setNotesLoading(false)
    }
  }, [
    token,
    notesSearchQuery,
    notesGroupFilter,
    notesSubjectFilter,
    notesStandardFilter,
    notesUnitFilter,
    notesLessonFilter,
    notesSelectedLessonObj,
    notesStatusFilter,
    notesLanguageFilter,
    notesPage,
  ])

  // Fetch Textbooks (supports silent background refresh without table blinking)
  const fetchTextbooks = useCallback(async (silent = false) => {
    if (!token) return
    if (!silent) {
      setTextbooksLoading(true)
    }
    try {
      const params = new URLSearchParams()
      if (textbookGroupFilter !== 'all') params.set('group', textbookGroupFilter)
      if (textbookStandardFilter !== 'all') params.set('standard', textbookStandardFilter)
      if (textbookSubjectFilter !== 'all') params.set('subject', textbookSubjectFilter)
      if (textbookMediumFilter !== 'all') params.set('medium', textbookMediumFilter)
      if (textbookStatusFilter !== 'all') params.set('status', textbookStatusFilter)

      const res = await apiFetch(`/api/textbooks?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const { data } = await parseApiResponse(res)
      if (res.ok && data.status === 'success' && Array.isArray(data.data)) {
        if (!data.driveConnected || data.countsVisible === false) {
          setTextbooksList([])
          setTextbookMetrics({ totalTextbooks: 0, stagingCount: 0, publishedCount: 0, classesCovered: 0 })
        } else {
          setTextbooksList(data.data)
          if (data.metrics) {
            setTextbookMetrics(data.metrics)
          }
        }
      }
    } catch (err) {
      console.error('Failed to fetch textbooks:', err)
    } finally {
      if (!silent) {
        setTextbooksLoading(false)
      }
    }
  }, [token, textbookGroupFilter, textbookStandardFilter, textbookSubjectFilter, textbookMediumFilter, textbookStatusFilter])

  // Check Google Drive Status
  const checkDriveStatus = useCallback(async (forceRefresh = false) => {
    setIsCheckingDrive(true)
    try {
      const res = await apiFetch(`/api/drive/status${forceRefresh ? '?refresh=true' : ''}`)
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.status === 'success' && json.data) {
        setDriveStatus(json.data)
        if (json.data.connected) {
          setDriveConnectionError(null)
          setIsConnectingDrive(false)
        } else if (json.data.error) {
          setDriveConnectionError(json.data.error)
        }
      } else {
        const errMsg = json?.message || `Unable to check Google Drive status (HTTP ${res.status}).`
        const isNeonDbQuota = /exceeded the quota|upgrade your plan to increase limits|53000|neon/i.test(errMsg)
        setDriveConnectionError(errMsg)
        setDriveStatus((prev) => ({
          ...prev,
          connected: false,
          connectionState: isNeonDbQuota || /quota/i.test(errMsg) ? 'QUOTA_EXCEEDED' : 'CONNECTION_ERROR',
          errorSource: isNeonDbQuota ? 'database_quota' : /quota/i.test(errMsg) ? 'google_drive_quota' : 'network',
          remediationHint: isNeonDbQuota
            ? 'Neon PostgreSQL database quota exceeded (NOT Google Drive API). Upgrade or reset your Neon project quota, then click Check Status.'
            : undefined,
          error: errMsg,
        }))
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Network error while checking Google Drive status.'
      setDriveConnectionError(errMsg)
      setDriveStatus((prev) => ({
        ...prev,
        connected: false,
        connectionState: 'CONNECTION_ERROR',
        error: errMsg,
      }))
    } finally {
      setIsCheckingDrive(false)
    }
  }, [])

  // Fetch Aggregated PDF Extraction Overview
  const fetchExtractionOverview = useCallback(async () => {
    try {
      const res = await apiFetch('/api/drive/extraction-overview')
      const json = await res.json()
      if (json.status === 'success' && json.data) {
        setExtractionOverview(json.data)
      }
    } catch (err: any) {
      console.warn('Could not fetch extraction overview:', err.message)
    }
  }, [])

  // Fetch Google Drive Materials
  const fetchDriveMaterials = useCallback(async () => {
    setDriveLoading(true)
    try {
      const params = new URLSearchParams()
      params.set('limit', '500')
      if (driveGroupFilter !== 'all') params.set('group', driveGroupFilter)
      if (driveStandardFilter !== 'all') params.set('standard', driveStandardFilter)
      if (driveSubjectFilter !== 'all') params.set('subject', driveSubjectFilter)
      if (driveTermFilter !== 'all') params.set('term', driveTermFilter)
      if (driveSearch.trim()) params.set('search', driveSearch.trim())

      const res = await apiFetch(`/api/drive/materials?${params.toString()}`)
      const json = await res.json()
      if (res.ok && json.status === 'success' && Array.isArray(json.data)) {
        setDriveMaterials(json.data)
        setDriveTotalCount(typeof json.total === 'number' ? json.total : json.data.length)
      } else {
        setDriveMaterials([])
        setDriveTotalCount(0)
      }
      fetchExtractionOverview()
    } catch (err: any) {
      console.error('Failed to fetch Google Drive materials:', err)
      setDriveMaterials([])
    } finally {
      setDriveLoading(false)
    }
  }, [driveGroupFilter, driveStandardFilter, driveSubjectFilter, driveTermFilter, driveSearch, fetchExtractionOverview])

  // Extract single PDF material
  const handleExtractDriveMaterial = async (item: GoogleDriveMaterialItem, retryFailedOnly = false) => {
    setExtractingMaterialId(item.id)
    try {
      const activeToken = token || localStorage.getItem('tnpsc_admin_token') || ''
      const endpoint = retryFailedOnly
        ? `/api/drive/materials/${item.id}/retry-failed?all=true`
        : `/api/drive/materials/${item.id}/extract?all=true`
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
      })
      const json = await res.json()
      if (res.ok && (json.status === 'success' || json.data?.success)) {
        showToast('success', json.message || `PDF "${item.fileName}" extracted successfully!`)
      } else {
        showToast('error', json.message || 'Extraction could not be completed.')
      }
      fetchDriveMaterials()
      fetchExtractionOverview()
    } catch (err: any) {
      showToast('error', err.message || 'Failed to trigger extraction.')
    } finally {
      setExtractingMaterialId(null)
    }
  }

  // Sync live Google Drive folder into PostgreSQL (supports safe incremental chunking on Vercel)
  const handleSyncGoogleDrive = async () => {
    setIsSyncingDrive(true)
    try {
      const activeToken = token || localStorage.getItem('tnpsc_admin_token') || ''
      let hasMore = true
      let iterations = 0
      let totalInserted = 0
      let lastData: any = null

      while (hasMore && iterations < 30) {
        iterations++
        const res = await apiFetch('/api/drive/sync', {
          method: 'POST',
          headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
        })
        const json = await res.json()
        if (!res.ok || json.status !== 'success') {
          showToast('error', json.message || 'Google Drive sync failed.')
          break
        }
        lastData = json.data
        totalInserted += Number(lastData?.insertedCount || 0)
        hasMore = Boolean(lastData?.hasMore)
        fetchDriveMaterials()
        fetchExtractionOverview()
      }

      if (lastData) {
        fetchTextbooks(true)
        showToast(
          'success',
          lastData.verifiedAllSynced
            ? `Synced all ${lastData.indexedCount}/${lastData.totalDriveFiles} Google Drive PDFs (${totalInserted} newly added, ${lastData.textbooksSynced || 0} textbooks linked)!`
            : `Synced ${lastData.indexedCount}/${lastData.totalDriveFiles} PDFs (${lastData.remainingToSync || 0} remaining). Click Sync Drive again to continue.`
        )
      }
    } catch (err: any) {
      showToast('error', err.message || 'Failed to synchronize Google Drive.')
    } finally {
      setIsSyncingDrive(false)
    }
  }

  // Extract all pending PDF materials (resumable chunked loop for Vercel & Localhost)
  const handleExtractAllPendingMaterials = async () => {
    stopExtractionRef.current = false
    setIsExtractingAllPending(true)
    setExtractBatchStatusText('Starting...')
    try {
      const activeToken = token || localStorage.getItem('tnpsc_admin_token') || ''
      showToast('success', 'Starting resumable batch extraction for pending PDF textbooks...')
      let hasMore = true
      let iterations = 0
      let totalSucceeded = 0
      while (hasMore && iterations < 2000 && !stopExtractionRef.current) {
        iterations++
        let res: Response | null = null
        let json: any = null
        let lastErr: any = null
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            res = await apiFetch('/api/drive/extract-all-pending?chunked=true&limit=1', {
              method: 'POST',
              headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
            })
            json = await res.json()
            if (res.ok && json.status === 'success') break
            if (res.status >= 500 && attempt < 3) {
              await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt - 1)))
              continue
            }
            break
          } catch (sliceErr: any) {
            lastErr = sliceErr
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt - 1)))
              continue
            }
          }
        }
        if (!res || !res.ok || json?.status !== 'success') {
          showToast('error', json?.message || lastErr?.message || 'Batch extraction encountered issues.')
          break
        }
        totalSucceeded += Number(json.data?.succeeded || 0)
        const remaining = Number(json.data?.remaining ?? 0)
        const activeMat = json.data?.materials?.[0]
        setExtractBatchStatusText(
          activeMat?.totalPages
            ? `${activeMat.extractedPages || 0}/${activeMat.totalPages} pgs • ${remaining} PDF(s) left`
            : `${remaining} PDF(s) remaining`
        )
        hasMore = Boolean(json.data?.hasMore)
        fetchDriveMaterials()
        fetchExtractionOverview()
        if (!hasMore) {
          fetchTextbooks(true)
          showToast('success', `Batch PDF extraction completed (${totalSucceeded} processed)!`)
        }
      }
      if (stopExtractionRef.current) {
        fetchTextbooks(true)
        showToast('success', 'Batch extraction paused. All completed pages were saved and can be resumed anytime.')
      }
    } catch (err: any) {
      showToast('error', err.message || 'Batch extraction failed.')
    } finally {
      setIsExtractingAllPending(false)
      setExtractBatchStatusText('')
      stopExtractionRef.current = false
    }
  }

  const handleRetryAllFailedPages = async () => {
    setIsRetryingAllFailed(true)
    try {
      const activeToken = token || localStorage.getItem('tnpsc_admin_token') || ''
      const res = await apiFetch('/api/drive/retry-all-failed', {
        method: 'POST',
        headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
      })
      const json = await res.json()
      if (res.ok && json.status === 'success') {
        showToast('success', json.message || 'Retried all failed pages.')
        fetchDriveMaterials()
        fetchExtractionOverview()
        fetchTextbooks(true)
      } else {
        showToast('error', json.message || 'Failed to retry failed pages.')
      }
    } catch (err: any) {
      showToast('error', err.message || 'Failed to retry failed pages.')
    } finally {
      setIsRetryingAllFailed(false)
    }
  }

  // Connect Google Drive (also used for "Change Google Account")
  const handleConnectGoogleDrive = async () => {
    if (isConnectingDrive) return
    try {
      setIsConnectingDrive(true)
      setDriveConnectionError(null)
      const authHeader: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {}
      const originParam = encodeURIComponent(window.location.origin)
      const res = await apiFetch(`/api/drive/auth/url?origin=${originParam}`, {
        headers: authHeader,
        timeoutMs: 20000,
      })
      const { data, rawText } = await parseApiResponse(res)
      const authUrl: string | undefined = data?.data?.authUrl
      if (res.ok && typeof authUrl === 'string' && authUrl.startsWith('https://accounts.google.com/')) {
        window.location.href = authUrl
      } else {
        setIsConnectingDrive(false)
        const errMsg = classifyApiError(res, data, rawText, 'GET /api/drive/auth/url')
        setDriveConnectionError(errMsg)
        setActionMessage({
          type: 'error',
          text: errMsg,
        })
      }
    } catch (err: any) {
      setIsConnectingDrive(false)
      const errMsg = err?.message || 'Backend unavailable while initiating Google Drive OAuth.'
      setDriveConnectionError(errMsg)
      setActionMessage({ type: 'error', text: errMsg })
    }
  }

  // Disconnect Google Drive
  const handleDisconnectGoogleDrive = async () => {
    if (!window.confirm('Are you sure you want to disconnect your Google Drive account?')) return
    try {
      const res = await apiFetch('/api/drive/disconnect', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (res.ok) {
        setActionMessage({ type: 'success', text: 'Google Drive disconnected successfully.' })
        setDriveConnectionError(null)
        setIsConnectingDrive(false)
        checkDriveStatus()
      }
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to disconnect.' })
    }
  }

  // Save Claude AI API Key and Model securely to backend
  const saveClaudeConfig = async () => {
    if (!token) return
    setIsSavingClaudeKey(true)
    setClaudeTestResult(null)
    try {
      const res = await apiFetch('/api/ai/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          apiKey: claudeInputKey.trim() || undefined,
          model: claudeInputModel.trim() || undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Failed to save configuration')
      setClaudeStatus({
        configured: Boolean(data.configured),
        model: data.model || claudeInputModel,
        name: data.name || 'Anthropic Claude API',
        maskedKey: data.maskedKey,
      })
      setClaudeInputKey('')
      setActionMessage({ type: 'success', text: 'Claude AI API configuration saved securely on backend.' })
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to save Claude configuration' })
    } finally {
      setIsSavingClaudeKey(false)
    }
  }

  // Test Claude AI authenticated connectivity
  const testClaudeConnection = async () => {
    if (!token) return
    setIsTestingClaude(true)
    setClaudeTestResult(null)
    try {
      const res = await apiFetch('/api/ai/test-connection', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })
      const data = await res.json()
      if (data.success) {
        setClaudeTestResult({
          tested: true,
          success: true,
          message: 'CLAUDE AI CONNECTED',
        })
        setClaudeStatus((prev) => ({ ...prev, connected: true }))
        setActionMessage({ type: 'success', text: 'CLAUDE AI CONNECTED: Authentication verified with Anthropic Messages API.' })
      } else {
        setClaudeTestResult({
          tested: true,
          success: false,
          message: data.message || 'Claude connection test failed',
        })
        setClaudeStatus((prev) => ({ ...prev, connected: false }))
        setActionMessage({ type: 'error', text: `Claude test failed: ${data.message}` })
      }
    } catch (err: any) {
      setClaudeTestResult({
        tested: true,
        success: false,
        message: err.message || 'Network error during Claude test',
      })
      setClaudeStatus((prev) => ({ ...prev, connected: false }))
      setActionMessage({ type: 'error', text: err.message || 'Connection test error' })
    } finally {
      setIsTestingClaude(false)
    }
  }

  // Fetch Status for all AI Private Hub agents & providers (Claude, Gemini, Ollama, NVIDIA Nemotron)
  const fetchAiProvidersStatus = useCallback(async () => {
    try {
      const [providersRes, agentsRes, skillsRes] = await Promise.all([
        apiFetch('/api/ai/providers', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }),
        apiFetch('/api/ai/agents', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }).catch(() => null),
        apiFetch('/api/ai/skills', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }).catch(() => null),
      ])
      const { data } = await parseApiResponse(providersRes)
      if (providersRes.ok && data) {
        const statuses = Array.isArray(data) ? data : (data?.providers || [])
        if (Array.isArray(statuses)) {
          const claudeInfo = statuses.find((s: any) => s.provider === 'claude')
          const geminiInfo = statuses.find((s: any) => s.provider === 'gemini')
          const ollamaInfo = statuses.find((s: any) => s.provider === 'ollama')
          const nemotronInfo = statuses.find((s: any) => s.provider === 'nemotron')

          if (claudeInfo) {
            setClaudeStatus((prev) => ({
              ...prev,
              configured: Boolean(claudeInfo.configured),
              connected: Boolean(claudeInfo.connected),
              model: claudeInfo.model || 'claude-3-5-sonnet-20241022',
              name: claudeInfo.name || 'Anthropic Claude AI',
              maskedKey: claudeInfo.maskedKey,
            }))
            if (claudeInfo.model) setClaudeInputModel(claudeInfo.model)
            if (claudeInfo.isActive) setActiveAiProvider('claude')
          }

          if (geminiInfo) {
            setGeminiStatus((prev) => ({
              ...prev,
              configured: Boolean(geminiInfo.configured),
              connected: Boolean(geminiInfo.connected),
              model: geminiInfo.model || 'gemini-3.5-flash',
              name: geminiInfo.name || 'Google Gemini AI',
              maskedKey: geminiInfo.maskedKey,
            }))
            if (geminiInfo.model) setGeminiInputModel(geminiInfo.model)
            if (geminiInfo.isActive) setActiveAiProvider('gemini')
          }

          if (ollamaInfo) {
            setOllamaStatus((prev) => ({
              ...prev,
              configured: Boolean(ollamaInfo.configured),
              connected: Boolean(ollamaInfo.connected),
              model: ollamaInfo.model || 'qwen3:8b',
              endpoint: ollamaInfo.endpoint || ollamaInfo.maskedKey || 'http://127.0.0.1:11434',
              name: ollamaInfo.name || 'Ollama Local AI',
              installedModels: Array.isArray(ollamaInfo.installedModels) ? ollamaInfo.installedModels : [],
            }))
            if (ollamaInfo.model) setOllamaInputModel(ollamaInfo.model)
            if (ollamaInfo.endpoint || ollamaInfo.maskedKey) setOllamaInputEndpoint(ollamaInfo.endpoint || ollamaInfo.maskedKey)
            if (ollamaInfo.isActive) setActiveAiProvider('ollama')
          }

          if (nemotronInfo) {
            setNemotronStatus((prev) => ({
              ...prev,
              configured: Boolean(nemotronInfo.configured),
              connected: Boolean(nemotronInfo.connected),
              model: nemotronInfo.model || 'nvidia/nemotron-3-ultra-550b-a55b',
              baseUrl: String(nemotronInfo.endpoint || 'https://integrate.api.nvidia.com/v1/chat/completions').replace(/\/chat\/completions\/?$/, ''),
              name: nemotronInfo.name || 'NVIDIA Nemotron 3 Ultra',
              maskedKey: nemotronInfo.maskedKey,
            }))
            if (nemotronInfo.model) setNemotronInputModel(nemotronInfo.model)
            if (nemotronInfo.isActive) setActiveAiProvider('nemotron')
          }

          if (data?.activeProvider) {
            setActiveAiProvider(data.activeProvider)
          }
        }
      }

      if (agentsRes && agentsRes.ok) {
        const { data: agentsData } = await parseApiResponse(agentsRes)
        if (agentsData?.agents && Array.isArray(agentsData.agents)) {
          setRegisteredAgents(agentsData.agents)
        }
        if (agentsData?.diagnostics) {
          setAgentDiagnostics(agentsData.diagnostics)
        }
      }

      if (skillsRes && skillsRes.ok) {
        const { data: skillsData } = await parseApiResponse(skillsRes)
        if (skillsData?.skills && Array.isArray(skillsData.skills)) {
          setRegisteredSkills(skillsData.skills)
        }
        if (skillsData?.diagnostics) {
          setSkillsDiagnostics(skillsData.diagnostics)
        }
      }
    } catch (e) {
      console.warn('Failed to fetch AI provider statuses:', e)
    }
  }, [token])

  // Switch System Active AI Provider
  const handleSwitchActiveProvider = async (targetProvider: 'claude' | 'gemini' | 'ollama' | 'nemotron') => {
    if (!token || isSwitchingProvider) return
    setIsSwitchingProvider(true)
    try {
      const res = await apiFetch('/api/ai/providers/active', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ provider: targetProvider }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (!res.ok) {
        throw new Error(classifyApiError(res, data, rawText, 'POST /api/ai/providers/active'))
      }
      setActiveAiProvider(targetProvider)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('tnpsc-ai-provider-changed', { detail: { provider: targetProvider } }))
      }
      const label =
        targetProvider === 'claude'
          ? 'Anthropic Claude AI'
          : targetProvider === 'ollama'
          ? 'Ollama Local AI'
          : targetProvider === 'nemotron'
          ? 'NVIDIA Nemotron 3 Ultra'
          : 'Google Gemini AI'
      setActionMessage({ type: 'success', text: `System Active AI Provider switched to ${label}.` })
      fetchAiProvidersStatus()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Failed to switch active provider' })
    } finally {
      setIsSwitchingProvider(false)
    }
  }

  // Toggle Registered AI Agent Enable / Disable State (persisted in PostgreSQL)
  const handleToggleRegisteredAgent = async (agentId: 'claude' | 'gemini' | 'ollama' | 'nemotron', nextEnabled: boolean) => {
    if (!token || togglingAgentId) return
    setTogglingAgentId(agentId)
    try {
      const res = await apiFetch(`/api/ai/agents/${agentId}/toggle`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ enabled: nextEnabled }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (!res.ok) {
        throw new Error(classifyApiError(res, data, rawText, `POST /api/ai/agents/${agentId}/toggle`))
      }
      setActionMessage({
        type: 'success',
        text: data?.message || `${agentId.toUpperCase()} agent ${nextEnabled ? 'enabled' : 'disabled'}.`,
      })
      await fetchAiProvidersStatus()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Failed to update agent state' })
    } finally {
      setTogglingAgentId(null)
    }
  }

  // Save Ollama Local AI Configuration
  const saveOllamaConfig = async () => {
    if (!token || isSavingOllamaConfig) return
    setIsSavingOllamaConfig(true)
    setOllamaTestResult(null)
    try {
      const res = await apiFetch('/api/ollama/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          endpoint: ollamaInputEndpoint.trim() || 'http://127.0.0.1:11434',
          model: ollamaInputModel.trim() || 'qwen3:8b',
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (!res.ok || !data?.success) {
        throw new Error(classifyApiError(res, data, rawText, 'POST /api/ollama/config'))
      }
      setOllamaStatus((prev) => ({
        ...prev,
        configured: Boolean(data.isConfigured ?? true),
        model: data.model || ollamaInputModel,
        endpoint: data.endpoint || ollamaInputEndpoint,
      }))
      setActionMessage({
        type: 'success',
        text: data.message || `Ollama Local AI configuration saved (${data.model || ollamaInputModel}).`,
      })
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('tnpsc-ai-provider-changed', { detail: { provider: 'ollama', model: data.model || ollamaInputModel } }))
      }
      await fetchAiProvidersStatus()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Failed to save Ollama configuration' })
    } finally {
      setIsSavingOllamaConfig(false)
    }
  }

  // Test Ollama Local AI Connection
  const testOllamaConnection = async () => {
    if (!token) return
    setIsTestingOllama(true)
    setOllamaTestResult(null)
    try {
      const res = await apiFetch('/api/ollama/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          endpoint: ollamaInputEndpoint.trim() || 'http://127.0.0.1:11434',
          model: ollamaInputModel.trim() || 'qwen3:8b',
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok && data?.success && data?.status === 'CONNECTED') {
        setOllamaTestResult({
          tested: true,
          success: true,
          message: data.message || `Connected (${data.model || ollamaInputModel})`,
        })
        setOllamaStatus((prev) => ({ ...prev, connected: true, configured: true, model: data.model || prev.model }))
        setActionMessage({ type: 'success', text: data.message || 'Ollama Local AI connected successfully.' })
        await fetchAiProvidersStatus()
      } else {
        const detailMsg = classifyApiError(res, data, rawText, 'POST /api/ollama/test')
        setOllamaTestResult({ tested: true, success: false, message: detailMsg })
        setOllamaStatus((prev) => ({ ...prev, connected: false }))
        setActionMessage({ type: 'error', text: `Ollama Error: ${detailMsg}` })
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to test local Ollama connection'
      setOllamaTestResult({ tested: true, success: false, message: msg })
      setOllamaStatus((prev) => ({ ...prev, connected: false }))
      setActionMessage({ type: 'error', text: msg })
    } finally {
      setIsTestingOllama(false)
    }
  }

  // Save NVIDIA Nemotron 3 Ultra Configuration
  const saveNemotronConfig = async () => {
    if (!token || isSavingNemotronConfig) return
    setIsSavingNemotronConfig(true)
    setNemotronTestResult(null)
    try {
      const res = await apiFetch('/api/nemotron/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(nemotronInputKey.trim() ? { apiKey: nemotronInputKey.trim() } : {}),
          model: nemotronInputModel.trim() || 'nvidia/nemotron-3-ultra-550b-a55b',
          baseUrl: nemotronInputBaseUrl.trim() || 'https://integrate.api.nvidia.com/v1',
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (!res.ok || !data?.success) {
        throw new Error(classifyApiError(res, data, rawText, 'POST /api/nemotron/config'))
      }
      setNemotronInputKey('')
      setNemotronStatus((prev) => ({
        ...prev,
        configured: Boolean(data.isConfigured ?? true),
        model: data.model || nemotronInputModel,
        baseUrl: nemotronInputBaseUrl.trim() || prev.baseUrl,
        maskedKey: data.maskedKey || prev.maskedKey,
      }))
      setActionMessage({
        type: 'success',
        text: data.message || `NVIDIA Nemotron 3 Ultra configuration saved (${data.model || nemotronInputModel}).`,
      })
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('tnpsc-ai-provider-changed', { detail: { provider: 'nemotron', model: data.model || nemotronInputModel } }))
      }
      await fetchAiProvidersStatus()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Failed to save NVIDIA Nemotron configuration' })
    } finally {
      setIsSavingNemotronConfig(false)
    }
  }

  // Test NVIDIA Nemotron 3 Ultra Connection
  const testNemotronConnection = async () => {
    if (!token) return
    setIsTestingNemotron(true)
    setNemotronTestResult(null)
    try {
      const res = await apiFetch('/api/nemotron/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(nemotronInputKey.trim() ? { apiKey: nemotronInputKey.trim() } : {}),
          model: nemotronInputModel.trim() || 'nvidia/nemotron-3-ultra-550b-a55b',
          baseUrl: nemotronInputBaseUrl.trim() || 'https://integrate.api.nvidia.com/v1',
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok && data?.success && data?.status === 'CONNECTED') {
        setNemotronTestResult({
          tested: true,
          success: true,
          message: data.message || `Connected (${data.model || nemotronInputModel})`,
        })
        setNemotronStatus((prev) => ({ ...prev, connected: true, configured: true, model: data.model || prev.model }))
        setActionMessage({ type: 'success', text: data.message || 'NVIDIA Nemotron 3 Ultra connected successfully.' })
        await fetchAiProvidersStatus()
      } else {
        const detailMsg = classifyApiError(res, data, rawText, 'POST /api/nemotron/test')
        setNemotronTestResult({ tested: true, success: false, message: detailMsg })
        setNemotronStatus((prev) => ({ ...prev, connected: false }))
        setActionMessage({ type: 'error', text: `NVIDIA Nemotron Error: ${detailMsg}` })
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to test NVIDIA Nemotron connection'
      setNemotronTestResult({ tested: true, success: false, message: msg })
      setNemotronStatus((prev) => ({ ...prev, connected: false }))
      setActionMessage({ type: 'error', text: msg })
    } finally {
      setIsTestingNemotron(false)
    }
  }

  // Save Gemini Configuration (safe JSON parsing + duplicate-submit guard — never throws Unexpected end of JSON input)
  const saveGeminiConfig = async () => {
    if (!token || isSavingGeminiKey) return
    const trimmedKey = geminiInputKey.trim()
    const trimmedModel = geminiInputModel.trim()
    if (!trimmedKey && !trimmedModel) {
      setActionMessage({ type: 'error', text: 'Enter a Gemini API key or select a verified Gemini model before saving.' })
      return
    }
    setIsSavingGeminiKey(true)
    setGeminiTestResult(null)
    try {
      const res = await apiFetch('/api/gemini/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          apiKey: trimmedKey || undefined,
          model: trimmedModel || undefined,
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (!res.ok || !data?.success) {
        const errMsg = classifyApiError(res, data, rawText, 'POST /api/gemini/config')
        throw new Error(errMsg)
      }
      setGeminiStatus((prev) => ({
        ...prev,
        configured: Boolean(data.configured),
        model: data.model || trimmedModel || prev.model,
        maskedKey: data.maskedKey || prev.maskedKey,
      }))
      if (data.model) setGeminiInputModel(data.model)
      setGeminiInputKey('')
      setActionMessage({
        type: 'success',
        text: data.message || `Gemini configuration saved successfully (Model: ${data.model || trimmedModel}).`,
      })
      await fetchAiProvidersStatus()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Failed to save Gemini configuration' })
    } finally {
      setIsSavingGeminiKey(false)
    }
  }

  // Test Gemini Connection (safe JSON parsing + clear diagnostic categories)
  const testGeminiConnection = async () => {
    if (!token) return
    setIsTestingGemini(true)
    setGeminiTestResult(null)
    try {
      const res = await apiFetch('/api/gemini/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          apiKey: geminiInputKey.trim() || undefined,
          model: geminiInputModel.trim() || undefined,
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok && data?.success && data?.status === 'CONNECTED') {
        setGeminiTestResult({
          tested: true,
          success: true,
          message: `Connection Successful (${data.model || geminiInputModel})`,
        })
        setGeminiStatus((prev) => ({ ...prev, connected: true, model: data.model || prev.model }))
        setActionMessage({
          type: 'success',
          text: data.message || `Connection Successful: Verified with Google Gemini model ${data.model || geminiInputModel}.`,
        })
      } else {
        const errCode = String(data?.error?.code || data?.errorType || '').toLowerCase()
        const categoryLabel =
          errCode.includes('invalid_api_key') || errCode.includes('missing_api_key')
            ? 'Invalid API Key'
            : errCode.includes('quota')
            ? 'Billing or Quota Issue'
            : errCode.includes('model')
            ? 'Unsupported Model'
            : errCode.includes('network')
            ? 'Network Error'
            : res.status >= 500 || !rawText
            ? 'Backend Error'
            : 'Connection Failed'
        const detailMsg = classifyApiError(res, data, rawText, 'POST /api/gemini/test')
        setGeminiTestResult({
          tested: true,
          success: false,
          message: `${categoryLabel}: ${detailMsg}`,
        })
        setGeminiStatus((prev) => ({ ...prev, connected: false }))
        setActionMessage({ type: 'error', text: `Gemini ${categoryLabel}: ${detailMsg}` })
      }
    } catch (err: any) {
      const msg = err?.message || 'Network error during Gemini test'
      setGeminiTestResult({
        tested: true,
        success: false,
        message: `Network Error: ${msg}`,
      })
      setGeminiStatus((prev) => ({ ...prev, connected: false }))
      setActionMessage({ type: 'error', text: `Gemini Network Error: ${msg}` })
    } finally {
      setIsTestingGemini(false)
    }
  }

  // Prompt Management functions
  const fetchPromptsForProvider = useCallback(async (provider: 'claude' | 'gemini' | 'ollama' | 'nemotron', type: string) => {
    setIsLoadingPrompts(true)
    try {
      const [promptsRes, historyRes] = await Promise.all([
        apiFetch(`/api/ai/prompts?provider=${provider}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }),
        apiFetch(`/api/ai/prompts?provider=${provider}&promptType=${type}&history=true`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }),
      ])

      if (promptsRes.ok) {
        const pData = await promptsRes.json()
        const match = (pData.prompts || []).find((p: any) => p.promptType === type)
        if (match) {
          setPromptContent(match.content)
          setPromptVersion(match.version || 1)
        }
      }

      if (historyRes.ok) {
        const hData = await historyRes.json()
        setPromptHistoryList(hData.versions || [])
      }
    } catch (e) {
      console.warn('Failed to load prompts:', e)
    } finally {
      setIsLoadingPrompts(false)
    }
  }, [token])

  const handleSavePrompt = async () => {
    if (!token || !promptContent.trim()) return
    setIsSavingPrompt(true)
    try {
      const res = await apiFetch('/api/ai/prompts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          provider: promptProvider,
          promptType: selectedPromptType,
          content: promptContent,
          title: selectedPromptType,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Failed to save prompt')
      setActionMessage({ type: 'success', text: `Prompt updated to version ${data.prompt?.version} for ${promptProvider.toUpperCase()}.` })
      fetchPromptsForProvider(promptProvider, selectedPromptType)
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to save prompt' })
    } finally {
      setIsSavingPrompt(false)
    }
  }

  const handleRestorePromptVersion = async (targetVersion: number) => {
    if (!token) return
    setIsRestoringPrompt(true)
    try {
      const res = await apiFetch('/api/ai/prompts/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          provider: promptProvider,
          promptType: selectedPromptType,
          version: targetVersion,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Failed to restore prompt version')
      setActionMessage({ type: 'success', text: `Restored version ${targetVersion} for ${promptProvider.toUpperCase()}.` })
      fetchPromptsForProvider(promptProvider, selectedPromptType)
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to restore prompt' })
    } finally {
      setIsRestoringPrompt(false)
    }
  }

  // Generation History functions
  const fetchAiHistory = useCallback(async (providerFilter: 'all' | 'claude' | 'gemini' | 'ollama' | 'nemotron') => {
    setIsLoadingAiHistory(true)
    try {
      const param = providerFilter !== 'all' ? `?provider=${providerFilter}&limit=25` : '?limit=25'
      const res = await apiFetch(`/api/ai/history${param}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (res.ok) {
        const data = await res.json()
        setAiHistoryLogs(data.logs || [])
      }
    } catch (e) {
      console.warn('Failed to load AI history:', e)
    } finally {
      setIsLoadingAiHistory(false)
    }
  }, [token])

  // Google Drive Multi-selection & Bulk Delete Handlers
  const handleToggleSelectDriveMaterial = (id: number) => {
    setSelectedDriveMaterialIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAllDriveMaterials = () => {
    if (selectedDriveMaterialIds.size === driveMaterials.length && driveMaterials.length > 0) {
      setSelectedDriveMaterialIds(new Set())
    } else {
      setSelectedDriveMaterialIds(new Set(driveMaterials.map((m) => m.id)))
    }
  }

  const handleDeleteSelectedDriveMaterials = async () => {
    if (selectedDriveMaterialIds.size === 0) return
    setIsDeletingDriveBatch(true)
    try {
      const res = await apiFetch('/api/drive/bulk-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ids: Array.from(selectedDriveMaterialIds),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Bulk delete failed')
      setActionMessage({
        type: 'success',
        text: `Successfully deleted ${data.deletedCount ?? selectedDriveMaterialIds.size} PDF textbook(s) from Google Drive and database.`,
      })
      setSelectedDriveMaterialIds(new Set())
      setShowDeleteSelectedDriveModal(false)
      fetchDriveMaterials()
      fetchExtractionOverview()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Bulk delete failed' })
    } finally {
      setIsDeletingDriveBatch(false)
    }
  }

  const handleDeleteAllDriveMaterials = async () => {
    setIsDeletingDriveBatch(true)
    try {
      const res = await apiFetch('/api/drive/bulk-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          deleteAll: true,
          group: driveGroupFilter,
          standard: driveStandardFilter,
          subject: driveSubjectFilter,
          term: driveTermFilter,
          search: driveSearch,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Delete all failed')
      setActionMessage({
        type: 'success',
        text: `Successfully deleted all ${data.deletedCount ?? driveMaterials.length} filtered PDF textbook(s) from Google Drive and database.`,
      })
      setSelectedDriveMaterialIds(new Set())
      setShowDeleteAllDriveModal(false)
      fetchDriveMaterials()
      fetchExtractionOverview()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Delete all failed' })
    } finally {
      setIsDeletingDriveBatch(false)
    }
  }

  // Resumable Direct Upload to Google Drive (Chunked, CORS-bound, Zero Serverless Limits)
  const handleStartDriveUpload = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!driveFile) {
      setDriveUploadError('Please select a PDF document to upload.')
      return
    }
    if (driveFile.type !== 'application/pdf' && !driveFile.name.toLowerCase().endsWith('.pdf')) {
      setDriveUploadError('Invalid file type: Only PDF documents (.pdf) are permitted.')
      return
    }

    setIsDriveUploading(true)
    setDriveUploadError(null)
    setDriveUploadProgress(5)
    setDriveUploadStep('Authorizing and creating Google Drive resumable session...')

    try {
      const finalTitle = driveUploadTitle.trim() || driveFile.name.replace(/\.pdf$/i, '')
      const initRes = await apiFetch('/api/drive/upload/initiate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fileName: `${finalTitle}.pdf`,
          originalFileName: driveFile.name,
          fileSize: driveFile.size,
          mimeType: 'application/pdf',
          origin: window.location.origin, // Explicitly pass current browser origin for Google Drive CORS binding
          group: driveSyllabusCascade.effectiveGroupId,
          subject: driveSyllabusCascade.selectedSubjectObj?.name || 'General Studies',
          standard: driveSyllabusCascade.currentClassId,
          term: driveUploadTerm,
          unit: driveSyllabusCascade.currentUnitId,
          lesson: driveSyllabusCascade.currentLessonTitle,
          lessonId: driveSyllabusCascade.selectedLessonObj?.id,
        }),
      })

      const initData = await initRes.json()
      if (!initRes.ok || !initData.data?.uploadUrl) {
        throw new Error(initData.message || 'Failed to initiate Google Drive upload session.')
      }

      const { uploadUrl, trackingId } = initData.data
      setDriveUploadProgress(15)
      setDriveUploadStep(`Preparing direct streaming for ${(driveFile.size / (1024 * 1024)).toFixed(1)} MB...`)

      // Stream file directly to Google Drive via 5 MB chunks with resume & retry
      const CHUNK_SIZE = 5 * 1024 * 1024 // 5 MB chunks (aligned with 256 KiB Google requirement)
      const totalSize = driveFile.size
      const totalChunks = Math.ceil(totalSize / CHUNK_SIZE)
      let currentOffset = 0
      let googleDriveFileId = ''

      while (currentOffset < totalSize) {
        const chunkIndex = Math.floor(currentOffset / CHUNK_SIZE)
        const chunkEnd = Math.min(currentOffset + CHUNK_SIZE - 1, totalSize - 1)
        const chunkBlob = driveFile.slice(currentOffset, chunkEnd + 1)
        const contentRange = `bytes ${currentOffset}-${chunkEnd}/${totalSize}`

        let chunkAttempt = 0
        const maxAttempts = 3
        let chunkDone = false

        while (chunkAttempt < maxAttempts && !chunkDone) {
          chunkAttempt++
          try {
            const chunkResult = await new Promise<{ status: number; range?: string; fileId?: string }>(
              (resolve, reject) => {
                const xhr = new XMLHttpRequest()
                xhr.open('PUT', uploadUrl, true)
                // Set only Content-Range and Content-Type. Do not set Authorization to avoid CORS rejection.
                xhr.setRequestHeader('Content-Range', contentRange)
                xhr.setRequestHeader('Content-Type', 'application/pdf')

                xhr.upload.onprogress = (evt) => {
                  if (evt.lengthComputable) {
                    const loadedBytes = currentOffset + evt.loaded
                    const pct = Math.min(95, Math.round(15 + (loadedBytes / totalSize) * 80))
                    setDriveUploadProgress(pct)
                    const loadedMb = (loadedBytes / (1024 * 1024)).toFixed(1)
                    const totalMb = (totalSize / (1024 * 1024)).toFixed(1)
                    setDriveUploadStep(
                      `Uploading: ${loadedMb} MB of ${totalMb} MB (${pct}%) [Chunk ${chunkIndex + 1}/${totalChunks}]`
                    )
                  }
                }

                xhr.onload = () => {
                  if (xhr.status === 308) {
                    // 308 Resume Incomplete = chunk received successfully
                    const rangeHeader = xhr.getResponseHeader('Range')
                    resolve({ status: 308, range: rangeHeader || undefined })
                  } else if (xhr.status === 200 || xhr.status === 201) {
                    // Upload completed!
                    try {
                      const data = JSON.parse(xhr.responseText || '{}')
                      resolve({ status: xhr.status, fileId: data.id })
                    } catch {
                      resolve({ status: xhr.status })
                    }
                  } else {
                    reject(
                      new Error(
                        `Google Drive returned HTTP ${xhr.status} (${xhr.statusText}): ${xhr.responseText || 'Upload rejected'}`
                      )
                    )
                  }
                }

                xhr.onerror = () => {
                  reject(
                    new Error(
                      `Network / CORS error during Google Drive upload (Chunk ${chunkIndex + 1}/${totalChunks}). ` +
                      `Please check your internet connection, or verify in Google Cloud Console that "${window.location.origin}" is added to Authorized JavaScript origins for your OAuth 2.0 Client ID.`
                    )
                  )
                }

                xhr.ontimeout = () => {
                  reject(new Error(`Upload chunk ${chunkIndex + 1} timed out. Retrying...`))
                }

                // 2 minute timeout per chunk
                xhr.timeout = 120000
                xhr.send(chunkBlob)
              }
            )

            if (chunkResult.status === 308) {
              chunkDone = true
              if (chunkResult.range) {
                const match = chunkResult.range.match(/bytes=0-(\d+)/)
                if (match && match[1]) {
                  currentOffset = parseInt(match[1], 10) + 1
                } else {
                  currentOffset = chunkEnd + 1
                }
              } else {
                currentOffset = chunkEnd + 1
              }
            } else if (chunkResult.status === 200 || chunkResult.status === 201) {
              chunkDone = true
              googleDriveFileId = chunkResult.fileId || ''
              currentOffset = totalSize
            }
          } catch (chunkErr: any) {
            console.warn(`Chunk ${chunkIndex + 1} attempt ${chunkAttempt} failed:`, chunkErr.message)
            if (chunkAttempt >= maxAttempts) {
              throw chunkErr
            }
            // Exponential backoff wait
            await new Promise((r) => setTimeout(r, 1000 * chunkAttempt))

            // Query Google Drive for the current byte offset
            try {
              const checkRes = await fetch(uploadUrl, {
                method: 'PUT',
                headers: {
                  'Content-Range': `bytes */${totalSize}`,
                },
              })
              if (checkRes.status === 308) {
                const range = checkRes.headers.get('Range')
                if (range) {
                  const match = range.match(/bytes=0-(\d+)/)
                  if (match && match[1]) {
                    currentOffset = parseInt(match[1], 10) + 1
                    console.log(`Resuming upload from confirmed offset: ${currentOffset}`)
                  }
                }
              } else if (checkRes.status === 200 || checkRes.status === 201) {
                const checkData = await checkRes.json().catch(() => ({}))
                googleDriveFileId = checkData.id || ''
                currentOffset = totalSize
                chunkDone = true
              }
            } catch {
              // resume probe failed, will retry chunk directly
            }
          }
        }
      }

      if (!googleDriveFileId) {
        throw new Error('Google Drive upload finished but did not return a valid file ID.')
      }

      setDriveUploadProgress(96)
      setDriveUploadStep('Verifying file in Google Drive & registering in database...')

      const completeRes = await apiFetch('/api/drive/upload/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          trackingId,
          googleDriveFileId,
        }),
      })

      const completeData = await completeRes.json()
      if (!completeRes.ok) {
        throw new Error(completeData.message || 'Failed to register completed upload.')
      }

      setDriveUploadProgress(100)
      setDriveUploadStep('Upload and verification complete!')
      setActionMessage({
        type: 'success',
        text: `PDF "${finalTitle}" (${(driveFile.size / (1024 * 1024)).toFixed(1)} MB) successfully uploaded directly to Google Drive!`,
      })
      setIsDriveUploadModalOpen(false)
      setDriveFile(null)
      setDriveUploadTitle('')
      fetchDriveMaterials()
    } catch (err: any) {
      console.error('Google Drive upload error:', err)
      setDriveUploadError(err.message || 'Failed to upload PDF')
    } finally {
      setIsDriveUploading(false)
    }
  }

  // Delete Drive Material
  const handleDeleteDriveMaterial = async (id: number) => {
    setIsDeletingDriveMaterial(true)
    try {
      const res = await apiFetch(`/api/drive/materials/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Delete failed')
      setActionMessage({ type: 'success', text: data.message || 'PDF material permanently deleted from Google Drive and database.' })
      setDeletingDriveMaterial(null)
      fetchDriveMaterials()
      fetchExtractionOverview()
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Delete failed' })
    } finally {
      setIsDeletingDriveMaterial(false)
    }
  }

  // Handle OAuth callback query parameters and initial Google Drive check
  useEffect(() => {
    checkDriveStatus()
    fetchDriveMaterials()
    fetchAiProvidersStatus()

    const urlParams = new URLSearchParams(window.location.search)
    if (urlParams.get('gdrive') === 'connected' || urlParams.get('drive_status') === 'connected') {
      const email = urlParams.get('email')
      setIsConnectingDrive(false)
      setDriveConnectionError(null)
      setActionMessage({
        type: 'success',
        text: `Google Drive account successfully connected! ${email ? `(${email})` : ''}`,
      })
      setAdminSection('gdrive')
      window.history.replaceState({}, document.title, window.location.pathname)
      // Immediately refresh status and materials list
      checkDriveStatus()
      fetchDriveMaterials()
    } else if (urlParams.get('gdrive_error') || urlParams.get('drive_error')) {
      const err = urlParams.get('gdrive_error') || urlParams.get('drive_error') || 'Unknown OAuth error'
      setIsConnectingDrive(false)
      setDriveConnectionError(err)
      setActionMessage({
        type: 'error',
        text: `Google Drive connection failed: ${err}`,
      })
      setAdminSection('gdrive')
      window.history.replaceState({}, document.title, window.location.pathname)
    }
  }, [checkDriveStatus, fetchDriveMaterials, setAdminSection])

  // Fetch All Global Metrics for Question Bank, Textbooks, and Study Notes
  const fetchAllMetrics = useCallback(async () => {
    try {
      const authHeader: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {}
      const [qRes, tRes, nRes] = await Promise.all([
        apiFetch(`/api/questions/metrics?target_system=${targetSystemFilter}`, { headers: authHeader }).catch(() => null),
        apiFetch('/api/textbooks/metrics', { headers: authHeader }).catch(() => null),
        apiFetch('/api/notes/metrics', { headers: authHeader }).catch(() => null),
      ])

      if (qRes && qRes.ok) {
        const qData = await qRes.json()
        if (qData.metrics) setMetrics(qData.metrics)
      }
      if (tRes && tRes.ok) {
        const tData = await tRes.json()
        if (!tData.driveConnected || tData.countsVisible === false) {
          setTextbookMetrics({ totalTextbooks: 0, stagingCount: 0, publishedCount: 0, classesCovered: 0 })
        } else if (tData.metrics) {
          setTextbookMetrics(tData.metrics)
        }
      }
      if (nRes && nRes.ok) {
        const nData = await nRes.json()
        if (nData.metrics) setNotesMetrics(nData.metrics)
      }
    } catch (e) {
      console.warn('Failed to fetch initial metrics:', e)
    }
  }, [token, targetSystemFilter])

  const handleOpenStudentPreview = useCallback(() => {
    startStudentPreview('preview_admin_token', {
      id: 999999,
      fullName: adminUser?.name || 'Administrator',
      email: adminUser?.username ? `${adminUser.username}@admin.local` : 'admin@tnpsc.local',
      targetGroup: 'group4',
      isPreview: true,
    })
    navigate('/dashboard')
  }, [startStudentPreview, adminUser, navigate])

  // Trigger data fetching on route navigation
  useEffect(() => {
    if (token) {
      if (rawPath === '/admin/textbook-management') {
        fetchTextbooks()
      } else if (rawPath === '/admin/study-notes') {
        fetchNotes()
      } else if (rawPath === '/admin/google-drive') {
        fetchDriveMaterials()
        checkDriveStatus()
      } else if (rawPath === '/admin/ai-private-hub') {
        fetchAiProvidersStatus()
        fetchPromptsForProvider(promptProvider, selectedPromptType)
        fetchAiHistory(historyProviderFilter)
      }
    }
  }, [rawPath, token, fetchTextbooks, fetchNotes, fetchDriveMaterials, checkDriveStatus, fetchAiProvidersStatus, fetchPromptsForProvider, promptProvider, selectedPromptType, fetchAiHistory, historyProviderFilter])

  // Master Syllabus Automatic Synchronization across all modules
  useEffect(() => {
    const unsub = dynamicSyllabusService.subscribe(() => {
      fetchAllMetrics()
      if (rawPath === '/admin/study-notes') {
        fetchNotes()
      } else if (rawPath === '/admin/question-bank') {
        fetchQuestions()
      }
    })
    return unsub
  }, [fetchAllMetrics, fetchNotes, fetchQuestions, rawPath])

  useEffect(() => {
    if (token) {
      fetchAllMetrics()
      if (isClaude) {
        fetchAiProvidersStatus()
        fetchPromptsForProvider(promptProvider, selectedPromptType)
        fetchAiHistory(historyProviderFilter)
      }
    }
  }, [fetchAllMetrics, token, adminSection, fetchAiProvidersStatus, fetchPromptsForProvider, promptProvider, selectedPromptType, fetchAiHistory, historyProviderFilter])

  // Poll active processing jobs silently without triggering table loading flicker
  const hasActiveProcessingTextbooks = useMemo(
    () => textbooksList.some((t) => t.status === 'processing' || t.status === 'uploaded'),
    [textbooksList]
  )

  useEffect(() => {
    if (rawPath !== '/admin/textbook-management' || !hasActiveProcessingTextbooks || !token) return

    const interval = setInterval(() => {
      fetchTextbooks(true)
    }, 5000)

    return () => clearInterval(interval)
  }, [rawPath, hasActiveProcessingTextbooks, token, fetchTextbooks])

  // Cascading Handlers for Textbook Upload Modal (Samacheer Kalvi Catalog)
  const handleTbStandardChange = (newStd: StandardId) => {
    setTbStandard(newStd)
    const newSubjects = getSubjectsForStandard(newStd)
    const subjectStillValid = newSubjects.some(
      (s) => s.name.toLowerCase() === tbSubject.toLowerCase()
    )
    const effectiveSubject = subjectStillValid ? tbSubject : newSubjects[0].name
    if (!subjectStillValid) {
      setTbSubject(effectiveSubject)
    }

    const newMediums = getAllowedMediums(newStd, effectiveSubject)
    const mediumStillValid = newMediums.includes(tbMedium)
    const effectiveMedium = mediumStillValid ? tbMedium : newMediums[0]
    if (!mediumStillValid) {
      setTbMedium(effectiveMedium)
    }

    const newTerms = getAllowedTerms(newStd, effectiveSubject)
    const termStillValid = newTerms.includes(tbTerm)
    const effectiveTerm = termStillValid ? tbTerm : newTerms[0]
    if (!termStillValid) {
      setTbTerm(effectiveTerm)
    }

    if (!tbIsCustomBookName) {
      setTbBookName(
        generateSamacheerBookName({
          standard: newStd,
          subject: effectiveSubject,
          medium: effectiveMedium,
          term: effectiveTerm,
        })
      )
    }
  }

  const handleTbSubjectChange = (newSubjectName: string) => {
    setTbSubject(newSubjectName)

    const newMediums = getAllowedMediums(tbStandard, newSubjectName)
    const mediumStillValid = newMediums.includes(tbMedium)
    const effectiveMedium = mediumStillValid ? tbMedium : newMediums[0]
    if (!mediumStillValid) {
      setTbMedium(effectiveMedium)
    }

    const newTerms = getAllowedTerms(tbStandard, newSubjectName)
    const termStillValid = newTerms.includes(tbTerm)
    const effectiveTerm = termStillValid ? tbTerm : newTerms[0]
    if (!termStillValid) {
      setTbTerm(effectiveTerm)
    }

    if (!tbIsCustomBookName) {
      setTbBookName(
        generateSamacheerBookName({
          standard: tbStandard,
          subject: newSubjectName,
          medium: effectiveMedium,
          term: effectiveTerm,
        })
      )
    }
  }

  const handleTbMediumChange = (newMedium: TextbookMedium) => {
    setTbMedium(newMedium)
    if (!tbIsCustomBookName) {
      setTbBookName(
        generateSamacheerBookName({
          standard: tbStandard,
          subject: tbSubject,
          medium: newMedium,
          term: tbTerm,
        })
      )
    }
  }

  const handleTbTermChange = (newTerm: string) => {
    setTbTerm(newTerm)
    if (!tbIsCustomBookName) {
      setTbBookName(
        generateSamacheerBookName({
          standard: tbStandard,
          subject: tbSubject,
          medium: tbMedium,
          term: newTerm,
        })
      )
    }
  }

  const handleTbGroupChange = (newGroup: TnpscGroupId) => {
    setTbGroup(newGroup)
  }

  const handleResetToAutoBookName = () => {
    const auto = generateSamacheerBookName({
      standard: tbStandard,
      subject: tbSubject,
      medium: tbMedium,
      term: tbTerm,
    })
    setTbBookName(auto)
    setTbIsCustomBookName(false)
  }

  // Upload or Replace Textbook
  const handleUploadTextbook = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!token) {
      setTbUploadError('Unauthorized (401): Admin authentication token is missing. Please sign in again.')
      return
    }
    if (!tbFile) {
      setTbUploadError('Please select a valid PDF textbook file.')
      return
    }
    if (!tbBookName.trim()) {
      setTbUploadError('Please enter the Textbook Name.')
      return
    }
    if (!tbSubject.trim()) {
      setTbUploadError('Please select a Subject.')
      return
    }
    if (!tbFile.name.toLowerCase().endsWith('.pdf') && tbFile.type !== 'application/pdf') {
      setTbUploadError('Bad Request (400): Only PDF files (.pdf) are supported.')
      return
    }
    if (tbFile.size > 100 * 1024 * 1024) {
      setTbUploadError('Payload Too Large (413): File size exceeds the 100 MB application upload limit.')
      return
    }

    setTbUploading(true)
    setTbUploadProgress(10)
    setTbUploadError(null)

    try {
      const effectiveReplaceId = replacingTextbookId || tbDuplicateInDb?.id || null
      const shouldReplace = !!effectiveReplaceId

      // Check Google Drive connection so large PDFs upload directly to Drive (bypassing Vercel 4.5MB limit)
      let isDriveConnected = Boolean(driveStatus?.connected)
      if (!isDriveConnected) {
        try {
          const stRes = await apiFetch('/api/drive/status')
          const stJson = await stRes.json()
          isDriveConnected = Boolean(stJson?.data?.connected)
          if (stJson?.data) setDriveStatus(stJson.data)
        } catch {
          // ignore status check failure
        }
      }

      if (isDriveConnected) {
        const cleanFileName = tbBookName.trim().toLowerCase().endsWith('.pdf')
          ? tbBookName.trim()
          : `${tbBookName.trim()}.pdf`
        const parsedStandardNum = parseInt(String(tbStandard).replace(/\D/g, ''), 10) || 6
        const parsedUnitNum = tbUnit.trim() ? parseInt(tbUnit.trim(), 10) : 1

        // 1. Initiate Google Drive resumable upload session
        const initRes = await apiFetch('/api/drive/upload/initiate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            fileName: cleanFileName,
            originalFileName: tbFile.name,
            fileSize: tbFile.size,
            mimeType: 'application/pdf',
            group: tbGroup,
            subject: tbSubject.trim(),
            standard: parsedStandardNum,
            medium: tbMedium,
            term: tbTerm,
            unit: isNaN(parsedUnitNum) ? 1 : parsedUnitNum,
            lesson: tbLesson.trim() || undefined,
            origin: window.location.origin,
          }),
        })
        const { data: initJson, rawText: initRaw } = await parseApiResponse(initRes)
        if (!initRes.ok || initJson?.status !== 'success' || !initJson?.data?.uploadUrl) {
          const errMsg = classifyApiError(initRes, initJson, initRaw, 'POST /api/drive/upload/initiate')
          setTbUploadError(errMsg)
          showToast('error', errMsg)
          return
        }

        const { uploadUrl, trackingId } = initJson.data
        setTbUploadProgress(25)

        // 2. Stream PDF directly to Google Drive via XHR with progress
        const googleDriveFileId: string = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          xhr.open('PUT', uploadUrl, true)
          xhr.setRequestHeader('Content-Type', 'application/pdf')
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable) {
              const pct = 25 + Math.round((evt.loaded / evt.total) * 60)
              setTbUploadProgress(Math.min(85, pct))
            }
          }
          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
              try {
                const parsed = JSON.parse(xhr.responseText || '{}')
                if (parsed?.id) {
                  resolve(parsed.id)
                  return
                }
              } catch {}
              reject(new Error('Google Drive upload completed, but file ID was missing from response.'))
            } else {
              reject(new Error(`Google Drive upload failed (HTTP ${xhr.status}): ${xhr.responseText?.slice(0, 180) || 'Unknown error'}`))
            }
          }
          xhr.onerror = () => reject(new Error('Network/CORS error while uploading PDF directly to Google Drive.'))
          xhr.send(tbFile)
        })

        setTbUploadProgress(90)

        // 3. Complete upload & sync Google Drive + Textbooks table in PostgreSQL
        const completeRes = await apiFetch('/api/drive/upload/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            trackingId,
            googleDriveFileId,
            replaceId: effectiveReplaceId || undefined,
            bookName: tbBookName.trim(),
            medium: tbMedium,
            unit: tbUnit.trim() ? parseInt(tbUnit.trim(), 10) : undefined,
            lesson: tbLesson.trim() || undefined,
          }),
        })
        const { data: compJson, rawText: compRaw } = await parseApiResponse(completeRes)
        setTbUploadProgress(100)

        if (!completeRes.ok || compJson?.status !== 'success') {
          const errMsg = classifyApiError(completeRes, compJson, compRaw, 'POST /api/drive/upload/complete')
          setTbUploadError(errMsg)
          showToast('error', errMsg)
          return
        }

        showToast(
          'success',
          effectiveReplaceId
            ? `Textbook replaced and synced to Google Drive (${cleanFileName}).`
            : `Textbook uploaded to Google Drive and synced to Textbook Management!`
        )
        setIsUploadTextbookModalOpen(false)
        setReplacingTextbookId(null)
        setTbFile(null)
        setTbUnit('')
        setTbLesson('')
        setTbUploadProgress(0)
        setTbIsCustomBookName(false)
        fetchTextbooks()
        fetchDriveMaterials()
        return
      }

      // Fallback when Google Drive is not connected (local dev / small files <= 4MB)
      if (tbFile.size > 4.2 * 1024 * 1024 && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
        const msg = 'Google Drive is not connected. Please connect Google Drive first to upload PDFs larger than 4 MB on Vercel.'
        setTbUploadError(msg)
        showToast('error', msg)
        return
      }

      const formData = new FormData()
      formData.append('group', tbGroup)
      formData.append('standard', tbStandard)
      formData.append('subject', tbSubject.trim())
      formData.append('medium', tbMedium)
      formData.append('term', tbTerm)
      if (tbUnit.trim()) formData.append('unit', tbUnit.trim())
      if (tbLesson.trim()) formData.append('lesson', tbLesson.trim())
      formData.append('bookName', tbBookName.trim())

      formData.append('replace', shouldReplace ? 'true' : 'false')
      if (effectiveReplaceId) {
        formData.append('replaceId', String(effectiveReplaceId))
      }
      formData.append('pdf', tbFile)

      setTbUploadProgress(45)

      const res = await apiFetch('/api/textbooks/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
        },
        body: formData,
        cache: 'no-store',
        timeoutMs: 180000,
      })

      const { data, rawText } = await parseApiResponse(res)
      setTbUploadProgress(100)

      if (res.status === 409) {
        if (data?.existingId) {
          setReplacingTextbookId(Number(data.existingId))
        }
        setTbUploadError(
          data?.message ||
            'Conflict (409): A textbook with this specification already exists. Click "Replace & Reprocess" below to confirm overwriting it.'
        )
        return
      }

      if (res.status === 304 || !res.ok || !data?.data?.id || data?.data?.status === 'failed') {
        const errMsg = classifyApiError(res, data, rawText, 'POST /api/textbooks/upload')
        setTbUploadError(errMsg)
        showToast('error', errMsg)
        return
      }

      const isAlreadyCompleted = data?.data?.status === 'completed'
      const successMsg = effectiveReplaceId
        ? isAlreadyCompleted
          ? `Textbook replaced and indexed (${data.data.pageCount || 0} pages).`
          : 'Textbook replaced successfully. Background indexing started.'
        : isAlreadyCompleted
          ? `Textbook uploaded and indexed (${data.data.pageCount || 0} pages).`
          : 'Textbook uploaded successfully. Background indexing started.'

      showToast('success', successMsg)
      setIsUploadTextbookModalOpen(false)
      setReplacingTextbookId(null)
      setTbFile(null)
      setTbUnit('')
      setTbLesson('')
      setTbUploadProgress(0)
      setTbIsCustomBookName(false)
      fetchTextbooks()
    } catch (err: any) {
      console.error('Textbook upload error:', err)
      const friendlyError = await classifyFetchFailure(err, {
        endpointLabel: 'POST /api/textbooks/upload',
        uploadFileSizeBytes: tbFile.size,
      })
      setTbUploadError(friendlyError)
      showToast('error', friendlyError)
    } finally {
      setTbUploading(false)
    }
  }

  // Delete Textbook
  const handleDeleteTextbook = async () => {
    if (!token || !deletingTextbook) return
    setIsDeletingTextbook(true)
    try {
      const res = await apiFetch(`/api/textbooks/${deletingTextbook.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok) {
        showToast('success', data?.message || `Textbook "${deletingTextbook.bookName}" deleted successfully`)
        setDeletingTextbook(null)
        fetchTextbooks()
      } else {
        showToast('error', classifyApiError(res, data, rawText, `DELETE /api/textbooks/${deletingTextbook.id}`))
      }
    } catch (err: any) {
      const friendlyError = await classifyFetchFailure(err, {
        endpointLabel: `DELETE /api/textbooks/${deletingTextbook.id}`,
      })
      showToast('error', friendlyError)
    } finally {
      setIsDeletingTextbook(false)
    }
  }

  // Bulk Delete Selected Textbooks
  const handleDeleteSelectedTextbooks = async () => {
    if (!token || selectedTextbookIds.size === 0 || isDeletingTextbookBatch) return
    setIsDeletingTextbookBatch(true)
    try {
      const idsArray = Array.from(selectedTextbookIds)
      const res = await apiFetch('/api/textbooks', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ids: idsArray }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok) {
        showToast(
          'success',
          data?.message || `Successfully deleted ${data?.deletedCount || idsArray.length} selected textbook(s).`
        )
        setSelectedTextbookIds(new Set())
        setShowDeleteSelectedTextbooksModal(false)
        fetchTextbooks()
        fetchDriveMaterials()
      } else {
        showToast('error', classifyApiError(res, data, rawText, 'DELETE /api/textbooks'))
      }
    } catch (err: any) {
      const friendlyError = await classifyFetchFailure(err, {
        endpointLabel: 'DELETE /api/textbooks',
      })
      showToast('error', friendlyError)
    } finally {
      setIsDeletingTextbookBatch(false)
    }
  }

  // Delete All Textbooks in Current Filtered View
  const handleDeleteAllTextbooks = async () => {
    if (!token || filteredTextbooks.length === 0 || isDeletingTextbookBatch) return
    setIsDeletingTextbookBatch(true)
    try {
      const res = await apiFetch('/api/textbooks', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          deleteAll: true,
          groupId: textbookGroupFilter,
          standard: textbookStandardFilter,
          subject: textbookSubjectFilter,
          medium: textbookMediumFilter,
          status: textbookStatusFilter,
          search: textbookSearch,
        }),
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok) {
        showToast(
          'success',
          data?.message ||
            `Successfully deleted all ${data?.deletedCount || filteredTextbooks.length} textbook(s) in current filtered view.`
        )
        setSelectedTextbookIds(new Set())
        setShowDeleteAllTextbooksModal(false)
        fetchTextbooks()
        fetchDriveMaterials()
      } else {
        showToast('error', classifyApiError(res, data, rawText, 'DELETE /api/textbooks (deleteAll)'))
      }
    } catch (err: any) {
      const friendlyError = await classifyFetchFailure(err, {
        endpointLabel: 'DELETE /api/textbooks (deleteAll)',
      })
      showToast('error', friendlyError)
    } finally {
      setIsDeletingTextbookBatch(false)
    }
  }

  // Reprocess Textbook
  const handleReprocessTextbook = async (tb: TextbookItem) => {
    if (!token) return
    try {
      const res = await apiFetch(`/api/textbooks/${tb.id}/reprocess`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 120000,
      })
      const { data, rawText } = await parseApiResponse(res)
      if (res.ok) {
        showToast('success', data?.message || `Reprocessing queued for "${tb.bookName}"`)
        fetchTextbooks()
      } else {
        showToast('error', classifyApiError(res, data, rawText, `POST /api/textbooks/${tb.id}/reprocess`))
      }
    } catch (err: any) {
      const friendlyError = await classifyFetchFailure(err, {
        endpointLabel: `POST /api/textbooks/${tb.id}/reprocess`,
      })
      showToast('error', friendlyError)
    }
  }

  // View Textbook Details & Sample Excerpts
  const handleViewTextbookDetails = async (tb: TextbookItem) => {
    setSelectedTextbookDetail(tb)
    setIsLoadingExcerpts(true)
    setTextbookExcerpts([])
    try {
      const res = await apiFetch(`/api/textbooks/search-content?textbookId=${tb.id}&standard=${encodeURIComponent(String(tb.standard))}&subject=${encodeURIComponent(tb.subject)}&medium=${encodeURIComponent(tb.medium)}&limit=10`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const { data } = await parseApiResponse(res)
      const excerpts = Array.isArray(data?.data) ? data.data : data?.data?.chunks
      if (res.ok && data?.status === 'success' && Array.isArray(excerpts)) {
        setTextbookExcerpts(excerpts)
      }
    } catch (e) {
      console.warn('Failed to load excerpts:', e)
    } finally {
      setIsLoadingExcerpts(false)
    }
  }

  useEffect(() => {
    if (!isQuestions) return
    fetchQuestions()
  }, [isQuestions, fetchQuestions])

  useEffect(() => {
    if (!isNotes) return
    fetchNotes()
  }, [isNotes, fetchNotes])

  useEffect(() => {
    setSelectedQuestionIds(new Set())
  }, [
    debouncedSearchQuery,
    groupFilter,
    subjectFilter,
    standardFilter,
    unitFilter,
    lessonFilter,
    qbLessonId,
    statusFilter,
    difficultyFilter,
    targetSystemFilter,
    page,
  ])

  useEffect(() => {
    setSelectedNoteIds(new Set())
  }, [notesGroupFilter, notesStatusFilter, notesLanguageFilter])

  const showToast = (type: 'success' | 'error', text: string) => {
    setActionMessage({ type, text })
    setTimeout(() => setActionMessage(null), 5000)
  }

  const toggleSelectQuestion = (id: number) => {
    setSelectedQuestionIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    if (selectedQuestionIds.size === questions.length && questions.length > 0) {
      setSelectedQuestionIds(new Set())
    } else {
      setSelectedQuestionIds(new Set(questions.map((q) => q.id)))
    }
  }



  const handleDeleteSelected = () => {
    if (!token || selectedQuestionIds.size === 0 || isBulkDeleting) return
    setDeleteSelectedPreview({ ids: Array.from(selectedQuestionIds) })
  }

  const executeConfirmedDeleteSelected = async () => {
    if (!token || !deleteSelectedPreview || deleteSelectedPreview.ids.length === 0) return
    const idsToDelete = deleteSelectedPreview.ids
    setIsBulkDeleting(true)
    try {
      const endpoint = targetSystemFilter === 'study_materials'
        ? '/api/study-materials/questions'
        : '/api/questions'
      const res = await apiFetch(endpoint, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: idsToDelete }),
      })
      const data = await res.json()
      if (res.ok) {
        showToast('success', data.message || `Deleted ${idsToDelete.length} question(s)`)
        setDeleteSelectedPreview(null)
        setSelectedQuestionIds(new Set())
        fetchQuestions()
      } else {
        showToast('error', data.message || 'Failed to delete selected questions')
      }
    } catch {
      showToast('error', 'Network error during deletion')
    } finally {
      setIsBulkDeleting(false)
    }
  }

  const handleDeleteAllFiltered = async () => {
    if (!token) return
    setIsPreviewingFilteredDelete(true)
    setConfirmAllGroupsChecked(false)
    try {
      const baseEndpoint = targetSystemFilter === 'study_materials'
        ? '/api/study-materials/questions'
        : '/api/questions'
      const filterPayload: Record<string, unknown> = {
        category: groupFilter,
        examGroup: groupFilter,
        subject:
          subjectFilter !== 'all'
            ? qbSelectedSubjectObj?.name || subjectFilter
            : undefined,
        classId: standardFilter !== 'all' ? String(standardFilter) : undefined,
        unitId: unitFilter !== 'all' ? String(unitFilter) : undefined,
        lessonId:
          lessonFilter !== 'all' && qbLessonId ? qbLessonId : undefined,
        lessonTitle:
          lessonFilter !== 'all' && lessonFilter.trim()
            ? lessonFilter.trim()
            : undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        difficulty: difficultyFilter !== 'all' ? difficultyFilter : undefined,
        search: searchQuery.trim() ? searchQuery.trim() : undefined,
        ...(groupFilter === 'all' ? { confirmAllGroups: true } : {}),
      }

      const res = await apiFetch(`${baseEndpoint}/delete-filtered/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(filterPayload),
      })
      const data = await res.json()
      if (!res.ok || data.status !== 'success') {
        showToast('error', data.message || 'Unable to verify matching question count before deletion')
        return
      }
      const backendCount = Number(data.matchingCount || 0)
      if (backendCount === 0) {
        showToast('error', `No ${data.groupLabel || 'matching'} questions found for the active filters`)
        return
      }

      setDeleteFilteredPreview({
        mode: data.mode === 'all_groups' ? 'all_groups' : 'single_group',
        groupKey: String(data.groupKey || groupFilter),
        groupLabel: String(data.groupLabel || groupFilter),
        matchingCount: backendCount,
        groupBreakdown: data.groupBreakdown || {},
        activeFilters: data.activeFilters || {},
        payload: filterPayload,
        endpoint: baseEndpoint,
      })
    } catch {
      showToast('error', 'Network error while verifying deletion count')
    } finally {
      setIsPreviewingFilteredDelete(false)
    }
  }

  const executeConfirmedDeleteAllFiltered = async () => {
    if (!token || !deleteFilteredPreview) return
    if (deleteFilteredPreview.mode === 'all_groups' && !confirmAllGroupsChecked) {
      showToast('error', 'Please confirm the explicit All TNPSC Groups checkbox before deleting.')
      return
    }
    setIsBulkDeleting(true)
    try {
      const requestBody: Record<string, unknown> = {
        ...deleteFilteredPreview.payload,
        deleteAll: true,
        ...(deleteFilteredPreview.mode === 'all_groups'
          ? {
              confirmAllGroups: true,
              confirmationToken: 'DELETE_ALL_TNPSC_GROUPS',
            }
          : {}),
      }
      const res = await apiFetch(deleteFilteredPreview.endpoint, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(requestBody),
      })
      const data = await res.json()
      if (res.ok && data.status === 'success') {
        showToast(
          'success',
          data.message || `Deleted ${data.deletedCount ?? deleteFilteredPreview.matchingCount} question(s)`
        )
        setDeleteFilteredPreview(null)
        setConfirmAllGroupsChecked(false)
        setSelectedQuestionIds(new Set())
        fetchQuestions()
      } else {
        showToast('error', data.message || 'Failed to delete questions')
      }
    } catch {
      showToast('error', 'Network error during deletion')
    } finally {
      setIsBulkDeleting(false)
    }
  }

  // Bulk Approve or Reject Selected Staging Questions (approved questions remain in staging until explicitly published)
  const [isBulkReviewing, setIsBulkReviewing] = useState(false)
  const handleBulkReview = async (action: 'approve' | 'reject') => {
    if (!token) return
    const targetIds = action === 'approve' ? selectedStagingIds : Array.from(selectedQuestionIds)
    if (targetIds.length === 0) {
      showToast('error', action === 'approve' ? 'Select one or more staging questions to approve.' : 'Select one or more questions to reject.')
      return
    }
    setIsBulkReviewing(true)
    try {
      const res = await apiFetch('/api/questions/review', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ids: targetIds, action }),
      })
      const json = await res.json()
      if (res.ok && json.status === 'success') {
        showToast('success', json.message || `${action === 'approve' ? 'Approved' : 'Rejected'} ${json.updatedCount || targetIds.length} question(s).`)
        setSelectedQuestionIds(new Set())
        fetchQuestions()
      } else {
        showToast('error', json.message || `Failed to ${action} selected questions.`)
      }
    } catch (err: any) {
      showToast('error', err?.message || `Failed to ${action} selected questions.`)
    } finally {
      setIsBulkReviewing(false)
    }
  }

  const handleBulkPublish = async () => {
    if (!token || selectedStagingIds.length === 0 || isBulkPublishing) return
    const ids = selectedStagingIds
    setIsBulkPublishing(true)
    try {
      const endpoint = targetSystemFilter === 'study_materials'
        ? '/api/study-materials/questions/publish'
        : '/api/questions/publish'
      const res = await apiFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          handleLogout()
          return
        }
        showToast('error', data.message || 'Failed to publish selected questions')
        return
      }

      const publishedCount = data.publishedCount ?? ids.length
      setQuestions((prev) => prev.map((q) => (ids.includes(q.id) ? { ...q, status: 'published' } : q)))
      if (data.metrics) {
        setMetrics(data.metrics)
      } else {
        setMetrics((prev) => ({
          ...prev,
          stagingCount: Math.max(0, prev.stagingCount - publishedCount),
          publishedCount: prev.publishedCount + publishedCount,
        }))
      }
      setSelectedQuestionIds(new Set())
      setIsBulkPublishModalOpen(false)
      showToast('success', data.message || `Successfully published ${publishedCount} questions.`)
      fetchQuestions()
      fetchAllMetrics()
    } catch {
      showToast('error', 'Network error during bulk publishing')
    } finally {
      setIsBulkPublishing(false)
    }
  }

  const handleGenerateExplanations = async () => {
    if (!token || isGeneratingExplanations) return
    const targetIds =
      selectedQuestionIds.size > 0
        ? Array.from(selectedQuestionIds).slice(0, 20)
        : questions
            .filter((q) => !q.explanation || q.explanation.trim().length < 25)
            .slice(0, 20)
            .map((q) => q.id)

    if (targetIds.length === 0) {
      showToast('error', 'Select questions or ensure there are visible questions missing explanations.')
      return
    }

    setIsGeneratingExplanations(true)
    try {
      const res = await apiFetch('/api/questions/admin/generate-explanations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ questionIds: targetIds, previewOnly: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast('error', data.message || 'Failed to generate textbook explanations')
        return
      }
      const items = Array.isArray(data.data) ? data.data : []
      if (items.length === 0) {
        showToast('error', 'No explanations could be generated for the selected questions.')
        return
      }
      setExplanationPreviewItems(items)
      setIsExplanationReviewModalOpen(true)
    } catch {
      showToast('error', 'Network error while generating textbook explanations')
    } finally {
      setIsGeneratingExplanations(false)
    }
  }

  const handleApplyExplanations = async () => {
    if (!token || explanationPreviewItems.length === 0 || isApplyingExplanations) return
    setIsApplyingExplanations(true)
    try {
      const res = await apiFetch('/api/questions/admin/apply-explanations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ explanations: explanationPreviewItems }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast('error', data.message || 'Failed to save explanations')
        return
      }
      showToast('success', `Saved textbook-grounded explanations for ${data.updatedCount ?? explanationPreviewItems.length} question(s).`)
      setIsExplanationReviewModalOpen(false)
      setExplanationPreviewItems([])
      fetchQuestions()
    } catch {
      showToast('error', 'Network error while saving explanations')
    } finally {
      setIsApplyingExplanations(false)
    }
  }

  // Selection helpers for Study Notes
  const toggleSelectNote = (id: number) => {
    setSelectedNoteIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllVisibleNotes = () => {
    if (selectedNoteIds.size === notesList.length && notesList.length > 0) {
      setSelectedNoteIds(new Set())
    } else {
      setSelectedNoteIds(new Set(notesList.map((n) => n.id)))
    }
  }

  const selectedStagingNoteIds = useMemo(() => {
    return notesList.filter((n) => selectedNoteIds.has(n.id) && n.status === 'staging').map((n) => n.id)
  }, [notesList, selectedNoteIds])

  // Explicit Toggle Publish/Stage handler for study notes
  const handleTogglePublishNote = async (n: any) => {
    if (!token) return
    const newStatus = n.status === 'published' ? 'staging' : 'published'
    try {
      const res = await apiFetch(`/api/notes/${n.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: newStatus }),
      })
      if (res.ok) {
        showToast('success', `Study Note #${n.id} status changed to ${newStatus}`)
        fetchNotes()
      } else {
        showToast('error', 'Failed to update study note status')
      }
    } catch {
      showToast('error', 'Network error updating study note status')
    }
  }

  // Bulk Publish selected staging notes
  const handleBulkPublishNotes = async () => {
    if (!token || selectedStagingNoteIds.length === 0 || isNotesBulkPublishing) return
    const ids = selectedStagingNoteIds
    setIsNotesBulkPublishing(true)
    try {
      const res = await apiFetch('/api/notes/bulk-publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        showToast('success', data.message || `Successfully published ${ids.length} study note(s) to live website.`)
        setSelectedNoteIds(new Set())
        setIsNotesBulkPublishModalOpen(false)
        fetchNotes()
      } else {
        showToast('error', data.message || 'Failed to bulk publish study notes')
      }
    } catch {
      showToast('error', 'Network error during bulk publishing')
    } finally {
      setIsNotesBulkPublishing(false)
    }
  }

  // Delete selected notes
  const handleDeleteSelectedNotes = async () => {
    if (!token || selectedNoteIds.size === 0) return
    if (!window.confirm(`Delete ${selectedNoteIds.size} selected study note(s)? This action cannot be undone.`)) return
    setNotesBulkDeleting(true)
    try {
      const res = await apiFetch('/api/notes', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: Array.from(selectedNoteIds) }),
      })
      const data = await res.json()
      if (res.ok) {
        showToast('success', data.message || `Deleted ${selectedNoteIds.size} study note(s)`)
        setSelectedNoteIds(new Set())
        fetchNotes()
      } else {
        showToast('error', data.message || 'Failed to delete selected study notes')
      }
    } catch {
      showToast('error', 'Network error during deletion')
    } finally {
      setNotesBulkDeleting(false)
    }
  }

  // Delete all filtered notes
  const handleDeleteAllFilteredNotes = async () => {
    if (!token) return
    if (notesFilteredTotal === 0) {
      showToast('error', 'No study notes match current filters')
      return
    }
    if (!window.confirm(`Delete ALL ${notesFilteredTotal} study note(s) matching current filters? This action cannot be undone and will permanently remove them.`)) return
    if (!window.confirm(`Final confirmation: Permanently delete ${notesFilteredTotal} filtered study note(s)?`)) return
    setNotesBulkDeleting(true)
    try {
      const res = await apiFetch('/api/notes', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          deleteAll: true,
          category: notesGroupFilter !== 'all' ? notesGroupFilter : undefined,
          subject: notesSubjectFilter !== 'all' ? notesSubjectFilter : undefined,
          classId: notesStandardFilter !== 'all' ? Number(notesStandardFilter) : undefined,
          unitId: notesUnitFilter !== 'all' ? Number(notesUnitFilter) : undefined,
          lesson: notesLessonFilter !== 'all' ? notesLessonFilter : undefined,
          status: notesStatusFilter !== 'all' ? notesStatusFilter : undefined,
          language: notesLanguageFilter !== 'all' ? notesLanguageFilter : undefined,
        }),
      })
      const data = await res.json()
      if (res.ok) {
        showToast('success', data.message || `Deleted ${data.deletedCount || notesFilteredTotal} study note(s)`)
        setSelectedNoteIds(new Set())
        fetchNotes()
      } else {
        showToast('error', data.message || 'Failed to delete study notes')
      }
    } catch {
      showToast('error', 'Network error during deletion')
    } finally {
      setNotesBulkDeleting(false)
    }
  }

  // Delete single note
  const handleDeleteSingleNote = async () => {
    if (!token || !isDeletingNote) return
    try {
      const res = await apiFetch(`/api/notes/${isDeletingNote.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (res.ok) {
        showToast('success', `Study note #${isDeletingNote.id} deleted successfully`)
        setIsDeletingNote(null)
        setSelectedNoteIds((prev) => {
          const next = new Set(prev)
          next.delete(isDeletingNote.id)
          return next
        })
        fetchNotes()
      } else {
        showToast('error', 'Failed to delete study note')
      }
    } catch {
      showToast('error', 'Server error during study note deletion')
    }
  }

  // Open add note modal (reuses Question Bank syllabus hierarchy & defaults)
  const handleOpenAddNoteModal = () => {
    const defaultGroup = notesGroupFilter !== 'all' ? notesGroupFilter : 'group1'
    const subjects = getSubjectsForGroup(defaultGroup as any)
    const defaultSubject = subjects.find(s => s.id === notesSubjectFilter || s.name === notesSubjectFilter) || subjects[0]
    const defaultSubjId = defaultSubject?.id || 'general-studies'
    const defaultClassId = notesStandardFilter !== 'all' ? Number(notesStandardFilter) : 6
    const units = getUnitsForSubjectStandard(defaultGroup as any, defaultSubjId, defaultClassId)
    const defaultUnit = units.find(u => u.id === notesUnitFilter) || units[0]
    const defaultUnitId = defaultUnit?.id || 1
    const lessons = getLessonsForSelection(defaultGroup as any, defaultSubjId, defaultClassId, defaultUnitId)
    const defaultLesson = lessons.find(l => l.id === notesSelectedLessonObj?.id) || lessons[0]
    const topics = defaultLesson
      ? getTopicsForSelection(defaultGroup as any, defaultSubjId, defaultClassId, defaultUnitId, defaultLesson.title)
      : []

    setEditingNote({
      title: '',
      description: '',
      content: '',
      category: defaultGroup,
      subject: defaultSubject?.name || defaultUnit?.subjectName || 'General Studies',
      classId: defaultClassId,
      unitId: defaultUnitId,
      lessonId: defaultLesson?.id || '',
      lessonNumber: defaultLesson?.lessonNumber || '',
      lessonTitle: defaultLesson?.title || (notesLessonFilter !== 'all' ? notesLessonFilter : ''),
      topic: topics[0]?.name || '',
      topicId: topics[0]?.id || null,
      language: notesLanguageFilter !== 'all' ? notesLanguageFilter : 'tamil',
      status: 'staging',
      sourceReference: `Samacheer Kalvi Class ${defaultClassId}`,
    })
    setNotesPdfFile(null)
    setNotesRemoveExistingPdf(false)
    setNotesUploadProgress(0)
    setShowNotesPdfPreview(false)
    setIsNotesModalExpanded(true)
    setNotesPreviewTab('edit')
    setIsNotesEditModalOpen(true)
  }

  // Save add/edit note (supports text content, PDF upload with progress, or both)
  const handleSaveNote = async () => {
    if (!token || !editingNote || isSavingNote) return
    const hasExistingPdf = Boolean(editingNote.hasPdf) && !notesRemoveExistingPdf
    const hasTextContent = Boolean(editingNote.content && editingNote.content.trim().length >= 5)
    if (!editingNote.category) {
      showToast('error', 'TNPSC Examination Group is required')
      return
    }
    if (!editingNote.lessonTitle || !editingNote.lessonTitle.trim()) {
      showToast('error', 'Lesson title is required')
      return
    }
    if (!editingNote.title || !editingNote.title.trim()) {
      showToast('error', 'Study Notes Title is required')
      return
    }
    if (!hasTextContent && !notesPdfFile && !hasExistingPdf) {
      showToast('error', 'Please enter text content (minimum 5 characters) or upload a PDF file')
      return
    }

    setIsSavingNote(true)
    setNotesUploadProgress(0)

    try {
      const isExisting = Boolean(editingNote.id)
      const url = isExisting ? `/api/notes/${editingNote.id}` : '/api/notes'
      const method = isExisting ? 'PATCH' : 'POST'

      let ok = false
      let data: any = {}

      if (notesPdfFile || notesRemoveExistingPdf) {
        const formData = new FormData()
        formData.append('title', editingNote.title.trim())
        formData.append('description', editingNote.description || '')
        formData.append('content', editingNote.content || '')
        formData.append('category', editingNote.category)
        formData.append('subject', editingNote.subject || 'General Studies')
        formData.append('classId', String(editingNote.classId || 6))
        formData.append('unitId', String(editingNote.unitId || 1))
        if (editingNote.lessonId) formData.append('lessonId', String(editingNote.lessonId))
        if (editingNote.lessonNumber) formData.append('lessonNumber', String(editingNote.lessonNumber))
        formData.append('lessonTitle', editingNote.lessonTitle.trim())
        if (editingNote.topic) formData.append('topic', editingNote.topic)
        formData.append('language', editingNote.language || 'tamil')
        formData.append('status', editingNote.status || 'staging')
        if (editingNote.sourceReference) formData.append('sourceReference', editingNote.sourceReference)
        if (notesRemoveExistingPdf) formData.append('removePdf', 'true')
        if (notesPdfFile) formData.append('pdf', notesPdfFile)

        const xhrResult = await new Promise<{ ok: boolean; data: any }>((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          xhr.open(method, getApiUrl(url), true)
          xhr.setRequestHeader('Authorization', `Bearer ${token}`)
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable) {
              setNotesUploadProgress(Math.round((evt.loaded / evt.total) * 100))
            }
          }
          xhr.onload = () => {
            try {
              const parsed = JSON.parse(xhr.responseText || '{}')
              resolve({ ok: xhr.status >= 200 && xhr.status < 300, data: parsed })
            } catch {
              resolve({ ok: false, data: { message: 'Invalid server response' } })
            }
          }
          xhr.onerror = () => reject(new Error('Network error during upload'))
          xhr.send(formData)
        })
        ok = xhrResult.ok
        data = xhrResult.data
      } else {
        const res = await apiFetch(url, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            ...editingNote,
            lessonId: editingNote.lessonId || undefined,
            lessonNumber: editingNote.lessonNumber || undefined,
            status: editingNote.status || 'staging',
          }),
        })
        data = await res.json()
        ok = res.ok
      }

      if (ok) {
        showToast('success', isExisting ? 'Study note updated successfully' : 'Study note created in Staging successfully')
        setIsNotesEditModalOpen(false)
        setEditingNote(null)
        setNotesPdfFile(null)
        setNotesRemoveExistingPdf(false)
        setShowNotesPdfPreview(false)
        setNotesUploadProgress(0)
        fetchNotes()
      } else {
        showToast('error', data.message || 'Failed to save study note')
      }
    } catch (err: any) {
      showToast('error', err.message || 'Network error saving study note')
    } finally {
      setIsSavingNote(false)
    }
  }

  // Bulk Upload Study Notes Parser
  const parseBulkNotesContent = (text: string) => {
    setNotesBulkParseError(null)
    const trimmed = text.trim()
    if (!trimmed) {
      setNotesBulkParsedCount(null)
      return []
    }
    try {
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          setNotesBulkParsedCount(parsed.length)
          return parsed
        }
      }
      // If structured markdown with chapters
      const chapters = trimmed.split(/(?=^#+s+(?:Chapter|இயல்|அலகு|Unit))/im).filter(c => c.trim().length > 10)
      if (chapters.length > 0) {
        setNotesBulkParsedCount(chapters.length)
        return chapters.map((ch, idx) => ({
          title: ch.split('\n')[0].replace(/^#+\s*/, '').trim() || `Chapter ${idx + 1}`,
          content: ch.trim(),
          lessonTitle: notesLessonFilter !== 'all' ? notesLessonFilter : `Chapter ${idx + 1}`,
          lessonId: notesSelectedLessonObj?.id || undefined,
          lessonNumber: notesSelectedLessonObj?.lessonNumber || undefined,
          unitId: notesUnitFilter !== 'all' ? Number(notesUnitFilter) : idx + 1,
          classId: notesStandardFilter !== 'all' ? Number(notesStandardFilter) : 6,
          subject: notesSubjectFilter !== 'all' ? notesSubjectFilter : 'General Studies',
          category: notesGroupFilter !== 'all' ? notesGroupFilter : 'group1',
          language: notesLanguageFilter !== 'all' ? notesLanguageFilter : 'tamil',
          status: 'staging',
        }))
      }
      setNotesBulkParseError('Could not auto-detect notes structure. Please provide a JSON array of note objects.')
      setNotesBulkParsedCount(null)
      return []
    } catch (e: any) {
      setNotesBulkParseError(`JSON Parse error: ${e.message}`)
      setNotesBulkParsedCount(null)
      return []
    }
  }

  const handleBulkUploadNotes = async () => {
    if (!token || !notesBulkRawText.trim() || isNotesBulkUploading) return
    const parsedNotes = parseBulkNotesContent(notesBulkRawText)
    if (!parsedNotes || parsedNotes.length === 0) {
      showToast('error', 'No valid notes to upload')
      return
    }

    setIsNotesBulkUploading(true)
    try {
      const res = await apiFetch('/api/notes/bulk-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ notes: parsedNotes }),
      })
      const data = await res.json()
      if (res.ok) {
        showToast('success', data.message || `Uploaded ${parsedNotes.length} notes to Staging`)
        setIsNotesBulkUploadModalOpen(false)
        setNotesBulkRawText('')
        setNotesBulkParsedCount(null)
        fetchNotes()
      } else {
        showToast('error', data.message || 'Failed to bulk upload notes')
      }
    } catch (err: any) {
      showToast('error', err.message || 'Network error during bulk upload')
    } finally {
      setIsNotesBulkUploading(false)
    }
  }

  // Add / Edit Modal handlers
  const handleOpenAddModal = () => {
    const defaultGroup = 'group1'
    const defaultClassId = 6
    const subjects = getSubjectsForGroup(defaultGroup)
    const defaultSubjectId = subjects[0]?.id || 'general-studies'
    const units = getUnitsForSubjectStandard(defaultGroup, defaultSubjectId, defaultClassId)
    const defaultUnitId = units[0]?.id || 1
    const lessons = getLessonsForSelection(defaultGroup, defaultSubjectId, defaultClassId, defaultUnitId)
    const topics = lessons[0] ? getTopicsForSelection(defaultGroup, defaultSubjectId, defaultClassId, defaultUnitId, lessons[0].title) : []
    setEditingQuestion({
      category: defaultGroup,
      classId: defaultClassId,
      unitId: defaultUnitId,
      subject: subjects[0]?.name || units[0]?.subjectName || 'General Science',
      lessonTitle: lessons[0]?.title || '',
      lessonId: lessons[0]?.id || null,
      topic: topics[0]?.name || '',
      difficulty: 'Medium',
      question: '',
      options: ['', '', '', ''],
      correctAnswer: 0,
      explanation: '',
      sourceReference: `Samacheer Kalvi Class ${defaultClassId}`,
      status: 'staging',
    })
    setMcqModalMode('gemini_ai')
    setIsMcqModalExpanded(true)
    setIsEditModalOpen(true)
  }

  const handleOpenEditModal = (q: QuestionItem) => {
    setEditingQuestion({
      ...q,
      options: [...q.options],
    })
    setIsEditModalOpen(true)
  }

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingQuestion || !token) return
    if (!editingQuestion.id && mcqModalMode !== 'single') return

    // Mandatory Group and Topic Validation
    if (!editingQuestion.category) {
      showToast('error', 'Select TNPSC Group is mandatory')
      return
    }
    if (!editingQuestion.topic || !editingQuestion.topic.trim()) {
      showToast('error', 'Topic is required before saving')
      return
    }
    if (!editingQuestion.question || editingQuestion.question.trim().length < 5) {
      showToast('error', 'Question text must be at least 5 characters')
      return
    }
    if (!editingQuestion.lessonTitle || !editingQuestion.lessonTitle.trim()) {
      showToast('error', 'Lesson title is required')
      return
    }
    if (!editingQuestion.options || editingQuestion.options.length !== 4 || editingQuestion.options.some((opt) => !opt.trim())) {
      showToast('error', 'All 4 options must be filled out')
      return
    }

    try {
      const isUpdating = Boolean(editingQuestion.id)
      const url = isUpdating ? `/api/questions/${editingQuestion.id}` : '/api/questions'
      const method = isUpdating ? 'PATCH' : 'POST'

      const res = await apiFetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(editingQuestion),
      })

      const data = await res.json()
      if (res.ok) {
        showToast('success', isUpdating ? `Question #${editingQuestion.id} updated successfully` : 'New question created')
        setIsEditModalOpen(false)
        setEditingQuestion(null)
        fetchQuestions()
      } else {
        showToast('error', data.message || 'Operation failed')
      }
    } catch {
      showToast('error', 'Failed to connect to server')
    }
  }

  // Delete handler with explicit confirmation
  const handleConfirmDelete = async () => {
    if (!isDeleting || !token) return
    try {
      const res = await apiFetch(`/api/questions/${isDeleting.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      const data = await res.json()
      if (res.ok) {
        showToast('success', `Question #${isDeleting.id} deleted successfully`)
        setIsDeleting(null)
        fetchQuestions()
      } else {
        showToast('error', data.message || 'Failed to delete question')
      }
    } catch {
      showToast('error', 'Server error during deletion')
    }
  }

  // Explicit Toggle Publish/Stage handler
  const handleTogglePublish = async (q: QuestionItem) => {
    if (!token) return
    const newStatus = q.status === 'published' ? 'staging' : 'published'
    try {
      const res = await apiFetch(`/api/questions/${q.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: newStatus }),
      })
      if (res.ok) {
        showToast('success', `Question #${q.id} status changed to ${newStatus}`)
        fetchQuestions()
        fetchAllMetrics()
      } else {
        showToast('error', 'Failed to update publication status')
      }
    } catch {
      showToast('error', 'Network error updating question status')
    }
  }

  // Bulk Upload File Reader & Parser
  const parseBulkContent = (text: string) => {
    setBulkParseError(null)
    const trimmed = text.trim()
    if (!trimmed) {
      setBulkParsedCount(null)
      return []
    }

    // Try parsing as JSON first
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          setBulkParsedCount(parsed.length)
          return parsed
        }
      } catch (err: any) {
        setBulkParseError(`JSON Syntax Error: ${err.message}`)
        return []
      }
    }

    // Otherwise, try basic CSV parsing
    try {
      const lines = trimmed.split('\n').filter((l) => l.trim().length > 0)
      if (lines.length <= 1) {
        setBulkParseError('CSV must have a header row and at least 1 data row')
        return []
      }
      const questionsList = []
      // Skip header, parse line
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].split(',').map((p) => p.trim().replace(/^"|"$/g, ''))
        if (parts.length >= 8) {
          questionsList.push({
            question: parts[0],
            options: [parts[1], parts[2], parts[3], parts[4]],
            correctAnswer: parseInt(parts[5], 10) || 0,
            lessonTitle: parts[6],
            unitId: parseInt(parts[7], 10) || 1,
            explanation: parts[8] || '',
            sourceReference: parts[9] || null,
          })
        }
      }
      setBulkParsedCount(questionsList.length)
      return questionsList
    } catch (err: any) {
      setBulkParseError(`CSV Parse Error: ${err.message}`)
      return []
    }
  }

  const handleBulkFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (event) => {
      const content = (event.target?.result as string) || ''
      setBulkRawText(content)
      parseBulkContent(content)
    }
    reader.readAsText(file)
  }

  const handleExecuteBulkUpload = async () => {
    const parsed = parseBulkContent(bulkRawText)
    if (!parsed || parsed.length === 0 || !token) {
      showToast('error', 'No valid questions to upload')
      return
    }

    // Ensure every question has mandatory TNPSC Group, target system, and Topic
    const mappedQuestions = parsed.map((item: any) => ({
      ...item,
      category: item.category || bulkGroupId,
      targetSystem: item.targetSystem || targetSystemFilter,
      lessonId: item.lessonId || (qbSelectedLessonObj && qbSelectedLessonObj.title === item.lessonTitle ? qbSelectedLessonObj.id : null),
      topic: item.topic || (item.lessonTitle ? `${item.lessonTitle}: General Practice` : 'General Practice'),
      status: 'staging',
    }))

    setIsUploading(true)
    try {
      const res = await apiFetch('/api/questions/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ questions: mappedQuestions }),
      })
      const data = await res.json()
      if (res.ok) {
        showToast('success', data.message || `Uploaded ${data.inserted} questions to Staging for ${bulkGroupId.toUpperCase()}`)
        setIsBulkModalOpen(false)
        setBulkRawText('')
        setBulkParsedCount(null)
        fetchQuestions()
        fetchAllMetrics()
      } else {
        showToast('error', data.message || 'Upload failed')
      }
    } catch {
      showToast('error', 'Network error during upload')
    } finally {
      setIsUploading(false)
    }
  }

  // If not authenticated, render Login Card
  if (!token) {
    return (
      <div className="admin-page">
        <div className="admin-auth-wrapper">
          <motion.div className="admin-auth-card glass" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
            <div className="admin-auth-header">
              <div className="admin-auth-icon">
                <Shield size={32} />
              </div>
              <h1 className="admin-auth-title">Admin Access</h1>
              <p className="admin-auth-subtitle">Sign in to manage TNPSC questions & database</p>
            </div>

            {loginError && (
              <div style={{ padding: '0.75rem', marginBottom: '1.25rem', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#f87171', fontSize: '0.85rem' }}>
                {loginError}
              </div>
            )}

            <form onSubmit={handleLogin} className="admin-auth-form">
              <div className="admin-auth-input-group">
                <label className="admin-auth-label">Admin Username</label>
                <input
                  type="text"
                  className="admin-auth-input"
                  placeholder="admin"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  required
                />
              </div>

              <div className="admin-auth-input-group">
                <label className="admin-auth-label">Admin Password</label>
                <input
                  type="password"
                  className="admin-auth-input"
                  placeholder="••••••••••••"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  required
                />
              </div>

              <button type="submit" className="admin-auth-submit" disabled={isLoggingIn}>
                <Shield size={18} />
                <span>{isLoggingIn ? 'Authenticating...' : 'Sign In to Admin Panel'}</span>
              </button>
            </form>
          </motion.div>
        </div>
      </div>
    )
  }

  // Total pages
  const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize))

  return (
    <div className={`admin-enterprise-page-layout ${isAiAspirantOrbit && orbitFullScreen ? 'orbit-app-fullscreen' : ''}`}>
      {/* 1. Dark Navy Fixed Left Sidebar (Independently scrollable) */}
      <AdminSidebar
        adminUser={adminUser}
        counts={{
          questions: metrics.totalQuestions,
          textbooks: textbookMetrics.totalTextbooks,
          notes: notesMetrics.totalNotes,
          mockTests: publishedMockTestsCount,
          helpCenterUnread,
        }}
        onOpenAdminAccounts={() => {
          setIsUsersModalOpen(true)
          fetchAdminUsers()
        }}
        onLogout={handleLogout}
        isOpenMobile={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      {/* 2. Main Enterprise Viewport (Independently scrollable) */}
      <div className="admin-enterprise-main-viewport" ref={mainContentRef}>
        <AdminTopHeader
          currentSection={resolvedSection}
          currentAnalyticsTab={resolvedAnalyticsTab}
          onToggleMobileSidebar={() => setMobileSidebarOpen(true)}
          onOpenStudentPreview={handleOpenStudentPreview}
          onLogout={handleLogout}
        />

        <div className="admin-enterprise-body-content">
          <div className={`admin-page ${(isQuestions || isTextbooks || isNotes || isStudyMaterialsManagement || isMockTests || isMockTestGenerator || isTestBatches || isPreviousYearPapers || isCurrentAffairs || isHelpCenter || isGdrive || isClaude || isAiAgentWorkflow || isAiAspirantOrbit || isEliteMcqSkill) ? 'is-content-page' : ''}`}>
            <div className="admin-container">
        {/* Toast Notification */}
        {actionMessage && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className={`admin-toast ${actionMessage.type === 'success' ? 'admin-toast-success' : 'admin-toast-error'}`}
          >
            <div className="admin-toast-content">
              {actionMessage.type === 'success' ? <CheckCircle size={18} /> : <AlertTriangle size={18} />}
              <span>{actionMessage.text}</span>
            </div>
            <button
              className="admin-toast-close"
              onClick={() => setActionMessage(null)}
              aria-label="Dismiss notification"
            >
              <X size={16} />
            </button>
          </motion.div>
        )}

        {/* 1. Premium Consolidated Enterprise Analytics Dashboard Overview (Zero Duplicate Horizontal Tabs) */}
        {(isControlCenter || isDashboard || isAnalyticsOverview) && (
          <ErrorBoundary key={rawPath} compact fallbackTitle="Analytics Dashboard failed to render">
            <UnifiedDashboardOverview
              token={token}
              adminUser={adminUser}
              onOpenNewStudent={() => navigate('/admin/analytics/new-student')}
              onOpenRestoreStudent={() => navigate('/admin/analytics/restore-student')}
              onOpenStudentPreview={handleOpenStudentPreview}
            />
          </ErrorBoundary>
        )}

        {/* Global AI Robot Support Notification Assistant (Active across ALL Admin Panel routes) */}
        {token && (
          <AdminNotificationWidget
            token={token}
            onUnreadCountChange={(cnt) => setHelpCenterUnread(cnt)}
            onOpenTicket={(ticketId) => {
              navigate(`/admin/help-center?ticket=${ticketId}`)
            }}
          />
        )}

        {/* 1B. Admin Help Center & Student Complaint Management */}
        {isHelpCenter && token && (
          <ErrorBoundary key="help-center" compact fallbackTitle="Admin Help Center failed to render">
            <AdminHelpCenterPanel
              token={token}
              initialTicketId={(() => {
                const raw = new URLSearchParams(location.search).get('ticket')
                const num = raw ? Number(raw) : NaN
                return Number.isInteger(num) && num > 0 ? num : null
              })()}
              onStatsUpdated={(cnt) => setHelpCenterUnread(cnt)}
            />
          </ErrorBoundary>
        )}

        {/* 2. Analytics Sub-Pages */}
        {isTamilNaduMap && (
          <ErrorBoundary key="geo" compact fallbackTitle="Geographic Analytics failed to render">
            <AdvancedAnalyticsDashboard
              token={token}
              activeTab="geographic"
              hideInternalTabs={true}
            />
          </ErrorBoundary>
        )}

        {isLiveMonitor && (
          <ErrorBoundary key="live" compact fallbackTitle="Live Monitor failed to render">
            <AdvancedAnalyticsDashboard
              token={token}
              activeTab="live"
              hideInternalTabs={true}
            />
          </ErrorBoundary>
        )}

        {isTraffic && (
          <ErrorBoundary key="traffic" compact fallbackTitle="Traffic Analytics failed to render">
            <AdvancedAnalyticsDashboard
              token={token}
              activeTab="traffic"
              hideInternalTabs={true}
            />
          </ErrorBoundary>
        )}

        {isSubscriptions && (
          <ErrorBoundary key="subs" compact fallbackTitle="Subscription Overview failed to render">
            <SubscriptionOverviewPage token={token} />
          </ErrorBoundary>
        )}

        {isLoginHistory && (
          <ErrorBoundary key="login-history" compact fallbackTitle="Student Login History failed to render">
            <StudentLoginHistoryPage token={token} />
          </ErrorBoundary>
        )}

        {isSubscriptionHistory && (
          <ErrorBoundary key="subscription-history" compact fallbackTitle="Student Subscription History failed to render">
            <StudentSubscriptionHistoryPage token={token} />
          </ErrorBoundary>
        )}

        {isNewStudent && (
          <ErrorBoundary key="new-student" compact fallbackTitle="New Student page failed to render">
            <NewStudentPage token={token} onSuccess={fetchAdminUsers} />
          </ErrorBoundary>
        )}

        {isRestoreStudent && (
          <ErrorBoundary key="restore-student" compact fallbackTitle="Restore Student page failed to render">
            <RestoreStudentPage token={token} />
          </ErrorBoundary>
        )}

        {isPerformance && (
          <ErrorBoundary key="perf" compact fallbackTitle="Student Performance page failed to render">
            <StudentPerformancePage token={token} />
          </ErrorBoundary>
        )}

        {isActiveReport && (
          <ErrorBoundary key="reports" compact fallbackTitle="Active Report failed to render">
            <AdvancedAnalyticsDashboard
              token={token}
              activeTab="reports"
              hideInternalTabs={true}
            />
          </ErrorBoundary>
        )}

        {/* 4. Student View Simulation Page */}
        {isDashboardView && (
          <div className="admin-subpage-root">
            <div className="subpage-header-row">
              <div className="subpage-titles">
                <h1 className="subpage-title">Live Student Portal View</h1>
                <p className="subpage-subtitle">
                  Simulate the student learner dashboard, syllabus materials, mock tests, and practice workflows in real time.
                </p>
              </div>
            </div>

            <div
              className="glass"
              style={{
                padding: '2.5rem 2rem',
                borderRadius: '16px',
                border: '1px solid rgba(255, 215, 0, 0.25)',
                background: 'linear-gradient(135deg, rgba(30, 27, 75, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%)',
                textAlign: 'center',
                maxWidth: '680px',
                margin: '2rem auto',
              }}
            >
              <div
                style={{
                  width: '64px',
                  height: '64px',
                  borderRadius: '50%',
                  background: 'rgba(245, 158, 11, 0.15)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 1.25rem',
                  color: '#fbbf24',
                }}
              >
                <Eye size={32} />
              </div>
              <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#ffffff', marginBottom: '0.5rem' }}>
                Interactive Student Experience Simulation
              </h2>
              <p style={{ color: '#94a3b8', fontSize: '0.92rem', lineHeight: 1.6, marginBottom: '1.75rem' }}>
                Preview how students navigate through Samacheer Kalvi syllabus trees, attempt topic-wise MCQs, view study notes, and track mock test scores. A floating banner will allow you to return to Admin at any time.
              </p>
              <button
                type="button"
                className="enroll-submit-btn"
                style={{ margin: '0 auto', fontSize: '1rem', padding: '0.75rem 2rem' }}
                onClick={handleOpenStudentPreview}
              >
                <Eye size={18} />
                <span>Launch Student Dashboard Preview</span>
              </button>
            </div>
          </div>
        )}

        {/* 5. Header for Content Management & Integration Pages (Zero Horizontal Tabs) */}
        {(isQuestions || isTextbooks || isNotes || isStudyMaterialsManagement || isMockTests || isMockTestGenerator || isTestBatches || isPreviousYearPapers || isCurrentAffairs || isGdrive || isClaude || isAiAgentWorkflow || isEliteMcqSkill) && (
          <div className="admin-header">
            <div className="admin-header-main">
              <div className="admin-badge-row">
                <span className="admin-badge">
                  <Sparkles size={13} />
                  {isQuestions ? 'Question Bank' : isTextbooks ? 'Textbook Management' : isNotes ? 'Study Notes' : isStudyMaterialsManagement ? 'Study Materials Management' : isTestBatches ? 'Test Batch Management' : isPreviousYearPapers ? 'Previous Year Papers Management' : isCurrentAffairs ? 'Daily Current Affairs' : isMockTestGenerator ? 'Mock Test MCQ Generator' : isMockTests ? 'Mock Test Management' : isGdrive ? 'Google Drive' : isEliteMcqSkill ? 'TNPSC Elite MCQ Skill' : 'AI Provider Hub'}
                </span>
                <span
                  className="admin-user-pill admin-db-pill"
                  style={
                    driveStatus.errorSource === 'database_quota'
                      ? { color: '#fbbf24', borderColor: 'rgba(245, 158, 11, 0.45)' }
                      : undefined
                  }
                >
                  <Database size={13} />
                  {driveStatus.errorSource === 'database_quota'
                    ? 'Neon DB Quota Exceeded'
                    : 'PostgreSQL Connected'}
                </span>
                {isGdrive && (
                  <span
                    className="admin-user-pill"
                    style={{
                      color: driveStatus.connected
                        ? '#34d399'
                        : driveStatus.connectionState === 'QUOTA_EXCEEDED'
                          ? '#fbbf24'
                          : '#f87171',
                    }}
                  >
                    <Cloud size={13} />
                    {driveStatus.connected
                      ? 'Drive Connected'
                      : driveStatus.connectionState === 'QUOTA_EXCEEDED'
                        ? driveStatus.errorSource === 'database_quota'
                          ? 'DB Quota Exceeded'
                          : 'Drive Quota Exceeded'
                        : driveStatus.connectionState === 'INVALID_CLIENT_SECRET'
                          ? 'Invalid Client Secret'
                          : driveStatus.connectionState === 'TOKEN_EXPIRED'
                            ? 'Token Expired'
                            : driveStatus.connectionState === 'AUTHORIZATION_REQUIRED'
                              ? 'OAuth Required'
                              : 'Drive Offline'}
                  </span>
                )}
                {isClaude && (
                  <span className="admin-user-pill" style={{ color: '#c084fc' }}>
                    <Cpu size={13} />
                    AI:{' '}
                    {activeAiProvider === 'claude'
                      ? 'Claude'
                      : activeAiProvider === 'ollama'
                      ? 'Ollama Local'
                      : activeAiProvider === 'nemotron'
                      ? 'NVIDIA Nemotron 3 Ultra'
                      : 'Gemini'}{' '}
                    Active
                  </span>
                )}
              </div>
              <h1 className="admin-title">
                {isQuestions && 'Question Bank Management'}
                {isTextbooks && 'Textbook Management'}
                {isNotes && 'Study Notes Management'}
                {isStudyMaterialsManagement && 'Study Materials Management'}
                {isMockTests && 'Mock Test Management'}
                {isMockTestGenerator && 'Mock Test MCQ Generator'}
                {isTestBatches && 'Test Batch Management'}
                {isPreviousYearPapers && 'Previous Year Papers Management'}
                {isCurrentAffairs && 'Daily Current Affairs Management'}
                {isGdrive && 'Google Drive PDF Materials'}
                {isClaude && 'AI Provider Hub (Claude, Gemini, Ollama & NVIDIA Nemotron)'}
                {isAiAgentWorkflow && 'AI Agent Automation — Live Workflow'}
                {isAiAspirantOrbit && 'TNPSC ASPIRANT ORBIT — 3D Multi-Agent Command'}
                {isEliteMcqSkill && 'TNPSC Elite Question Generation Engine'}
              </h1>
              <p className="admin-subtitle">
                {isQuestions && 'Review, edit, stage, and publish verified Samacheer Kalvi topic-wise MCQs directly into the database.'}
                {isTextbooks && 'Upload, index, and organize Samacheer Kalvi PDF textbooks for AI study notes and MCQ generation.'}
                {isNotes && 'Review, edit, stage, and publish comprehensive TNPSC Complete Study Notes directly into the database.'}
                {isStudyMaterialsManagement && 'Manage syllabus hierarchy dynamically across Exam, Subject, Standard (6th–12th), Units, Lessons, Topics, and Study Notes.'}
                {isMockTests && 'Create, configure, schedule, and publish full-length TNPSC Mock Tests using real questions from the Question Bank.'}
                {isMockTestGenerator && 'Generate Lesson-wise, Unit-wise, and Full-length (6th–12th Standard) Mock Tests from the existing Question Bank with staging review and publishing.'}
                {isTestBatches && 'Create, edit, import JSON question sets, and publish curated TNPSC Test Batches directly to the Student Panel.'}
                {isPreviousYearPapers && 'Upload official TNPSC previous-year question paper PDFs, extract and verify questions with answer keys, and publish online examinations.'}
                {isCurrentAffairs && 'Add TNPSC Current Affairs date by date. Today rolls forward automatically in India time and every previous date remains in the archive.'}
                {isGdrive && 'Connect your personal Google Drive account to store and stream official PDF textbooks and study materials with zero serverless size limits.'}
                {isClaude && 'Configure Anthropic Claude AI, Google Gemini AI, Ollama Local AI, and NVIDIA Nemotron 3 Ultra with persistent registry diagnostics, prompts, and generation logs.'}
                {isAiAgentWorkflow && 'Monitor real-time multi-agent MCQ generation, quality verification, duplicate detection, PostgreSQL staging, and mandatory Admin approval.'}
                {isAiAspirantOrbit && 'Space-based 3D multi-agent command center supervising Question Bank, Study Notes, Mock Test Generation, and Previous Year Papers teams in real time.'}
                {isEliteMcqSkill && 'Unified multi-provider Skill (Nemotron, Gemini, OpenAI, Ollama & Claude) with Samacheer Kalvi Textbook Intelligence, Book-Back Extraction, Quality Rubric (85+), and Staging Approval.'}
              </p>
            </div>
          </div>
        )}

                {/* Dynamic 4 Dashboard Statistics Cards HUD for Active Management Tab */}
        {isQuestions && (
          <div className="admin-metrics-grid">
            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-gold">
                <Database size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{metrics.totalQuestions}</span>
                <span className="metric-label">Total in Database</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-amber">
                <Clock size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{metrics.stagingCount}</span>
                <span className="metric-label">In Review (Staging)</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-emerald">
                <CheckCircle size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{metrics.publishedCount}</span>
                <span className="metric-label">Live on Website</span>
              </div>
            </div>

            <button
              type="button"
              className="admin-metric-card glass"
              onClick={() => {
                setVerificationFilter('needs_review')
                setPage(1)
              }}
              title="Show pending review questions only"
              style={{ cursor: 'pointer', textAlign: 'left', font: 'inherit', color: 'inherit' }}
            >
              <div className="metric-icon-box metric-icon-cyan">
                <AlertCircle size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{metrics.pendingReviewCount ?? 0}</span>
                <span className="metric-label">Pending Review</span>
              </div>
            </button>
          </div>
        )}

        {isQuestions && token && (
          <AdminTranslationControlCenter token={token} />
        )}

        {isTextbooks && isDriveVerifiedForTextbooks && (
          <div className="admin-metrics-grid">
            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-gold">
                <BookOpen size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{textbookMetrics.totalTextbooks}</span>
                <span className="metric-label">Total Textbooks in Database</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-amber">
                <Clock size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{textbookMetrics.stagingCount}</span>
                <span className="metric-label">In Review (Staging)</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-emerald">
                <CheckCircle size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{textbookMetrics.publishedCount}</span>
                <span className="metric-label">Published Textbooks</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-cyan">
                <Layers size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">
                  {textbookMetrics.classesCovered ? `${textbookMetrics.classesCovered} Standards` : 'Classes 6–12'}
                </span>
                <span className="metric-label">Total Standards / Classes Covered</span>
              </div>
            </div>
          </div>
        )}

        {isNotes && (
          <div className="admin-metrics-grid">
            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-gold">
                <FileText size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{notesMetrics.totalNotes}</span>
                <span className="metric-label">Total Study Notes in Database</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-amber">
                <Clock size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{notesMetrics.stagingCount}</span>
                <span className="metric-label">In Review (Staging)</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-emerald">
                <CheckCircle size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{notesMetrics.publishedCount}</span>
                <span className="metric-label">Published Notes (Live on Website)</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-cyan">
                <Layers size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">
                  {notesMetrics.classesCovered ? `${notesMetrics.classesCovered} Standards` : 'Classes 6–12'}
                </span>
                <span className="metric-label">Total Standards / Classes Covered</span>
              </div>
            </div>
          </div>
        )}

        {isGdrive && isDriveVerifiedForTextbooks && (
          <div className="admin-metrics-grid" style={{ marginBottom: '1.75rem' }}>
            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-gold">
                <Cloud size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">{driveStatus.liveDrivePdfCount ?? 0}</span>
                <span className="metric-label">Live Google Drive PDFs</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div
                className="metric-icon-box"
                style={{
                  background: 'rgba(16, 185, 129, 0.15)',
                  color: '#10b981',
                }}
              >
                <CheckCircle size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value" style={{ fontSize: '1.1rem' }}>
                  Connected
                </span>
                <span className="metric-label" style={{ wordBreak: 'break-all' }}>
                  {driveStatus.email || 'OAuth Active'}
                </span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-cyan">
                <Folder size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value" style={{ fontSize: '0.95rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {driveStatus.folderName || 'TNPSC Study Hub Textbooks'}
                </span>
                <span className="metric-label">Target Drive Folder</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-amber">
                <HardDrive size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value">
                  {driveStatus.liveDriveStorageBytes != null
                    ? `${(driveStatus.liveDriveStorageBytes / (1024 * 1024)).toFixed(1)} MB`
                    : '0.0 MB'}
                </span>
                <span className="metric-label">Live Drive Storage Size</span>
              </div>
            </div>
          </div>
        )}

        {isClaude && (
          <div className="admin-metrics-grid" style={{ marginBottom: '1.75rem' }}>
            <div className="admin-metric-card glass">
              <div
                className="metric-icon-box"
                style={{
                  background:
                    activeAiProvider === 'claude'
                      ? 'rgba(192, 132, 252, 0.15)'
                      : activeAiProvider === 'ollama'
                      ? 'rgba(16, 185, 129, 0.15)'
                      : activeAiProvider === 'nemotron'
                      ? 'rgba(132, 204, 22, 0.15)'
                      : 'rgba(56, 189, 248, 0.15)',
                  color:
                    activeAiProvider === 'claude'
                      ? '#c084fc'
                      : activeAiProvider === 'ollama'
                      ? '#34d399'
                      : activeAiProvider === 'nemotron'
                      ? '#a3e635'
                      : '#38bdf8',
                }}
              >
                <Cpu size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value" style={{ fontSize: '1.05rem', overflowWrap: 'anywhere' }}>
                  {activeAiProvider === 'claude'
                    ? 'Claude AI (Active)'
                    : activeAiProvider === 'ollama'
                    ? 'Ollama Local (Active)'
                    : activeAiProvider === 'nemotron'
                    ? 'NVIDIA Nemotron 3 Ultra (Active)'
                    : 'Gemini AI (Active)'}
                </span>
                <span className="metric-label">System Default Generation Provider</span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div
                className="metric-icon-box"
                style={{
                  background: claudeStatus.connected
                    ? 'rgba(16, 185, 129, 0.15)'
                    : claudeStatus.configured
                    ? 'rgba(255, 215, 0, 0.15)'
                    : 'rgba(239, 68, 68, 0.15)',
                  color: claudeStatus.connected ? '#10b981' : claudeStatus.configured ? '#ffd700' : '#ef4444',
                }}
              >
                {claudeStatus.connected ? <CheckCircle size={24} /> : claudeStatus.configured ? <Clock size={24} /> : <AlertCircle size={24} />}
              </div>
              <div className="metric-info">
                <span
                  className="metric-value"
                  style={{
                    fontSize: '0.96rem',
                    color: claudeStatus.connected ? '#34d399' : claudeStatus.configured ? '#ffd700' : '#f87171',
                  }}
                >
                  {claudeStatus.connected ? 'CONNECTED' : (claudeStatus.configured ? 'READY' : 'OFFLINE')} •{' '}
                  {geminiStatus.connected ? 'GEMINI OK' : geminiStatus.configured ? 'GEMINI READY' : 'GEMINI OFF'}
                </span>
                <span className="metric-label" style={{ overflowWrap: 'anywhere' }}>
                  Cloud Engines: {claudeStatus.model} / {geminiStatus.model}
                </span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div
                className="metric-icon-box"
                style={{
                  background: nemotronStatus.connected
                    ? 'rgba(132, 204, 22, 0.15)'
                    : ollamaStatus.connected
                    ? 'rgba(16, 185, 129, 0.15)'
                    : 'rgba(255, 215, 0, 0.15)',
                  color: nemotronStatus.connected ? '#a3e635' : ollamaStatus.connected ? '#34d399' : '#ffd700',
                }}
              >
                {nemotronStatus.connected || ollamaStatus.connected ? <CheckCircle size={24} /> : <Clock size={24} />}
              </div>
              <div className="metric-info">
                <span
                  className="metric-value"
                  style={{
                    fontSize: '0.96rem',
                    color: nemotronStatus.connected ? '#a3e635' : '#cbd5e1',
                  }}
                >
                  NIM: {nemotronStatus.connected ? 'CONNECTED' : nemotronStatus.configured ? 'READY' : 'OFFLINE'} • Ollama:{' '}
                  {ollamaStatus.connected ? 'CONNECTED' : ollamaStatus.configured ? 'READY' : 'OFFLINE'}
                </span>
                <span className="metric-label" style={{ overflowWrap: 'anywhere' }}>
                  Restored Agents ({ollamaStatus.model} / {nemotronStatus.model})
                </span>
              </div>
            </div>

            <div className="admin-metric-card glass">
              <div className="metric-icon-box metric-icon-cyan">
                <Shield size={24} />
              </div>
              <div className="metric-info">
                <span className="metric-value" style={{ fontSize: '0.95rem', color: agentDiagnostics?.healthy === false ? '#f87171' : '#38bdf8' }}>
                  {agentDiagnostics ? `${agentDiagnostics.totalRegistered}/${agentDiagnostics.expectedCount} Agents Active` : 'Strict Isolation'}
                </span>
                <span className="metric-label">Zero Fallback • Central Registry Verified</span>
              </div>
            </div>
          </div>
        )}

        {/* Section 1: Question Bank Management */}
        {isQuestions && (
          <>
            {/* PDF Processing Dashboard (Page-by-Page Extraction Status & Overview) */}
            <div className="admin-pdf-extraction-panel glass">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '1rem',
                  marginBottom: '1rem',
                  paddingBottom: '0.85rem',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '8px',
                      background: 'rgba(234, 179, 8, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#fbbf24',
                    }}
                  >
                    <BookOpen size={20} />
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: '#ffffff' }}>
                      PDF Page-by-Page Text Extraction Dashboard
                    </h3>
                    <div style={{ fontSize: '0.76rem', color: 'rgba(255, 255, 255, 0.6)' }}>
                      Automatic native text & multi-tier OCR pipeline for TNPSC Samacheer Kalvi textbooks
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => handleExtractAllPendingMaterials()}
                    disabled={isExtractingAllPending}
                    style={{
                      background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)',
                      color: '#000',
                      border: 'none',
                      borderRadius: '8px',
                      padding: '0.45rem 1rem',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      cursor: isExtractingAllPending ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      boxShadow: '0 4px 12px rgba(245, 158, 11, 0.25)',
                    }}
                  >
                    <RefreshCw size={14} className={isExtractingAllPending ? 'spinning' : ''} />
                    <span>
                      {isExtractingAllPending
                        ? (extractBatchStatusText ? `Extracting (${extractBatchStatusText})` : 'Extracting Pending PDFs...')
                        : 'Extract All Pending PDFs'}
                    </span>
                  </button>

                  {isExtractingAllPending && (
                    <button
                      type="button"
                      onClick={() => {
                        stopExtractionRef.current = true
                      }}
                      style={{
                        background: 'rgba(239, 68, 68, 0.16)',
                        border: '1px solid rgba(239, 68, 68, 0.4)',
                        color: '#fca5a5',
                        borderRadius: '8px',
                        padding: '0.45rem 0.75rem',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                      title="Pause extraction safely after current slice"
                    >
                      Pause
                    </button>
                  )}

                  {(extractionOverview?.failedPages ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={handleRetryAllFailedPages}
                      disabled={isRetryingAllFailed || isExtractingAllPending}
                      style={{
                        background: 'rgba(239, 68, 68, 0.18)',
                        border: '1px solid rgba(239, 68, 68, 0.45)',
                        color: '#fca5a5',
                        borderRadius: '8px',
                        padding: '0.45rem 0.75rem',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: isRetryingAllFailed ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                      title="Retry all failed pages across all PDFs"
                    >
                      <RefreshCw size={13} className={isRetryingAllFailed ? 'spinning' : ''} />
                      <span>{isRetryingAllFailed ? 'Retrying...' : `Retry Failed (${extractionOverview?.failedPages})`}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSyncGoogleDrive}
                    disabled={isSyncingDrive || !driveStatus.connected}
                    style={{
                      background: 'rgba(56, 189, 248, 0.16)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      color: '#7dd3fc',
                      borderRadius: '8px',
                      padding: '0.45rem 0.75rem',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: isSyncingDrive ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                    title="Sync live Google Drive folder with PostgreSQL"
                  >
                    <RefreshCw size={13} className={isSyncingDrive ? 'spinning' : ''} />
                    <span>{isSyncingDrive ? 'Syncing Drive...' : 'Sync Drive'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      fetchDriveMaterials()
                      fetchExtractionOverview()
                    }}
                    style={{
                      background: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
                      color: '#cbd5e1',
                      borderRadius: '8px',
                      padding: '0.45rem 0.75rem',
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                    title="Refresh extraction statistics"
                  >
                    <RefreshCw size={13} />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              {/* Metrics Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: '0.75rem',
                }}
              >
                {/* 1. Total PDF Files */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: 'rgba(255, 255, 255, 0.55)', textTransform: 'uppercase', fontWeight: 600 }}>
                    Total PDF Files
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#ffffff', marginTop: '0.2rem' }}>
                    {extractionOverview?.totalFiles ?? driveMaterials.length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                    {extractionOverview?.statusBreakdown?.completed ?? 0} completed
                    {(extractionOverview?.statusBreakdown?.partiallyCompleted ?? 0) > 0 ? ` • ${extractionOverview?.statusBreakdown?.partiallyCompleted} partial` : ''}
                    {(extractionOverview?.statusBreakdown?.processing ?? 0) > 0 ? ` • ${extractionOverview?.statusBreakdown?.processing} processing` : ''}
                    {' • '}{extractionOverview?.statusBreakdown?.pending ?? 0} pending
                    {(extractionOverview?.statusBreakdown?.failed ?? 0) > 0 ? ` • ${extractionOverview?.statusBreakdown?.failed} failed` : ''}
                  </div>
                </div>

                {/* 2. Total Pages */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: 'rgba(255, 255, 255, 0.55)', textTransform: 'uppercase', fontWeight: 600 }}>
                    Total Pages
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#38bdf8', marginTop: '0.2rem' }}>
                    {extractionOverview?.totalPages ?? 0}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                    Across all scanned & native PDFs
                  </div>
                </div>

                {/* 3. Successfully Extracted Pages */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(34, 197, 94, 0.08)',
                    border: '1px solid rgba(34, 197, 94, 0.25)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: '#86efac', textTransform: 'uppercase', fontWeight: 600 }}>
                    Successfully Extracted
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#86efac', marginTop: '0.2rem' }}>
                    {extractionOverview?.extractedPages ?? 0}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'rgba(255, 255, 255, 0.6)', marginTop: '2px' }}>
                    {extractionOverview?.nativePages ?? 0} native • {extractionOverview?.ocrPages ?? 0} OCR
                  </div>
                </div>

                {/* 4. Failed Pages */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background:
                      (extractionOverview?.failedPages ?? 0) > 0
                        ? 'rgba(239, 68, 68, 0.12)'
                        : 'rgba(255, 255, 255, 0.03)',
                    border:
                      (extractionOverview?.failedPages ?? 0) > 0
                        ? '1px solid rgba(239, 68, 68, 0.35)'
                        : '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: (extractionOverview?.failedPages ?? 0) > 0 ? '#fca5a5' : 'rgba(255, 255, 255, 0.55)', textTransform: 'uppercase', fontWeight: 600 }}>
                    Failed Pages
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: (extractionOverview?.failedPages ?? 0) > 0 ? '#f87171' : '#ffffff', marginTop: '0.2rem' }}>
                    {extractionOverview?.failedPages ?? 0}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                    {(extractionOverview?.failedPages ?? 0) === 0 ? 'Zero extraction failures' : 'Eligible for instant retry'}
                  </div>
                </div>

                {/* 5. Extraction Progress */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(234, 179, 8, 0.08)',
                    border: '1px solid rgba(234, 179, 8, 0.25)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: '#fbbf24', textTransform: 'uppercase', fontWeight: 600 }}>
                    Extraction Progress
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#fef08a', marginTop: '0.2rem' }}>
                    {extractionOverview?.completionPercentage ?? 0}%
                  </div>
                  <div
                    style={{
                      marginTop: '6px',
                      height: '6px',
                      borderRadius: '999px',
                      background: 'rgba(255, 255, 255, 0.1)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${extractionOverview?.completionPercentage ?? 0}%`,
                        height: '100%',
                        background: 'linear-gradient(90deg, #f59e0b, #10b981)',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Toolbar & Filters */}
        <div className="admin-toolbar glass">
          {/* Target System Toggle: Study Materials (Lesson-wise) vs Main Practice */}
          <div className="admin-target-system-bar">
            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Target Question System:</span>
            <div style={{ display: 'inline-flex', padding: '3px', background: 'rgba(255,255,255,0.06)', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.1)' }}>
              <button
                type="button"
                style={{
                  padding: '0.45rem 1rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: '0.84rem',
                  background: targetSystemFilter === 'study_materials' ? 'linear-gradient(135deg, rgba(255,215,0,0.3), rgba(245,158,11,0.4))' : 'transparent',
                  color: targetSystemFilter === 'study_materials' ? '#ffd700' : 'var(--text-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  transition: 'all 0.2s ease',
                }}
                onClick={() => {
                  setTargetSystemFilter('study_materials')
                  setSelectedQuestionIds(new Set())
                  setPage(1)
                }}
              >
                <BookOpen size={14} />
                <span>📚 Study Materials (Lesson-wise Practice)</span>
              </button>
              <button
                type="button"
                style={{
                  padding: '0.45rem 1rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: '0.84rem',
                  background: targetSystemFilter === 'main_practice' ? 'linear-gradient(135deg, rgba(99,102,241,0.3), rgba(168,85,247,0.4))' : 'transparent',
                  color: targetSystemFilter === 'main_practice' ? '#a5b4fc' : 'var(--text-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  transition: 'all 0.2s ease',
                }}
                onClick={() => {
                  setTargetSystemFilter('main_practice')
                  setSelectedQuestionIds(new Set())
                  setPage(1)
                }}
              >
                <Target size={14} />
                <span>🎯 Main Practice Question Bank</span>
              </button>
            </div>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              {targetSystemFilter === 'study_materials'
                ? 'Managing questions linked strictly to syllabus lessons in Study Materials.'
                : 'Managing general question bank questions for the /practice page.'}
            </span>
          </div>

          <div className="admin-toolbar-row">
            <div className="admin-search-wrapper">
              <Search size={16} className="admin-search-icon" />
              <input
                type="text"
                className="admin-search-input"
                placeholder="Search by ID, question snippet, lesson, or subject..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setPage(1)
                }}
              />
            </div>

            <div className="admin-action-buttons">
              <button
                className="admin-btn admin-btn-cloud-ai"
                onClick={() => handleOpenCloudAiGenerator('mcq')}
                title="Generate syllabus-based questions from Samacheer Kalvi textbooks with Claude AI"
              >
                <Sparkles size={16} />
                <span>Claude AI Generator</span>
              </button>
              <button className="admin-btn admin-btn-primary" onClick={handleOpenAddModal}>
                <Plus size={16} />
                <span>Add Question</span>
              </button>
              <button
                className="admin-btn admin-btn-secondary"
                onClick={() => {
                  setIsUsersModalOpen(true)
                  fetchAdminUsers()
                }}
                title="Manage Admin Logins"
              >
                <Users size={16} />
                <span>Admin Users</span>
              </button>
              <button className="admin-btn admin-btn-secondary" onClick={fetchQuestions} title="Refresh table data">
                <RefreshCw size={15} className={isLoading ? 'spin-icon' : ''} />
              </button>
            </div>
          </div>

          <div className="admin-filter-pills">
            <SyllabusCascadeSelector
              cascade={qbSyllabusCascade}
              allowAll={true}
              variant="filter"
              extraFilters={
                <>
                  <div className="ai-field">
                    <label>Status</label>
                    <select
                      className="ai-select qb-syllabus-select"
                      aria-label="Status"
                      value={statusFilter}
                      onChange={(e) => {
                        setStatusFilter(e.target.value)
                        setPage(1)
                      }}
                    >
                      <option value="all">All Statuses</option>
                      <option value="staging">Staging Only (Under Review)</option>
                      <option value="published">Published Only (Live)</option>
                    </select>
                  </div>

                  <div className="ai-field">
                    <label>Review</label>
                    <select
                      className="ai-select qb-syllabus-select"
                      aria-label="Review status"
                      value={verificationFilter}
                      onChange={(e) => {
                        setVerificationFilter(e.target.value)
                        setPage(1)
                      }}
                    >
                      <option value="all">All Review Statuses</option>
                      <option value="needs_review">Pending Review Only</option>
                      <option value="verified">Verified Only</option>
                      <option value="rejected">Rejected Only</option>
                    </select>
                  </div>

                  <div className="ai-field">
                    <label>Difficulty</label>
                    <select
                      className="ai-select qb-syllabus-select"
                      aria-label="Difficulty"
                      value={difficultyFilter}
                      onChange={(e) => {
                        setDifficultyFilter(e.target.value)
                        setPage(1)
                      }}
                    >
                      <option value="all">All Difficulties</option>
                      <option value="Easy">Easy</option>
                      <option value="Medium">Medium</option>
                      <option value="Hard">Hard</option>
                    </select>
                  </div>
                </>
              }
            />

            <div className="qb-filter-actions-row">
              <div className="admin-filter-count">
                Showing <strong>{questions.length}</strong> of <strong>{filteredTotal}</strong> matching questions | Selected: <strong>{selectedQuestionIds.size}</strong>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {(groupFilter !== 'all' ||
                  subjectFilter !== 'all' ||
                  standardFilter !== 'all' ||
                  unitFilter !== 'all' ||
                  lessonFilter !== 'all' ||
                  statusFilter !== 'all' ||
                  verificationFilter !== 'all' ||
                  difficultyFilter !== 'all' ||
                  searchQuery.trim() !== '') && (
                  <button
                    className="admin-btn admin-btn-secondary"
                    onClick={() => {
                      qbSyllabusCascade.resetFilters()
                      setStatusFilter('all')
                      setVerificationFilter('all')
                      setDifficultyFilter('all')
                      setSearchQuery('')
                      setDebouncedSearchQuery('')
                      setPage(1)
                    }}
                    title="Reset all syllabus and status filters"
                  >
                    <RefreshCcw size={14} />
                    <span>Reset Filters</span>
                  </button>
                )}
                <button className="admin-btn admin-btn-secondary" onClick={toggleSelectAllVisible} disabled={questions.length === 0}>
                  {selectedQuestionIds.size === questions.length && questions.length > 0 ? 'Deselect All Visible' : 'Select All Visible'}
                </button>
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={handleGenerateExplanations}
                  disabled={questions.length === 0 || isGeneratingExplanations}
                  title="Generate textbook-grounded English & Tamil explanations for selected or missing-explanation MCQs (preview before saving)"
                >
                  <span>{isGeneratingExplanations ? 'Generating Explanations...' : '📚 Generate Explanations'}</span>
                </button>
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={() => handleBulkReview('approve')}
                  disabled={selectedStagingIds.length === 0 || isBulkReviewing || isBulkPublishing || isBulkDeleting}
                  style={{
                    borderColor: 'rgba(16, 185, 129, 0.45)',
                    color: selectedStagingIds.length > 0 ? '#34d399' : undefined,
                  }}
                  title="Approve selected staging questions (keeps them in staging until you click Publish)"
                >
                  <CheckCircle2 size={14} />
                  <span>Approve Selected ({selectedStagingIds.length})</span>
                </button>
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={() => handleBulkReview('reject')}
                  disabled={selectedQuestionIds.size === 0 || isBulkReviewing || isBulkPublishing || isBulkDeleting}
                  style={{
                    borderColor: 'rgba(245, 158, 11, 0.45)',
                    color: selectedQuestionIds.size > 0 ? '#fbbf24' : undefined,
                  }}
                  title="Reject selected questions (hides them from students)"
                >
                  <AlertCircle size={14} />
                  <span>Reject Selected ({selectedQuestionIds.size})</span>
                </button>
                <button
                  className="admin-btn admin-bulk-publish-btn"
                  onClick={() => setIsBulkPublishModalOpen(true)}
                  disabled={selectedStagingIds.length === 0 || isBulkPublishing || isBulkDeleting}
                >
                  <span>🚀 Bulk Publish Selected ({selectedStagingIds.length})</span>
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  onClick={() => setIsAutoPublishAgentOpen(true)}
                  style={{
                    background: 'linear-gradient(135deg, rgba(99, 102, 241, 0.92), rgba(139, 92, 246, 0.92), rgba(6, 182, 212, 0.88))',
                    color: '#fff',
                    border: '1px solid rgba(165, 180, 252, 0.55)',
                    boxShadow: '0 0 18px rgba(139, 92, 246, 0.38)',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                  title="Launch AI Auto Publish Agent for one-click syllabus-wise validation, deduplication, and publishing"
                >
                  <Bot size={15} />
                  <span>AI AUTO PUBLISH AGENT</span>
                </button>
                <button className="admin-btn admin-btn-secondary" onClick={handleDeleteSelected} disabled={selectedQuestionIds.size === 0 || isBulkDeleting}>
                  <Trash2 size={14} />
                  <span>Delete Selected ({selectedQuestionIds.size})</span>
                </button>
                <button
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  onClick={handleDeleteAllFiltered}
                  disabled={filteredTotal === 0 || isBulkDeleting || isPreviewingFilteredDelete}
                >
                  <Trash2 size={14} />
                  <span>
                    {isPreviewingFilteredDelete
                      ? 'Verifying Count...'
                      : isBulkDeleting
                        ? 'Deleting...'
                        : `Delete All Filtered (${filteredTotal})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Questions Table */}
        <div className="admin-table-scroll-hint">
          <span>← Swipe horizontally to view all columns & action buttons →</span>
        </div>
        <div className="admin-table-wrapper glass">
          <table className="admin-table">
            <thead>
              <tr>
                <th style={{ width: '40px' }}>Sel</th>
                <th style={{ width: '70px' }}>ID</th>
                <th style={{ width: '120px' }}>Status</th>
                <th style={{ width: '140px' }}>Group & Unit</th>
                <th style={{ width: '230px' }}>Lesson & Topic</th>
                <th>Question & Options</th>
                <th style={{ width: '130px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody style={{ opacity: isLoading && questions.length > 0 ? 0.65 : 1, transition: 'opacity 0.15s ease' }}>
              {isLoading && questions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                    Loading questions from PostgreSQL...
                  </td>
                </tr>
              ) : questions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                    No questions found matching your filter criteria.
                  </td>
                </tr>
              ) : (
                questions.map((q) => (
                  <tr key={q.id}>
                    <td>
                      <input type="checkbox" checked={selectedQuestionIds.has(q.id)} onChange={() => toggleSelectQuestion(q.id)} />
                    </td>
                    <td>
                      <span className="qid-badge">#{q.id}</span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <span className={`status-badge ${q.status === 'published' ? 'status-published' : 'status-staging'}`}>
                          {q.status === 'published' ? <CheckCircle size={12} /> : <Clock size={12} />}
                          {q.status}
                        </span>
                        {q.verificationStatus && (
                          <span className={`verif-badge-${q.verificationStatus}`}>
                            {q.verificationStatus === 'verified' && <CheckCircle2 size={11} />}
                            {q.verificationStatus === 'needs_review' && <AlertCircle size={11} />}
                            {q.verificationStatus === 'rejected' && <X size={11} />}
                            {q.verificationStatus === 'verified' ? 'Verified' : q.verificationStatus === 'needs_review' ? 'Needs Review' : 'Rejected'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        <span className="ai-tag-pill ai-tag-group" style={{ alignSelf: 'flex-start', fontSize: '0.7rem' }}>
                          {q.category ? q.category.toUpperCase() : 'GROUP1'}
                        </span>
                        <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>Unit {q.unitId}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Class {q.classId || 'N/A'}</div>
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.2rem' }}>
                        {q.lessonTitle}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{q.subject}</div>
                      {q.topic && (
                        <div style={{ fontSize: '0.72rem', color: '#c084fc', marginTop: '0.25rem', fontWeight: 500 }}>
                          📌 {q.topic}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="table-question-title">{q.question}</div>
                      <div className="table-options-grid">
                        {q.options.map((opt, i) => (
                          <div
                            key={i}
                            className={`table-option-pill ${i === q.correctAnswer ? 'correct' : 'normal'}`}
                          >
                            <span className="pill-letter">{String.fromCharCode(65 + i)}</span>
                            <span className="pill-text">{opt}</span>
                          </div>
                        ))}
                      </div>
                      {(q.sourcePage || q.sourceReference) && (
                        <div style={{ marginTop: '0.45rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                          <span className="source-page-pill">
                            <BookOpen size={11} />
                            <span>{q.sourceReference ? q.sourceReference : 'Samacheer Kalvi'}</span>
                            {q.sourcePage ? ` (Page ${q.sourcePage})` : ''}
                          </span>
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="table-actions" style={{ justifyContent: 'flex-end' }}>
                        <button
                          className="table-action-btn"
                          title="Edit Question & Options"
                          onClick={() => handleOpenEditModal(q)}
                        >
                          <Edit2 size={14} />
                        </button>
                        <button
                          className={`table-action-btn ${q.status === 'published' ? '' : 'table-action-publish'}`}
                          title={q.status === 'published' ? 'Revert to Staging' : 'Publish Question to Quiz'}
                          onClick={() => handleTogglePublish(q)}
                        >
                          {q.status === 'published' ? <Clock size={14} /> : <CheckCircle size={14} />}
                        </button>
                        <button
                          className="table-action-btn table-action-delete"
                          title="Delete Question"
                          onClick={() => setIsDeleting(q)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="admin-pagination">
              <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                Page {page} of {totalPages} ({filteredTotal} items)
              </span>
              <div className="pagination-controls">
                <button
                  className="table-action-btn"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  className="table-action-btn"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
        </>
        )}

        {/* Section 2: Textbook Management */}
        {isTextbooks && (
          <div className="admin-textbooks-section">
            {/* Sub-tab Switcher: Google Drive Textbooks (Student Library) vs AI Indexing & Uploads */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                marginBottom: '1.25rem',
                padding: '0.35rem',
                borderRadius: '12px',
                background: 'rgba(15, 23, 42, 0.72)',
                border: '1px solid rgba(148, 163, 184, 0.18)',
                width: 'fit-content',
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                className={`admin-btn ${textbookMgmtSubTab === 'drive_library' ? 'admin-btn-primary' : 'admin-btn-secondary'}`}
                onClick={() => setTextbookMgmtSubTab('drive_library')}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
              >
                <Cloud size={15} />
                <span>Google Drive Textbooks</span>
              </button>
              <button
                type="button"
                className={`admin-btn ${textbookMgmtSubTab === 'ai_indexing' ? 'admin-btn-primary' : 'admin-btn-secondary'}`}
                onClick={() => setTextbookMgmtSubTab('ai_indexing')}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
              >
                <BookOpen size={15} />
                <span>AI Indexing &amp; Textbook Uploads</span>
              </button>
            </div>

            {textbookMgmtSubTab === 'drive_library' ? (
              <GoogleDriveTextbooksTab
                token={token}
                onConnectGoogleDrive={handleConnectGoogleDrive}
              />
            ) : (
            <>
            <div className="admin-section-header">
              <div>
                <h2 className="admin-section-title">Samacheer Kalvi Textbook Management</h2>
                <p className="admin-section-subtitle">
                  Upload, process, and manage Classes 6–12 Samacheer Kalvi textbooks in Tamil & English. Texts are extracted, OCR-verified, and mapped to syllabus units for AI generation.
                </p>
              </div>
              <div className="admin-section-actions">
                <button
                  className="admin-btn admin-btn-primary"
                  onClick={() => {
                    setReplacingTextbookId(null)
                    setTbGroup('group1')
                    setTbStandard('6th')
                    setTbSubject('Tamil')
                    setTbMedium('Tamil')
                    setTbTerm('Term 1')
                    setTbBookName(
                      generateSamacheerBookName({
                        standard: '6th',
                        subject: 'Tamil',
                        medium: 'Tamil',
                        term: 'Term 1',
                      })
                    )
                    setTbIsCustomBookName(false)
                    setTbFile(null)
                    setTbUploadError(null)
                    setIsUploadTextbookModalOpen(true)
                  }}
                >
                  <UploadCloud size={16} />
                  <span>Upload Textbook PDF</span>
                </button>
                <button className="admin-btn admin-btn-secondary" onClick={() => fetchTextbooks(false)} title="Refresh textbooks">
                  <RefreshCw size={15} className={textbooksLoading ? 'spin-icon' : ''} />
                </button>
              </div>
            </div>

            {/* Google Drive OAuth & Metadata-Only Textbook Sync Panel */}
            <GoogleDriveTextbooksPanel
              token={token}
              onSyncCompleted={() => fetchTextbooks(false)}
            />

            {isDriveVerifiedForTextbooks && (
            <>
            {/* Global Textbook Extraction & Indexing Control Center (Standards 6–12) */}
            <TextbookIndexingControlCenter
              token={token}
              standardFilter={textbookStandardFilter}
              mediumFilter={textbookMediumFilter}
              onRefreshTextbooks={() => fetchTextbooks(false)}
              showToast={showToast}
            />

            {/* Filter Bar */}
            <div className="admin-filter-bar glass">
              <div className="admin-filter-pills">
                <div className="admin-search-wrapper" style={{ minWidth: '220px', flex: '1' }}>
                  <Search size={15} className="admin-search-icon" />
                  <input
                    type="text"
                    className="admin-search-input"
                    placeholder="Search by book name, subject, standard..."
                    value={textbookSearch}
                    onChange={(e) => setTextbookSearch(e.target.value)}
                  />
                </div>
                <div className="admin-filter-group">
                  {/* 2. All Groups */}
                  <select
                    className="filter-select"
                    value={textbookGroupFilter}
                    onChange={(e) => {
                      setTextbookGroupFilter(e.target.value)
                      setTextbookSubjectFilter('all')
                    }}
                  >
                    <option value="all">All Groups</option>
                    <option value="group1">Group 1</option>
                    <option value="group2">Group 2</option>
                    <option value="group4">Group 4</option>
                  </select>

                  {/* 3. All Standards */}
                  <select
                    className="filter-select"
                    value={textbookStandardFilter}
                    onChange={(e) => {
                      setTextbookStandardFilter(e.target.value)
                      setTextbookSubjectFilter('all')
                    }}
                  >
                    <option value="all">All Standards (6th–12th)</option>
                    {STANDARDS_LIST.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.shortLabel} Standard
                      </option>
                    ))}
                  </select>

                  {/* 4. All Subjects (NEW) */}
                  <select
                    className="filter-select"
                    value={textbookSubjectFilter}
                    onChange={(e) => setTextbookSubjectFilter(e.target.value)}
                  >
                    <option value="all">All Subjects</option>
                    {textbookFilterSubjects.map((subj) => (
                      <option key={subj} value={subj}>
                        {subj}
                      </option>
                    ))}
                  </select>

                  {/* 5. All Mediums */}
                  <select
                    className="filter-select"
                    value={textbookMediumFilter}
                    onChange={(e) => setTextbookMediumFilter(e.target.value)}
                  >
                    <option value="all">All Mediums</option>
                    <option value="English">English</option>
                    <option value="Tamil">Tamil</option>
                  </select>

                  {/* 6. All Statuses */}
                  <select
                    className="filter-select"
                    value={textbookStatusFilter}
                    onChange={(e) => setTextbookStatusFilter(e.target.value)}
                  >
                    <option value="all">All Statuses</option>
                    <option value="completed">Completed</option>
                    <option value="processing">Processing</option>
                    <option value="uploaded">Uploaded</option>
                    <option value="failed">Failed</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Top Delete Actions Toolbar Section for Textbooks */}
            <div className="admin-delete-section glass">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    id="selectAllTextbooksCheckbox"
                    checked={filteredTextbooks.length > 0 && selectedTextbookIds.size === filteredTextbooks.length}
                    onChange={handleSelectAllTextbooks}
                    style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: '#ef4444' }}
                  />
                  <label
                    htmlFor="selectAllTextbooksCheckbox"
                    style={{ fontSize: '0.84rem', fontWeight: 600, color: '#f8fafc', cursor: 'pointer' }}
                  >
                    Select All ({filteredTextbooks.length} Textbooks)
                  </label>
                </div>

                {selectedTextbookIds.size > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <span
                      style={{
                        fontSize: '0.76rem',
                        background: 'rgba(239, 68, 68, 0.15)',
                        color: '#fca5a5',
                        padding: '0.2rem 0.6rem',
                        borderRadius: '999px',
                        border: '1px solid rgba(239, 68, 68, 0.3)',
                        fontWeight: 600,
                      }}
                    >
                      {selectedTextbookIds.size} Selected
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedTextbookIds(new Set())}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#94a3b8',
                        fontSize: '0.74rem',
                        cursor: 'pointer',
                        textDecoration: 'underline',
                      }}
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {/* Action Buttons: Delete Selected & Delete All */}
              <div className="admin-delete-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                {/* Option 1: Delete Selected */}
                <button
                  type="button"
                  className="admin-btn"
                  disabled={selectedTextbookIds.size === 0 || isDeletingTextbookBatch}
                  onClick={() => setShowDeleteSelectedTextbooksModal(true)}
                  style={{
                    background: selectedTextbookIds.size > 0 ? '#ef4444' : 'rgba(239, 68, 68, 0.15)',
                    color: selectedTextbookIds.size > 0 ? '#ffffff' : '#94a3b8',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    padding: '0.45rem 0.95rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: selectedTextbookIds.size > 0 ? 'pointer' : 'not-allowed',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    boxShadow: selectedTextbookIds.size > 0 ? '0 4px 12px rgba(239, 68, 68, 0.3)' : 'none',
                  }}
                  title={
                    selectedTextbookIds.size > 0
                      ? `Delete ${selectedTextbookIds.size} selected textbook(s)`
                      : 'Select one or more textbooks to delete'
                  }
                >
                  <Trash2 size={15} />
                  <span>Delete Selected ({selectedTextbookIds.size})</span>
                </button>

                {/* Option 2: Delete All */}
                <button
                  type="button"
                  className="admin-btn"
                  disabled={filteredTextbooks.length === 0 || isDeletingTextbookBatch}
                  onClick={() => setShowDeleteAllTextbooksModal(true)}
                  style={{
                    background: 'rgba(239, 68, 68, 0.1)',
                    color: '#f87171',
                    border: '1px solid rgba(239, 68, 68, 0.45)',
                    padding: '0.45rem 0.95rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: filteredTextbooks.length > 0 ? 'pointer' : 'not-allowed',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                  }}
                  title={`Delete all ${filteredTextbooks.length} textbooks in the current filtered view`}
                >
                  <AlertTriangle size={15} />
                  <span>Delete All ({filteredTextbooks.length})</span>
                </button>
              </div>
            </div>

            {/* Textbooks Table */}
            <div className="admin-table-wrapper glass">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th style={{ width: '40px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={filteredTextbooks.length > 0 && selectedTextbookIds.size === filteredTextbooks.length}
                        onChange={handleSelectAllTextbooks}
                        style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: '#ef4444' }}
                        title="Select All Textbooks"
                      />
                    </th>
                    <th style={{ width: '60px' }}>ID</th>
                    <th style={{ width: '90px' }}>Group</th>
                    <th style={{ width: '130px' }}>Standard</th>
                    <th style={{ width: '160px' }}>Subject</th>
                    <th style={{ width: '110px' }}>Medium</th>
                    <th>Book Name</th>
                    <th style={{ width: '100px' }}>Pages / Size</th>
                    <th style={{ width: '140px' }}>Status</th>
                    <th style={{ width: '130px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {textbooksLoading && textbooksList.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
                        Loading textbooks...
                      </td>
                    </tr>
                  ) : filteredTextbooks.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-secondary)' }}>
                        <BookOpen size={36} style={{ margin: '0 auto 0.75rem', opacity: 0.4 }} />
                        <p style={{ fontWeight: 600 }}>No textbooks match the selected filters</p>
                        <p style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>
                          Try clearing filters or uploading Classes 6–12 Samacheer Kalvi PDFs.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    pagedTextbooks.map((tb) => {
                      const isSelected = selectedTextbookIds.has(tb.id)
                      return (
                        <tr
                          key={tb.id}
                          style={{
                            background: isSelected ? 'rgba(239, 68, 68, 0.08)' : undefined,
                            transition: 'background 0.15s ease',
                          }}
                        >
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleSelectTextbook(tb.id)}
                              style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: '#ef4444' }}
                            />
                          </td>
                          <td>
                            <span className="qid-badge">#{tb.id}</span>
                          </td>
                          <td>
                            <span className="ai-tag-pill ai-tag-group" style={{ fontSize: '0.7rem' }}>
                              {tb.groupId?.toUpperCase()}
                            </span>
                          </td>
                          <td style={{ fontWeight: 600 }}>{tb.standard}</td>
                          <td>{tb.subject}</td>
                          <td>
                            <span style={{ fontSize: '0.8rem', color: tb.medium === 'Tamil' ? '#fbbf24' : '#38bdf8' }}>
                              {tb.medium} {tb.term && tb.term !== 'Full Year' ? `(${tb.term})` : ''}
                            </span>
                          </td>
                          <td style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{tb.bookName}</td>
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            {tb.pageCount > 0 ? `${tb.pageCount} pgs` : 'Pending'}
                            {tb.fileSize ? ` • ${(tb.fileSize / (1024 * 1024)).toFixed(1)}MB` : ''}
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                              <span className={`status-pill-${tb.status}`}>
                                {tb.status === 'completed' && <CheckCircle size={11} />}
                                {tb.status === 'processing' && <RefreshCw size={11} className="spin-icon" />}
                                {tb.status === 'uploaded' && <Clock size={11} />}
                                {tb.status === 'failed' && <AlertTriangle size={11} />}
                                <span>{tb.status.toUpperCase()}</span>
                              </span>
                              {tb.status === 'processing' && tb.job && (
                                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                                  <div style={{ width: '100%', height: '4px', background: 'rgba(255,255,255,0.1)', borderRadius: '2px', overflow: 'hidden', marginTop: '2px' }}>
                                    <div style={{ width: `${tb.job.progressPercent || 20}%`, height: '100%', background: 'var(--gold-primary)' }} />
                                  </div>
                                  <span style={{ fontSize: '0.68rem' }}>{tb.job.stepDescription || 'Extracting...'}</span>
                                </div>
                              )}
                              {tb.status === 'failed' && tb.errorMessage && (
                                <span style={{ fontSize: '0.7rem', color: '#f87171' }} title={tb.errorMessage}>
                                  {tb.errorMessage.slice(0, 30)}...
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="table-actions" style={{ justifyContent: 'flex-end' }}>
                              <button
                                className="table-action-btn"
                                title="Preview PDF"
                                onClick={() =>
                                  setViewingDriveMaterial({
                                    id: tb.id,
                                    fileName: tb.bookName.toLowerCase().endsWith('.pdf') ? tb.bookName : `${tb.bookName}.pdf`,
                                    fileSize: tb.fileSize,
                                    group: tb.groupId,
                                    subject: tb.subject,
                                    standard: tb.standard,
                                    term: tb.term || undefined,
                                    medium: tb.medium,
                                    viewUrl: tb.viewUrl || `/api/textbooks/${tb.id}/view`,
                                  })
                                }
                                style={{ background: 'rgba(99, 102, 241, 0.15)', color: '#818cf8', borderColor: 'rgba(99, 102, 241, 0.3)' }}
                              >
                                <ExternalLink size={14} />
                              </button>
                              <a
                                href={getApiUrl(tb.downloadUrl || `/api/textbooks/${tb.id}/download`)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="table-action-btn"
                                title="Download PDF"
                                style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', borderColor: 'rgba(16, 185, 129, 0.3)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                              >
                                <Download size={14} />
                              </a>
                              <button
                                className="table-action-btn"
                                title="View Details & Extracted Pages"
                                onClick={() => handleViewTextbookDetails(tb)}
                              >
                                <Eye size={14} />
                              </button>
                              <button
                                className="table-action-btn"
                                title="Reprocess Text & OCR"
                                onClick={() => handleReprocessTextbook(tb)}
                              >
                                <RefreshCw size={14} />
                              </button>
                              <button
                                className="table-action-btn"
                                title="Replace Textbook PDF"
                                onClick={() => {
                                  setReplacingTextbookId(tb.id)
                                  setTbGroup(tb.groupId as any)
                                  setTbStandard(normalizeStandardId(tb.standard))
                                  setTbSubject(tb.subject)
                                  setTbMedium(tb.medium)
                                  setTbTerm(tb.term || 'Full Year')
                                  setTbBookName(tb.bookName)
                                  setTbIsCustomBookName(true)
                                  setTbFile(null)
                                  setTbUploadError(null)
                                  setIsUploadTextbookModalOpen(true)
                                }}
                              >
                                <Edit2 size={14} />
                              </button>
                              <button
                                className="table-action-btn table-action-delete"
                                title="Delete Textbook"
                                onClick={() => setDeletingTextbook(tb)}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>

              {filteredTextbooks.length > 0 && (
                <div className="admin-pagination" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Showing {Math.min((Math.min(textbookPage, textbookTotalPages) - 1) * textbookPageSize + 1, filteredTextbooks.length)}–{Math.min(Math.min(textbookPage, textbookTotalPages) * textbookPageSize, filteredTextbooks.length)} of {filteredTextbooks.length} filtered
                    {textbooksList.length !== filteredTextbooks.length ? ` (${textbooksList.length} total)` : ` (${textbooksList.length} total)`}
                    {textbookTotalPages > 1 ? ` • Page ${Math.min(textbookPage, textbookTotalPages)} of ${textbookTotalPages}` : ''}
                  </span>
                  <div className="pagination-controls" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <select
                      className="filter-select"
                      style={{ padding: '0.28rem 0.55rem', fontSize: '0.8rem', minWidth: '90px' }}
                      value={textbookPageSize}
                      onChange={(e) => {
                        setTextbookPageSize(Number(e.target.value))
                        setTextbookPage(1)
                      }}
                      title="Rows per page"
                    >
                      <option value={25}>25 / page</option>
                      <option value={50}>50 / page</option>
                      <option value={100}>100 / page</option>
                      <option value={500}>Show All ({filteredTextbooks.length})</option>
                    </select>
                    {textbookTotalPages > 1 && (
                      <>
                        <button
                          className="table-action-btn"
                          disabled={textbookPage <= 1}
                          onClick={() => setTextbookPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronLeft size={16} />
                        </button>
                        <button
                          className="table-action-btn"
                          disabled={textbookPage >= textbookTotalPages}
                          onClick={() => setTextbookPage((p) => Math.min(textbookTotalPages, p + 1))}
                        >
                          <ChevronRight size={16} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
            </>
            )}
            </>
            )}
          </div>
        )}

        {/* Section 3: Study Notes Management */}
        {isNotes && (
          <>
            {/* Toolbar & Filters (matches Question Bank layout exactly) */}
            <div className="admin-toolbar glass">
              <div className="admin-toolbar-row">
                <div className="admin-search-wrapper">
                  <Search size={16} className="admin-search-icon" />
                  <input
                    type="text"
                    className="admin-search-input"
                    placeholder="Search by ID, title, lesson, subject, or content..."
                    value={notesSearchQuery}
                    onChange={(e) => {
                      setNotesSearchQuery(e.target.value)
                      setNotesPage(1)
                    }}
                  />
                </div>

                <div className="admin-action-buttons">
                  <button
                    className="admin-btn admin-btn-cloud-ai"
                    onClick={() => handleOpenCloudAiGenerator('notes')}
                    title="Generate syllabus-based study notes from Samacheer Kalvi textbooks with Claude AI"
                  >
                    <Sparkles size={16} />
                    <span>Claude AI Generator</span>
                  </button>
                  <button className="admin-btn admin-btn-primary" onClick={handleOpenAddNoteModal}>
                    <Plus size={16} />
                    <span>Add Study Notes</span>
                  </button>
                  <button className="admin-btn admin-btn-secondary" onClick={() => setIsNotesBulkUploadModalOpen(true)}>
                    <Upload size={16} />
                    <span>Bulk Upload</span>
                  </button>
                  <button
                    className="admin-btn admin-btn-secondary"
                    onClick={() => {
                      setIsUsersModalOpen(true)
                      fetchAdminUsers()
                    }}
                    title="Manage Admin Logins"
                  >
                    <Users size={16} />
                    <span>Admin Users</span>
                  </button>
                  <button className="admin-btn admin-btn-secondary" onClick={fetchNotes} title="Refresh table data">
                    <RefreshCw size={15} className={notesLoading ? 'spin-icon' : ''} />
                  </button>
                </div>
              </div>

              <div className="admin-filter-pills">
                <SyllabusCascadeSelector
                  cascade={notesSyllabusCascade}
                  allowAll={true}
                  variant="filter"
                  extraFilters={
                    <>
                      <div className="ai-field">
                        <label>Status</label>
                        <select
                          className="ai-select qb-syllabus-select"
                          aria-label="Status"
                          value={notesStatusFilter}
                          onChange={(e) => {
                            setNotesStatusFilter(e.target.value as any)
                            setNotesPage(1)
                          }}
                        >
                          <option value="all">All Statuses</option>
                          <option value="staging">Staging Only (Under Review)</option>
                          <option value="published">Published Only (Live on Website)</option>
                        </select>
                      </div>

                      <div className="ai-field">
                        <label>Language</label>
                        <select
                          className="ai-select qb-syllabus-select"
                          aria-label="Language"
                          value={notesLanguageFilter}
                          onChange={(e) => {
                            setNotesLanguageFilter(e.target.value as any)
                            setNotesPage(1)
                          }}
                        >
                          <option value="all">All Languages</option>
                          <option value="tamil">Tamil (தமிழ்)</option>
                          <option value="english">English</option>
                        </select>
                      </div>
                    </>
                  }
                />

                <div className="qb-filter-actions-row">
                  <div className="admin-filter-count">
                    Showing <strong>{notesList.length}</strong> of <strong>{notesFilteredTotal}</strong> matching study notes | Selected: <strong>{selectedNoteIds.size}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {(notesGroupFilter !== 'all' ||
                      notesSubjectFilter !== 'all' ||
                      notesStandardFilter !== 'all' ||
                      notesUnitFilter !== 'all' ||
                      notesLessonFilter !== 'all' ||
                      notesStatusFilter !== 'all' ||
                      notesLanguageFilter !== 'all' ||
                      notesSearchQuery.trim() !== '') && (
                      <button
                        className="admin-btn admin-btn-secondary"
                        onClick={() => {
                          notesSyllabusCascade.resetFilters()
                          setNotesStatusFilter('all')
                          setNotesLanguageFilter('all')
                          setNotesSearchQuery('')
                          setNotesPage(1)
                        }}
                        title="Reset all syllabus and status filters"
                      >
                        <RefreshCcw size={14} />
                        <span>Reset Filters</span>
                      </button>
                    )}
                    <button className="admin-btn admin-btn-secondary" onClick={toggleSelectAllVisibleNotes} disabled={notesList.length === 0}>
                      {selectedNoteIds.size === notesList.length && notesList.length > 0 ? 'Deselect All Visible' : 'Select All Visible'}
                    </button>
                    <button
                      className="admin-btn admin-bulk-publish-btn"
                      onClick={() => setIsNotesBulkPublishModalOpen(true)}
                      disabled={selectedStagingNoteIds.length === 0 || isNotesBulkPublishing || notesBulkDeleting}
                    >
                      <span>🚀 Bulk Publish Selected ({selectedStagingNoteIds.length})</span>
                    </button>
                    <button className="admin-btn admin-btn-secondary" onClick={handleDeleteSelectedNotes} disabled={selectedNoteIds.size === 0 || notesBulkDeleting}>
                      <Trash2 size={14} />
                      <span>Delete Selected ({selectedNoteIds.size})</span>
                    </button>
                    <button className="admin-btn" style={{ background: '#ef4444', color: '#fff' }} onClick={handleDeleteAllFilteredNotes} disabled={notesFilteredTotal === 0 || notesBulkDeleting}>
                      <Trash2 size={14} />
                      <span>{notesBulkDeleting ? 'Deleting...' : `Delete All Filtered (${notesFilteredTotal})`}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Study Notes Table */}
            <div className="admin-table-scroll-hint">
              <span>← Swipe horizontally to view all columns & action buttons →</span>
            </div>
            <div className="admin-table-wrapper glass">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th style={{ width: '40px' }}>Sel</th>
                    <th style={{ width: '70px' }}>ID</th>
                    <th style={{ width: '120px' }}>Status</th>
                    <th style={{ width: '140px' }}>Group & Unit</th>
                    <th style={{ width: '230px' }}>Lesson & Subject</th>
                    <th>Note Title & Content Excerpt</th>
                    <th style={{ width: '150px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {notesLoading ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                        Loading study notes from PostgreSQL...
                      </td>
                    </tr>
                  ) : notesList.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                        No study notes found matching your filter criteria.
                      </td>
                    </tr>
                  ) : (
                    notesList.map((n) => (
                      <tr key={n.id}>
                        <td>
                          <input type="checkbox" checked={selectedNoteIds.has(n.id)} onChange={() => toggleSelectNote(n.id)} />
                        </td>
                        <td>
                          <span className="qid-badge">#{n.id}</span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            <span className={`status-badge ${n.status === 'published' ? 'status-published' : 'status-staging'}`}>
                              {n.status === 'published' ? <CheckCircle size={12} /> : <Clock size={12} />}
                              {n.status}
                            </span>
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                              {n.language || 'English'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                            <span className="ai-tag-pill ai-tag-group" style={{ alignSelf: 'flex-start', fontSize: '0.7rem' }}>
                              {n.category ? n.category.toUpperCase() : 'GROUP 1'}
                            </span>
                            <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>Unit {n.unitId}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Class {n.classId || '6'}</div>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.2rem' }}>
                            {n.lessonNumber && (
                              <span className="source-page-pill" style={{ color: 'var(--gold-primary)', borderColor: 'rgba(255, 215, 0, 0.4)', fontWeight: 700, fontSize: '0.75rem', padding: '0.15rem 0.45rem' }}>
                                Lesson {n.lessonNumber}
                              </span>
                            )}
                            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                              {n.lessonTitle}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{n.subject}</div>
                          {n.lessonId && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'monospace', opacity: 0.85, marginTop: '0.15rem' }}>
                              ID: {n.lessonId}
                            </div>
                          )}
                          {n.topic && (
                            <div style={{ fontSize: '0.72rem', color: '#c084fc', marginTop: '0.25rem', fontWeight: 500 }}>
                              📌 {n.topic}
                            </div>
                          )}
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, color: '#fef08a', marginBottom: '0.25rem', fontSize: '0.9rem' }}>
                            {n.title}
                          </div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.4, maxHeight: '3.6em', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {n.content ? n.content.replace(/^[#*`\s-]+/gm, '').slice(0, 160) + '...' : 'No preview content available'}
                          </div>
                          {n.sourceReference && (
                            <div style={{ marginTop: '0.45rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                              <span className="source-page-pill">
                                <BookOpen size={11} />
                                <span>{n.sourceReference}</span>
                              </span>
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="table-actions" style={{ justifyContent: 'flex-end' }}>
                            <button
                              className="table-action-btn"
                              title="Full Preview Note"
                              onClick={() => setPreviewingNote(n)}
                            >
                              <Eye size={14} />
                            </button>
                            <button
                              className="table-action-btn"
                              title="Edit Study Note"
                              onClick={() => {
                                const noteToEdit = { ...n }
                                if (!noteToEdit.lessonId && noteToEdit.lessonTitle) {
                                  const currentCat = noteToEdit.category || 'group2'
                                  const subjects = getSubjectsForGroup(currentCat as any)
                                  const subj = subjects.find((s: any) => s.name === noteToEdit.subject || s.id === noteToEdit.subject) || subjects[0]
                                  const lessons = getLessonsForSelection(currentCat as any, subj?.id || 'general-studies', noteToEdit.classId || 6, noteToEdit.unitId || 1)
                                  const matched = lessons.find((l: any) => l.title === noteToEdit.lessonTitle || l.title.includes(noteToEdit.lessonTitle) || noteToEdit.lessonTitle.includes(l.title))
                                  if (matched) {
                                    noteToEdit.lessonId = matched.id
                                    noteToEdit.lessonNumber = matched.lessonNumber
                                  }
                                }
                                setEditingNote(noteToEdit)
                                setNotesPdfFile(null)
                                setNotesRemoveExistingPdf(false)
                                setNotesUploadProgress(0)
                                setShowNotesPdfPreview(Boolean(noteToEdit.hasPdf))
                                setIsNotesModalExpanded(true)
                                setNotesPreviewTab('edit')
                                setIsNotesEditModalOpen(true)
                              }}
                            >
                              <Edit2 size={14} />
                            </button>
                            <button
                              className={`table-action-btn ${n.status === 'published' ? '' : 'table-action-publish'}`}
                              title={n.status === 'published' ? 'Revert to Staging' : 'Publish Note to Study Materials'}
                              onClick={() => handleTogglePublishNote(n)}
                            >
                              {n.status === 'published' ? <Clock size={14} /> : <CheckCircle size={14} />}
                            </button>
                            <button
                              className="table-action-btn table-action-delete"
                              title="Delete Study Note"
                              onClick={() => setIsDeletingNote(n)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>

              {/* Notes Pagination Controls */}
              {Math.ceil(notesFilteredTotal / notesPageSize) > 1 && (
                <div className="admin-pagination">
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Page {notesPage} of {Math.ceil(notesFilteredTotal / notesPageSize)} ({notesFilteredTotal} items)
                  </span>
                  <div className="pagination-controls">
                    <button
                      className="table-action-btn"
                      disabled={notesPage <= 1}
                      onClick={() => setNotesPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      className="table-action-btn"
                      disabled={notesPage >= Math.ceil(notesFilteredTotal / notesPageSize)}
                      onClick={() => setNotesPage((p) => Math.min(Math.ceil(notesFilteredTotal / notesPageSize), p + 1))}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {/* Dynamic Study Materials Management System */}
        {isStudyMaterialsManagement && (
          <div className="admin-study-materials-mgmt-section" style={{ width: '100%' }}>
            <ErrorBoundary key="smm" compact fallbackTitle="Study Materials Management failed to render">
              <StudyMaterialsManagement token={token} />
            </ErrorBoundary>
          </div>
        )}

        {/* Mock Test Management Module */}
        {isMockTests && (
          <div className="admin-mock-tests-mgmt-section" style={{ width: '100%' }}>
            <ErrorBoundary key="mtm" compact fallbackTitle="Mock Test Management failed to render">
              <MockTestManagement token={token} onPublishedCountChange={setPublishedMockTestsCount} />
              <GradeAndProgressSettings token={token} />
            </ErrorBoundary>
          </div>
        )}

        {/* Mock Test MCQ Generator Module */}
        {isMockTestGenerator && (
          <div className="admin-mock-tests-mgmt-section" style={{ width: '100%' }}>
            <ErrorBoundary key="mtmg" compact fallbackTitle="Mock Test MCQ Generator failed to render">
              <MockTestMcqGenerator token={token} onPublishedCountChange={setPublishedMockTestsCount} />
            </ErrorBoundary>
          </div>
        )}

        {/* Test Batch Management Module */}
        {isTestBatches && (
          <div className="admin-mock-tests-mgmt-section" style={{ width: '100%' }}>
            <ErrorBoundary key="tbm" compact fallbackTitle="Test Batch Management failed to render">
              <TestBatchManager token={token} />
            </ErrorBoundary>
          </div>
        )}

        {/* Previous Year Papers Management Module */}
        {isPreviousYearPapers && (
          <div className="admin-mock-tests-mgmt-section" style={{ width: '100%' }}>
            <ErrorBoundary key="pypm" compact fallbackTitle="Previous Year Papers Management failed to render">
              <PreviousYearPapersManager token={token} />
            </ErrorBoundary>
          </div>
        )}

        {/* Daily Current Affairs Management Module */}
        {isCurrentAffairs && (
          <div className="admin-current-affairs-section" style={{ width: '100%' }}>
            <ErrorBoundary key="current-affairs" compact fallbackTitle="Current Affairs Management failed to render">
              <CurrentAffairsManager token={token} />
            </ErrorBoundary>
          </div>
        )}

        {/* Section 4: Google Drive PDF Materials Management */}
        {isGdrive && (
          <div className="admin-gdrive-section">
            {/* Google Drive Status Banner Card */}
            <div className="gdrive-status-card" style={{ marginBottom: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', width: '100%' }}>
                <div className="gdrive-status-info">
                  <div className="gdrive-status-icon-box">
                    <Cloud size={28} />
                  </div>
                  <div className="gdrive-status-details">
                    <div className="gdrive-status-title-row">
                      <h3 className="gdrive-status-title">Google Drive Cloud Storage</h3>
                      {isConnectingDrive ? (
                        <span className="gdrive-status-badge" style={{ background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(245, 158, 11, 0.4)', color: '#fbbf24' }}>
                          <RefreshCw size={13} className="spinning" />
                          Connecting...
                        </span>
                      ) : isDriveVerifiedForTextbooks ? (
                        <span className="gdrive-status-badge gdrive-status-badge-connected">
                          <CheckCircle2 size={13} />
                          CONNECTED: {driveStatus.email || 'Authorized'}
                        </span>
                      ) : driveStatus.connectionState === 'QUOTA_EXCEEDED' ? (
                        <span className="gdrive-status-badge gdrive-status-badge-disconnected" style={{ background: 'rgba(220, 38, 38, 0.2)', border: '1px solid rgba(248, 113, 113, 0.5)', color: '#fecaca' }}>
                          <AlertTriangle size={13} />
                          QUOTA EXCEEDED
                        </span>
                      ) : driveStatus.connectionState === 'DRIVE_PERMISSION_ERROR' || driveStatus.connectionState === 'DRIVE_API_UNAVAILABLE' ? (
                        <span className="gdrive-status-badge gdrive-status-badge-disconnected">
                          <AlertCircle size={13} />
                          {driveStatus.connectionState === 'DRIVE_PERMISSION_ERROR' ? 'DRIVE PERMISSION ERROR' : 'DRIVE API UNAVAILABLE'}
                        </span>
                      ) : driveStatus.connectionState === 'TOKEN_EXPIRED' || driveStatus.connectionState === 'REFRESH_FAILED' ? (
                        <span className="gdrive-status-badge" style={{ background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(251, 191, 36, 0.4)', color: '#fde68a' }}>
                          <AlertCircle size={13} />
                          {driveStatus.connectionState === 'REFRESH_FAILED' ? 'REFRESH FAILED' : 'TOKEN EXPIRED'}
                        </span>
                      ) : driveStatus.connectionState === 'AUTHORIZATION_REQUIRED' || driveStatus.connectionState === 'REAUTHORIZATION_REQUIRED' ? (
                        <span className="gdrive-status-badge" style={{ background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(251, 191, 36, 0.4)', color: '#fde68a' }}>
                          <AlertCircle size={13} />
                          REAUTHORIZATION REQUIRED
                        </span>
                      ) : driveStatus.connectionState === 'CONNECTION_ERROR' || driveConnectionError ? (
                        <span className="gdrive-status-badge gdrive-status-badge-disconnected">
                          <AlertCircle size={13} />
                          CONNECTION ERROR
                        </span>
                      ) : (
                        <span className="gdrive-status-badge gdrive-status-badge-disconnected">
                          <AlertCircle size={13} />
                          DISCONNECTED
                        </span>
                      )}
                    </div>
                    <p className="gdrive-status-desc">
                      {isConnectingDrive
                        ? 'Opening Google OAuth authorization consent screen...'
                        : driveStatus.connected
                        ? `Connected to Google Drive (${driveStatus.email || 'Authorized'}). Large PDF textbooks stream directly to Google Drive via authorized resumable sessions. Target Folder: "${driveStatus.folderName}".`
                        : driveStatus.remediationHint
                        ? driveStatus.remediationHint
                        : driveConnectionError
                        ? `Connection issue detected: ${driveConnectionError}`
                        : 'Connect your Google Drive account to store TNPSC Samacheer Kalvi PDF textbooks and study materials with resumable uploads up to 200 MB.'}
                    </p>
                    {(driveConnectionError || (!driveStatus.connected && driveStatus.error)) && (
                      <div style={{ marginTop: '0.5rem', padding: '0.45rem 0.75rem', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.25)', color: '#fca5a5', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <AlertCircle size={14} style={{ flexShrink: 0 }} />
                        <span>{driveConnectionError || driveStatus.error}</span>
                      </div>
                    )}
                    {!driveStatus.connected &&
                      /access_denied|test user|approved testers|403/i.test(driveConnectionError || driveStatus.error || '') && (
                        <div style={{ marginTop: '0.65rem', padding: '0.65rem 0.85rem', borderRadius: '8px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.3)', color: '#fde68a', fontSize: '0.82rem' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600, color: '#f59e0b', marginBottom: '0.25rem' }}>
                            <AlertTriangle size={15} />
                            <span>Action Required: Approve Administrator Gmail as an OAuth Test User</span>
                          </div>
                          <div>
                            Your Google OAuth app is in <strong>Testing</strong> mode (recommended for admin-only Google Drive access). Add your administrator Gmail under{' '}
                            <strong>Google Cloud Console → Google Auth Platform → Audience → Test users</strong>, click <strong>Save</strong>, then click <strong>Retry Connection</strong>. Students do not need Google Drive OAuth to download published textbooks.
                          </div>
                        </div>
                      )}
                    {!driveStatus.connected && !driveStatus.configured && driveStatus.errorSource === 'config' && (
                      <div style={{ marginTop: '0.65rem', padding: '0.65rem 0.85rem', borderRadius: '8px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.3)', color: '#fde68a', fontSize: '0.82rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600, color: '#f59e0b', marginBottom: '0.25rem' }}>
                          <AlertTriangle size={15} />
                          <span>Action Required: Configure Google OAuth Environment Variables</span>
                        </div>
                        <div>
                          Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in server environment variables (<code>backend/.env</code> locally or Vercel Project Settings in production).
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="gdrive-status-actions">
                  {/* Connection State 1: Connecting */}
                  {isConnectingDrive ? (
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      disabled
                      style={{ opacity: 0.85, background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)', color: '#000', fontWeight: 700 }}
                    >
                      <RefreshCw size={14} className="spinning" />
                      <span>Connecting to Google Drive...</span>
                    </button>
                  ) : driveStatus.connected ? (
                    /* Connection State 2: Connected */
                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => checkDriveStatus(true)}
                        title="Refresh connection status"
                        disabled={isCheckingDrive}
                      >
                        <RefreshCw size={14} className={isCheckingDrive ? 'spinning' : ''} />
                        <span>Check Status</span>
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={handleConnectGoogleDrive}
                        title="Reconnect with a different Google account"
                      >
                        <Cloud size={14} />
                        <span>Change Google Account</span>
                      </button>
                      <button
                        type="button"
                        className="admin-btn"
                        style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.3)' }}
                        onClick={handleDisconnectGoogleDrive}
                      >
                        <LogOut size={14} />
                        <span>Disconnect Drive</span>
                      </button>
                    </div>
                  ) : (driveConnectionError || driveStatus.error) ? (
                    /* Connection State 3: Connection Failed (Retry option) */
                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="admin-btn admin-btn-primary"
                        onClick={handleConnectGoogleDrive}
                        style={{ background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)', color: '#000', fontWeight: 700 }}
                      >
                        <RefreshCw size={15} />
                        <span>Retry Connection</span>
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => checkDriveStatus(true)}
                        title="Check connection status"
                        disabled={isCheckingDrive}
                      >
                        <RefreshCw size={14} className={isCheckingDrive ? 'spinning' : ''} />
                        <span>Check Status</span>
                      </button>
                    </div>
                  ) : (
                    /* Connection State 4: Not Connected */
                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="admin-btn admin-btn-primary"
                        onClick={handleConnectGoogleDrive}
                        style={{ background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)', color: '#000', fontWeight: 700 }}
                      >
                        <Cloud size={16} />
                        <span>Connect Google Drive</span>
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => checkDriveStatus(true)}
                        title="Check connection status"
                        disabled={isCheckingDrive}
                      >
                        <RefreshCw size={14} className={isCheckingDrive ? 'spinning' : ''} />
                        <span>Check Status</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Setup Information Grid */}
              <div style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid rgba(255,255,255,0.08)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.75rem', fontSize: '0.78rem', color: 'rgba(255,255,255,0.6)' }}>
                <div>
                  <strong style={{ color: '#ffd700' }}>OAuth Scope:</strong> <code style={{ color: '#cbd5e1' }}>https://www.googleapis.com/auth/drive.file</code> (App-isolated access)
                </div>
                <div>
                  <strong style={{ color: '#ffd700' }}>Target Folder:</strong> <code style={{ color: '#cbd5e1' }}>TNPSC Aspirant Orbit Materials</code> (Auto-created on Drive)
                </div>
                <div>
                  <strong style={{ color: '#ffd700' }}>Local Callback:</strong> <code style={{ color: '#cbd5e1' }}>http://localhost:5000/api/drive/oauth/callback</code>
                </div>
                <div>
                  <strong style={{ color: '#ffd700' }}>Production Callback:</strong> <code style={{ color: '#cbd5e1' }}>https://tnpsc-quiz-lval.vercel.app/api/drive/oauth/callback</code>
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <strong style={{ color: '#ffd700' }}>Authorized JavaScript Origins:</strong>{' '}
                  <code style={{ color: '#10b981' }}>http://localhost:5173</code>,{' '}
                  <code style={{ color: '#10b981' }}>https://tnpsc-quiz-lval.vercel.app</code>
                  {typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'http://localhost:5173' && !window.location.origin.includes('vercel.app') && (
                    <span style={{ color: '#f59e0b', marginLeft: '0.5rem' }}>
                      (Current active origin: <code>{window.location.origin}</code>)
                    </span>
                  )}
                  <span style={{ color: 'rgba(255,255,255,0.45)', marginLeft: '0.5rem' }}>
                    (Add to Google Cloud Console &rarr; OAuth 2.0 Client &rarr; Authorized JavaScript origins for direct browser streaming)
                  </span>
                </div>
              </div>
            </div>

            {/* PDF Processing Dashboard (Page-by-Page Extraction Status & Overview) */}
            <div className="admin-pdf-extraction-panel glass">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '1rem',
                  marginBottom: '1rem',
                  paddingBottom: '0.85rem',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '8px',
                      background: 'rgba(234, 179, 8, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#fbbf24',
                    }}
                  >
                    <BookOpen size={20} />
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: '#ffffff' }}>
                      PDF Page-by-Page Text Extraction Dashboard
                    </h3>
                    <div style={{ fontSize: '0.76rem', color: 'rgba(255, 255, 255, 0.6)' }}>
                      Automatic native text & multi-tier OCR pipeline for TNPSC Samacheer Kalvi textbooks
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => handleExtractAllPendingMaterials()}
                    disabled={isExtractingAllPending}
                    style={{
                      background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)',
                      color: '#000',
                      border: 'none',
                      borderRadius: '8px',
                      padding: '0.45rem 1rem',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      cursor: isExtractingAllPending ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      boxShadow: '0 4px 12px rgba(245, 158, 11, 0.25)',
                    }}
                  >
                    <RefreshCw size={14} className={isExtractingAllPending ? 'spinning' : ''} />
                    <span>
                      {isExtractingAllPending
                        ? (extractBatchStatusText ? `Extracting (${extractBatchStatusText})` : 'Extracting Pending PDFs...')
                        : 'Extract All Pending PDFs'}
                    </span>
                  </button>

                  {isExtractingAllPending && (
                    <button
                      type="button"
                      onClick={() => {
                        stopExtractionRef.current = true
                      }}
                      style={{
                        background: 'rgba(239, 68, 68, 0.16)',
                        border: '1px solid rgba(239, 68, 68, 0.4)',
                        color: '#fca5a5',
                        borderRadius: '8px',
                        padding: '0.45rem 0.75rem',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                      title="Pause extraction safely after current slice"
                    >
                      Pause
                    </button>
                  )}

                  {(extractionOverview?.failedPages ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={handleRetryAllFailedPages}
                      disabled={isRetryingAllFailed || isExtractingAllPending}
                      style={{
                        background: 'rgba(239, 68, 68, 0.18)',
                        border: '1px solid rgba(239, 68, 68, 0.45)',
                        color: '#fca5a5',
                        borderRadius: '8px',
                        padding: '0.45rem 0.75rem',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: isRetryingAllFailed ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                      title="Retry all failed pages across all PDFs"
                    >
                      <RefreshCw size={13} className={isRetryingAllFailed ? 'spinning' : ''} />
                      <span>{isRetryingAllFailed ? 'Retrying...' : `Retry Failed (${extractionOverview?.failedPages})`}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSyncGoogleDrive}
                    disabled={isSyncingDrive || !driveStatus.connected}
                    style={{
                      background: 'rgba(56, 189, 248, 0.16)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      color: '#7dd3fc',
                      borderRadius: '8px',
                      padding: '0.45rem 0.75rem',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: isSyncingDrive ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                    title="Sync live Google Drive folder with PostgreSQL"
                  >
                    <RefreshCw size={13} className={isSyncingDrive ? 'spinning' : ''} />
                    <span>{isSyncingDrive ? 'Syncing Drive...' : 'Sync Drive'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      fetchDriveMaterials()
                      fetchExtractionOverview()
                    }}
                    style={{
                      background: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
                      color: '#cbd5e1',
                      borderRadius: '8px',
                      padding: '0.45rem 0.75rem',
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                    title="Refresh extraction statistics"
                  >
                    <RefreshCw size={13} />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              {/* Metrics Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: '0.75rem',
                }}
              >
                {/* 1. Total PDF Files */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: 'rgba(255, 255, 255, 0.55)', textTransform: 'uppercase', fontWeight: 600 }}>
                    Total PDF Files
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#ffffff', marginTop: '0.2rem' }}>
                    {extractionOverview?.totalFiles ?? driveMaterials.length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                    {extractionOverview?.statusBreakdown?.completed ?? 0} completed
                    {(extractionOverview?.statusBreakdown?.partiallyCompleted ?? 0) > 0 ? ` • ${extractionOverview?.statusBreakdown?.partiallyCompleted} partial` : ''}
                    {(extractionOverview?.statusBreakdown?.processing ?? 0) > 0 ? ` • ${extractionOverview?.statusBreakdown?.processing} processing` : ''}
                    {' • '}{extractionOverview?.statusBreakdown?.pending ?? 0} pending
                    {(extractionOverview?.statusBreakdown?.failed ?? 0) > 0 ? ` • ${extractionOverview?.statusBreakdown?.failed} failed` : ''}
                  </div>
                </div>

                {/* 2. Total Pages */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: 'rgba(255, 255, 255, 0.55)', textTransform: 'uppercase', fontWeight: 600 }}>
                    Total Pages
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#38bdf8', marginTop: '0.2rem' }}>
                    {extractionOverview?.totalPages ?? 0}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                    Across all scanned & native PDFs
                  </div>
                </div>

                {/* 3. Successfully Extracted Pages */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(34, 197, 94, 0.08)',
                    border: '1px solid rgba(34, 197, 94, 0.25)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: '#86efac', textTransform: 'uppercase', fontWeight: 600 }}>
                    Successfully Extracted
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#86efac', marginTop: '0.2rem' }}>
                    {extractionOverview?.extractedPages ?? 0}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'rgba(255, 255, 255, 0.6)', marginTop: '2px' }}>
                    {extractionOverview?.nativePages ?? 0} native • {extractionOverview?.ocrPages ?? 0} OCR
                  </div>
                </div>

                {/* 4. Failed Pages */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background:
                      (extractionOverview?.failedPages ?? 0) > 0
                        ? 'rgba(239, 68, 68, 0.12)'
                        : 'rgba(255, 255, 255, 0.03)',
                    border:
                      (extractionOverview?.failedPages ?? 0) > 0
                        ? '1px solid rgba(239, 68, 68, 0.35)'
                        : '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: (extractionOverview?.failedPages ?? 0) > 0 ? '#fca5a5' : 'rgba(255, 255, 255, 0.55)', textTransform: 'uppercase', fontWeight: 600 }}>
                    Failed Pages
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: (extractionOverview?.failedPages ?? 0) > 0 ? '#f87171' : '#ffffff', marginTop: '0.2rem' }}>
                    {extractionOverview?.failedPages ?? 0}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                    {(extractionOverview?.failedPages ?? 0) === 0 ? 'Zero extraction failures' : 'Eligible for instant retry'}
                  </div>
                </div>

                {/* 5. Extraction Progress */}
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(234, 179, 8, 0.08)',
                    border: '1px solid rgba(234, 179, 8, 0.25)',
                  }}
                >
                  <div style={{ fontSize: '0.74rem', color: '#fbbf24', textTransform: 'uppercase', fontWeight: 600 }}>
                    Extraction Progress
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#fef08a', marginTop: '0.2rem' }}>
                    {extractionOverview?.completionPercentage ?? 0}%
                  </div>
                  <div
                    style={{
                      marginTop: '6px',
                      height: '6px',
                      borderRadius: '999px',
                      background: 'rgba(255, 255, 255, 0.1)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${extractionOverview?.completionPercentage ?? 0}%`,
                        height: '100%',
                        background: 'linear-gradient(90deg, #f59e0b, #10b981)',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Toolbar & Filters */}
            <div className="admin-toolbar glass" style={{ marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flex: '1 1 340px' }}>
                  <div className="admin-search-wrapper" style={{ maxWidth: '420px', minWidth: '240px', flex: '1', position: 'relative' }}>
                    <Search size={16} className="admin-search-icon" />
                    <input
                      type="text"
                      className="admin-search-input"
                      placeholder="Search PDF materials or lessons..."
                      value={driveSearch}
                      onChange={(e) => setDriveSearch(e.target.value)}
                    />
                    {driveSearch && (
                      <button
                        type="button"
                        onClick={() => setDriveSearch('')}
                        style={{
                          position: 'absolute',
                          right: '0.75rem',
                          top: '50%',
                          transform: 'translateY(-50%)',
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          padding: '0.2rem',
                        }}
                        title="Clear search"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {driveTotalCount || driveMaterials.length} PDF file{(driveTotalCount || driveMaterials.length) === 1 ? '' : 's'} indexed
                  </span>
                </div>

                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() => {
                      setDriveGroupFilter('all')
                      setDriveStandardFilter('all')
                      setDriveSubjectFilter('all')
                      setDriveTermFilter('all')
                      setDriveSearch('')
                    }}
                    title="Reset all filters"
                  >
                    <RefreshCw size={14} />
                    <span>Reset Filters</span>
                  </button>

                  <button
                    type="button"
                    className="admin-btn admin-btn-primary"
                    disabled={!driveStatus.connected}
                    onClick={() => {
                      setDriveUploadError(null)
                      setDriveFile(null)
                      setDriveUploadTitle('')
                      setDriveUploadProgress(0)
                      setIsDriveUploadModalOpen(true)
                    }}
                    title={driveStatus.connected ? 'Upload PDF to Google Drive' : 'Please connect Google Drive first'}
                    style={{ background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)', color: '#000', fontWeight: 700 }}
                  >
                    <UploadCloud size={16} />
                    <span>+ Upload PDF to Google Drive</span>
                  </button>
                </div>
              </div>

              {/* Dropdown Filters Row */}
              <div className="filter-row" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem' }}>
                <div className="filter-group">
                  <label className="filter-label">TNPSC Group</label>
                  <select
                    className="filter-select"
                    value={driveGroupFilter}
                    onChange={(e) => setDriveGroupFilter(e.target.value)}
                  >
                    <option value="all">All Groups</option>
                    <option value="group1">Group 1</option>
                    <option value="group2">Group 2 / 2A</option>
                    <option value="group4">Group 4</option>
                  </select>
                </div>

                <div className="filter-group">
                  <label className="filter-label">Standard / Class</label>
                  <select
                    className="filter-select"
                    value={driveStandardFilter}
                    onChange={(e) => setDriveStandardFilter(e.target.value)}
                  >
                    <option value="all">All Classes</option>
                    {[6, 7, 8, 9, 10, 11, 12].map((std) => (
                      <option key={std} value={std}>
                        Class {std}th
                      </option>
                    ))}
                  </select>
                </div>

                <div className="filter-group">
                  <label className="filter-label">Subject</label>
                  <select
                    className="filter-select"
                    value={driveSubjectFilter}
                    onChange={(e) => setDriveSubjectFilter(e.target.value)}
                  >
                    <option value="all">All Subjects</option>
                    {Array.from(new Set(driveMaterials.map((m) => m.subject).filter(Boolean))).sort().map((sub) => (
                      <option key={sub} value={sub}>
                        {sub}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="filter-group">
                  <label className="filter-label">Term / Volume</label>
                  <select
                    className="filter-select"
                    value={driveTermFilter}
                    onChange={(e) => setDriveTermFilter(e.target.value)}
                  >
                    <option value="all">All Terms</option>
                    <option value="Term 1">Term 1</option>
                    <option value="Term 2">Term 2</option>
                    <option value="Term 3">Term 3</option>
                    <option value="Full Year">Full Year</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Top Delete Actions Toolbar Section for Google Drive Materials */}
            <div
              className="admin-delete-section glass"
              style={{
                marginTop: '1rem',
                marginBottom: '1rem',
                padding: '0.85rem 1.25rem',
                borderRadius: '12px',
                background: 'rgba(15, 23, 42, 0.75)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '0.85rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    id="selectAllDriveCheckbox"
                    checked={driveMaterials.length > 0 && selectedDriveMaterialIds.size === driveMaterials.length}
                    onChange={handleSelectAllDriveMaterials}
                    style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: '#ef4444' }}
                  />
                  <label
                    htmlFor="selectAllDriveCheckbox"
                    style={{ fontSize: '0.84rem', fontWeight: 600, color: '#f8fafc', cursor: 'pointer' }}
                  >
                    Select All ({driveMaterials.length} PDF Textbooks)
                  </label>
                </div>

                {selectedDriveMaterialIds.size > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <span
                      style={{
                        fontSize: '0.76rem',
                        background: 'rgba(239, 68, 68, 0.15)',
                        color: '#fca5a5',
                        padding: '0.2rem 0.6rem',
                        borderRadius: '999px',
                        border: '1px solid rgba(239, 68, 68, 0.3)',
                        fontWeight: 600,
                      }}
                    >
                      {selectedDriveMaterialIds.size} Selected
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedDriveMaterialIds(new Set())}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#94a3b8',
                        fontSize: '0.74rem',
                        cursor: 'pointer',
                        textDecoration: 'underline',
                      }}
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {/* Action Buttons: Delete Selected & Delete All */}
              <div className="admin-delete-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <button
                  type="button"
                  className="admin-btn"
                  disabled={selectedDriveMaterialIds.size === 0 || isDeletingDriveBatch}
                  onClick={() => setShowDeleteSelectedDriveModal(true)}
                  style={{
                    background: selectedDriveMaterialIds.size > 0 ? '#ef4444' : 'rgba(239, 68, 68, 0.15)',
                    color: selectedDriveMaterialIds.size > 0 ? '#ffffff' : '#94a3b8',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    padding: '0.45rem 0.95rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: selectedDriveMaterialIds.size > 0 ? 'pointer' : 'not-allowed',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    boxShadow: selectedDriveMaterialIds.size > 0 ? '0 4px 12px rgba(239, 68, 68, 0.3)' : 'none',
                  }}
                  title={
                    selectedDriveMaterialIds.size > 0
                      ? `Delete ${selectedDriveMaterialIds.size} selected PDF(s) from Google Drive and database`
                      : 'Select one or more PDF textbooks to delete'
                  }
                >
                  <Trash2 size={15} />
                  <span>Delete Selected ({selectedDriveMaterialIds.size})</span>
                </button>

                <button
                  type="button"
                  className="admin-btn"
                  disabled={driveMaterials.length === 0 || isDeletingDriveBatch}
                  onClick={() => setShowDeleteAllDriveModal(true)}
                  style={{
                    background: 'rgba(239, 68, 68, 0.1)',
                    color: '#f87171',
                    border: '1px solid rgba(239, 68, 68, 0.45)',
                    padding: '0.45rem 0.95rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: driveMaterials.length > 0 ? 'pointer' : 'not-allowed',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                  }}
                  title={`Delete all ${driveMaterials.length} PDF textbooks currently listed under active filters`}
                >
                  <AlertTriangle size={15} />
                  <span>Delete All ({driveMaterials.length})</span>
                </button>
              </div>
            </div>

            {/* Materials Table Card */}
            <div className="admin-table-wrapper glass">
              <table className="admin-table">
                  <thead>
                    <tr>
                      <th style={{ width: '40px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={driveMaterials.length > 0 && selectedDriveMaterialIds.size === driveMaterials.length}
                          onChange={handleSelectAllDriveMaterials}
                          style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: '#ef4444' }}
                          title="Select All PDFs"
                        />
                      </th>
                      <th style={{ width: '40px' }}>#</th>
                      <th style={{ minWidth: '240px' }}>Material / File Name</th>
                      <th>Syllabus Alignment</th>
                      <th>Class & Term</th>
                      <th>File Size</th>
                      <th>Uploaded Date</th>
                      <th style={{ minWidth: '150px' }}>Extraction Status</th>
                      <th style={{ textAlign: 'center', width: '180px' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {driveLoading ? (
                      <tr>
                        <td colSpan={9} style={{ textAlign: 'center', padding: '3rem' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                            <RefreshCw size={24} className="spinning" style={{ color: 'var(--gold-primary)' }} />
                            <span style={{ color: 'var(--text-secondary)' }}>Loading Google Drive materials...</span>
                          </div>
                        </td>
                      </tr>
                    ) : driveMaterials.length === 0 ? (
                      <tr>
                        <td colSpan={9} style={{ textAlign: 'center', padding: '3.5rem 1rem' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                            <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                              <Folder size={24} />
                            </div>
                            <h4 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1rem' }}>
                              No Google Drive PDF Materials Found
                            </h4>
                            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.82rem', maxWidth: '420px' }}>
                              {!driveStatus.connected
                                ? 'Connect your Google Drive account above to start uploading and organizing textbook PDFs.'
                                : 'No PDF materials match your current filter selections. Click "+ Upload PDF to Google Drive" to add one.'}
                            </p>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      driveMaterials.map((item, idx) => {
                        const isSelected = selectedDriveMaterialIds.has(item.id)
                        return (
                          <tr
                            key={item.id}
                            style={{
                              background: isSelected ? 'rgba(239, 68, 68, 0.08)' : undefined,
                              transition: 'background 0.15s ease',
                            }}
                          >
                            <td style={{ textAlign: 'center' }}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleSelectDriveMaterial(item.id)}
                                style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: '#ef4444' }}
                              />
                            </td>
                            <td style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{idx + 1}</td>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.65rem' }}>
                                <FileText size={20} style={{ color: '#ffd700', flexShrink: 0, marginTop: '2px' }} />
                                <div>
                                  <div style={{ fontWeight: 600, color: '#ffffff', fontSize: '0.9rem', lineHeight: '1.3' }}>
                                    {item.fileName}
                                  </div>
                                  <div style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.5)', marginTop: '2px' }}>
                                    Original: {item.originalFileName || item.fileName}
                                  </div>
                                  {item.lesson && (
                                    <div style={{ fontSize: '0.76rem', color: '#c084fc', marginTop: '2px' }}>
                                      📖 {item.lesson}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                <span className="badge badge-group" style={{ width: 'fit-content', textTransform: 'uppercase', fontSize: '0.7rem' }}>
                                  {item.group}
                                </span>
                                <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                  {item.subject}
                                </span>
                                {item.unit && (
                                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                    {item.unit}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.85rem' }}>
                                  Class {item.standard}th
                                </span>
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                  {item.term || 'Full Year'}
                                </span>
                              </div>
                            </td>
                            <td>
                              <span style={{ fontSize: '0.82rem', color: '#cbd5e1' }}>
                                {item.fileSize ? `${(item.fileSize / (1024 * 1024)).toFixed(2)} MB` : '—'}
                              </span>
                            </td>
                            <td>
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                                {item.createdAt ? new Date(item.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <span
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      padding: '2px 8px',
                                      borderRadius: '12px',
                                      fontSize: '0.72rem',
                                      fontWeight: 700,
                                      textTransform: 'uppercase',
                                      background:
                                        item.extractionStatus === 'COMPLETED'
                                          ? 'rgba(34, 197, 94, 0.15)'
                                          : item.extractionStatus === 'PARTIALLY_COMPLETED'
                                          ? 'rgba(234, 179, 8, 0.15)'
                                          : item.extractionStatus === 'FAILED'
                                          ? 'rgba(239, 68, 68, 0.15)'
                                          : item.extractionStatus === 'PROCESSING'
                                          ? 'rgba(59, 130, 246, 0.15)'
                                          : 'rgba(148, 163, 184, 0.12)',
                                      color:
                                        item.extractionStatus === 'COMPLETED'
                                          ? '#86efac'
                                          : item.extractionStatus === 'PARTIALLY_COMPLETED'
                                          ? '#fde047'
                                          : item.extractionStatus === 'FAILED'
                                          ? '#fca5a5'
                                          : item.extractionStatus === 'PROCESSING'
                                          ? '#93c5fd'
                                          : '#cbd5e1',
                                      border: `1px solid ${
                                        item.extractionStatus === 'COMPLETED'
                                          ? 'rgba(34, 197, 94, 0.3)'
                                          : item.extractionStatus === 'PARTIALLY_COMPLETED'
                                          ? 'rgba(234, 179, 8, 0.3)'
                                          : item.extractionStatus === 'FAILED'
                                          ? 'rgba(239, 68, 68, 0.3)'
                                          : item.extractionStatus === 'PROCESSING'
                                          ? 'rgba(59, 130, 246, 0.3)'
                                          : 'rgba(148, 163, 184, 0.2)'
                                      }`,
                                    }}
                                  >
                                    {item.extractionStatus === 'PROCESSING' && (
                                      <RefreshCw size={10} className="spinning" />
                                    )}
                                    {item.extractionStatus || 'PENDING'}
                                  </span>
                                  {item.pdfType && item.pdfType !== 'UNKNOWN' && (
                                    <span
                                      style={{
                                        fontSize: '0.68rem',
                                        padding: '1px 5px',
                                        borderRadius: '4px',
                                        background: 'rgba(255, 255, 255, 0.06)',
                                        color: '#94a3b8',
                                      }}
                                    >
                                      {item.pdfType}
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: '0.73rem', color: '#94a3b8' }}>
                                  {item.totalPages
                                    ? `${item.totalPages - (item.failedPages || 0)}/${item.totalPages} pages (${item.completionPercentage ?? (item.extractionStatus === 'COMPLETED' ? 100 : 0)}%)`
                                    : 'Pages not indexed yet'}
                                </div>
                              </div>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <div style={{ display: 'flex', justifyContent: 'center', gap: '0.4rem' }}>
                                <button
                                  type="button"
                                  className="table-action-btn"
                                  title="View PDF inside Reader Modal"
                                  onClick={() => setViewingDriveMaterial(item)}
                                  style={{ background: 'rgba(99, 102, 241, 0.15)', color: '#818cf8', borderColor: 'rgba(99, 102, 241, 0.3)' }}
                                >
                                  <Eye size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="table-action-btn"
                                  title="View Extracted Pages & Content"
                                  onClick={() => setViewingExtractedMaterial(item)}
                                  style={{
                                    background: 'rgba(234, 179, 8, 0.15)',
                                    color: '#facc15',
                                    borderColor: 'rgba(234, 179, 8, 0.3)',
                                  }}
                                >
                                  <BookOpen size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="table-action-btn"
                                  title={
                                    extractingMaterialId === item.id
                                      ? 'Extracting PDF...'
                                      : item.extractionStatus === 'COMPLETED'
                                      ? 'Re-extract All Pages'
                                      : 'Extract All Pages'
                                  }
                                  disabled={extractingMaterialId === item.id}
                                  onClick={() => handleExtractDriveMaterial(item)}
                                  style={{
                                    background:
                                      item.extractionStatus === 'COMPLETED'
                                        ? 'rgba(59, 130, 246, 0.12)'
                                        : 'rgba(245, 158, 11, 0.18)',
                                    color: item.extractionStatus === 'COMPLETED' ? '#93c5fd' : '#fbbf24',
                                    borderColor:
                                      item.extractionStatus === 'COMPLETED'
                                        ? 'rgba(59, 130, 246, 0.3)'
                                        : 'rgba(245, 158, 11, 0.4)',
                                    cursor: extractingMaterialId === item.id ? 'not-allowed' : 'pointer',
                                  }}
                                >
                                  <RefreshCw
                                    size={13}
                                    className={extractingMaterialId === item.id ? 'spinning' : ''}
                                  />
                                </button>
                                <a
                                  href={getApiUrl(`/api/drive/view/${item.id}`)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="table-action-btn"
                                  title="Open PDF Stream in New Tab"
                                  style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', borderColor: 'rgba(16, 185, 129, 0.3)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                                >
                                  <ExternalLink size={14} />
                                </a>
                                <button
                                  type="button"
                                  className="table-action-btn table-action-btn-danger"
                                  title="Delete PDF Material"
                                  onClick={() => setDeletingDriveMaterial(item)}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
          </div>
        )}

        {/* Section 5B: AI Agent Automation — Live Multi-Agent Workflow Visualization */}
        {isAiAgentWorkflow && token && (
          <AiAgentWorkflowCanvas
            token={token}
            onNavigateToStaging={() => navigate('/admin/question-bank')}
            onNavigateToDrive={() => navigate('/admin/google-drive')}
            onQuestionsUpdated={() => {
              fetchAllMetrics()
              fetchQuestions()
            }}
          />
        )}

        {/* Section 5B-2: Unified TNPSC Lesson Mapping Management */}
        {isLessonMappings && token && (
          <LessonMappingManagement token={token} />
        )}

        {/* Section 5C: TNPSC ASPIRANT ORBIT — 3D Space Multi-Agent Control Center */}
        {isAiAspirantOrbit && token && (
          <Suspense
            fallback={
              <div
                style={{
                  minHeight: '540px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '18px',
                  background: '#030612',
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                  color: '#7dd3fc',
                  fontSize: '0.95rem',
                }}
              >
                Launching TNPSC Aspirant Orbit (3D)…
              </div>
            }
          >
            <AiAspirantOrbit
              token={token}
              adminUser={adminUser}
              isFullScreen={orbitFullScreen}
              onToggleFullScreen={() => setOrbitFullScreen((prev) => !prev)}
              onExitFullScreen={() => setOrbitFullScreen(false)}
              onNavigate={(path) => navigate(path)}
            />
          </Suspense>
        )}

        {/* Section 5D: TNPSC Elite MCQ Engine — NVIDIA Nemotron 3 Ultra + Samacheer Kalvi */}
        {isEliteMcqSkill && token && (
          <Suspense
            fallback={
              <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>
                Loading TNPSC Elite MCQ Engine…
              </div>
            }
          >
            <EliteMcqSkillSection
              token={token}
              onNavigateToStaging={() => navigate('/admin/question-bank')}
              onQuestionsUpdated={() => {
                fetchAllMetrics()
                fetchQuestions()
              }}
            />
          </Suspense>
        )}

        {/* Section 5: AI Provider Hub (Claude, Gemini, Ollama Local AI & NVIDIA Nemotron 3 Ultra) */}
        {isClaude && (
          <div className="admin-claude-section" style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
            {/* Central Agent Registry Diagnostics Banner */}
            {agentDiagnostics && (
              <div
                className="glass"
                style={{
                  padding: '0.85rem 1.15rem',
                  borderRadius: '12px',
                  background: agentDiagnostics.healthy
                    ? 'rgba(16, 185, 129, 0.08)'
                    : 'rgba(239, 68, 68, 0.12)',
                  border: `1px solid ${
                    agentDiagnostics.healthy ? 'rgba(16, 185, 129, 0.28)' : 'rgba(239, 68, 68, 0.45)'
                  }`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                  fontSize: '0.8rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', color: agentDiagnostics.healthy ? '#6ee7b7' : '#fca5a5' }}>
                  {agentDiagnostics.healthy ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                  <span>
                    <strong>Central Agent Registry:</strong> {agentDiagnostics.totalRegistered}/{agentDiagnostics.expectedCount} agents registered
                    {agentDiagnostics.duplicateAgents.length > 0 ? ` • Duplicates: ${agentDiagnostics.duplicateAgents.join(', ')}` : ' • Zero Duplicates'}
                    {agentDiagnostics.warnings.length > 0 ? ` • ${agentDiagnostics.warnings.join(' | ')}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={fetchAiProvidersStatus}
                  className="admin-btn admin-btn-secondary"
                  style={{ fontSize: '0.74rem', padding: '0.3rem 0.65rem' }}
                >
                  <RefreshCw size={12} /> Sync Registry
                </button>
              </div>
            )}

            {/* 1. Independent AI Agent Overview Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.25rem' }}>
              {/* Card 1: Anthropic Claude AI */}
              <div
                className="glass"
                style={{
                  padding: '1.5rem',
                  borderRadius: '16px',
                  background: activeAiProvider === 'claude'
                    ? 'linear-gradient(135deg, rgba(30, 27, 75, 0.85) 0%, rgba(15, 23, 42, 0.95) 100%)'
                    : 'linear-gradient(135deg, rgba(15, 23, 42, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%)',
                  border: activeAiProvider === 'claude'
                    ? '1.5px solid rgba(192, 132, 252, 0.5)'
                    : '1px solid rgba(255, 255, 255, 0.1)',
                  boxShadow: activeAiProvider === 'claude' ? '0 10px 30px rgba(192, 132, 252, 0.15)' : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0, flex: '1 1 200px' }}>
                    <div
                      style={{
                        width: '46px',
                        height: '46px',
                        borderRadius: '12px',
                        background: 'rgba(192, 132, 252, 0.15)',
                        border: '1px solid rgba(192, 132, 252, 0.35)',
                        color: '#c084fc',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Cpu size={24} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#ffffff' }}>
                          Anthropic Claude AI
                        </h3>
                        {activeAiProvider === 'claude' && (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              fontWeight: 700,
                              padding: '0.15rem 0.5rem',
                              borderRadius: '999px',
                              background: 'rgba(192, 132, 252, 0.25)',
                              color: '#e9d5ff',
                              border: '1px solid rgba(192, 132, 252, 0.5)',
                            }}
                          >
                            DEFAULT
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                        Model: <strong style={{ color: '#cbd5e1' }}>{claudeStatus.model}</strong>
                      </span>
                    </div>
                  </div>

                  {claudeStatus.connected ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(16, 185, 129, 0.2)', border: '1px solid rgba(16, 185, 129, 0.5)', color: '#34d399' }}>
                      <CheckCircle2 size={12} /> CONNECTED
                    </span>
                  ) : claudeStatus.configured ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(255, 215, 0, 0.18)', border: '1px solid rgba(255, 215, 0, 0.45)', color: '#facc15' }}>
                      <Clock size={12} /> READY
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(239, 68, 68, 0.18)', border: '1px solid rgba(239, 68, 68, 0.45)', color: '#f87171' }}>
                      <AlertCircle size={12} /> OFFLINE
                    </span>
                  )}
                </div>

                <div style={{ fontSize: '0.82rem', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '0.35rem', background: 'rgba(0,0,0,0.2)', padding: '0.75rem', borderRadius: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#94a3b8' }}>API Key:</span>
                    <span style={{ fontFamily: 'monospace', color: claudeStatus.maskedKey ? '#ffd700' : '#94a3b8' }}>
                      {claudeStatus.maskedKey || 'Not configured in .env'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#94a3b8' }}>Timeout & Retries:</span>
                    <span>85s • 2 max retries</span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.65rem', marginTop: 'auto', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={testClaudeConnection}
                    disabled={isTestingClaude}
                    className="admin-btn"
                    style={{
                      flex: 1,
                      background: 'rgba(192, 132, 252, 0.15)',
                      border: '1px solid rgba(192, 132, 252, 0.35)',
                      color: '#e9d5ff',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.45rem',
                      padding: '0.45rem 0.75rem',
                    }}
                  >
                    <RefreshCw size={14} className={isTestingClaude ? 'spinning' : ''} />
                    <span>{isTestingClaude ? 'Testing...' : 'Test Connection'}</span>
                  </button>

                  {activeAiProvider !== 'claude' && (
                    <button
                      type="button"
                      onClick={() => handleSwitchActiveProvider('claude')}
                      disabled={isSwitchingProvider}
                      className="admin-btn"
                      style={{
                        background: 'linear-gradient(135deg, #c084fc 0%, #a855f7 100%)',
                        color: '#000000',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        border: 'none',
                        padding: '0.45rem 0.85rem',
                      }}
                    >
                      <span>Set Active</span>
                    </button>
                  )}
                </div>

                {claudeTestResult && (
                  <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', fontSize: '0.78rem', background: claudeTestResult.success ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)', border: `1px solid ${claudeTestResult.success ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`, color: claudeTestResult.success ? '#34d399' : '#f87171', overflowWrap: 'anywhere' }}>
                    {claudeTestResult.message}
                  </div>
                )}

                {renderAgentRegistryControls('claude', {
                  border: 'rgba(192, 132, 252, 0.35)',
                  bg: 'rgba(192, 132, 252, 0.15)',
                  text: '#e9d5ff',
                })}
              </div>

              {/* Card 2: Google Gemini AI */}
              <div
                className="glass"
                style={{
                  padding: '1.5rem',
                  borderRadius: '16px',
                  background: activeAiProvider === 'gemini'
                    ? 'linear-gradient(135deg, rgba(8, 47, 73, 0.85) 0%, rgba(15, 23, 42, 0.95) 100%)'
                    : 'linear-gradient(135deg, rgba(15, 23, 42, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%)',
                  border: activeAiProvider === 'gemini'
                    ? '1.5px solid rgba(56, 189, 248, 0.5)'
                    : '1px solid rgba(255, 255, 255, 0.1)',
                  boxShadow: activeAiProvider === 'gemini' ? '0 10px 30px rgba(56, 189, 248, 0.15)' : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0, flex: '1 1 200px' }}>
                    <div
                      style={{
                        width: '46px',
                        height: '46px',
                        borderRadius: '12px',
                        background: 'rgba(56, 189, 248, 0.15)',
                        border: '1px solid rgba(56, 189, 248, 0.35)',
                        color: '#38bdf8',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Sparkles size={24} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#ffffff' }}>
                          Google Gemini AI
                        </h3>
                        {activeAiProvider === 'gemini' && (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              fontWeight: 700,
                              padding: '0.15rem 0.5rem',
                              borderRadius: '999px',
                              background: 'rgba(56, 189, 248, 0.25)',
                              color: '#bae6fd',
                              border: '1px solid rgba(56, 189, 248, 0.5)',
                            }}
                          >
                            DEFAULT
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                        Model: <strong style={{ color: '#cbd5e1' }}>{geminiStatus.model}</strong>
                      </span>
                    </div>
                  </div>

                  {geminiStatus.connected ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(16, 185, 129, 0.2)', border: '1px solid rgba(16, 185, 129, 0.5)', color: '#34d399' }}>
                      <CheckCircle2 size={12} /> CONNECTED
                    </span>
                  ) : geminiStatus.configured ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(255, 215, 0, 0.18)', border: '1px solid rgba(255, 215, 0, 0.45)', color: '#facc15' }}>
                      <Clock size={12} /> READY
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(239, 68, 68, 0.18)', border: '1px solid rgba(239, 68, 68, 0.45)', color: '#f87171' }}>
                      <AlertCircle size={12} /> OFFLINE
                    </span>
                  )}
                </div>

                <div style={{ fontSize: '0.82rem', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '0.35rem', background: 'rgba(0,0,0,0.2)', padding: '0.75rem', borderRadius: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#94a3b8' }}>API Key:</span>
                    <span style={{ fontFamily: 'monospace', color: geminiStatus.maskedKey ? '#38bdf8' : '#94a3b8' }}>
                      {geminiStatus.maskedKey || 'Not configured in .env'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#94a3b8' }}>SDK Engine:</span>
                    <span>@google/generative-ai • v1beta</span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.65rem', marginTop: 'auto', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={testGeminiConnection}
                    disabled={isTestingGemini}
                    className="admin-btn"
                    style={{
                      flex: 1,
                      background: 'rgba(56, 189, 248, 0.15)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      color: '#bae6fd',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.45rem',
                      padding: '0.45rem 0.75rem',
                    }}
                  >
                    <RefreshCw size={14} className={isTestingGemini ? 'spinning' : ''} />
                    <span>{isTestingGemini ? 'Testing...' : 'Test Connection'}</span>
                  </button>

                  {activeAiProvider !== 'gemini' && (
                    <button
                      type="button"
                      onClick={() => handleSwitchActiveProvider('gemini')}
                      disabled={isSwitchingProvider}
                      className="admin-btn"
                      style={{
                        background: 'linear-gradient(135deg, #38bdf8 0%, #0284c7 100%)',
                        color: '#000000',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        border: 'none',
                        padding: '0.45rem 0.85rem',
                      }}
                    >
                      <span>Set Active</span>
                    </button>
                  )}
                </div>

                {geminiTestResult && (
                  <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', fontSize: '0.78rem', background: geminiTestResult.success ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)', border: `1px solid ${geminiTestResult.success ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`, color: geminiTestResult.success ? '#34d399' : '#f87171', overflowWrap: 'anywhere' }}>
                    {geminiTestResult.message}
                  </div>
                )}

                {renderAgentRegistryControls('gemini', {
                  border: 'rgba(56, 189, 248, 0.35)',
                  bg: 'rgba(56, 189, 248, 0.15)',
                  text: '#bae6fd',
                })}
              </div>

              {/* Card 3: Ollama Local AI */}
              <div
                className="glass"
                style={{
                  padding: '1.5rem',
                  borderRadius: '16px',
                  background: activeAiProvider === 'ollama'
                    ? 'linear-gradient(135deg, rgba(6, 78, 59, 0.72) 0%, rgba(15, 23, 42, 0.95) 100%)'
                    : 'linear-gradient(135deg, rgba(15, 23, 42, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%)',
                  border: activeAiProvider === 'ollama'
                    ? '1.5px solid rgba(16, 185, 129, 0.55)'
                    : '1px solid rgba(255, 255, 255, 0.1)',
                  boxShadow: activeAiProvider === 'ollama' ? '0 10px 30px rgba(16, 185, 129, 0.16)' : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0, flex: '1 1 200px' }}>
                    <div
                      style={{
                        width: '46px',
                        height: '46px',
                        flexShrink: 0,
                        borderRadius: '12px',
                        background: 'rgba(16, 185, 129, 0.15)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        color: '#34d399',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Cpu size={24} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#ffffff' }}>
                          Ollama Local AI
                        </h3>
                        <span
                          style={{
                            fontSize: '0.66rem',
                            fontWeight: 700,
                            padding: '0.12rem 0.45rem',
                            borderRadius: '999px',
                            background: 'rgba(245, 158, 11, 0.18)',
                            color: '#fcd34d',
                            border: '1px solid rgba(245, 158, 11, 0.4)',
                          }}
                        >
                          LOCALHOST ONLY
                        </span>
                        {activeAiProvider === 'ollama' && (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              fontWeight: 700,
                              padding: '0.15rem 0.5rem',
                              borderRadius: '999px',
                              background: 'rgba(16, 185, 129, 0.25)',
                              color: '#6ee7b7',
                              border: '1px solid rgba(16, 185, 129, 0.5)',
                            }}
                          >
                            DEFAULT
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', overflowWrap: 'anywhere' }}>
                        Model: <strong style={{ color: '#cbd5e1' }}>{ollamaStatus.model}</strong>
                      </span>
                    </div>
                  </div>

                  {ollamaStatus.connected ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(16, 185, 129, 0.2)', border: '1px solid rgba(16, 185, 129, 0.5)', color: '#34d399', flexShrink: 0 }}>
                      <CheckCircle2 size={12} /> CONNECTED
                    </span>
                  ) : ollamaStatus.configured ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(255, 215, 0, 0.18)', border: '1px solid rgba(255, 215, 0, 0.45)', color: '#facc15', flexShrink: 0 }}>
                      <Clock size={12} /> READY
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(239, 68, 68, 0.18)', border: '1px solid rgba(239, 68, 68, 0.45)', color: '#f87171', flexShrink: 0 }}>
                      <AlertCircle size={12} /> OFFLINE
                    </span>
                  )}
                </div>

                <div style={{ fontSize: '0.82rem', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '0.35rem', background: 'rgba(0,0,0,0.2)', padding: '0.75rem', borderRadius: '8px', minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{ color: '#94a3b8', flexShrink: 0 }}>Endpoint:</span>
                    <span style={{ fontFamily: 'monospace', color: '#34d399', fontSize: '0.76rem', textAlign: 'right', overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 }}>
                      {ollamaStatus.endpoint || 'http://127.0.0.1:11434'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{ color: '#94a3b8', flexShrink: 0 }}>Installed Models:</span>
                    <span style={{ textAlign: 'right', overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 }}>
                      {ollamaStatus.installedModels?.length > 0
                        ? ollamaStatus.installedModels.map((m) => m.name).join(', ')
                        : isLocalhostUi ? 'None detected' : 'Loopback restricted'}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.65rem', marginTop: 'auto', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={testOllamaConnection}
                    disabled={isTestingOllama}
                    className="admin-btn"
                    style={{
                      flex: 1,
                      background: 'rgba(16, 185, 129, 0.15)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      color: '#6ee7b7',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.45rem',
                      padding: '0.45rem 0.75rem',
                    }}
                  >
                    <RefreshCw size={14} className={isTestingOllama ? 'spinning' : ''} />
                    <span>{isTestingOllama ? 'Testing...' : 'Test Connection'}</span>
                  </button>

                  {activeAiProvider !== 'ollama' && (
                    <button
                      type="button"
                      onClick={() => handleSwitchActiveProvider('ollama')}
                      disabled={isSwitchingProvider}
                      className="admin-btn"
                      style={{
                        background: 'linear-gradient(135deg, #34d399 0%, #059669 100%)',
                        color: '#000000',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        border: 'none',
                        padding: '0.45rem 0.85rem',
                      }}
                    >
                      <span>Set Active</span>
                    </button>
                  )}
                </div>

                {ollamaTestResult && (
                  <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', fontSize: '0.78rem', background: ollamaTestResult.success ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)', border: `1px solid ${ollamaTestResult.success ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`, color: ollamaTestResult.success ? '#34d399' : '#f87171', overflowWrap: 'anywhere' }}>
                    {ollamaTestResult.message}
                  </div>
                )}

                {renderAgentRegistryControls('ollama', {
                  border: 'rgba(16, 185, 129, 0.35)',
                  bg: 'rgba(16, 185, 129, 0.15)',
                  text: '#6ee7b7',
                })}
              </div>

              {/* Card 4: NVIDIA Nemotron 3 Ultra */}
              <div
                className="glass"
                style={{
                  padding: '1.5rem',
                  borderRadius: '16px',
                  background: activeAiProvider === 'nemotron'
                    ? 'linear-gradient(135deg, rgba(54, 83, 20, 0.72) 0%, rgba(15, 23, 42, 0.95) 100%)'
                    : 'linear-gradient(135deg, rgba(15, 23, 42, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%)',
                  border: activeAiProvider === 'nemotron'
                    ? '1.5px solid rgba(132, 204, 22, 0.6)'
                    : '1px solid rgba(255, 255, 255, 0.1)',
                  boxShadow: activeAiProvider === 'nemotron' ? '0 10px 30px rgba(132, 204, 22, 0.16)' : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0, flex: '1 1 200px' }}>
                    <div
                      style={{
                        width: '46px',
                        height: '46px',
                        flexShrink: 0,
                        borderRadius: '12px',
                        background: 'rgba(132, 204, 22, 0.15)',
                        border: '1px solid rgba(132, 204, 22, 0.35)',
                        color: '#a3e635',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Cpu size={24} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#ffffff' }}>
                          NVIDIA Nemotron 3 Ultra
                        </h3>
                        {activeAiProvider === 'nemotron' && (
                          <span
                            style={{
                              fontSize: '0.68rem',
                              fontWeight: 700,
                              padding: '0.15rem 0.5rem',
                              borderRadius: '999px',
                              background: 'rgba(132, 204, 22, 0.25)',
                              color: '#bef264',
                              border: '1px solid rgba(132, 204, 22, 0.5)',
                            }}
                          >
                            DEFAULT
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                        Model: <strong style={{ color: '#cbd5e1' }}>{nemotronStatus.model}</strong>
                      </span>
                    </div>
                  </div>

                  {nemotronStatus.connected ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(132, 204, 22, 0.2)', border: '1px solid rgba(132, 204, 22, 0.5)', color: '#a3e635', flexShrink: 0 }}>
                      <CheckCircle2 size={12} /> CONNECTED
                    </span>
                  ) : nemotronStatus.configured ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(255, 215, 0, 0.18)', border: '1px solid rgba(255, 215, 0, 0.45)', color: '#facc15', flexShrink: 0 }}>
                      <Clock size={12} /> READY
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.65rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: 'rgba(239, 68, 68, 0.18)', border: '1px solid rgba(239, 68, 68, 0.45)', color: '#f87171', flexShrink: 0 }}>
                      <AlertCircle size={12} /> NOT CONFIGURED
                    </span>
                  )}
                </div>

                <div style={{ fontSize: '0.82rem', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '0.35rem', background: 'rgba(0,0,0,0.2)', padding: '0.75rem', borderRadius: '8px', minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{ color: '#94a3b8', flexShrink: 0 }}>Base URL:</span>
                    <span style={{ fontFamily: 'monospace', color: '#a3e635', fontSize: '0.75rem', textAlign: 'right', overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 }}>
                      {nemotronStatus.baseUrl || 'https://integrate.api.nvidia.com/v1'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{ color: '#94a3b8', flexShrink: 0 }}>NVIDIA API Key:</span>
                    <span style={{ fontFamily: 'monospace', color: nemotronStatus.maskedKey ? '#bef264' : '#f87171', textAlign: 'right', overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 }}>
                      {nemotronStatus.maskedKey || 'Set NVIDIA_API_KEY in backend'}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.65rem', marginTop: 'auto', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={testNemotronConnection}
                    disabled={isTestingNemotron}
                    className="admin-btn"
                    style={{
                      flex: 1,
                      background: 'rgba(132, 204, 22, 0.15)',
                      border: '1px solid rgba(132, 204, 22, 0.35)',
                      color: '#bef264',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.45rem',
                      padding: '0.45rem 0.75rem',
                    }}
                  >
                    <RefreshCw size={14} className={isTestingNemotron ? 'spinning' : ''} />
                    <span>{isTestingNemotron ? 'Testing...' : 'Test Connection'}</span>
                  </button>

                  {activeAiProvider !== 'nemotron' && (
                    <button
                      type="button"
                      onClick={() => handleSwitchActiveProvider('nemotron')}
                      disabled={isSwitchingProvider}
                      className="admin-btn"
                      style={{
                        background: 'linear-gradient(135deg, #a3e635 0%, #65a30d 100%)',
                        color: '#000000',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        border: 'none',
                        padding: '0.45rem 0.85rem',
                      }}
                    >
                      <span>Set Active</span>
                    </button>
                  )}
                </div>

                {nemotronTestResult && (
                  <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', fontSize: '0.78rem', background: nemotronTestResult.success ? 'rgba(132, 204, 22, 0.12)' : 'rgba(239, 68, 68, 0.12)', border: `1px solid ${nemotronTestResult.success ? 'rgba(132, 204, 22, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`, color: nemotronTestResult.success ? '#bef264' : '#f87171', overflowWrap: 'anywhere' }}>
                    {nemotronTestResult.message}
                  </div>
                )}

                {renderAgentRegistryControls('nemotron', {
                  border: 'rgba(132, 204, 22, 0.35)',
                  bg: 'rgba(132, 204, 22, 0.15)',
                  text: '#bef264',
                })}
              </div>
            </div>

            {/* 1B. AI Private Hub — Permanent Skills Library */}
            <div
              className="admin-table-card glass"
              style={{
                padding: '1.5rem',
                borderRadius: '16px',
                border: '1px solid rgba(56, 189, 248, 0.28)',
                background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.88) 0%, rgba(12, 24, 48, 0.94) 100%)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#ffffff', display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                    <Sparkles size={18} style={{ color: '#38bdf8' }} />
                    AI Private Hub → Skills Library
                  </h3>
                  <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: '#94a3b8' }}>
                    Permanent reusable TNPSC syllabus skills integrated across NVIDIA Nemotron 3 Ultra, Live Workflow, MCQ Generation &amp; Full Syllabus Automation.
                  </p>
                </div>
                {skillsDiagnostics && (
                  <span
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      padding: '0.28rem 0.7rem',
                      borderRadius: '999px',
                      background: skillsDiagnostics.healthy ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      border: `1px solid ${skillsDiagnostics.healthy ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                      color: skillsDiagnostics.healthy ? '#6ee7b7' : '#fca5a5',
                    }}
                  >
                    {skillsDiagnostics.totalRegistered}/{skillsDiagnostics.expectedCount} Permanent Skills •{' '}
                    {skillsDiagnostics.duplicateSkills.length === 0 ? 'Zero Duplicates' : `Duplicates: ${skillsDiagnostics.duplicateSkills.join(', ')}`}
                  </span>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '1rem' }}>
                {(registeredSkills.length > 0
                  ? registeredSkills
                  : [
                      {
                        skillId: 'tnpsc-elite-question-generator',
                        skillName: 'TNPSC Elite Question Generation Engine',
                        version: '2.0.0-unified',
                        description:
                          'Generates 100 unique Samacheer Kalvi textbook-grounded MCQs per lesson (30% Easy / 50% Medium / 20% Hard) across Standards 6–12.',
                        primaryProvider: 'nemotron',
                        primaryModel: nemotronStatus.model || 'nvidia/nemotron-3-ultra-550b-a55b',
                        supportedProviders: ['nemotron', 'claude', 'gemini', 'openai', 'ollama'],
                        defaultLessonTarget: 100,
                        availableIn: [
                          'AI Private Hub → Skills Library',
                          'NVIDIA Nemotron 3 Ultra',
                          'AI Agent Live Workflow',
                          'MCQ Generation',
                          'Full Syllabus Automation',
                          'Admin Question Generation',
                        ],
                        enabled: true,
                        statusIndicators: {
                          skillInstalled: true,
                          skillActive: true,
                          aiModelConnected: Boolean(nemotronStatus.connected || nemotronStatus.configured || geminiStatus.connected || ollamaStatus.connected),
                          generationReady: Boolean(nemotronStatus.connected || nemotronStatus.configured || geminiStatus.connected || ollamaStatus.connected),
                        },
                      },
                    ]
                ).map((sk: any) => {
                  const ind = sk.statusIndicators || {
                    skillInstalled: true,
                    skillActive: Boolean(sk.enabled),
                    aiModelConnected: false,
                    generationReady: false,
                  }
                  const toggleSkillInHub = async () => {
                    if (!token || togglingSkillId) return
                    setTogglingSkillId(sk.skillId)
                    try {
                      const res = await apiFetch(`/api/ai/skills/${encodeURIComponent(sk.skillId)}/toggle`, {
                        method: 'POST',
                        headers: {
                          Authorization: `Bearer ${token}`,
                          'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ enabled: !sk.enabled }),
                      })
                      if (res.ok) {
                        await fetchAiProvidersStatus()
                      }
                    } finally {
                      setTogglingSkillId(null)
                    }
                  }

                  return (
                    <div
                      key={sk.skillId}
                      style={{
                        padding: '1.15rem',
                        borderRadius: '12px',
                        background: 'rgba(15, 23, 42, 0.78)',
                        border: '1px solid rgba(132, 204, 22, 0.3)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.75rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                            <strong style={{ color: '#ffffff', fontSize: '0.98rem' }}>{sk.skillName}</strong>
                            <span style={{ fontSize: '0.7rem', fontFamily: 'monospace', padding: '0.15rem 0.45rem', borderRadius: '6px', background: 'rgba(56, 189, 248, 0.14)', color: '#7dd3fc', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                              {sk.skillId}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: '0.25rem' }}>
                            Primary Engine: <strong style={{ color: '#bef264' }}>NVIDIA Nemotron 3 Ultra</strong> ({sk.primaryModel}) • Target: <strong style={{ color: '#facc15' }}>{sk.defaultLessonTarget || 100} MCQs / Lesson</strong>
                          </div>
                        </div>
                      </div>

                      <p style={{ margin: 0, fontSize: '0.8rem', color: '#cbd5e1', lineHeight: 1.45 }}>
                        {sk.description}
                      </p>

                      {/* 4 Required Skill Status Indicators */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                        {[
                          { label: 'Skill Installed', ok: ind.skillInstalled },
                          { label: 'Skill Active', ok: ind.skillActive },
                          { label: 'AI Model Connected', ok: ind.aiModelConnected },
                          { label: 'Generation Ready', ok: ind.generationReady },
                        ].map((st) => (
                          <span
                            key={st.label}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.3rem',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              padding: '0.22rem 0.55rem',
                              borderRadius: '999px',
                              background: st.ok ? 'rgba(16, 185, 129, 0.16)' : 'rgba(239, 68, 68, 0.16)',
                              border: `1px solid ${st.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                              color: st.ok ? '#6ee7b7' : '#fca5a5',
                            }}
                          >
                            {st.ok ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                            {st.label}
                          </span>
                        ))}
                      </div>

                      {/* Compatible Models + Availability */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', fontSize: '0.71rem', color: '#94a3b8' }}>
                        <span>Models:</span>
                        {(sk.supportedProviders || []).map((p: string) => (
                          <span
                            key={p}
                            style={{
                              padding: '0.12rem 0.45rem',
                              borderRadius: '6px',
                              background: p === 'nemotron' ? 'rgba(132, 204, 22, 0.18)' : 'rgba(255, 255, 255, 0.06)',
                              color: p === 'nemotron' ? '#bef264' : '#cbd5e1',
                              textTransform: 'uppercase',
                            }}
                          >
                            {p}
                          </span>
                        ))}
                      </div>

                      {sk.lastExecution?.executedAt && (
                        <div style={{ fontSize: '0.73rem', color: '#94a3b8', background: 'rgba(0,0,0,0.22)', padding: '0.45rem 0.65rem', borderRadius: '6px' }}>
                          Last Run: <strong style={{ color: '#e2e8f0' }}>{sk.lastExecution.providerUsed}</strong> ({sk.lastExecution.modelUsed}) • {sk.lastExecution.questionsGenerated} MCQs • Fallback: {sk.lastExecution.fallbackUsed ? `Yes (${sk.lastExecution.fallbackReason || 'recorded'})` : 'No'} • Total Generated: {sk.totalQuestionsGenerated}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                        <button
                          type="button"
                          onClick={toggleSkillInHub}
                          disabled={togglingSkillId === sk.skillId}
                          className="admin-btn admin-btn-secondary"
                          style={{ fontSize: '0.78rem', padding: '0.4rem 0.8rem' }}
                        >
                          {sk.enabled ? 'Disable Skill' : 'Activate Skill'}
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate('/admin/elite-mcq-skill')}
                          className="admin-btn"
                          style={{
                            fontSize: '0.78rem',
                            padding: '0.4rem 0.85rem',
                            background: 'linear-gradient(135deg, #38bdf8 0%, #0284c7 100%)',
                            color: '#000000',
                            fontWeight: 700,
                            border: 'none',
                          }}
                        >
                          Open Engine (/admin/elite-mcq-skill)
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* 2. Independent Configuration Sub-Tabs */}
            <div ref={aiHubConfigRef} className="admin-table-card glass" style={{ padding: '1.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: '1rem', marginBottom: '1.5rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600, color: '#ffffff', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Key size={18} style={{ color: '#ffd700' }} />
                    Independent Provider Configuration
                  </h3>
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    Each provider maintains completely separate API credentials and model settings. Keys are securely stored on backend only.
                  </p>
                </div>

                {/* Sub-tab Switcher: Claude vs Gemini vs Ollama vs NVIDIA Nemotron */}
                <div style={{ display: 'inline-flex', padding: '3px', background: 'rgba(255, 255, 255, 0.06)', borderRadius: '10px', border: '1px solid rgba(255, 255, 255, 0.1)', flexWrap: 'wrap', gap: '0.25rem' }}>
                  <button
                    type="button"
                    onClick={() => setSelectedAiConfigTab('claude')}
                    style={{
                      padding: '0.45rem 1rem',
                      borderRadius: '8px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: selectedAiConfigTab === 'claude' ? 'rgba(192, 132, 252, 0.25)' : 'transparent',
                      color: selectedAiConfigTab === 'claude' ? '#e9d5ff' : '#94a3b8',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    🟣 Claude Configuration
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedAiConfigTab('gemini')}
                    style={{
                      padding: '0.45rem 1rem',
                      borderRadius: '8px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: selectedAiConfigTab === 'gemini' ? 'rgba(56, 189, 248, 0.25)' : 'transparent',
                      color: selectedAiConfigTab === 'gemini' ? '#bae6fd' : '#94a3b8',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    🔵 Gemini Configuration
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedAiConfigTab('ollama')}
                    style={{
                      padding: '0.45rem 1rem',
                      borderRadius: '8px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: selectedAiConfigTab === 'ollama' ? 'rgba(16, 185, 129, 0.25)' : 'transparent',
                      color: selectedAiConfigTab === 'ollama' ? '#6ee7b7' : '#94a3b8',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    🟢 Ollama Local AI
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedAiConfigTab('nemotron')}
                    style={{
                      padding: '0.45rem 1rem',
                      borderRadius: '8px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: selectedAiConfigTab === 'nemotron' ? 'rgba(132, 204, 22, 0.25)' : 'transparent',
                      color: selectedAiConfigTab === 'nemotron' ? '#bef264' : '#94a3b8',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    🟢 NVIDIA Nemotron 3 Ultra
                  </button>
                </div>
              </div>

              {/* Sub-tab 1: Claude AI Configuration */}
              {selectedAiConfigTab === 'claude' && (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem' }}>
                    <div className="form-field">
                      <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.45rem', display: 'block' }}>
                        Claude Model *
                      </label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.75rem' }}
                        value={claudeInputModel}
                        onChange={(e) => setClaudeInputModel(e.target.value)}
                      >
                        <option value="claude-3-5-sonnet-20241022">claude-3-5-sonnet-20241022 (Recommended - High Accuracy)</option>
                        <option value="claude-3-7-sonnet-20250219">claude-3-7-sonnet-20250219 (Claude 3.7 Sonnet)</option>
                        <option value="claude-3-5-haiku-20241022">claude-3-5-haiku-20241022 (Fast & Lightweight)</option>
                      </select>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Anthropic model used when Claude AI is selected.
                      </span>
                    </div>

                    <div className="form-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', margin: 0 }}>
                          Claude API Key *
                        </label>
                        {claudeStatus.maskedKey && (
                          <span style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem', borderRadius: '6px', background: 'rgba(255, 215, 0, 0.1)', border: '1px solid rgba(255, 215, 0, 0.3)', color: '#ffd700', fontFamily: 'monospace' }}>
                            Configured: {claudeStatus.maskedKey}
                          </span>
                        )}
                      </div>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showClaudeKey ? 'text' : 'password'}
                          className="admin-input"
                          style={{ width: '100%', padding: '0.75rem 2.75rem 0.75rem 0.85rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                          value={claudeInputKey}
                          onChange={(e) => setClaudeInputKey(e.target.value)}
                          placeholder={claudeStatus.maskedKey ? `Retain: ${claudeStatus.maskedKey}` : 'sk-ant-api03-...'}
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          onClick={() => setShowClaudeKey(!showClaudeKey)}
                          title={showClaudeKey ? 'Hide Secret Key' : 'Show Secret Key'}
                          style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: '4px' }}
                        >
                          {showClaudeKey ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Must start with <code>sk-ant-</code>. Stored in <code>ANTHROPIC_API_KEY</code>.
                      </span>
                    </div>
                  </div>

                  <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <a
                      href="https://platform.claude.com/settings/keys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="admin-btn admin-btn-secondary"
                      style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
                    >
                      <ExternalLink size={14} />
                      <span>Anthropic Console</span>
                    </a>

                    <button
                      type="button"
                      onClick={saveClaudeConfig}
                      disabled={isSavingClaudeKey || (!claudeInputKey.trim() && claudeInputModel === claudeStatus.model)}
                      className="admin-btn admin-btn-primary"
                      style={{ background: 'linear-gradient(135deg, #c084fc 0%, #a855f7 100%)', color: '#000000', fontWeight: 700 }}
                    >
                      {isSavingClaudeKey ? <RefreshCw size={14} className="spinning" /> : <Check size={14} />}
                      <span>Save Claude Configuration</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Sub-tab 2: Google Gemini AI Configuration */}
              {selectedAiConfigTab === 'gemini' && (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem' }}>
                    <div className="form-field">
                      <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.45rem', display: 'block' }}>
                        Gemini Model *
                      </label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.75rem' }}
                        value={geminiInputModel}
                        onChange={(e) => setGeminiInputModel(e.target.value)}
                      >
                        <option value="gemini-3.5-flash">gemini-3.5-flash (Recommended: Current Fast Stable)</option>
                        <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Ultra-Fast, Zero Thinking Overhead)</option>
                        <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (Compact Fast Fallback)</option>
                        <option value="gemini-3.6-flash">gemini-3.6-flash (Next-Gen Flash)</option>
                        <option value="gemini-3.8-flash">gemini-3.8-flash (High-Capacity Flash)</option>
                      </select>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Google Gemini model used when Gemini AI is selected.
                      </span>
                    </div>

                    <div className="form-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', margin: 0 }}>
                          Gemini API Key *
                        </label>
                        {geminiStatus.maskedKey && (
                          <span style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem', borderRadius: '6px', background: 'rgba(56, 189, 248, 0.1)', border: '1px solid rgba(56, 189, 248, 0.3)', color: '#38bdf8', fontFamily: 'monospace' }}>
                            Configured: {geminiStatus.maskedKey}
                          </span>
                        )}
                      </div>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showGeminiKey ? 'text' : 'password'}
                          className="admin-input"
                          style={{ width: '100%', padding: '0.75rem 2.75rem 0.75rem 0.85rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                          value={geminiInputKey}
                          onChange={(e) => setGeminiInputKey(e.target.value)}
                          placeholder={geminiStatus.maskedKey ? `Retain: ${geminiStatus.maskedKey}` : 'AIzaSy...'}
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          onClick={() => setShowGeminiKey(!showGeminiKey)}
                          title={showGeminiKey ? 'Hide Secret Key' : 'Show Secret Key'}
                          style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: '4px' }}
                        >
                          {showGeminiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Google AI Studio API key starting with <code>AIzaSy</code>. Stored in <code>GEMINI_API_KEY</code>.
                      </span>
                    </div>
                  </div>

                  <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <a
                      href="https://aistudio.google.com/app/apikey"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="admin-btn admin-btn-secondary"
                      style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
                    >
                      <ExternalLink size={14} />
                      <span>Google AI Studio</span>
                    </a>

                    <button
                      type="button"
                      onClick={saveGeminiConfig}
                      disabled={isSavingGeminiKey || (!geminiInputKey.trim() && geminiInputModel === geminiStatus.model)}
                      className="admin-btn admin-btn-primary"
                      style={{ background: 'linear-gradient(135deg, #38bdf8 0%, #0284c7 100%)', color: '#000000', fontWeight: 700 }}
                    >
                      {isSavingGeminiKey ? <RefreshCw size={14} className="spinning" /> : <Check size={14} />}
                      <span>Save Gemini Configuration</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Sub-tab 3: Ollama Local AI Configuration */}
              {selectedAiConfigTab === 'ollama' && (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1.25rem' }}>
                    <div className="form-field">
                      <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.45rem', display: 'block' }}>
                        Local Ollama Model *
                      </label>
                      <input
                        type="text"
                        className="admin-input"
                        style={{ width: '100%', padding: '0.75rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                        value={ollamaInputModel}
                        onChange={(e) => setOllamaInputModel(e.target.value)}
                        placeholder="qwen3:8b"
                      />
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Default local model: <code>qwen3:8b</code>. {ollamaStatus.installedModels?.length > 0 ? `Detected: ${ollamaStatus.installedModels.map((m) => m.name).join(', ')}` : 'Start local Ollama daemon to auto-detect installed models.'}
                      </span>
                    </div>

                    <div className="form-field">
                      <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.45rem', display: 'block' }}>
                        Localhost Endpoint URL *
                      </label>
                      <input
                        type="text"
                        className="admin-input"
                        style={{ width: '100%', padding: '0.75rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                        value={ollamaInputEndpoint}
                        onChange={(e) => setOllamaInputEndpoint(e.target.value)}
                        placeholder="http://127.0.0.1:11434"
                      />
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Restricted strictly to localhost loopback (<code>127.0.0.1:11434</code>). Never exposed publicly or in Vercel.
                      </span>
                    </div>
                  </div>

                  <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={saveOllamaConfig}
                      disabled={isSavingOllamaConfig}
                      className="admin-btn admin-btn-primary"
                      style={{ background: 'linear-gradient(135deg, #34d399 0%, #059669 100%)', color: '#000000', fontWeight: 700 }}
                    >
                      {isSavingOllamaConfig ? <RefreshCw size={14} className="spinning" /> : <Check size={14} />}
                      <span>Save Ollama Configuration</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Sub-tab 4: NVIDIA Nemotron 3 Ultra Configuration */}
              {selectedAiConfigTab === 'nemotron' && (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1.25rem' }}>
                    <div className="form-field">
                      <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.45rem', display: 'block' }}>
                        NVIDIA Nemotron Model *
                      </label>
                      <input
                        type="text"
                        className="admin-input"
                        style={{ width: '100%', padding: '0.75rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                        value={nemotronInputModel}
                        onChange={(e) => setNemotronInputModel(e.target.value)}
                        placeholder="nvidia/nemotron-3-ultra-550b-a55b"
                      />
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Default model: <code>nvidia/nemotron-3-ultra-550b-a55b</code>.
                      </span>
                    </div>

                    <div className="form-field">
                      <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', marginBottom: '0.45rem', display: 'block' }}>
                        Base URL *
                      </label>
                      <input
                        type="text"
                        className="admin-input"
                        style={{ width: '100%', padding: '0.75rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                        value={nemotronInputBaseUrl}
                        onChange={(e) => setNemotronInputBaseUrl(e.target.value)}
                        placeholder="https://integrate.api.nvidia.com/v1"
                      />
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Calls <code>POST /chat/completions</code> on NVIDIA Integrate NIM API.
                      </span>
                    </div>

                    <div className="form-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#e2e8f0', margin: 0 }}>
                          NVIDIA API Key *
                        </label>
                        {nemotronStatus.maskedKey && (
                          <span style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem', borderRadius: '6px', background: 'rgba(132, 204, 22, 0.1)', border: '1px solid rgba(132, 204, 22, 0.3)', color: '#a3e635', fontFamily: 'monospace' }}>
                            Configured: {nemotronStatus.maskedKey}
                          </span>
                        )}
                      </div>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showNemotronKey ? 'text' : 'password'}
                          className="admin-input"
                          style={{ width: '100%', padding: '0.75rem 2.75rem 0.75rem 0.85rem', fontFamily: 'monospace', fontSize: '0.88rem' }}
                          value={nemotronInputKey}
                          onChange={(e) => setNemotronInputKey(e.target.value)}
                          placeholder={nemotronStatus.maskedKey ? `Retain: ${nemotronStatus.maskedKey}` : 'nvapi-...'}
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNemotronKey(!showNemotronKey)}
                          title={showNemotronKey ? 'Hide Secret Key' : 'Show Secret Key'}
                          style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: '4px' }}
                        >
                          {showNemotronKey ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                        Stored securely in backend <code>NVIDIA_API_KEY</code> and encrypted DB config; never returned to clients.
                      </span>
                    </div>
                  </div>

                  <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={saveNemotronConfig}
                      disabled={isSavingNemotronConfig}
                      className="admin-btn admin-btn-primary"
                      style={{ background: 'linear-gradient(135deg, #a3e635 0%, #65a30d 100%)', color: '#000000', fontWeight: 700 }}
                    >
                      {isSavingNemotronConfig ? <RefreshCw size={14} className="spinning" /> : <Check size={14} />}
                      <span>Save Nemotron Configuration</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 3. Independent System Prompt Management Section */}
            <div className="admin-table-card glass" style={{ padding: '1.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: '1rem', marginBottom: '1.25rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600, color: '#ffffff', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <FileText size={18} style={{ color: '#c084fc' }} />
                    System Prompt & Blueprint Management
                  </h3>
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    Manage and version-control prompts for Claude AI and Gemini AI independently. All edits are preserved in PostgreSQL with full version rollback.
                  </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <span style={{ fontSize: '0.75rem', padding: '0.2rem 0.6rem', borderRadius: '6px', background: 'rgba(255, 255, 255, 0.08)', color: '#ffd700', fontWeight: 700 }}>
                    Active Version: v{promptVersion}
                  </span>
                </div>
              </div>

              {/* Provider & Prompt Type Selectors */}
              <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '1.25rem', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, color: '#e2e8f0' }}>Target Provider:</label>
                  <div style={{ display: 'inline-flex', padding: '2px', background: 'rgba(255, 255, 255, 0.06)', borderRadius: '8px', border: '1px solid rgba(255, 255, 255, 0.1)', flexWrap: 'wrap', gap: '0.2rem' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setPromptProvider('claude')
                        fetchPromptsForProvider('claude', selectedPromptType)
                      }}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: promptProvider === 'claude' ? 'rgba(192, 132, 252, 0.3)' : 'transparent',
                        color: promptProvider === 'claude' ? '#e9d5ff' : '#94a3b8',
                      }}
                    >
                      Claude AI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPromptProvider('gemini')
                        fetchPromptsForProvider('gemini', selectedPromptType)
                      }}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: promptProvider === 'gemini' ? 'rgba(56, 189, 248, 0.3)' : 'transparent',
                        color: promptProvider === 'gemini' ? '#bae6fd' : '#94a3b8',
                      }}
                    >
                      Gemini AI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPromptProvider('ollama')
                        fetchPromptsForProvider('ollama', selectedPromptType)
                      }}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: promptProvider === 'ollama' ? 'rgba(16, 185, 129, 0.3)' : 'transparent',
                        color: promptProvider === 'ollama' ? '#6ee7b7' : '#94a3b8',
                      }}
                    >
                      Ollama Local
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPromptProvider('nemotron')
                        fetchPromptsForProvider('nemotron', selectedPromptType)
                      }}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: promptProvider === 'nemotron' ? 'rgba(132, 204, 22, 0.3)' : 'transparent',
                        color: promptProvider === 'nemotron' ? '#bef264' : '#94a3b8',
                      }}
                    >
                      NVIDIA Nemotron
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1, minWidth: '280px' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, color: '#e2e8f0' }}>Prompt Type:</label>
                  <select
                    className="filter-select"
                    style={{ flex: 1, padding: '0.5rem' }}
                    value={selectedPromptType}
                    onChange={(e) => {
                      const type = e.target.value as any
                      setSelectedPromptType(type)
                      fetchPromptsForProvider(promptProvider, type)
                    }}
                  >
                    <option value="notes_system">📝 Study Notes System Persona</option>
                    <option value="notes_template">📑 12-Section Notes Blueprint & Markdown Structure</option>
                    <option value="mcq_system">❓ MCQ Questions System Persona</option>
                    <option value="mcq_template">🎯 4-Option MCQ JSON Schema Template</option>
                  </select>
                </div>
              </div>

              {/* Prompt Editor Textarea */}
              <div style={{ position: 'relative', marginBottom: '1rem' }}>
                <textarea
                  className="admin-input"
                  style={{
                    width: '100%',
                    minHeight: '260px',
                    fontFamily: 'monospace',
                    fontSize: '0.84rem',
                    lineHeight: '1.5',
                    padding: '0.85rem',
                    background: 'rgba(0, 0, 0, 0.4)',
                    color: '#e2e8f0',
                    borderRadius: '8px',
                    resize: 'vertical',
                  }}
                  value={promptContent}
                  onChange={(e) => setPromptContent(e.target.value)}
                  placeholder="Enter custom prompt template..."
                  disabled={isLoadingPrompts}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                <span style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
                  {promptHistoryList.length} revision{promptHistoryList.length === 1 ? '' : 's'} archived in database
                </span>

                <div style={{ display: 'flex', gap: '0.75rem' }}>
                  <button
                    type="button"
                    onClick={() => fetchPromptsForProvider(promptProvider, selectedPromptType)}
                    disabled={isLoadingPrompts}
                    className="admin-btn admin-btn-secondary"
                  >
                    <RefreshCw size={14} className={isLoadingPrompts ? 'spinning' : ''} />
                    <span>Reset / Reload</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSavePrompt}
                    disabled={isSavingPrompt || !promptContent.trim()}
                    className="admin-btn admin-btn-primary"
                    style={{ background: 'linear-gradient(135deg, #ffd700 0%, #f59e0b 100%)', color: '#000000', fontWeight: 700 }}
                  >
                    {isSavingPrompt ? <RefreshCw size={14} className="spinning" /> : <Check size={14} />}
                    <span>Save New Version (v{promptVersion + 1})</span>
                  </button>
                </div>
              </div>

              {/* Version History Table */}
              {promptHistoryList.length > 0 && (
                <div style={{ marginTop: '1.5rem', borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '1.25rem' }}>
                  <h4 style={{ margin: '0 0 0.85rem', fontSize: '0.92rem', color: '#cbd5e1' }}>
                    Version History for {promptProvider.toUpperCase()} - {selectedPromptType}
                  </h4>
                  <div style={{ maxHeight: '180px', overflowY: 'auto', background: 'rgba(0,0,0,0.25)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <table style={{ width: '100%', fontSize: '0.8rem', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', color: '#94a3b8', textAlign: 'left' }}>
                          <th style={{ padding: '0.5rem 0.75rem', width: '80px' }}>Version</th>
                          <th style={{ padding: '0.5rem 0.75rem' }}>Preview</th>
                          <th style={{ padding: '0.5rem 0.75rem', width: '140px' }}>Saved At</th>
                          <th style={{ padding: '0.5rem 0.75rem', width: '100px', textAlign: 'center' }}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {promptHistoryList.map((ver) => (
                          <tr key={ver.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                            <td style={{ padding: '0.5rem 0.75rem', fontWeight: 700, color: ver.is_current ? '#10b981' : '#cbd5e1' }}>
                              v{ver.version} {ver.is_current && '(Active)'}
                            </td>
                            <td style={{ padding: '0.5rem 0.75rem', color: '#94a3b8', fontFamily: 'monospace', fontSize: '0.75rem' }}>
                              {(ver.content || '').slice(0, 90)}...
                            </td>
                            <td style={{ padding: '0.5rem 0.75rem', color: '#94a3b8', fontSize: '0.74rem' }}>
                              {ver.created_at ? new Date(ver.created_at).toLocaleDateString() : '—'}
                            </td>
                            <td style={{ padding: '0.5rem 0.75rem', textAlign: 'center' }}>
                              {!ver.is_current && (
                                <button
                                  type="button"
                                  onClick={() => handleRestorePromptVersion(ver.version)}
                                  disabled={isRestoringPrompt}
                                  style={{
                                    background: 'rgba(192, 132, 252, 0.15)',
                                    border: '1px solid rgba(192, 132, 252, 0.35)',
                                    color: '#c084fc',
                                    borderRadius: '4px',
                                    padding: '0.2rem 0.5rem',
                                    fontSize: '0.72rem',
                                    cursor: 'pointer',
                                  }}
                                >
                                  Restore
                                </button>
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

            {/* 4. Independent Generation History & Audit Logs Section */}
            <div ref={aiHubLogsRef} className="admin-table-card glass" style={{ padding: '1.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: '1rem', marginBottom: '1.25rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600, color: '#ffffff', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Clock size={18} style={{ color: '#38bdf8' }} />
                    AI Generation History & Usage Logs
                  </h3>
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    Real-time audit log of all generation events, status tracking, item counts, and error reports partitioned by provider.
                  </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'inline-flex', padding: '2px', background: 'rgba(255, 255, 255, 0.06)', borderRadius: '8px', border: '1px solid rgba(255, 255, 255, 0.1)', flexWrap: 'wrap', gap: '0.2rem' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryProviderFilter('all')
                        fetchAiHistory('all')
                      }}
                      style={{
                        padding: '0.3rem 0.65rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: historyProviderFilter === 'all' ? 'rgba(255, 255, 255, 0.15)' : 'transparent',
                        color: historyProviderFilter === 'all' ? '#ffffff' : '#94a3b8',
                      }}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryProviderFilter('claude')
                        fetchAiHistory('claude')
                      }}
                      style={{
                        padding: '0.3rem 0.65rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: historyProviderFilter === 'claude' ? 'rgba(192, 132, 252, 0.3)' : 'transparent',
                        color: historyProviderFilter === 'claude' ? '#e9d5ff' : '#94a3b8',
                      }}
                    >
                      Claude AI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryProviderFilter('gemini')
                        fetchAiHistory('gemini')
                      }}
                      style={{
                        padding: '0.3rem 0.65rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: historyProviderFilter === 'gemini' ? 'rgba(56, 189, 248, 0.3)' : 'transparent',
                        color: historyProviderFilter === 'gemini' ? '#bae6fd' : '#94a3b8',
                      }}
                    >
                      Gemini AI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryProviderFilter('ollama')
                        fetchAiHistory('ollama')
                      }}
                      style={{
                        padding: '0.3rem 0.65rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: historyProviderFilter === 'ollama' ? 'rgba(16, 185, 129, 0.3)' : 'transparent',
                        color: historyProviderFilter === 'ollama' ? '#6ee7b7' : '#94a3b8',
                      }}
                    >
                      Ollama Local
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHistoryProviderFilter('nemotron')
                        fetchAiHistory('nemotron')
                      }}
                      style={{
                        padding: '0.3rem 0.65rem',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: historyProviderFilter === 'nemotron' ? 'rgba(132, 204, 22, 0.3)' : 'transparent',
                        color: historyProviderFilter === 'nemotron' ? '#bef264' : '#94a3b8',
                      }}
                    >
                      NVIDIA Nemotron
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => fetchAiHistory(historyProviderFilter)}
                    disabled={isLoadingAiHistory}
                    className="admin-btn admin-btn-secondary"
                    style={{ padding: '0.35rem 0.65rem' }}
                    title="Refresh History"
                  >
                    <RefreshCw size={13} className={isLoadingAiHistory ? 'spinning' : ''} />
                  </button>
                </div>
              </div>

              {/* Logs Table */}
              <div style={{ overflowX: 'auto' }}>
                <table className="admin-table" style={{ fontSize: '0.82rem' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '130px' }}>Timestamp</th>
                      <th style={{ width: '100px' }}>Provider</th>
                      <th style={{ width: '160px' }}>Model</th>
                      <th style={{ width: '90px' }}>Type</th>
                      <th>Lesson / Syllabus Target</th>
                      <th style={{ width: '80px', textAlign: 'center' }}>Items</th>
                      <th style={{ width: '100px', textAlign: 'center' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isLoadingAiHistory ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: '#94a3b8' }}>
                          <RefreshCw size={18} className="spinning" style={{ margin: '0 auto 0.5rem', color: '#38bdf8' }} />
                          <div>Loading audit logs...</div>
                        </td>
                      </tr>
                    ) : aiHistoryLogs.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: '2.5rem', color: '#94a3b8' }}>
                          <Clock size={28} style={{ margin: '0 auto 0.5rem', opacity: 0.4 }} />
                          <p style={{ margin: 0 }}>No AI generation logs found for the selected filter.</p>
                        </td>
                      </tr>
                    ) : (
                      aiHistoryLogs.map((log) => (
                        <tr key={log.id}>
                          <td style={{ color: '#94a3b8', fontSize: '0.76rem' }}>
                            {log.createdAt ? new Date(log.createdAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                          </td>
                          <td>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '0.15rem 0.5rem',
                                borderRadius: '4px',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                background:
                                  log.provider === 'claude'
                                    ? 'rgba(192, 132, 252, 0.2)'
                                    : log.provider === 'ollama'
                                    ? 'rgba(16, 185, 129, 0.2)'
                                    : log.provider === 'nemotron'
                                    ? 'rgba(132, 204, 22, 0.2)'
                                    : 'rgba(56, 189, 248, 0.2)',
                                color:
                                  log.provider === 'claude'
                                    ? '#c084fc'
                                    : log.provider === 'ollama'
                                    ? '#34d399'
                                    : log.provider === 'nemotron'
                                    ? '#a3e635'
                                    : '#38bdf8',
                                border: `1px solid ${
                                  log.provider === 'claude'
                                    ? 'rgba(192, 132, 252, 0.4)'
                                    : log.provider === 'ollama'
                                    ? 'rgba(16, 185, 129, 0.4)'
                                    : log.provider === 'nemotron'
                                    ? 'rgba(132, 204, 22, 0.4)'
                                    : 'rgba(56, 189, 248, 0.4)'
                                }`,
                              }}
                            >
                              {log.provider}
                            </span>
                          </td>
                          <td style={{ fontFamily: 'monospace', fontSize: '0.75rem', color: '#cbd5e1' }}>
                            {log.model}
                          </td>
                          <td>
                            <span style={{ textTransform: 'uppercase', fontSize: '0.72rem', fontWeight: 600, color: '#e2e8f0' }}>
                              {log.generationType}
                            </span>
                          </td>
                          <td>
                            <div style={{ color: '#ffffff', fontWeight: 500 }}>
                              {log.lessonTitle || '—'}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                              {log.subject ? `${log.subject} • ` : ''}
                              {log.standard ? `Class ${log.standard}th` : ''}
                              {log.language ? ` • ${log.language}` : ''}
                            </div>
                            {log.errorMessage && (
                              <div style={{ fontSize: '0.72rem', color: '#f87171', marginTop: '2px' }} title={log.errorMessage}>
                                Error: {log.errorMessage.slice(0, 80)}...
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 600, color: '#ffd700' }}>
                            {log.itemsCount || 0}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '0.15rem 0.5rem',
                                borderRadius: '999px',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                background: log.status === 'success' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.2)',
                                color: log.status === 'success' ? '#34d399' : '#f87171',
                                border: `1px solid ${log.status === 'success' ? 'rgba(16, 185, 129, 0.5)' : 'rgba(239, 68, 68, 0.5)'}`,
                              }}
                            >
                              {log.status.toUpperCase()}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
            </div>
          </div>
        </div>
      </div>

      {/* Add / Edit Question Modal (Expandable Workspace with Manual Single MCQ & Bulk Paste Import) */}
      <AnimatePresence>
        {isEditModalOpen && editingQuestion && (
          <div className="admin-modal-backdrop">
            <motion.div
              className={`admin-modal${isMcqModalExpanded ? ' admin-modal-expanded' : ''}`}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
            >
              <div className="admin-modal-header" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
                  <h2 className="admin-modal-title">
                    {editingQuestion.id ? `Edit Question #${editingQuestion.id}` : 'Create New MCQ Questions'}
                  </h2>
                  {!editingQuestion.id && (
                    <div
                      style={{
                        display: 'inline-flex',
                        background: 'rgba(15, 23, 42, 0.75)',
                        borderRadius: '10px',
                        padding: '3px',
                        border: '1px solid rgba(148, 163, 184, 0.2)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMcqModalMode('gemini_ai')
                          setIsMcqModalExpanded(true)
                        }}
                        style={{
                          padding: '0.35rem 0.85rem',
                          borderRadius: '8px',
                          border: 'none',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          background: mcqModalMode === 'gemini_ai' ? 'rgba(168, 85, 247, 0.28)' : 'transparent',
                          color: mcqModalMode === 'gemini_ai' ? '#d8b4fe' : '#94a3b8',
                        }}
                      >
                        <Sparkles size={13} /> Gemini AI Text / JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMcqModalMode('bulk_paste')
                          setIsMcqModalExpanded(true)
                        }}
                        style={{
                          padding: '0.35rem 0.85rem',
                          borderRadius: '8px',
                          border: 'none',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          background: mcqModalMode === 'bulk_paste' ? 'rgba(56, 189, 248, 0.22)' : 'transparent',
                          color: mcqModalMode === 'bulk_paste' ? '#38bdf8' : '#94a3b8',
                        }}
                      >
                        Bulk MCQ Paste Import
                      </button>
                      <button
                        type="button"
                        onClick={() => setMcqModalMode('single')}
                        style={{
                          padding: '0.35rem 0.85rem',
                          borderRadius: '8px',
                          border: 'none',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          background: mcqModalMode === 'single' ? 'rgba(251, 191, 36, 0.22)' : 'transparent',
                          color: mcqModalMode === 'single' ? '#fbbf24' : '#94a3b8',
                        }}
                      >
                        Manual Single MCQ
                      </button>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    style={{ padding: '0.32rem 0.65rem', fontSize: '0.75rem' }}
                    onClick={() => setIsMcqModalExpanded((v) => !v)}
                    title={isMcqModalExpanded ? 'Collapse modal width' : 'Expand to full workspace'}
                  >
                    {isMcqModalExpanded ? 'Collapse' : 'Expand Workspace'}
                  </button>
                  <button
                    type="button"
                    className="admin-modal-close"
                    onClick={() => {
                      setIsEditModalOpen(false)
                      setMcqModalMode('gemini_ai')
                    }}
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              <form onSubmit={handleSaveQuestion} className="admin-modal-workspace">
                <div className="admin-modal-body">
                  {/* Row 1: Group & Subject */}
                  <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                    <div className="form-field">
                      <label>1. TNPSC Examination Group *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={editingQuestion.category || 'group1'}
                        onChange={(e) => {
                          const newCat = e.target.value as any
                          const currentClassId = editingQuestion.classId || 6
                          const subjects = getSubjectsForGroup(newCat)
                          const defaultSubjectId = subjects[0]?.id || 'general-studies'
                          const units = getUnitsForSubjectStandard(newCat, defaultSubjectId, currentClassId)
                          const defaultUnitId = units[0]?.id || 1
                          const lessons = getLessonsForSelection(newCat, defaultSubjectId, currentClassId, defaultUnitId)
                          const topics = lessons[0] ? getTopicsForSelection(newCat, defaultSubjectId, currentClassId, defaultUnitId, lessons[0].title) : []
                          setEditingQuestion({
                            ...editingQuestion,
                            category: newCat,
                            unitId: defaultUnitId,
                            subject: subjects[0]?.name || units[0]?.subjectName || 'General Studies',
                            lessonTitle: lessons[0]?.title || '',
                            lessonId: lessons[0]?.id || null,
                            topic: topics[0]?.name || '',
                          })
                        }}
                        required
                      >
                        {TNPSC_GROUPS.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="form-field">
                      <label>2. Subject Selection *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={(() => {
                          const currentCat = (editingQuestion.category as any) || 'group1'
                          const currentSubj = editingQuestion.subject || ''
                          const subjects = getSubjectsForGroup(currentCat)
                          const subj = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
                          return subj?.name || currentSubj || ''
                        })()}
                        onChange={(e) => {
                          const selectedSubjectName = e.target.value
                          const currentCat = (editingQuestion.category as any) || 'group1'
                          const currentClassId = editingQuestion.classId || 6
                          const subjects = getSubjectsForGroup(currentCat)
                          const subj = subjects.find((s: any) => s.name === selectedSubjectName) || subjects[0]
                          const subjId = subj?.id || 'general-studies'
                          const units = getUnitsForSubjectStandard(currentCat, subjId, currentClassId)
                          const defaultUnitId = units[0]?.id || 1
                          const lessons = getLessonsForSelection(currentCat, subjId, currentClassId, defaultUnitId)
                          const topics = lessons[0] ? getTopicsForSelection(currentCat, subjId, currentClassId, defaultUnitId, lessons[0].title) : []
                          setQbModalLessons([])
                          setQbModalTopics([])
                          setEditingQuestion({
                            ...editingQuestion,
                            subject: selectedSubjectName,
                            unitId: defaultUnitId,
                            lessonTitle: lessons[0]?.title || '',
                            lessonId: lessons[0]?.id || null,
                            topic: topics[0]?.name || '',
                          })
                        }}
                        required
                      >
                        {(() => {
                          const currentCat = (editingQuestion.category as any) || 'group1'
                          const subjects = getSubjectsForGroup(currentCat)
                          return subjects.map((s: any) => (
                            <option key={s.id} value={s.name}>
                              {s.name}
                            </option>
                          ))
                        })()}
                      </select>
                    </div>
                  </div>

                  {/* Row 2: Standard & Unit */}
                  <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                    <div className="form-field">
                      <label>3. Standard (6th to 12th) *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={editingQuestion.classId || 6}
                        onChange={(e) => {
                          const newClassId = parseInt(e.target.value, 10) || 6
                          const currentCat = (editingQuestion.category as any) || 'group1'
                          const currentUnitId = editingQuestion.unitId || 1
                          const currentSubj = editingQuestion.subject || ''
                          const subjects = getSubjectsForGroup(currentCat)
                          const subj = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
                          const subjId = subj?.id || 'general-studies'
                          const lessons = getLessonsForSelection(currentCat, subjId, newClassId, currentUnitId)
                          const topics = lessons[0] ? getTopicsForSelection(currentCat, subjId, newClassId, currentUnitId, lessons[0].title) : []
                          setQbModalLessons([])
                          setQbModalTopics([])
                          setEditingQuestion({
                            ...editingQuestion,
                            classId: newClassId,
                            lessonTitle: lessons[0]?.title || '',
                            lessonId: lessons[0]?.id || null,
                            topic: topics[0]?.name || '',
                            sourceReference: `Samacheer Kalvi Class ${newClassId}`,
                          })
                        }}
                        required
                      >
                        {STANDARDS.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Row 2: Unit & Lesson Title */}
                  <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                    <div className="form-field">
                      <label>4. Unit *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={editingQuestion.unitId || 1}
                        onChange={(e) => {
                          const newUnitId = parseInt(e.target.value, 10) || 1
                          const currentCat = (editingQuestion.category as any) || 'group1'
                          const currentClassId = editingQuestion.classId || 6
                          const currentSubj = editingQuestion.subject || ''
                          const subjects = getSubjectsForGroup(currentCat)
                          const subj = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
                          const subjId = subj?.id || 'general-studies'
                          const units = getUnitsForSubjectStandard(currentCat, subjId, currentClassId)
                          const unitObj = units.find((u: any) => u.id === newUnitId)
                          const lessons = getLessonsForSelection(currentCat, subjId, currentClassId, newUnitId)
                          const topics = lessons[0] ? getTopicsForSelection(currentCat, subjId, currentClassId, newUnitId, lessons[0].title) : []
                          setQbModalLessons([])
                          setQbModalTopics([])
                          setEditingQuestion({
                            ...editingQuestion,
                            unitId: newUnitId,
                            subject: unitObj?.subjectName || subj?.name || editingQuestion.subject || 'General Studies',
                            lessonTitle: lessons[0]?.title || '',
                            lessonId: lessons[0]?.id || null,
                            topic: topics[0]?.name || '',
                          })
                        }}
                        required
                      >
                        {(() => {
                          const currentCat = (editingQuestion.category as any) || 'group1'
                          const currentClassId = editingQuestion.classId || 6
                          const currentSubj = editingQuestion.subject || ''
                          const subjects = getSubjectsForGroup(currentCat)
                          const subj = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
                          const subjId = subj?.id || 'general-studies'
                          const canonicalUnits = getUnitsForSubjectStandard(currentCat, subjId, currentClassId)
                          const mergedUnits = qbModalUnits.length > 0
                            ? [
                                ...qbModalUnits.map((u: any) => ({
                                  id: u.unit_number || u.id,
                                  unitNumber: u.unit_code || u.unitNumber || `Unit ${u.unit_number || u.id}`,
                                  title: u.title,
                                })),
                                ...canonicalUnits.filter((c: any) => !qbModalUnits.some((u: any) => (u.unit_number || u.id) === c.id)),
                              ]
                            : canonicalUnits
                          return mergedUnits.map((u: any) => (
                            <option key={u.id} value={u.id}>
                              {u.unitNumber ? `${u.unitNumber}: ` : ''}{u.title}
                            </option>
                          ))
                        })()}
                      </select>
                    </div>

                    <div className="form-field">
                      <label>5. Lesson Title (Filtered by Std & Unit) *</label>
                      {(() => {
                        const currentCat = (editingQuestion.category as any) || 'group1'
                        const currentUnitId = editingQuestion.unitId || 1
                        const currentClassId = editingQuestion.classId || 6
                        const currentSubj = editingQuestion.subject || ''
                        const subjects = getSubjectsForGroup(currentCat)
                        const subj = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
                        const subjId = subj?.id || 'general-studies'
                        const canonicalLessons = getLessonsForSelection(currentCat, subjId, currentClassId, currentUnitId)
                        const availableEditLessons = (qbModalLessons.length > 0
                          ? qbModalLessons.map((l: any) => ({
                              id: l.id,
                              lessonNumber: l.lesson_number || l.lessonNumber,
                              title: l.title,
                            }))
                          : canonicalLessons).slice().sort(compareLessons)
                        return (
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={editingQuestion.lessonTitle || ''}
                            onChange={(e) => {
                              const val = e.target.value
                              const matchedLesson = availableEditLessons.find((l: any) => l.title === val)
                              const topics = getTopicsForSelection(currentCat, subjId, currentClassId, currentUnitId, val)
                              setEditingQuestion({
                                ...editingQuestion,
                                lessonTitle: val,
                                lessonId: matchedLesson?.id || null,
                                topic: topics[0]?.name || '',
                              })
                            }}
                            required
                          >
                            <option value="" disabled>-- Select Lesson ({availableEditLessons.length} available) --</option>
                            {availableEditLessons.map((l: any) => (
                              <option key={l.id} value={l.title}>
                                {l.lessonNumber ? `${l.lessonNumber} ` : ''}{l.title}
                              </option>
                            ))}
                            {editingQuestion.lessonTitle &&
                              !availableEditLessons.some((l: any) => l.title === editingQuestion.lessonTitle) && (
                                <option value={editingQuestion.lessonTitle}>
                                  {editingQuestion.lessonTitle}
                                </option>
                              )}
                          </select>
                        )
                      })()}
                    </div>
                  </div>

                  {/* Row 3: Specific Topic */}
                  <div className="form-field" style={{ marginBottom: '0.75rem' }}>
                    <label>6. Specific Syllabus Topic *</label>
                    {(() => {
                      const currentCat = (editingQuestion.category as any) || 'group1'
                      const currentUnitId = editingQuestion.unitId || 1
                      const currentClassId = editingQuestion.classId || 6
                      const currentSubj = editingQuestion.subject || ''
                      const subjects = getSubjectsForGroup(currentCat)
                      const subj = subjects.find((s: any) => s.name === currentSubj) || subjects[0]
                      const subjId = subj?.id || 'general-studies'
                      const canonicalTopics = getTopicsForSelection(
                        currentCat,
                        subjId,
                        currentClassId,
                        currentUnitId,
                        editingQuestion.lessonTitle || ''
                      )
                      const availableEditTopics = qbModalTopics.length > 0
                        ? qbModalTopics.map((t: any) => ({
                            id: t.id,
                            name: t.topic_name || t.name,
                          }))
                        : canonicalTopics
                      if (availableEditTopics.length > 0) {
                        return (
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={editingQuestion.topic || ''}
                            onChange={(e) => setEditingQuestion({ ...editingQuestion, topic: e.target.value })}
                            required
                          >
                            <option value="" disabled>-- Select Topic ({availableEditTopics.length} available) --</option>
                            {availableEditTopics.map((t: any) => (
                              <option key={t.id} value={t.name}>
                                {t.name}
                              </option>
                            ))}
                            {editingQuestion.topic &&
                              !availableEditTopics.some((t: any) => t.name === editingQuestion.topic) && (
                                <option value={editingQuestion.topic}>{editingQuestion.topic}</option>
                              )}
                          </select>
                        )
                      }
                      return (
                        <input
                          type="text"
                          value={editingQuestion.topic || ''}
                          onChange={(e) => setEditingQuestion({ ...editingQuestion, topic: e.target.value })}
                          placeholder="Select or type exact topic"
                          required
                        />
                      )
                    })()}
                  </div>

                  {/* Gemini AI Text / JSON, Bulk MCQ Paste Import, OR Manual Single MCQ Fields */}
                  {!editingQuestion.id && mcqModalMode === 'gemini_ai' ? (
                    <div style={{ marginTop: '0.5rem' }}>
                      <PreviousPaperAiPdfGenerator
                        token={token}
                        mode="question_bank"
                        questionBankContext={{
                          category: String(editingQuestion.category || 'group1'),
                          subject: String(editingQuestion.subject || 'General Studies'),
                          classId: Number(editingQuestion.classId || 6),
                          unitId: Number(editingQuestion.unitId || 1),
                          lessonTitle: String(editingQuestion.lessonTitle || ''),
                          lessonId: editingQuestion.lessonId || null,
                          topic: String(editingQuestion.topic || ''),
                          difficulty: (editingQuestion.difficulty as 'Easy' | 'Medium' | 'Hard') || 'Medium',
                          medium:
                            bulkPasteLanguage === 'english'
                              ? 'English'
                              : bulkPasteLanguage === 'tamil'
                                ? 'Tamil'
                                : 'English',
                          targetSystem: targetSystemFilter,
                          sourceReference: editingQuestion.sourceReference || undefined,
                        }}
                        onQuestionBankFieldChange={(patch) => {
                          if (patch.difficulty !== undefined) {
                            setEditingQuestion({ ...editingQuestion, difficulty: patch.difficulty })
                          }
                          if (patch.medium !== undefined) {
                            setBulkPasteLanguage(patch.medium === 'English' ? 'english' : 'tamil')
                          }
                        }}
                        onSavedToQuestionBank={(ids, count) => {
                          if (statusFilter === 'published') {
                            setStatusFilter('staging')
                            setPage(1)
                          } else {
                            fetchQuestions()
                          }
                          fetchAllMetrics()
                          if (count > 0) {
                            showToast('success', `Saved ${count} MCQ(s) to Question Bank Staging (IDs: ${ids.slice(0, 3).map((id) => `#${id}`).join(', ')}${ids.length > 3 ? '…' : ''})`)
                          }
                        }}
                        onViewInQuestionBank={() => {
                          setIsEditModalOpen(false)
                          setMcqModalMode('gemini_ai')
                          qbSyllabusCascade.resetFilters()
                          setSearchQuery('')
                          setDebouncedSearchQuery('')
                          setDifficultyFilter('all')
                          setStatusFilter('staging')
                          setPage(1)
                          fetchAllMetrics()
                        }}
                      />
                    </div>
                  ) : !editingQuestion.id && mcqModalMode === 'bulk_paste' ? (
                    <BulkMcqPastePanel
                      token={token}
                      targetSystem={targetSystemFilter}
                      syllabus={{
                        category: String(editingQuestion.category || 'group1'),
                        subject: String(editingQuestion.subject || 'General Studies'),
                        classId: Number(editingQuestion.classId || 6),
                        term: bulkPasteTerm,
                        unitId: Number(editingQuestion.unitId || 1),
                        lessonNumber: bulkPasteLessonNumber,
                        lessonTitle: String(editingQuestion.lessonTitle || ''),
                        lessonId: editingQuestion.lessonId || null,
                        topic: String(editingQuestion.topic || ''),
                        difficulty: (editingQuestion.difficulty as any) || 'Medium',
                        language: bulkPasteLanguage,
                        sourceReference: editingQuestion.sourceReference || undefined,
                      }}
                      onSyllabusFieldChange={(patch) => {
                        if (patch.term !== undefined) setBulkPasteTerm(patch.term)
                        if (patch.lessonNumber !== undefined) setBulkPasteLessonNumber(patch.lessonNumber)
                        if (patch.language !== undefined) setBulkPasteLanguage(patch.language)
                        if (patch.difficulty !== undefined) {
                          setEditingQuestion({ ...editingQuestion, difficulty: patch.difficulty as any })
                        }
                      }}
                      onUploadComplete={() => {
                        fetchQuestions()
                      }}
                      onViewInQuestionBank={() => {
                        setIsEditModalOpen(false)
                        setMcqModalMode('bulk_paste')
                        qbSyllabusCascade.resetFilters()
                        setSearchQuery('')
                        setDebouncedSearchQuery('')
                        setDifficultyFilter('all')
                        setStatusFilter('staging')
                        setPage(1)
                        setTimeout(() => {
                          fetchQuestions()
                        }, 50)
                      }}
                      showToast={showToast}
                    />
                  ) : (
                    <>
                  {/* Row 4: Difficulty */}
                  <div className="form-grid-2">
                    <div className="form-field">
                      <label>Difficulty</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={editingQuestion.difficulty || 'Medium'}
                        onChange={(e) => setEditingQuestion({ ...editingQuestion, difficulty: e.target.value as any })}
                      >
                        <option value="Easy">Easy</option>
                        <option value="Medium">Medium</option>
                        <option value="Hard">Hard</option>
                      </select>
                    </div>
                  </div>

                  <div className="form-field">
                    <label>Question Text</label>
                    <textarea
                      rows={3}
                      value={editingQuestion.question || ''}
                      onChange={(e) => setEditingQuestion({ ...editingQuestion, question: e.target.value })}
                      placeholder="Type question text..."
                      required
                    />
                  </div>

                  {/* 4 Separate Option Inputs */}
                  <div className="options-fieldset">
                    <legend className="options-legend">Four Options & Correct Answer</legend>
                    {['A', 'B', 'C', 'D'].map((letter, index) => (
                      <div key={index} className="option-edit-row">
                        <span className="option-edit-letter">{letter}</span>
                        <input
                          type="text"
                          className="option-edit-input"
                          placeholder={`Option ${letter} text`}
                          value={editingQuestion.options?.[index] || ''}
                          onChange={(e) => {
                            const updatedOptions = [...(editingQuestion.options || ['', '', '', ''])]
                            updatedOptions[index] = e.target.value
                            setEditingQuestion({ ...editingQuestion, options: updatedOptions })
                          }}
                          required
                        />
                        <label className={`option-radio ${editingQuestion.correctAnswer === index ? 'selected' : ''}`}>
                          <input
                            type="radio"
                            name="correctAnswerSelect"
                            checked={editingQuestion.correctAnswer === index}
                            onChange={() => setEditingQuestion({ ...editingQuestion, correctAnswer: index })}
                          />
                          <span>Correct</span>
                        </label>
                      </div>
                    ))}
                  </div>

                  <div className="form-field">
                    <label>Explanation</label>
                    <textarea
                      rows={3}
                      value={editingQuestion.explanation || ''}
                      onChange={(e) => setEditingQuestion({ ...editingQuestion, explanation: e.target.value })}
                      placeholder="Detailed explanation citing textbook concepts..."
                      required
                    />
                  </div>

                  <div className="form-grid-2">
                    <div className="form-field">
                      <label>Source Reference</label>
                      <input
                        type="text"
                        value={editingQuestion.sourceReference || ''}
                        onChange={(e) => setEditingQuestion({ ...editingQuestion, sourceReference: e.target.value })}
                        placeholder="Samacheer Kalvi Class 10 Science, Lesson 1"
                      />
                    </div>
                    <div className="form-field">
                      <label>Publication Status</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={editingQuestion.status || 'staging'}
                        onChange={(e) => setEditingQuestion({ ...editingQuestion, status: e.target.value as any })}
                      >
                        <option value="staging">Staging (Under Review)</option>
                        <option value="published">Published (Live in Quiz)</option>
                      </select>
                    </div>
                  </div>
                    </>
                  )}
                </div>

                <div className="admin-modal-footer">
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() => {
                      setIsEditModalOpen(false)
                      setMcqModalMode('gemini_ai')
                    }}
                  >
                    Close
                  </button>
                  {(editingQuestion.id || mcqModalMode === 'single') && (
                    <button type="submit" className="admin-btn admin-btn-primary">
                      <FileCheck size={16} />
                      <span>{editingQuestion.id ? 'Save Changes' : 'Create Question'}</span>
                    </button>
                  )}
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {isDeleting && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '480px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: '#f87171' }}>
                  <AlertTriangle size={20} />
                  <h2 className="admin-modal-title" style={{ color: '#f87171' }}>Confirm Deletion</h2>
                </div>
                <button className="admin-modal-close" onClick={() => setIsDeleting(null)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  Are you sure you want to permanently delete <strong>Question #{isDeleting.id}</strong>?
                </p>
                <div style={{ padding: '0.85rem', borderRadius: '8px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', fontSize: '0.85rem', color: 'var(--text-primary)' }}>
                  {isDeleting.question}
                </div>
                <p style={{ color: '#f87171', fontSize: '0.8rem', fontWeight: 600 }}>
                  ⚠️ This action cannot be undone and will immediately remove the question from PostgreSQL.
                </p>
              </div>

              <div className="admin-modal-footer">
                <button className="admin-btn admin-btn-secondary" onClick={() => setIsDeleting(null)}>
                  Cancel
                </button>
                <button
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  onClick={handleConfirmDelete}
                >
                  <Trash2 size={16} />
                  <span>Yes, Delete Question</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Bulk Publish Confirmation Modal */}
      <AnimatePresence>
        {isAutoPublishAgentOpen && token && (
          <AiAutoPublishAgentModal
            isOpen={isAutoPublishAgentOpen}
            onClose={() => setIsAutoPublishAgentOpen(false)}
            token={token}
            initialTargetSystem={targetSystemFilter}
            initialGroup={groupFilter}
            initialSubject={subjectFilter}
            initialStandard={standardFilter}
            initialUnit={unitFilter}
            initialLesson={lessonFilter}
            initialDifficulty={difficultyFilter}
            selectedQuestionIds={Array.from(selectedQuestionIds)}
            visibleQuestionIds={questions.map((q) => q.id)}
            onPublishComplete={() => {
              fetchQuestions()
              fetchAllMetrics()
            }}
          />
        )}

        {isBulkPublishModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '520px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: '#34d399' }}>
                  <CheckCircle size={20} />
                  <h2 className="admin-modal-title">Confirm Bulk Publishing</h2>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => setIsBulkPublishModalOpen(false)}
                  disabled={isBulkPublishing}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  You are about to publish <strong>{selectedStagingIds.length}</strong> staging question
                  {selectedStagingIds.length === 1 ? '' : 's'}. These questions will become available to students on the
                  website. Do you want to continue?
                </p>
                <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                  Only the selected staging questions will be published. Published questions are never modified.
                </p>
              </div>

              <div className="admin-modal-footer">
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setIsBulkPublishModalOpen(false)}
                  disabled={isBulkPublishing}
                >
                  Cancel
                </button>
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={handleGenerateExplanations}
                  disabled={questions.length === 0 || isGeneratingExplanations}
                  title="Generate textbook-grounded English & Tamil explanations for selected or missing-explanation MCQs (preview before saving)"
                >
                  <span>{isGeneratingExplanations ? 'Generating Explanations...' : '📚 Generate Explanations'}</span>
                </button>
                <button
                  className="admin-btn admin-bulk-publish-btn"
                  onClick={handleBulkPublish}
                  disabled={isBulkPublishing || selectedStagingIds.length === 0}
                >
                  {isBulkPublishing ? <RefreshCw size={16} className="spin-icon" /> : <CheckCircle size={16} />}
                  <span>{isBulkPublishing ? 'Publishing...' : 'Confirm & Publish'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Selected Questions Confirmation Modal */}
      <AnimatePresence>
        {deleteSelectedPreview && (
          <div className="admin-modal-backdrop">
            <motion.div className="admin-modal" style={{ maxWidth: '540px' }} initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }}>
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: '#ef4444' }}>
                  <Trash2 size={20} />
                  <h2 className="admin-modal-title">DELETE SELECTED QUESTIONS</h2>
                </div>
                <button className="admin-modal-close" onClick={() => { if (!isBulkDeleting) setDeleteSelectedPreview(null) }} disabled={isBulkDeleting}>
                  <X size={18} />
                </button>
              </div>
              <div className="admin-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <p style={{ color: 'var(--text-secondary)', lineHeight: 1.6, margin: 0 }}>
                  Are you sure you want to delete these <strong>{deleteSelectedPreview.ids.length}</strong> selected question{deleteSelectedPreview.ids.length === 1 ? '' : 's'}?
                </p>
                <p style={{ color: '#fbbf24', fontSize: '0.84rem', margin: 0 }}>
                  Warning: Only the selected questions will be deleted. This action cannot be undone.
                </p>
              </div>
              <div className="admin-modal-footer">
                <button className="admin-btn admin-btn-secondary" onClick={() => setDeleteSelectedPreview(null)} disabled={isBulkDeleting}>Cancel</button>
                <button className="admin-btn" style={{ background: '#ef4444', color: '#fff' }} onClick={executeConfirmedDeleteSelected} disabled={isBulkDeleting}>
                  {isBulkDeleting ? <RefreshCw size={16} className="spin-icon" /> : <Trash2 size={16} />}
                  <span>{isBulkDeleting ? 'Deleting...' : 'Confirm Delete'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Group-Wise Filtered Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteFilteredPreview && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '540px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: '#ef4444' }}>
                  <Trash2 size={20} />
                  <h2 className="admin-modal-title">DELETE QUESTIONS</h2>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    if (!isBulkDeleting) {
                      setDeleteFilteredPreview(null)
                      setConfirmAllGroupsChecked(false)
                    }
                  }}
                  disabled={isBulkDeleting}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <div
                  style={{
                    padding: '0.85rem 1rem',
                    borderRadius: '10px',
                    background: 'rgba(239, 68, 68, 0.08)',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.4rem',
                  }}
                >
                  <div style={{ fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                    <strong>Selected Group:</strong> {deleteFilteredPreview.groupLabel}
                  </div>
                  <div style={{ fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                    <strong>Questions matching filters:</strong> {deleteFilteredPreview.matchingCount}
                  </div>
                  {Object.entries(deleteFilteredPreview.activeFilters)
                    .filter(([k]) => k !== 'group')
                    .map(([key, val]) => (
                      <div key={key} style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                        <strong style={{ textTransform: 'capitalize' }}>{key}:</strong> {val}
                      </div>
                    ))}
                </div>

                {deleteFilteredPreview.mode === 'single_group' ? (
                  <>
                    <p style={{ color: 'var(--text-secondary)', lineHeight: 1.6, margin: 0 }}>
                      Are you sure you want to delete these{' '}
                      <strong>{deleteFilteredPreview.matchingCount}</strong>{' '}
                      <strong>{deleteFilteredPreview.groupLabel}</strong> question
                      {deleteFilteredPreview.matchingCount === 1 ? '' : 's'}?
                    </p>
                    <p style={{ color: '#fbbf24', fontSize: '0.84rem', margin: 0 }}>
                      Warning: Only questions belonging to <strong>{deleteFilteredPreview.groupLabel}</strong> will be
                      deleted. Questions in all other TNPSC Groups will remain untouched.
                    </p>
                  </>
                ) : (
                  <>
                    <p style={{ color: '#fca5a5', lineHeight: 1.6, margin: 0, fontWeight: 600 }}>
                      Warning: This operation affects MULTIPLE TNPSC Groups ({deleteFilteredPreview.matchingCount} total
                      matching questions):
                    </p>
                    <div
                      style={{
                        display: 'flex',
                        gap: '0.75rem',
                        flexWrap: 'wrap',
                        fontSize: '0.84rem',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span>TNPSC Group 1: <strong>{deleteFilteredPreview.groupBreakdown.group1 || 0}</strong></span>
                      <span>TNPSC Group 2A: <strong>{deleteFilteredPreview.groupBreakdown.group2a || 0}</strong></span>
                      <span>TNPSC Group 4: <strong>{deleteFilteredPreview.groupBreakdown.group4 || 0}</strong></span>
                      {(deleteFilteredPreview.groupBreakdown.other || 0) > 0 && (
                        <span>Other: <strong>{deleteFilteredPreview.groupBreakdown.other}</strong></span>
                      )}
                    </div>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '0.5rem',
                        fontSize: '0.84rem',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        padding: '0.6rem 0.75rem',
                        borderRadius: '8px',
                        background: 'rgba(239, 68, 68, 0.12)',
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={confirmAllGroupsChecked}
                        onChange={(e) => setConfirmAllGroupsChecked(e.target.checked)}
                        disabled={isBulkDeleting}
                        style={{ marginTop: '0.2rem' }}
                      />
                      <span>
                        I explicitly confirm that I want to permanently delete all{' '}
                        <strong>{deleteFilteredPreview.matchingCount}</strong> matching questions across{' '}
                        <strong>ALL TNPSC Groups</strong>.
                      </span>
                    </label>
                  </>
                )}
              </div>

              <div className="admin-modal-footer">
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={() => {
                    setDeleteFilteredPreview(null)
                    setConfirmAllGroupsChecked(false)
                  }}
                  disabled={isBulkDeleting}
                >
                  Cancel
                </button>
                <button
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  onClick={executeConfirmedDeleteAllFiltered}
                  disabled={
                    isBulkDeleting ||
                    (deleteFilteredPreview.mode === 'all_groups' && !confirmAllGroupsChecked)
                  }
                >
                  {isBulkDeleting ? <RefreshCw size={16} className="spin-icon" /> : <Trash2 size={16} />}
                  <span>{isBulkDeleting ? 'Deleting...' : 'Confirm Delete'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Textbook Explanation Review Modal */}
      <AnimatePresence>
        {isExplanationReviewModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '860px', width: '95%', maxHeight: '85vh', overflowY: 'auto' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <h2 className="admin-modal-title">Review Textbook-Grounded Explanations ({explanationPreviewItems.length})</h2>
                <button className="admin-modal-close" onClick={() => setIsExplanationReviewModalOpen(false)}>
                  <X size={18} />
                </button>
              </div>
              <div className="admin-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <p style={{ fontSize: '0.88rem', opacity: 0.85, margin: 0 }}>
                  Review the generated English and Tamil explanations and verified textbook references below before saving to the Question Bank.
                </p>
                {explanationPreviewItems.map((item) => (
                  <div
                    key={item.questionId}
                    style={{
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: '10px',
                      padding: '0.9rem',
                      background: 'rgba(255,255,255,0.03)',
                    }}
                  >
                    <div style={{ fontWeight: 700, marginBottom: '0.35rem', fontSize: '0.92rem' }}>
                      #{item.questionId}: {item.question}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: '#34d399', marginBottom: '0.45rem' }}>
                      Verified Answer: Option {item.correctOptionLetter} ({item.correctOptionText})
                    </div>
                    <div style={{ fontSize: '0.8rem', color: '#38bdf8', marginBottom: '0.5rem' }}>
                      Source: {item.sourceReference}
                      {!item.hasSufficientTextbookContent && item.limitationNote ? ` — ⚠ ${item.limitationNote}` : ''}
                    </div>
                    <div style={{ fontSize: '0.85rem', marginBottom: '0.45rem' }}>
                      <strong>English:</strong> {item.explanationEn}
                    </div>
                    {item.explanationTa && (
                      <div style={{ fontSize: '0.85rem', opacity: 0.92 }}>
                        <strong>தமிழ்:</strong> {item.explanationTa}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="admin-modal-footer">
                <button className="admin-btn admin-btn-secondary" onClick={() => setIsExplanationReviewModalOpen(false)}>
                  Cancel
                </button>
                <button
                  className="admin-btn admin-btn-primary"
                  onClick={handleApplyExplanations}
                  disabled={isApplyingExplanations}
                >
                  {isApplyingExplanations ? <RefreshCw size={16} className="spin-icon" /> : <CheckCircle size={16} />}
                  <span>{isApplyingExplanations ? 'Saving...' : 'Approve & Save Explanations'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Bulk Upload Modal */}
      <AnimatePresence>
        {isBulkModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <h2 className="admin-modal-title">Bulk Upload Questions (JSON / CSV)</h2>
                <button className="admin-modal-close" onClick={() => setIsBulkModalOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <div className="form-field" style={{ marginBottom: '1rem' }}>
                  <label style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                    Mandatory Target TNPSC Group *
                  </label>
                  <select
                    className="filter-select"
                    style={{ width: '100%', padding: '0.65rem' }}
                    value={bulkGroupId}
                    onChange={(e) => setBulkGroupId(e.target.value as any)}
                  >
                    {TNPSC_GROUPS.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.code})
                      </option>
                    ))}
                  </select>
                  <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                    All uploaded questions will be strictly assigned to this group to prevent cross-group leakage.
                  </p>
                </div>

                <div className="bulk-dropzone" onClick={() => document.getElementById('bulk-file-input')?.click()}>
                  <Upload size={32} className="bulk-icon" />
                  <p style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.35rem' }}>
                    Click to select or drag & drop a .JSON or .CSV file
                  </p>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    All uploaded questions are strictly saved into <strong>Staging</strong> for review before publishing.
                  </p>
                  <input
                    id="bulk-file-input"
                    type="file"
                    accept=".json,.csv"
                    style={{ display: 'none' }}
                    onChange={handleBulkFileChange}
                  />
                </div>

                <div className="form-field" style={{ marginTop: '0.5rem' }}>
                  <label>Or Paste Raw JSON / CSV Data</label>
                  <textarea
                    rows={6}
                    className="bulk-textarea"
                    placeholder={`[
  {
    "question": "Sample Question Text?",
    "options": ["A", "B", "C", "D"],
    "correctAnswer": 0,
    "lessonTitle": "Laws of Motion",
    "unitId": 1,
    "explanation": "Sample explanation",
    "sourceReference": "Class 10 Science"
  }
]`}
                    value={bulkRawText}
                    onChange={(e) => {
                      setBulkRawText(e.target.value)
                      parseBulkContent(e.target.value)
                    }}
                  />
                </div>

                {bulkParseError && (
                  <div style={{ padding: '0.75rem', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#f87171', fontSize: '0.85rem' }}>
                    {bulkParseError}
                  </div>
                )}

                {bulkParsedCount !== null && !bulkParseError && (
                  <div style={{ padding: '0.75rem', borderRadius: '6px', background: 'rgba(16, 185, 129, 0.15)', border: '1px solid rgba(16, 185, 129, 0.3)', color: '#34d399', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <CheckCircle size={16} />
                    <span>Detected {bulkParsedCount} question(s) ready for staging.</span>
                  </div>
                )}
              </div>

              <div className="admin-modal-footer">
                <button className="admin-btn admin-btn-secondary" onClick={() => setIsBulkModalOpen(false)}>
                  Cancel
                </button>
                <button
                  className="admin-btn admin-btn-primary"
                  disabled={!bulkParsedCount || isUploading}
                  onClick={handleExecuteBulkUpload}
                >
                  <Upload size={16} />
                  <span>{isUploading ? 'Uploading to Staging...' : 'Upload to Staging'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Multiple Admin Accounts Management Modal */}
      <AnimatePresence>
        {isUsersModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal admin-users-modal-container"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              {/* Header */}
              <div className="admin-modal-header">
                <div className="admin-modal-header-info">
                  <div className="admin-badge-row">
                    <span className="admin-badge">
                      <Users size={13} />
                      Access Control
                    </span>
                    <span className="admin-badge" style={{ borderColor: 'rgba(56, 189, 248, 0.3)', color: '#38bdf8', background: 'rgba(56, 189, 248, 0.1)' }}>
                      {adminUsersList.length} Active Accounts
                    </span>
                  </div>
                  <h2 className="admin-modal-title">Admin Account Management</h2>
                  <p className="admin-modal-subtitle">
                    Configure multiple administrators, editors, and syllabus reviewers with distinct login credentials.
                  </p>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => setIsUsersModalOpen(false)}
                  aria-label="Close modal"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Body */}
              <div className="admin-modal-body" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
                {userActionError && (
                  <div className="admin-toast-error" style={{ padding: '0.75rem 1rem', borderRadius: '8px', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.88rem' }}>
                    <AlertTriangle size={16} />
                    <span>{userActionError}</span>
                  </div>
                )}

                <div className="admin-users-grid-layout">
                  {/* Left: Registered Admin Accounts List */}
                  <div className="admin-users-list-card">
                    <div className="admin-users-list-header">
                      <div className="admin-users-list-title">
                        <Shield size={16} style={{ color: 'var(--gold-primary)' }} />
                        <span>Registered Admin Logins</span>
                      </div>
                      <button
                        className="admin-btn admin-btn-secondary"
                        style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem' }}
                        onClick={fetchAdminUsers}
                        title="Refresh accounts"
                      >
                        <RefreshCw size={13} className={isLoadingUsers ? 'spin-icon' : ''} />
                        <span>Refresh</span>
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                      {isLoadingUsers && adminUsersList.length === 0 ? (
                        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                          Loading admin accounts...
                        </div>
                      ) : adminUsersList.length === 0 ? (
                        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                          No admin accounts found.
                        </div>
                      ) : (
                        adminUsersList.map((usr) => {
                          const isRoot = usr.username.toLowerCase() === 'admin'
                          const isEnv = usr.source === 'env'
                          return (
                            <div key={`${usr.source}-${usr.id}-${usr.username}`} className="admin-user-card-item">
                              <div className="admin-user-info-left">
                                <div className="admin-user-avatar">
                                  {usr.name ? usr.name.charAt(0).toUpperCase() : usr.username.charAt(0).toUpperCase()}
                                </div>
                                <div className="admin-user-meta">
                                  <div className="admin-user-name">
                                    <span>{usr.name}</span>
                                    <span
                                      className={`admin-user-tag ${
                                        usr.role === 'super_admin'
                                          ? 'admin-user-tag-super'
                                          : usr.role === 'reviewer'
                                          ? 'admin-user-tag-reviewer'
                                          : usr.role === 'editor'
                                          ? 'admin-user-tag-editor'
                                          : 'admin-user-tag-admin'
                                      }`}
                                    >
                                      {usr.role.replace('_', ' ')}
                                    </span>
                                  </div>
                                  <div className="admin-user-sub">
                                    <span>@{usr.username}</span>
                                    <span>•</span>
                                    <span className="admin-user-tag admin-user-tag-env">
                                      {isEnv ? '.env Config' : 'Database'}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div>
                                <button
                                  className="admin-user-delete-btn"
                                  onClick={() => handleDeleteAdminUser(usr.id, usr.username)}
                                  disabled={isRoot || isEnv}
                                  title={
                                    isRoot
                                      ? 'Root admin cannot be deleted'
                                      : isEnv
                                      ? 'Configured via .env file'
                                      : 'Delete admin account'
                                  }
                                >
                                  <Trash2 size={15} />
                                </button>
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>
                  </div>

                  {/* Right: Add New Admin Form */}
                  <div className="admin-user-create-card">
                    <div className="admin-user-create-title">
                      <UserPlus size={16} style={{ color: '#38bdf8' }} />
                      <span>Create New Admin Login</span>
                    </div>

                    <form onSubmit={handleCreateAdminUser} className="admin-user-form">
                      <div className="form-field">
                        <label>Display Name *</label>
                        <input
                          type="text"
                          className="filter-select"
                          style={{ width: '100%', padding: '0.65rem' }}
                          placeholder="e.g. Chandru (Lead Editor)"
                          value={newAdminName}
                          onChange={(e) => setNewAdminName(e.target.value)}
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>Username *</label>
                        <input
                          type="text"
                          className="filter-select"
                          style={{ width: '100%', padding: '0.65rem' }}
                          placeholder="e.g. chandru_admin"
                          value={newAdminUsername}
                          onChange={(e) => setNewAdminUsername(e.target.value)}
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>Password *</label>
                        <input
                          type="password"
                          className="filter-select"
                          style={{ width: '100%', padding: '0.65rem' }}
                          placeholder="Min 6 characters"
                          value={newAdminPassword}
                          onChange={(e) => setNewAdminPassword(e.target.value)}
                          required
                        />
                      </div>

                      <div className="form-field">
                        <label>Role / Permissions *</label>
                        <select
                          className="filter-select"
                          style={{ width: '100%', padding: '0.65rem' }}
                          value={newAdminRole}
                          onChange={(e) => setNewAdminRole(e.target.value as any)}
                        >
                          <option value="admin">Administrator (Full Access)</option>
                          <option value="editor">Editor (Questions & Staging)</option>
                          <option value="reviewer">Reviewer (Syllabus & Quality)</option>
                          <option value="super_admin">Super Administrator</option>
                        </select>
                      </div>

                      <button
                        type="submit"
                        className="admin-btn admin-btn-primary"
                        style={{ marginTop: '0.5rem', width: '100%', justifyContent: 'center' }}
                        disabled={isCreatingUser}
                      >
                        <UserPlus size={16} />
                        <span>{isCreatingUser ? 'Creating Account...' : 'Create Admin Account'}</span>
                      </button>
                    </form>
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="admin-modal-footer">
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setIsUsersModalOpen(false)}
                >
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Upload / Replace Textbook Modal */}
      <AnimatePresence>
        {isUploadTextbookModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '640px' }}
            >
              <div className="admin-modal-header">
                <div>
                  <h2 className="admin-modal-title">
                    {replacingTextbookId
                      ? `Replace Textbook #${replacingTextbookId}`
                      : tbDuplicateInDb
                        ? `Update & Re-Index Textbook (#${tbDuplicateInDb.id})`
                        : 'Upload Samacheer Kalvi Textbook'}
                  </h2>
                  <p className="admin-modal-subtitle">
                    Classes 6–12 official syllabus textbooks with dynamic cascading selection and automatic book name generation.
                  </p>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    setIsUploadTextbookModalOpen(false)
                    setReplacingTextbookId(null)
                  }}
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleUploadTextbook}>
                <div className="admin-modal-body">
                  {tbUploadError && (
                    <div
                      className="admin-toast-error"
                      style={{
                        padding: '0.75rem 1rem',
                        borderRadius: '8px',
                        marginBottom: '1rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        fontSize: '0.88rem',
                      }}
                    >
                      <AlertTriangle size={16} />
                      <span>{tbUploadError}</span>
                    </div>
                  )}

                  {tbDuplicateInDb && (
                    <div
                      style={{
                        padding: '0.75rem 1rem',
                        background: 'rgba(234, 179, 8, 0.12)',
                        border: '1px solid rgba(234, 179, 8, 0.35)',
                        borderRadius: '8px',
                        marginBottom: '1rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.65rem',
                        fontSize: '0.84rem',
                        color: '#fef08a',
                      }}
                    >
                      <AlertTriangle size={18} style={{ color: '#fbbf24', flexShrink: 0 }} />
                      <div>
                        <strong>Existing Textbook Match (# {tbDuplicateInDb.id}):</strong> "{tbDuplicateInDb.bookName}" is currently indexed.
                        Uploading will overwrite and re-index this textbook.
                      </div>
                    </div>
                  )}

                  {/* 1. Group & 2. Standard */}
                  <div className="form-grid-2" style={{ marginBottom: '0.85rem' }}>
                    <div className="form-field">
                      <label>1. TNPSC Group *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={tbGroup}
                        onChange={(e) => handleTbGroupChange(e.target.value as any)}
                        required
                      >
                        <option value="group1">TNPSC Group 1</option>
                        <option value="group2">TNPSC Group 2/2A</option>
                        <option value="group4">TNPSC Group 4</option>
                      </select>
                    </div>

                    <div className="form-field">
                      <label>2. Standard *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={tbStandard}
                        onChange={(e) => handleTbStandardChange(e.target.value as any)}
                        required
                      >
                        {STANDARDS_LIST.map((std) => (
                          <option key={std.id} value={std.id}>
                            {std.shortLabel} Standard
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* 3. Subject & 4. Medium */}
                  <div className="form-grid-2" style={{ marginBottom: '0.85rem' }}>
                    <div className="form-field">
                      <label>3. Subject *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={tbSubject}
                        onChange={(e) => handleTbSubjectChange(e.target.value)}
                        required
                      >
                        {tbAvailableSubjects.map((s) => (
                          <option key={s.id} value={s.name}>
                            {s.name} ({s.tamilName})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="form-field">
                      <label>4. Medium *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={tbMedium}
                        onChange={(e) => handleTbMediumChange(e.target.value as any)}
                        required
                      >
                        {tbAvailableMediums.map((m) => (
                          <option key={m} value={m}>
                            {m === 'Tamil' ? 'Tamil Medium' : 'English Medium'}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* 5. Term & 6. Book Name */}
                  <div className="form-grid-2" style={{ marginBottom: '0.85rem' }}>
                    <div className="form-field">
                      <label>5. Term / Volume *</label>
                      <select
                        className="filter-select"
                        style={{ width: '100%', padding: '0.65rem' }}
                        value={tbTerm}
                        onChange={(e) => handleTbTermChange(e.target.value)}
                        required
                      >
                        {tbAvailableTerms.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="form-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label style={{ margin: 0 }}>6. Book Name *</label>
                        {tbIsCustomBookName ? (
                          <button
                            type="button"
                            onClick={handleResetToAutoBookName}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: 'var(--gold-primary)',
                              fontSize: '0.75rem',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.25rem',
                              padding: 0,
                            }}
                            title="Reset to official Samacheer Kalvi naming format"
                          >
                            <RefreshCw size={11} />
                            <span>Reset to Auto Name</span>
                          </button>
                        ) : (
                          <span style={{ fontSize: '0.72rem', color: '#10b981', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                            <CheckCircle2 size={12} />
                            <span>Auto-Generated</span>
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        className="admin-auth-input"
                        style={{ width: '100%', padding: '0.65rem' }}
                        placeholder="e.g. Samacheer Kalvi 6th Standard - Tamil - Term 1 - Tamil Medium"
                        value={tbBookName}
                        onChange={(e) => {
                          setTbBookName(e.target.value)
                          setTbIsCustomBookName(true)
                        }}
                        required
                      />
                    </div>
                  </div>

                  {/* 5b. Optional Unit & Lesson */}
                  <div className="form-grid-2" style={{ marginBottom: '0.85rem' }}>
                    <div className="form-field">
                      <label>Unit Number (Optional)</label>
                      <input
                        type="number"
                        min={1}
                        max={30}
                        className="admin-auth-input"
                        style={{ width: '100%', padding: '0.65rem' }}
                        placeholder="e.g. 1"
                        value={tbUnit}
                        onChange={(e) => setTbUnit(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label>Lesson Title (Optional)</label>
                      <input
                        type="text"
                        className="admin-auth-input"
                        style={{ width: '100%', padding: '0.65rem' }}
                        placeholder="e.g. Unit 1 - Chapter 1"
                        value={tbLesson}
                        onChange={(e) => setTbLesson(e.target.value)}
                      />
                    </div>
                  </div>

                  {/* 7. PDF Upload Dropzone */}
                  <div className="form-field" style={{ marginTop: '0.5rem' }}>
                    <label>7. PDF Textbook File * (Max 100MB)</label>
                    <div
                      className="bulk-dropzone"
                      style={{ padding: '1.25rem', textAlign: 'center', cursor: 'pointer' }}
                      onClick={() => document.getElementById('tb-file-input')?.click()}
                    >
                      <UploadCloud size={28} style={{ color: 'var(--gold-primary)', margin: '0 auto 0.4rem' }} />
                      <p style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.2rem', fontSize: '0.9rem' }}>
                        {tbFile ? tbFile.name : 'Click to select Samacheer Kalvi PDF'}
                      </p>
                      <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: 0 }}>
                        {tbFile
                          ? `${(tbFile.size / (1024 * 1024)).toFixed(2)} MB • PDF file selected`
                          : 'Supports searchable and scanned Tamil & English textbooks (OCR & syllabus mapping)'}
                      </p>
                      <input
                        id="tb-file-input"
                        type="file"
                        accept=".pdf,application/pdf"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) {
                            setTbFile(file)
                          }
                        }}
                      />
                    </div>
                  </div>

                  {/* Upload Progress */}
                  {tbUploading && (
                    <div style={{ marginTop: '1rem' }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: '0.8rem',
                          marginBottom: '0.25rem',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <span>Uploading & Queuing Background Indexing...</span>
                        <span>{tbUploadProgress}%</span>
                      </div>
                      <div
                        style={{
                          width: '100%',
                          height: '6px',
                          background: 'rgba(255,255,255,0.1)',
                          borderRadius: '3px',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${tbUploadProgress}%`,
                            height: '100%',
                            background: 'var(--gold-primary)',
                            transition: 'width 0.3s ease',
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="admin-modal-footer">
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() => {
                      setIsUploadTextbookModalOpen(false)
                      setReplacingTextbookId(null)
                    }}
                    disabled={tbUploading}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="admin-btn admin-btn-primary" disabled={tbUploading || !tbFile}>
                    {tbUploading ? (
                      <>
                        <RefreshCw size={15} className="spin-icon" />
                        <span>Uploading ({tbUploadProgress}%)...</span>
                      </>
                    ) : (
                      <>
                        {replacingTextbookId || tbDuplicateInDb ? <RefreshCw size={15} /> : <UploadCloud size={15} />}
                        <span>
                          {replacingTextbookId || tbDuplicateInDb
                            ? 'Replace & Index Textbook'
                            : 'Upload & Start Indexing'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* View Textbook Details & Excerpts Modal */}
      <AnimatePresence>
        {selectedTextbookDetail && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '800px', maxHeight: '85vh' }}
            >
              <div className="admin-modal-header">
                <div>
                  <div className="admin-badge-row">
                    <span className="admin-badge">
                      <BookOpen size={13} />
                      {selectedTextbookDetail.standard} • {selectedTextbookDetail.subject}
                    </span>
                    <span className={`status-pill-${selectedTextbookDetail.status}`}>
                      {selectedTextbookDetail.status.toUpperCase()}
                    </span>
                  </div>
                  <h2 className="admin-modal-title">{selectedTextbookDetail.bookName}</h2>
                </div>
                <button className="admin-modal-close" onClick={() => setSelectedTextbookDetail(null)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body" style={{ maxHeight: '65vh', overflowY: 'auto' }}>
                {/* Metadata summary */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                    gap: '0.75rem',
                    padding: '0.75rem',
                    background: 'rgba(255,255,255,0.03)',
                    borderRadius: '8px',
                    border: '1px solid rgba(255,255,255,0.07)',
                    marginBottom: '1rem',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Group</div>
                    <div style={{ fontWeight: 600 }}>{selectedTextbookDetail.groupId?.toUpperCase()}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Standard</div>
                    <div style={{ fontWeight: 600 }}>{selectedTextbookDetail.standard}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Medium</div>
                    <div style={{ fontWeight: 600 }}>{selectedTextbookDetail.medium}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Term</div>
                    <div style={{ fontWeight: 600 }}>{selectedTextbookDetail.term || 'Full Year'}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Indexed Pages</div>
                    <div style={{ fontWeight: 600, color: 'var(--gold-primary)' }}>
                      {selectedTextbookDetail.pageCount || 0} pages
                    </div>
                  </div>
                </div>

                <h3 style={{ fontSize: '0.95rem', fontWeight: 600, marginBottom: '0.5rem', color: 'var(--text-primary)' }}>
                  Extracted Content Preview (Sample Passages)
                </h3>

                {isLoadingExcerpts ? (
                  <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Loading extracted pages...
                  </div>
                ) : textbookExcerpts.length === 0 ? (
                  <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                    {selectedTextbookDetail.status === 'processing'
                      ? 'Text extraction is currently running in background. Please refresh in a moment.'
                      : 'No extracted pages available for this textbook.'}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {textbookExcerpts.map((excerpt: any, idx: number) => (
                      <div
                        key={idx}
                        style={{
                          padding: '0.75rem',
                          background: 'rgba(255,255,255,0.02)',
                          border: '1px solid rgba(255,255,255,0.06)',
                          borderRadius: '6px',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            marginBottom: '0.35rem',
                            fontSize: '0.78rem',
                          }}
                        >
                          <span className="source-page-pill">
                            <BookOpen size={11} />
                            Page {excerpt.pageNumber || 'N/A'}
                            {excerpt.lessonTitle ? ` • ${excerpt.lessonTitle}` : ''}
                          </span>
                          {excerpt.isOcr && (
                            <span style={{ fontSize: '0.7rem', color: '#fbbf24' }}>OCR Extracted</span>
                          )}
                        </div>
                        <p
                          style={{
                            fontSize: '0.82rem',
                            color: 'var(--text-secondary)',
                            lineHeight: 1.5,
                            margin: 0,
                            whiteSpace: 'pre-line',
                          }}
                        >
                          {excerpt.content?.slice(0, 350)}...
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="admin-modal-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="admin-btn admin-btn-primary"
                    onClick={() => {
                      const target = selectedTextbookDetail
                      setSelectedTextbookDetail(null)
                      setViewingDriveMaterial({
                        id: target.id,
                        fileName: target.bookName.toLowerCase().endsWith('.pdf') ? target.bookName : `${target.bookName}.pdf`,
                        fileSize: target.fileSize,
                        group: target.groupId,
                        subject: target.subject,
                        standard: target.standard,
                        term: target.term || undefined,
                        medium: target.medium,
                        viewUrl: target.viewUrl || `/api/textbooks/${target.id}/view`,
                      })
                    }}
                  >
                    <ExternalLink size={15} />
                    <span>Open PDF Viewer</span>
                  </button>
                  <a
                    href={getApiUrl(selectedTextbookDetail.downloadUrl || `/api/textbooks/${selectedTextbookDetail.id}/download`)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="admin-btn admin-btn-secondary"
                    style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                  >
                    <Download size={15} />
                    <span>Download PDF</span>
                  </a>
                </div>
                <button className="admin-btn admin-btn-secondary" onClick={() => setSelectedTextbookDetail(null)}>
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Textbook Confirmation Modal */}
      <AnimatePresence>
        {deletingTextbook && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '480px' }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#f87171' }}>
                  <AlertTriangle size={20} />
                  <h2 className="admin-modal-title" style={{ color: '#f87171' }}>
                    Confirm Textbook Deletion
                  </h2>
                </div>
                <button className="admin-modal-close" onClick={() => setDeletingTextbook(null)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>
                  Are you sure you want to permanently delete <strong>"{deletingTextbook.bookName}"</strong> (Class{' '}
                  {deletingTextbook.standard})?
                </p>
                <p
                  style={{
                    color: '#f87171',
                    fontSize: '0.8rem',
                    background: 'rgba(239,68,68,0.1)',
                    padding: '0.65rem',
                    borderRadius: '6px',
                    marginTop: '0.75rem',
                  }}
                >
                  Warning: This will delete the physical PDF file and all cascaded extracted textbook content from the database.
                </p>
              </div>

              <div className="admin-modal-footer">
                <button
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setDeletingTextbook(null)}
                  disabled={isDeletingTextbook}
                >
                  Cancel
                </button>
                <button
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  onClick={handleDeleteTextbook}
                  disabled={isDeletingTextbook}
                >
                  <Trash2 size={16} />
                  <span>{isDeletingTextbook ? 'Deleting...' : 'Delete Textbook'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Selected Textbooks Modal */}
      <AnimatePresence>
        {showDeleteSelectedTextbooksModal && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '540px' }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#f87171' }}>
                  <Trash2 size={20} />
                  <h2 className="admin-modal-title" style={{ color: '#f87171' }}>
                    Delete Selected Textbooks
                  </h2>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    if (!isDeletingTextbookBatch) setShowDeleteSelectedTextbooksModal(false)
                  }}
                  disabled={isDeletingTextbookBatch}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                  Are you sure you want to permanently delete <strong>{selectedTextbookIds.size} selected textbook(s)</strong>?
                </p>

                <div
                  style={{
                    maxHeight: '160px',
                    overflowY: 'auto',
                    background: 'rgba(0,0,0,0.3)',
                    borderRadius: '8px',
                    padding: '0.6rem 0.8rem',
                    marginBottom: '0.85rem',
                    border: '1px solid rgba(255,255,255,0.08)',
                    fontSize: '0.8rem',
                    color: '#cbd5e1',
                  }}
                >
                  {textbooksList
                    .filter((tb) => selectedTextbookIds.has(tb.id))
                    .map((tb) => (
                      <div
                        key={tb.id}
                        style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.2rem 0' }}
                      >
                        <BookOpen size={13} style={{ color: '#ffd700', flexShrink: 0 }} />
                        <span style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                          #{tb.id} - {tb.bookName}
                        </span>
                      </div>
                    ))}
                </div>

                <p
                  style={{
                    color: '#f87171',
                    fontSize: '0.8rem',
                    background: 'rgba(239,68,68,0.1)',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '6px',
                    border: '1px solid rgba(239, 68, 68, 0.25)',
                    lineHeight: '1.4',
                  }}
                >
                  ⚠️ <strong>IRREVERSIBLE ACTION:</strong> This will permanently delete the {selectedTextbookIds.size} selected textbook(s), all their extracted pages, OCR text, and processing jobs from the database and disk storage. This action cannot be undone.
                </p>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setShowDeleteSelectedTextbooksModal(false)}
                  disabled={isDeletingTextbookBatch}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  disabled={isDeletingTextbookBatch}
                  onClick={handleDeleteSelectedTextbooks}
                >
                  <Trash2 size={16} />
                  <span>
                    {isDeletingTextbookBatch
                      ? 'Deleting Selected...'
                      : `Confirm & Delete Selected (${selectedTextbookIds.size})`}
                  </span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete All Textbooks in Current Filter Scope Modal */}
      <AnimatePresence>
        {showDeleteAllTextbooksModal && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '560px' }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#f87171' }}>
                  <AlertTriangle size={20} />
                  <h2 className="admin-modal-title" style={{ color: '#f87171' }}>
                    Delete All Textbooks in Filter Scope
                  </h2>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    if (!isDeletingTextbookBatch) setShowDeleteAllTextbooksModal(false)
                  }}
                  disabled={isDeletingTextbookBatch}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.92rem', marginBottom: '0.75rem' }}>
                  Permanently delete all <strong>{filteredTextbooks.length} textbook(s)</strong> in the current active filter scope?
                </p>

                <div
                  style={{
                    padding: '0.65rem 0.85rem',
                    background: 'rgba(255, 255, 255, 0.04)',
                    borderRadius: '6px',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    marginBottom: '0.85rem',
                    fontSize: '0.8rem',
                    color: '#cbd5e1',
                  }}
                >
                  <strong style={{ color: '#ffd700' }}>Active Filter Scope:</strong>
                  <div
                    style={{
                      marginTop: '0.3rem',
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, 1fr)',
                      gap: '0.35rem',
                    }}
                  >
                    <div>TNPSC Group: <code>{textbookGroupFilter}</code></div>
                    <div>Class / Std: <code>{textbookStandardFilter}</code></div>
                    <div>Subject: <code>{textbookSubjectFilter}</code></div>
                    <div>Medium: <code>{textbookMediumFilter}</code></div>
                    <div>Status: <code>{textbookStatusFilter}</code></div>
                    {textbookSearch && (
                      <div style={{ gridColumn: '1 / -1' }}>
                        Search Query: <code>"{textbookSearch}"</code>
                      </div>
                    )}
                  </div>
                </div>

                <p
                  style={{
                    color: '#f87171',
                    fontSize: '0.82rem',
                    background: 'rgba(239, 68, 68, 0.12)',
                    padding: '0.75rem 0.95rem',
                    borderRadius: '8px',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    lineHeight: '1.4',
                  }}
                >
                  ⚠️ <strong>IRREVERSIBLE ACTION:</strong> All {filteredTextbooks.length} textbook(s) matching this filter will be permanently deleted from the database and server storage along with all their extracted pages and OCR text. Textbooks outside this filter will NOT be affected.
                </p>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setShowDeleteAllTextbooksModal(false)}
                  disabled={isDeletingTextbookBatch}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#b91c1c', color: '#fff', fontWeight: 700 }}
                  disabled={isDeletingTextbookBatch}
                  onClick={handleDeleteAllTextbooks}
                >
                  <AlertTriangle size={16} />
                  <span>
                    {isDeletingTextbookBatch
                      ? 'Deleting All...'
                      : `Permanently Delete All (${filteredTextbooks.length} Textbooks)`}
                  </span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Claude AI Study Notes & MCQ Generator Modal */}
      <CloudAiGeneratorModal
        isOpen={isCloudAiModalOpen}
        onClose={() => setIsCloudAiModalOpen(false)}
        token={token}
        initialMode={cloudAiModalMode}
        textbooksList={textbooksList}
        fetchTextbooks={fetchTextbooks}
        showToast={showToast}
        onRefreshData={() => {
          fetchQuestions()
          fetchNotes()
          fetchAllMetrics()
        }}
        onNavigateToStaging={() => {
          setIsCloudAiModalOpen(false)
          navigate('/admin/question-bank')
          setStatusFilter('staging')
        }}
      />

      {/* Global Persistent Background MCQ Generation Monitor */}
      <McqBackgroundMonitor
        token={token}
        showToast={showToast}
        onJobCompleted={() => {
          fetchQuestions()
          fetchAllMetrics()
        }}
        onNavigateToStaging={() => {
          setIsCloudAiModalOpen(false)
          navigate('/admin/question-bank')
          setStatusFilter('staging')
        }}
      />

      {/* 1. Add / Edit Study Note Modal (Reuses Question Bank Add Question Interface & Syllabus Cascade) */}
      <AnimatePresence>
        {isNotesEditModalOpen && editingNote && (
          <div className="admin-modal-backdrop">
            <motion.div
              className={`admin-modal${isNotesModalExpanded ? ' admin-modal-expanded' : ''}`}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
            >
              <div className="admin-modal-header" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <FileText size={20} style={{ color: 'var(--gold-primary)' }} />
                  <h2 className="admin-modal-title">
                    {editingNote.id ? `Edit Study Note #${editingNote.id}` : 'Add Study Notes'}
                  </h2>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    style={{ padding: '0.32rem 0.65rem', fontSize: '0.75rem' }}
                    onClick={() => setIsNotesModalExpanded((v) => !v)}
                    title={isNotesModalExpanded ? 'Collapse modal width' : 'Expand to full workspace'}
                  >
                    {isNotesModalExpanded ? 'Collapse' : 'Expand Workspace'}
                  </button>
                  <button
                    type="button"
                    className="admin-modal-close"
                    onClick={() => {
                      setIsNotesEditModalOpen(false)
                      setEditingNote(null)
                      setNotesPdfFile(null)
                      setNotesRemoveExistingPdf(false)
                      setShowNotesPdfPreview(false)
                    }}
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  handleSaveNote()
                }}
                className="admin-modal-workspace"
              >
                <div className="admin-modal-body">
                {/* Same 6-Tier Syllabus Cascade Layout as Question Bank → Add Question */}
                {(() => {
                  const currentCat = (editingNote.category as any) || 'group1'
                  const currentClassId = editingNote.classId || 6
                  const subjects = getSubjectsForGroup(currentCat)
                  const currentSubj = subjects.find((s: any) => s.name === editingNote.subject || s.id === editingNote.subject) || subjects[0]
                  const currentSubjId = currentSubj?.id || 'general-studies'
                  const canonicalUnits = getUnitsForSubjectStandard(currentCat, currentSubjId, currentClassId)
                  const mergedUnits = notesModalUnits.length > 0
                    ? [
                        ...notesModalUnits.map((u: any) => ({
                          id: u.unit_number || u.id,
                          unitNumber: u.unit_code || u.unitNumber || `Unit ${u.unit_number || u.id}`,
                          title: u.title,
                        })),
                        ...canonicalUnits.filter((c: any) => !notesModalUnits.some((u: any) => (u.unit_number || u.id) === c.id)),
                      ]
                    : canonicalUnits
                  const currentUnitObj = mergedUnits.find((u: any) => u.id === editingNote.unitId) || mergedUnits[0]
                  const currentUnitId = currentUnitObj?.id || 1

                  const canonicalLessons = getLessonsForSelection(currentCat, currentSubjId, currentClassId, currentUnitId)
                  const availableLessons = (notesModalLessons.length > 0
                    ? notesModalLessons.map((l: any) => ({
                        id: l.id,
                        lessonNumber: l.lesson_number || l.lessonNumber,
                        title: l.title,
                      }))
                    : canonicalLessons).slice().sort(compareLessons)

                  const canonicalTopics = getTopicsForSelection(
                    currentCat,
                    currentSubjId,
                    currentClassId,
                    currentUnitId,
                    editingNote.lessonTitle || ''
                  )
                  const availableTopics = notesModalTopics.length > 0
                    ? notesModalTopics.map((t: any) => ({
                        id: t.id,
                        name: t.topic_name || t.name,
                      }))
                    : canonicalTopics

                  return (
                    <>
                      {/* Row 1: TNPSC Examination Group & Subject Selection */}
                      <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                        <div className="form-field">
                          <label>1. TNPSC Examination Group *</label>
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={currentCat}
                            onChange={(e) => {
                              const newCat = e.target.value as any
                              const newSubjects = getSubjectsForGroup(newCat)
                              const newSubj = newSubjects[0]
                              const newSubjId = newSubj?.id || 'general-studies'
                              const newUnits = getUnitsForSubjectStandard(newCat, newSubjId, currentClassId)
                              const newUnit = newUnits[0]
                              const newUnitId = newUnit?.id || 1
                              const newLessons = getLessonsForSelection(newCat, newSubjId, currentClassId, newUnitId)
                              const newLesson = newLessons[0]
                              const newTopics = newLesson ? getTopicsForSelection(newCat, newSubjId, currentClassId, newUnitId, newLesson.title) : []
                              setNotesModalUnits([])
                              setNotesModalLessons([])
                              setNotesModalTopics([])
                              setEditingNote({
                                ...editingNote,
                                category: newCat,
                                subject: newSubj?.name || newUnit?.subjectName || 'General Studies',
                                unitId: newUnitId,
                                lessonId: newLesson?.id || '',
                                lessonNumber: newLesson?.lessonNumber || '',
                                lessonTitle: newLesson?.title || '',
                                topic: newTopics[0]?.name || '',
                                topicId: newTopics[0]?.id || null,
                              })
                            }}
                            required
                          >
                            {TNPSC_GROUPS.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="form-field">
                          <label>2. Subject Selection *</label>
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={currentSubj?.name || editingNote.subject || ''}
                            onChange={(e) => {
                              const selectedSubjName = e.target.value
                              const matchedSubj = subjects.find((s: any) => s.name === selectedSubjName) || subjects[0]
                              const newSubjId = matchedSubj?.id || 'general-studies'
                              const newUnits = getUnitsForSubjectStandard(currentCat, newSubjId, currentClassId)
                              const newUnit = newUnits[0]
                              const newUnitId = newUnit?.id || 1
                              const newLessons = getLessonsForSelection(currentCat, newSubjId, currentClassId, newUnitId)
                              const newLesson = newLessons[0]
                              const newTopics = newLesson ? getTopicsForSelection(currentCat, newSubjId, currentClassId, newUnitId, newLesson.title) : []
                              setNotesModalUnits([])
                              setNotesModalLessons([])
                              setNotesModalTopics([])
                              setEditingNote({
                                ...editingNote,
                                subject: matchedSubj?.name || selectedSubjName,
                                unitId: newUnitId,
                                lessonId: newLesson?.id || '',
                                lessonNumber: newLesson?.lessonNumber || '',
                                lessonTitle: newLesson?.title || '',
                                topic: newTopics[0]?.name || '',
                                topicId: newTopics[0]?.id || null,
                              })
                            }}
                            required
                          >
                            {subjects.map((s: any) => (
                              <option key={s.id} value={s.name}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Row 2: Standard & Unit */}
                      <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                        <div className="form-field">
                          <label>3. Standard (6th to 12th) *</label>
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={currentClassId}
                            onChange={(e) => {
                              const newClassId = parseInt(e.target.value, 10) || 6
                              const newUnits = getUnitsForSubjectStandard(currentCat, currentSubjId, newClassId)
                              const newUnit = newUnits[0]
                              const newUnitId = newUnit?.id || 1
                              const newLessons = getLessonsForSelection(currentCat, currentSubjId, newClassId, newUnitId)
                              const newLesson = newLessons[0]
                              const newTopics = newLesson ? getTopicsForSelection(currentCat, currentSubjId, newClassId, newUnitId, newLesson.title) : []
                              setNotesModalUnits([])
                              setNotesModalLessons([])
                              setNotesModalTopics([])
                              setEditingNote({
                                ...editingNote,
                                classId: newClassId,
                                unitId: newUnitId,
                                lessonId: newLesson?.id || '',
                                lessonNumber: newLesson?.lessonNumber || '',
                                lessonTitle: newLesson?.title || '',
                                topic: newTopics[0]?.name || '',
                                topicId: newTopics[0]?.id || null,
                                sourceReference: `Samacheer Kalvi Class ${newClassId}`,
                              })
                            }}
                            required
                          >
                            {STANDARDS.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="form-field">
                          <label>4. Unit *</label>
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={currentUnitId}
                            onChange={(e) => {
                              const newUnitId = parseInt(e.target.value, 10) || 1
                              const newLessons = getLessonsForSelection(currentCat, currentSubjId, currentClassId, newUnitId)
                              const newLesson = newLessons[0]
                              const newTopics = newLesson ? getTopicsForSelection(currentCat, currentSubjId, currentClassId, newUnitId, newLesson.title) : []
                              setNotesModalLessons([])
                              setNotesModalTopics([])
                              setEditingNote({
                                ...editingNote,
                                unitId: newUnitId,
                                lessonId: newLesson?.id || '',
                                lessonNumber: newLesson?.lessonNumber || '',
                                lessonTitle: newLesson?.title || '',
                                topic: newTopics[0]?.name || '',
                                topicId: newTopics[0]?.id || null,
                              })
                            }}
                            required
                          >
                            {mergedUnits.map((u: any) => (
                              <option key={u.id} value={u.id}>
                                {u.unitNumber ? `${u.unitNumber}: ` : ''}{u.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Row 3: Lesson Title & Specific Syllabus Topic */}
                      <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                        <div className="form-field">
                          <label>5. Lesson Title (Filtered by Std & Unit) *</label>
                          <select
                            className="filter-select"
                            style={{ width: '100%', padding: '0.65rem' }}
                            value={editingNote.lessonTitle || ''}
                            onChange={(e) => {
                              const val = e.target.value
                              const matchedLesson = availableLessons.find((l: any) => l.title === val)
                              const topics = getTopicsForSelection(currentCat, currentSubjId, currentClassId, currentUnitId, val)
                              setNotesModalTopics([])
                              setEditingNote({
                                ...editingNote,
                                lessonTitle: val,
                                lessonId: matchedLesson?.id || '',
                                lessonNumber: matchedLesson?.lessonNumber || '',
                                topic: topics[0]?.name || '',
                                topicId: topics[0]?.id || null,
                              })
                            }}
                            required
                          >
                            <option value="" disabled>-- Select Lesson ({availableLessons.length} available) --</option>
                            {availableLessons.map((l: any) => (
                              <option key={l.id} value={l.title}>
                                {l.lessonNumber ? `${l.lessonNumber} ` : ''}{l.title}
                              </option>
                            ))}
                            {editingNote.lessonTitle &&
                              !availableLessons.some((l: any) => l.title === editingNote.lessonTitle) && (
                                <option value={editingNote.lessonTitle}>
                                  {editingNote.lessonTitle}
                                </option>
                              )}
                          </select>
                        </div>

                        <div className="form-field">
                          <label>6. Specific Syllabus Topic *</label>
                          {availableTopics.length > 0 ? (
                            <select
                              className="filter-select"
                              style={{ width: '100%', padding: '0.65rem' }}
                              value={editingNote.topic || ''}
                              onChange={(e) => {
                                const val = e.target.value
                                const matchedTopic = availableTopics.find((t: any) => t.name === val)
                                setEditingNote({
                                  ...editingNote,
                                  topic: val,
                                  topicId: matchedTopic?.id || null,
                                })
                              }}
                              required
                            >
                              <option value="" disabled>-- Select Topic ({availableTopics.length} available) --</option>
                              {availableTopics.map((t: any) => (
                                <option key={t.id} value={t.name}>
                                  {t.name}
                                </option>
                              ))}
                              {editingNote.topic &&
                                !availableTopics.some((t: any) => t.name === editingNote.topic) && (
                                  <option value={editingNote.topic}>{editingNote.topic}</option>
                                )}
                            </select>
                          ) : (
                            <input
                              type="text"
                              className="admin-auth-input"
                              value={editingNote.topic || ''}
                              onChange={(e) => setEditingNote({ ...editingNote, topic: e.target.value })}
                              placeholder="Select or type exact topic"
                            />
                          )}
                        </div>
                      </div>
                    </>
                  )
                })()}

                <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                  <div className="form-field">
                    <label>Study Notes Title *</label>
                    <input
                      type="text"
                      className="admin-auth-input"
                      value={editingNote.title || ''}
                      onChange={(e) => setEditingNote({ ...editingNote, title: e.target.value })}
                      placeholder="e.g. Measurements & SI Units – Quick Revision Notes"
                      required
                    />
                  </div>

                  <div className="form-field">
                    <label>Language *</label>
                    <select
                      className="filter-select"
                      style={{ width: '100%', padding: '0.65rem' }}
                      value={editingNote.language || 'tamil'}
                      onChange={(e) => setEditingNote({ ...editingNote, language: e.target.value })}
                    >
                      <option value="tamil">Tamil (தமிழ்)</option>
                      <option value="english">English</option>
                    </select>
                  </div>
                </div>

                <div className="form-grid-2" style={{ marginBottom: '0.75rem' }}>
                  <div className="form-field">
                    <label>Publication Status</label>
                    <select
                      className="filter-select"
                      style={{ width: '100%', padding: '0.65rem' }}
                      value={editingNote.status || 'staging'}
                      onChange={(e) => setEditingNote({ ...editingNote, status: e.target.value })}
                    >
                      <option value="staging">Staging (Under Review)</option>
                      <option value="published">Published (Live on Website)</option>
                    </select>
                  </div>

                  <div className="form-field">
                    <label>Textbook Source Reference</label>
                    <input
                      type="text"
                      className="admin-auth-input"
                      value={editingNote.sourceReference || ''}
                      onChange={(e) => setEditingNote({ ...editingNote, sourceReference: e.target.value })}
                      placeholder="e.g. Samacheer Kalvi 6th Standard, Pages 9–26"
                    />
                  </div>
                </div>

                {/* Study Notes Description */}
                <div className="form-field" style={{ marginBottom: '0.75rem' }}>
                  <label>Study Notes Description</label>
                  <textarea
                    className="ai-textarea"
                    rows={2}
                    value={editingNote.description || ''}
                    onChange={(e) => setEditingNote({ ...editingNote, description: e.target.value })}
                    placeholder="Brief summary of what these study notes cover (key concepts, formulas, dates)..."
                  />
                </div>

                {/* PDF Upload & Inline File Preview */}
                <div
                  className="form-field"
                  style={{
                    marginBottom: '0.85rem',
                    padding: '0.85rem',
                    borderRadius: '10px',
                    background: 'rgba(15, 23, 42, 0.55)',
                    border: '1px solid rgba(148, 163, 184, 0.2)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                    <label style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <UploadCloud size={15} style={{ color: 'var(--gold-primary)' }} />
                      <span>Study Notes PDF Upload (Optional if text notes entered)</span>
                    </label>
                    {(notesPdfFile || (editingNote.hasPdf && !notesRemoveExistingPdf)) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem' }}
                          onClick={() => setShowNotesPdfPreview((v) => !v)}
                        >
                          <Eye size={13} />
                          <span>{showNotesPdfPreview ? 'Hide PDF Preview' : 'Preview PDF'}</span>
                        </button>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', color: '#f87171' }}
                          onClick={() => {
                            setNotesPdfFile(null)
                            if (editingNote.hasPdf) setNotesRemoveExistingPdf(true)
                            setShowNotesPdfPreview(false)
                          }}
                        >
                          <Trash2 size={13} />
                          <span>Remove PDF</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    className="admin-auth-input"
                    style={{ padding: '0.45rem', cursor: 'pointer' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0] || null
                      if (!file) return
                      if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
                        showToast('error', 'Only PDF files (.pdf) are supported')
                        return
                      }
                      if (file.size > 50 * 1024 * 1024) {
                        showToast('error', 'PDF file must be 50 MB or smaller')
                        return
                      }
                      setNotesPdfFile(file)
                      setNotesRemoveExistingPdf(false)
                      setShowNotesPdfPreview(true)
                      if (!editingNote.title) {
                        setEditingNote({ ...editingNote, title: file.name.replace(/\.pdf$/i, '') })
                      }
                    }}
                  />

                  {(notesPdfFile || (editingNote.hasPdf && !notesRemoveExistingPdf)) && (
                    <div style={{ marginTop: '0.45rem', fontSize: '0.78rem', color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <FileCheck size={14} style={{ color: '#4ade80' }} />
                      <span>
                        {notesPdfFile
                          ? `Selected: ${notesPdfFile.name} (${(notesPdfFile.size / (1024 * 1024)).toFixed(2)} MB)`
                          : `Attached PDF: ${editingNote.pdfFilename || 'study-note.pdf'}${editingNote.pdfSizeBytes ? ` (${(editingNote.pdfSizeBytes / (1024 * 1024)).toFixed(2)} MB)` : ''}`}
                      </span>
                    </div>
                  )}

                  {isSavingNote && notesPdfFile && (
                    <div style={{ marginTop: '0.55rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: '#fbbf24', marginBottom: '0.2rem' }}>
                        <span>Uploading PDF...</span>
                        <span>{notesUploadProgress}%</span>
                      </div>
                      <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.1)', borderRadius: '999px', overflow: 'hidden' }}>
                        <div style={{ width: `${notesUploadProgress}%`, height: '100%', background: 'var(--gold-primary)', transition: 'width 150ms ease' }} />
                      </div>
                    </div>
                  )}

                  {showNotesPdfPreview && notesPdfPreviewUrl && (
                    <div style={{ marginTop: '0.65rem', borderRadius: '8px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.14)' }}>
                      <iframe
                        title="Study Notes PDF Preview"
                        src={notesPdfPreviewUrl}
                        style={{ width: '100%', height: '320px', border: 'none', background: '#0f172a' }}
                      />
                    </div>
                  )}
                </div>

                <div className="ai-field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                    <label style={{ margin: 0 }}>Note Content (Markdown Format) *</label>
                    <div style={{ display: 'inline-flex', padding: '2px', background: 'rgba(255,255,255,0.06)', borderRadius: '6px' }}>
                      <button
                        type="button"
                        style={{
                          padding: '0.25rem 0.6rem',
                          fontSize: '0.75rem',
                          borderRadius: '4px',
                          border: 'none',
                          cursor: 'pointer',
                          background: notesPreviewTab === 'edit' ? 'var(--gold-primary)' : 'transparent',
                          color: notesPreviewTab === 'edit' ? '#000' : 'var(--text-secondary)',
                          fontWeight: 600,
                        }}
                        onClick={() => setNotesPreviewTab('edit')}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        style={{
                          padding: '0.25rem 0.6rem',
                          fontSize: '0.75rem',
                          borderRadius: '4px',
                          border: 'none',
                          cursor: 'pointer',
                          background: notesPreviewTab === 'preview' ? 'var(--gold-primary)' : 'transparent',
                          color: notesPreviewTab === 'preview' ? '#000' : 'var(--text-secondary)',
                          fontWeight: 600,
                        }}
                        onClick={() => setNotesPreviewTab('preview')}
                      >
                        Preview
                      </button>
                    </div>
                  </div>

                  {notesPreviewTab === 'edit' ? (
                    <textarea
                      className="ai-textarea"
                      rows={12}
                      style={{
                        fontFamily: "'Noto Sans Tamil', 'Inter', system-ui, -apple-system, sans-serif",
                        fontSize: '0.92rem',
                        lineHeight: 1.85,
                        letterSpacing: 'normal',
                      }}
                      value={editingNote.content || ''}
                      onChange={(e) => setEditingNote({ ...editingNote, content: e.target.value })}
                      placeholder="Write markdown note content (Short notes, tables, facts)..."
                    />
                  ) : (
                    <div style={{
                      padding: '1rem',
                      background: 'rgba(0,0,0,0.3)',
                      borderRadius: '8px',
                      border: '1px solid rgba(255,255,255,0.1)',
                      maxHeight: '350px',
                      overflowY: 'auto',
                      fontSize: '0.92rem',
                      lineHeight: 1.85,
                      letterSpacing: 'normal',
                      whiteSpace: 'pre-wrap',
                      fontFamily: "'Noto Sans Tamil', 'Inter', system-ui, sans-serif"
                    }}>
                      {editingNote.content ? cleanTamilUnicodeText(editingNote.content) : 'No content written yet.'}
                    </div>
                  )}
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  disabled={isSavingNote}
                  onClick={() => {
                    setIsNotesEditModalOpen(false)
                    setEditingNote(null)
                    setNotesPdfFile(null)
                    setNotesRemoveExistingPdf(false)
                    setShowNotesPdfPreview(false)
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-btn admin-btn-primary"
                  disabled={isSavingNote}
                >
                  {isSavingNote ? <RefreshCw size={16} className="spin-icon" /> : <Check size={16} />}
                  <span>{isSavingNote ? 'Saving Study Notes...' : editingNote.id ? 'Save Changes' : 'Save Study Notes'}</span>
                </button>
              </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 2. Full Note Preview Modal */}
      <AnimatePresence>
        {previewingNote && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '900px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                    <span className="qid-badge">#{previewingNote.id}</span>
                    <span className={`status-badge ${previewingNote.status === 'published' ? 'status-published' : 'status-staging'}`}>
                      {previewingNote.status === 'published' ? <CheckCircle size={12} /> : <Clock size={12} />}
                      {previewingNote.status}
                    </span>
                    <span className="ai-tag-pill ai-tag-group">{previewingNote.category?.toUpperCase()}</span>
                    {previewingNote.lessonNumber && (
                      <span className="ai-tag-pill" style={{ color: 'var(--gold-primary)', borderColor: 'rgba(255, 215, 0, 0.4)', fontWeight: 700 }}>
                        Lesson {previewingNote.lessonNumber}
                      </span>
                    )}
                    <span className="ai-tag-pill">Unit {previewingNote.unitId}</span>
                    <span className="ai-tag-pill">Class {previewingNote.classId || '6'}</span>
                    <span className="ai-tag-pill">{previewingNote.subject}</span>
                  </div>
                  <h3 className="admin-modal-title" style={{ fontSize: '1.15rem' }}>
                    {previewingNote.title || previewingNote.lessonTitle}
                  </h3>
                </div>
                <button className="admin-modal-close" onClick={() => setPreviewingNote(null)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
                {previewingNote.sourceReference && (
                  <div style={{ marginBottom: '1rem', padding: '0.5rem 0.75rem', background: 'rgba(255,215,0,0.08)', borderRadius: '6px', border: '1px solid rgba(255,215,0,0.2)', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', color: '#fef08a' }}>
                    <BookOpen size={14} />
                    <span><strong>Source Reference:</strong> {previewingNote.sourceReference}</span>
                  </div>
                )}
                {previewingNote.coverageReport && (
                  <div style={{ marginBottom: '1rem', padding: '0.75rem 1rem', background: 'rgba(16, 185, 129, 0.08)', borderRadius: '8px', border: '1px solid rgba(16, 185, 129, 0.3)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.82rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#10b981', fontWeight: 600 }}>
                      <CheckCircle size={15} />
                      <span>Textbook Coverage: {previewingNote.coverageReport.statusVerdict} ({previewingNote.coverageReport.completionPercentage}%)</span>
                    </div>
                    <div style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                      {previewingNote.coverageReport.processedPages?.length || 0} Pages Covered | {previewingNote.coverageReport.topicsCovered?.length || 0} Topics Verified
                    </div>
                  </div>
                )}
                <div style={{
                  padding: '1.25rem',
                  background: 'rgba(255,255,255,0.02)',
                  borderRadius: '8px',
                  border: '1px solid rgba(255,255,255,0.06)',
                  maxHeight: '520px',
                  overflowY: 'auto',
                }}>
                  <TamilStudyNotesRenderer content={previewingNote.content} showLessonHeader={true} />
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setPreviewingNote(null)}
                >
                  Close
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => {
                    const toEdit = { ...previewingNote }
                    setPreviewingNote(null)
                    setEditingNote(toEdit)
                    setNotesPreviewTab('edit')
                    setIsNotesEditModalOpen(true)
                  }}
                >
                  <Edit2 size={15} />
                  <span>Edit Note</span>
                </button>
                <button
                  type="button"
                  className={`admin-btn ${previewingNote.status === 'published' ? 'admin-btn-secondary' : 'admin-btn-primary'}`}
                  onClick={async () => {
                    await handleTogglePublishNote(previewingNote)
                    setPreviewingNote((prev: any) => prev ? { ...prev, status: prev.status === 'published' ? 'staging' : 'published' } : null)
                  }}
                >
                  {previewingNote.status === 'published' ? <Clock size={15} /> : <CheckCircle size={15} />}
                  <span>{previewingNote.status === 'published' ? 'Revert to Staging' : 'Publish Live to Website'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 3. Bulk Publish Study Notes Confirmation Modal */}
      <AnimatePresence>
        {isNotesBulkPublishModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '600px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <CheckCircle size={20} style={{ color: '#10b981' }} />
                  <h3 className="admin-modal-title">Bulk Publish Study Notes</h3>
                </div>
                <button className="admin-modal-close" onClick={() => setIsNotesBulkPublishModalOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', marginBottom: '1rem', fontSize: '0.9rem' }}>
                  You have selected <strong>{selectedStagingNoteIds.length}</strong> study note(s) currently in <strong>Staging</strong>. Publishing them will make them immediately live and visible to students in <strong>Study Materials → Read Study Notes</strong>.
                </p>

                <div style={{
                  maxHeight: '200px',
                  overflowY: 'auto',
                  background: 'rgba(0,0,0,0.2)',
                  borderRadius: '6px',
                  padding: '0.75rem',
                  border: '1px solid rgba(255,255,255,0.06)',
                  marginBottom: '1rem'
                }}>
                  {notesList.filter(n => selectedStagingNoteIds.includes(n.id)).map(n => (
                    <div key={n.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.35rem 0', borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: '0.82rem' }}>
                      <span>#{n.id} {n.title}</span>
                      <span style={{ color: 'var(--text-muted)' }}>{n.lessonTitle}</span>
                    </div>
                  ))}
                </div>

                <div style={{ padding: '0.75rem', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '6px', fontSize: '0.8rem', color: '#6ee7b7' }}>
                  ✓ Notes will appear strictly under their corresponding Group → Subject → Standard → Unit → Lesson hierarchy in Study Materials.
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setIsNotesBulkPublishModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn admin-bulk-publish-btn"
                  disabled={isNotesBulkPublishing}
                  onClick={handleBulkPublishNotes}
                >
                  <span>{isNotesBulkPublishing ? 'Publishing...' : `Confirm & Publish (${selectedStagingNoteIds.length})`}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 4. Bulk Upload Study Notes Modal */}
      <AnimatePresence>
        {isNotesBulkUploadModalOpen && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '750px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Upload size={20} style={{ color: 'var(--gold-primary)' }} />
                  <h3 className="admin-modal-title">Bulk Upload Study Notes</h3>
                </div>
                <button className="admin-modal-close" onClick={() => setIsNotesBulkUploadModalOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
                  Paste a JSON array of study notes or formatted chapter markdown. All uploaded notes will enter <strong>Staging</strong> for your review and approval before publishing.
                </p>

                <div className="ai-field" style={{ marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                    <label>JSON Data or Markdown Chapters *</label>
                    {notesBulkParsedCount !== null && (
                      <span style={{ fontSize: '0.78rem', color: '#10b981', fontWeight: 600 }}>
                        ✓ {notesBulkParsedCount} note(s) detected
                      </span>
                    )}
                  </div>
                  <textarea
                    className="ai-textarea"
                    rows={10}
                    style={{ fontFamily: 'monospace', fontSize: '0.82rem' }}
                    value={notesBulkRawText}
                    onChange={(e) => {
                      setNotesBulkRawText(e.target.value)
                      parseBulkNotesContent(e.target.value)
                    }}
                    placeholder={`[
  {
    "title": "Measurements and SI Units",
    "lessonTitle": "1.1 Measurements and SI Units",
    "unitId": 1,
    "classId": 6,
    "subject": "General Studies",
    "category": "group1",
    "language": "tamil",
    "content": "CHAPTER 1: Measurements and SI Units\\n\\nSECTION 1: IMPORTANT ONE-LINER NOTES\\n1. Fundamental units...",
    "sourceReference": "Samacheer Kalvi 6th Standard, Pages 9-26"
  }
]`}
                  />
                  {notesBulkParseError && (
                    <div style={{ color: '#ef4444', fontSize: '0.75rem', marginTop: '0.35rem' }}>
                      {notesBulkParseError}
                    </div>
                  )}
                </div>

                <div style={{ padding: '0.65rem 0.85rem', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.08)', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  💡 <strong>Tip:</strong> All uploaded records enter Staging and can be individually edited, previewed, approved, and published to Study Materials.
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setIsNotesBulkUploadModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn-primary"
                  disabled={!notesBulkRawText.trim() || isNotesBulkUploading}
                  onClick={handleBulkUploadNotes}
                >
                  <Upload size={16} />
                  <span>{isNotesBulkUploading ? 'Uploading...' : `Upload to Staging (${notesBulkParsedCount || 0})`}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 5. Delete Single Study Note Confirmation Modal */}
      <AnimatePresence>
        {isDeletingNote && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '500px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <AlertTriangle size={20} style={{ color: '#ef4444' }} />
                  <h3 className="admin-modal-title">Delete Study Note</h3>
                </div>
                <button className="admin-modal-close" onClick={() => setIsDeletingNote(null)}>
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                  Are you sure you want to permanently delete Study Note <strong>#{isDeletingNote.id}</strong> ({isDeletingNote.title || isDeletingNote.lessonTitle})?
                </p>
                <p style={{ color: '#ef4444', fontSize: '0.8rem', margin: 0 }}>
                  This action cannot be undone and will permanently remove this note from PostgreSQL.
                </p>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setIsDeletingNote(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  onClick={handleDeleteSingleNote}
                >
                  <Trash2 size={16} />
                  <span>Delete Permanently</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 6. Google Drive Bulk & Single PDF Upload Modal */}
      <BulkPdfUploadModal
        isOpen={isDriveUploadModalOpen}
        onClose={() => {
          if (!isDriveUploading) setIsDriveUploadModalOpen(false)
        }}
        onUploadSuccess={(summary) => {
          setActionMessage({
            type: 'success',
            text: `Batch completed! ${summary.totalUploaded} textbook(s) uploaded, mapping ${summary.totalUnits} unit(s) and ${summary.totalLessons} lesson(s) to TNPSC syllabus.`,
          })
          fetchDriveMaterials()
          fetchTextbooks()
        }}
        singleUploadProps={{
          driveFile,
          setDriveFile,
          driveUploadTitle,
          setDriveUploadTitle,
          driveUploadTerm,
          setDriveUploadTerm,
          isDriveUploading,
          driveUploadProgress,
          driveUploadStep,
          driveUploadError,
          driveSyllabusCascade,
          handleSingleDriveUpload: () => {
            handleStartDriveUpload({ preventDefault: () => {} } as any)
          },
        }}
      />

      {/* 7. Delete Google Drive Material Confirmation Modal */}
      <AnimatePresence>
        {deletingDriveMaterial && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              style={{ maxWidth: '500px' }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <AlertTriangle size={20} style={{ color: '#ef4444' }} />
                  <h3 className="admin-modal-title">Delete Google Drive Material</h3>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    if (!isDeletingDriveMaterial) setDeletingDriveMaterial(null)
                  }}
                  disabled={isDeletingDriveMaterial}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                  Are you sure you want to permanently delete <strong>"{deletingDriveMaterial.fileName}"</strong>?
                </p>
                <div style={{ padding: '0.65rem 0.85rem', background: 'rgba(239, 68, 68, 0.08)', borderRadius: '6px', border: '1px solid rgba(239, 68, 68, 0.25)', fontSize: '0.8rem', color: '#fca5a5' }}>
                  ⚠️ This action will permanently remove the file from your Google Drive ("TNPSC Aspirant Orbit Materials") and remove its metadata record from PostgreSQL.
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setDeletingDriveMaterial(null)}
                  disabled={isDeletingDriveMaterial}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  disabled={isDeletingDriveMaterial}
                  onClick={() => handleDeleteDriveMaterial(deletingDriveMaterial.id)}
                >
                  <Trash2 size={16} />
                  <span>{isDeletingDriveMaterial ? 'Deleting...' : 'Delete Permanently'}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* Bulk Delete Selected Google Drive Materials Confirmation Modal */}
        {showDeleteSelectedDriveModal && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '540px' }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#f87171' }}>
                  <Trash2 size={20} />
                  <h2 className="admin-modal-title" style={{ color: '#f87171' }}>
                    Delete Selected PDF Textbooks
                  </h2>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    if (!isDeletingDriveBatch) setShowDeleteSelectedDriveModal(false)
                  }}
                  disabled={isDeletingDriveBatch}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                  Are you sure you want to permanently delete <strong>{selectedDriveMaterialIds.size} selected PDF textbook(s)</strong>?
                </p>

                <div
                  style={{
                    maxHeight: '160px',
                    overflowY: 'auto',
                    padding: '0.5rem 0.75rem',
                    background: 'rgba(0, 0, 0, 0.25)',
                    borderRadius: '8px',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    marginBottom: '0.85rem',
                  }}
                >
                  {driveMaterials
                    .filter((m) => selectedDriveMaterialIds.has(m.id))
                    .map((m) => (
                      <div
                        key={m.id}
                        style={{
                          fontSize: '0.8rem',
                          color: '#e2e8f0',
                          padding: '0.25rem 0',
                          borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
                        }}
                      >
                        📄 {m.fileName}
                      </div>
                    ))}
                </div>

                <div
                  style={{
                    padding: '0.75rem 1rem',
                    background: 'rgba(239, 68, 68, 0.08)',
                    borderRadius: '8px',
                    border: '1px solid rgba(239, 68, 68, 0.25)',
                    fontSize: '0.82rem',
                    color: '#fca5a5',
                  }}
                >
                  ⚠️ <strong>Permanent Action:</strong> These PDF files will be deleted from your Google Drive ("TNPSC Aspirant Orbit Materials") and removed from the database. This action cannot be undone.
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setShowDeleteSelectedDriveModal(false)}
                  disabled={isDeletingDriveBatch}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#ef4444', color: '#fff' }}
                  disabled={isDeletingDriveBatch}
                  onClick={handleDeleteSelectedDriveMaterials}
                >
                  <Trash2 size={16} />
                  <span>
                    {isDeletingDriveBatch
                      ? 'Deleting Selected...'
                      : `Delete ${selectedDriveMaterialIds.size} PDF(s)`}
                  </span>
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* Delete All Google Drive Materials in View Confirmation Modal */}
        {showDeleteAllDriveModal && (
          <div className="admin-modal-backdrop">
            <motion.div
              className="admin-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              style={{ maxWidth: '540px' }}
            >
              <div className="admin-modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#f87171' }}>
                  <AlertTriangle size={20} />
                  <h2 className="admin-modal-title" style={{ color: '#f87171' }}>
                    Delete All Filtered PDF Textbooks
                  </h2>
                </div>
                <button
                  className="admin-modal-close"
                  onClick={() => {
                    if (!isDeletingDriveBatch) setShowDeleteAllDriveModal(false)
                  }}
                  disabled={isDeletingDriveBatch}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="admin-modal-body">
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                  Are you sure you want to permanently delete <strong>all {driveMaterials.length} PDF textbook(s)</strong> matching your current filter selections?
                </p>

                <div
                  style={{
                    padding: '0.85rem 1rem',
                    background: 'rgba(239, 68, 68, 0.12)',
                    borderRadius: '8px',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    fontSize: '0.82rem',
                    color: '#fca5a5',
                    lineHeight: '1.5',
                  }}
                >
                  🚨 <strong>CRITICAL WARNING:</strong> This will delete all {driveMaterials.length} PDFs from Google Drive and remove all associated indexing from the database. Only files matching current filter selections will be deleted. Unrelated files will not be affected.
                </div>
              </div>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  onClick={() => setShowDeleteAllDriveModal(false)}
                  disabled={isDeletingDriveBatch}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#b91c1c', color: '#fff', fontWeight: 700 }}
                  disabled={isDeletingDriveBatch}
                  onClick={handleDeleteAllDriveMaterials}
                >
                  <AlertTriangle size={16} />
                  <span>
                    {isDeletingDriveBatch
                      ? 'Deleting All...'
                      : `Delete All ${driveMaterials.length} PDFs`}
                  </span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 8. Google Drive PDF Reader Modal */}
      <GoogleDrivePdfViewer
        isOpen={Boolean(viewingDriveMaterial)}
        material={viewingDriveMaterial}
        onClose={() => setViewingDriveMaterial(null)}
      />

      {/* 9. Extracted PDF Pages & Extraction Viewer Modal */}
      <ExtractedPagesModal
        isOpen={Boolean(viewingExtractedMaterial)}
        material={viewingExtractedMaterial}
        onClose={() => setViewingExtractedMaterial(null)}
        onExtractionFinished={() => {
          fetchDriveMaterials()
          fetchExtractionOverview()
        }}
      />

    </div>
  )
}

export default Admin
