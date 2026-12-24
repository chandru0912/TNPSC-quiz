import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  UploadCloud,
} from 'lucide-react';
import { apiFetch, parseApiResponse } from '../../../../utils/api';
import './EliteMcqSkillSection.css';

type AIProviderKey = 'nemotron' | 'gemini' | 'openai' | 'ollama' | 'claude';

type EliteQuestionType =
  | 'Conceptual Understanding'
  | 'Analytical'
  | 'Application-based'
  | 'Statement-based'
  | 'Multiple-statement Evaluation'
  | 'Assertion and Reason'
  | 'Match the Following'
  | 'Chronological Order'
  | 'Incorrect Statement Identification'
  | 'Numerical Problem Solving'
  | 'Cause and Effect'
  | 'Comparison-Based'
  | 'Real-Life Application'
  | 'Concept Combination'
  | 'Fact-based Conceptual';

type EliteDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

interface SupportedProviderInfo {
  provider: AIProviderKey;
  name: string;
  configured: boolean;
  connected?: boolean;
  isActive: boolean;
  model: string;
  endpoint?: string | null;
}

interface SyllabusOptionRow {
  exams: Array<{ id: string; name: string; code?: string; badge?: string }>;
  subjects: Array<{ id: string; name: string }>;
  standards: number[];
  terms: string[];
  units: Array<{ id: number; unit_number: number; title: string; standard_number: number; subject_id: string }>;
  lessons: Array<{
    id: string;
    unit_id: number;
    unit_number: number;
    unit_title: string;
    standard_number: number;
    lesson_number: number;
    title: string;
    term: string | null;
    textbook_id: number | null;
  }>;
  topics: Array<{ id: string; title: string }>;
  textbooks: Array<{
    id: number;
    standard: number;
    subject: string;
    medium: string;
    term: string | null;
    bookName: string;
    indexingStatus: string;
    pageCount: number;
    extractedPages: number;
    extractedChars: number;
  }>;
  hierarchyTotals?: {
    compulsoryPerLesson: number;
    totalUnits: number;
    standardTotalLessons: number;
    standardTargetQuestions: number;
    unitTotals: Array<{
      unitId: number;
      unitNumber: number;
      title: string;
      lessonCount: number;
      unitTargetQuestions: number;
    }>;
  };
}

interface TextbookMetadataSummary {
  textbookId: number | null;
  bookName: string;
  standard: number;
  subject: string;
  medium: string;
  term: string | null;
  volume: string | null;
  extractedPageCount: number;
  totalPages: number;
  readingStatus: 'READY' | 'AUTO_EXTRACTED' | 'CUSTOM_TEXT' | 'UNAVAILABLE';
  contentCharCount: number;
  sourcePages: number[];
  headings: string[];
  intelligenceSummary?: {
    importantConceptCount: number;
    importanceCounts: Record<string, number>;
    bookBackQuestionCount: number;
    bookBackPages: number[];
    topConcepts: Array<{
      concept: string;
      category: string;
      sourcePage: number;
      importanceClassification: string;
      totalScore: number;
    }>;
    bookBackPreview: Array<{
      format: string;
      questionNumber: string;
      originalQuestion: string;
      sourcePage: number;
      bookBackReference: string;
      needsAnswerVerification: boolean;
    }>;
    summaryText: string;
    disclaimer: string;
  };
}

interface GeneratedQuestionItem {
  question: string;
  options: { A: string; B: string; C: string; D: string };
  correctAnswer: 'A' | 'B' | 'C' | 'D';
  explanation: string;
  difficulty: EliteDifficulty;
  questionType: EliteQuestionType;
  importanceClassification?: string;
  bookBackReference?: string | null;
  subject: string;
  standard: number;
  term?: string;
  unit: string;
  lesson: string;
  topic: string;
  sourceReference: string;
  textbookSource: string;
  sourcePage?: number;
  qualityScore?: number;
  provider?: string;
  model?: string;
}

interface RejectionDiagnosticItem {
  question: string;
  reason: string;
  type: 'EXACT' | 'SEMANTIC' | 'REVERSE' | 'CROSS_LANG' | 'LOW_QUALITY' | 'INVALID' | 'UNSUPPORTED_FACT';
  similarityScore?: number;
  batchNumber?: number;
}

interface EliteGenerationResultPayload {
  skillName?: string;
  skillVersion?: string;
  provider?: string;
  model?: string;
  questions: GeneratedQuestionItem[];
  requestedCount: number;
  generatedCount: number;
  rawGeneratedCount: number;
  acceptedCount: number;
  rejectedCount: number;
  replacementGeneratedCount: number;
  completedTarget: boolean;
  shortfallCount: number;
  failureReason: string | null;
  duplicateRejectedCount: number;
  reverseQuestionRejectedCount: number;
  exactDuplicateCount: number;
  semanticDuplicateCount: number;
  crossLanguageDuplicateCount: number;
  lowQualityRejectedCount: number;
  invalidRejectedCount: number;
  unsupportedFactRejectedCount: number;
  generationTimeMs: number;
  tokensUsed: { input: number; output: number; total: number };
  nemotronTelemetry: {
    provider: string;
    model: string;
    endpoint: string;
    apiStatuses: number[];
    finishReasons: string[];
    requestIds: string[];
    retryCount: number;
    batchCount: number;
    durationMs: number;
  };
  providerTelemetry?: {
    provider: string;
    model: string;
    endpoint: string;
    apiStatuses: number[];
    finishReasons: string[];
    requestIds: string[];
    retryCount: number;
    batchCount: number;
    durationMs: number;
  };
  textbookMetadata: TextbookMetadataSummary | null;
  intelligenceReport?: {
    importantConceptCount: number;
    importanceCounts: Record<string, number>;
    bookBackQuestionCount: number;
    bookBackPages: number[];
    sourceVerificationStatus: 'VERIFIED' | 'UNVERIFIED';
    disclaimer: string;
  };
  coverageReport: {
    totalTopics: number;
    coveredTopics: string[];
    uncoveredTopics: string[];
    coveragePercent: number;
  };
  qualityReport: {
    averageScore: number;
    minScore: number;
    maxScore: number;
    minimumThreshold?: number;
    difficultyBreakdown: Record<EliteDifficulty, number>;
    questionTypeBreakdown: Record<string, number>;
    importanceBreakdown?: Record<string, number>;
    bookBackDerivedCount?: number;
  };
  rejectionDiagnostics: RejectionDiagnosticItem[];
  stagedCount?: number;
  stagedQuestionIds?: number[];
  generationBatchId?: string;
  warnings: string[];
}

interface EliteJobRecord {
  jobId: string;
  status: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  skillVersion?: string;
  provider: string;
  model: string;
  examGroup: string;
  subject: string;
  standard: number;
  term: string | null;
  unitId: number;
  unitTitle: string;
  lessonTitle: string;
  language: 'tamil' | 'english';
  requestedCount: number;
  rawGeneratedCount: number;
  acceptedCount: number;
  rejectedCount: number;
  duplicateRejectedCount: number;
  reverseQuestionRejectedCount: number;
  replacementGeneratedCount: number;
  stagedCount: number;
  importantConceptCount?: number;
  bookBackCount?: number;
  qualityScore?: number | null;
  sourceVerified?: boolean;
  currentBatch: number;
  totalBatches: number;
  progressPercent: number;
  generationBatchId: string | null;
  failureReason: string | null;
  textbookMetadata: TextbookMetadataSummary | null;
  result: EliteGenerationResultPayload | null;
  createdAt: string;
  completedAt: string | null;
}

const ALL_QUESTION_TYPES: EliteQuestionType[] = [
  'Conceptual Understanding',
  'Analytical',
  'Application-based',
  'Statement-based',
  'Multiple-statement Evaluation',
  'Assertion and Reason',
  'Match the Following',
  'Chronological Order',
  'Incorrect Statement Identification',
  'Numerical Problem Solving',
  'Cause and Effect',
  'Comparison-Based',
  'Real-Life Application',
  'Concept Combination',
  'Fact-based Conceptual',
];

const QUESTION_COUNTS = [10, 20, 25, 50, 80, 100] as const;

const PROVIDER_LABELS: Record<AIProviderKey, string> = {
  nemotron: 'NVIDIA Nemotron 3 Ultra',
  gemini: 'Google Gemini',
  openai: 'OpenAI ChatGPT',
  ollama: 'Ollama Local AI',
  claude: 'Anthropic Claude',
};

interface EliteMcqSkillSectionProps {
  token: string;
  onNavigateToStaging?: () => void;
  onQuestionsUpdated?: () => void;
}

export const EliteMcqSkillSection: React.FC<EliteMcqSkillSectionProps> = ({
  token,
  onNavigateToStaging,
  onQuestionsUpdated,
}) => {
  const [skillStatus, setSkillStatus] = useState<{
    skillId?: string;
    skillName: string;
    skillVersion: string;
    enabled: boolean;
    statusIndicators?: {
      skillInstalled: boolean;
      skillActive: boolean;
      aiModelConnected: boolean;
      generationReady: boolean;
    };
    provider: AIProviderKey;
    model: string;
    supportedProviders: SupportedProviderInfo[];
    statistics?: {
      totalGenerations: number;
      totalQuestionsGenerated: number;
      totalDuplicatesRejected: number;
      totalReverseQuestionsRejected: number;
      averageGenerationTimeMs: number;
    };
  } | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<AIProviderKey>('nemotron');
  const [fallbackProvider, setFallbackProvider] = useState<AIProviderKey | ''>('');
  const [providerInitialized, setProviderInitialized] = useState(false);
  const [togglingSkill, setTogglingSkill] = useState(false);

  const [syllabus, setSyllabus] = useState<SyllabusOptionRow>({
    exams: [
      { id: 'group1', name: 'TNPSC Group 1' },
      { id: 'group2', name: 'TNPSC Group 2' },
      { id: 'group2a', name: 'TNPSC Group 2A' },
      { id: 'group4', name: 'TNPSC Group 4' },
    ],
    subjects: [],
    standards: [6, 7, 8, 9, 10, 11, 12],
    terms: ['Term 1', 'Term 2', 'Term 3'],
    units: [],
    lessons: [],
    topics: [],
    textbooks: [],
  });

  // 12 Mandatory Controls
  const [examGroup, setExamGroup] = useState<'group1' | 'group2' | 'group2a' | 'group4'>('group4');
  const [subject, setSubject] = useState<string>('General Studies');
  const [standard, setStandard] = useState<number>(6);
  const [term, setTerm] = useState<string>('Term 1');
  const [unitId, setUnitId] = useState<number>(0);
  const [lessonId, setLessonId] = useState<string>('');
  const [lessonTitle, setLessonTitle] = useState<string>('');
  const [topic, setTopic] = useState<string>('all');
  const [language, setLanguage] = useState<'english' | 'tamil'>('english');
  const [selectedTextbookId, setSelectedTextbookId] = useState<number | ''>('');
  const [questionTypes, setQuestionTypes] = useState<EliteQuestionType[]>([
    'Conceptual Understanding',
    'Analytical',
    'Statement-based',
    'Assertion and Reason',
    'Match the Following',
    'Incorrect Statement Identification',
    'Fact-based Conceptual',
  ]);
  const [difficultyDist, setDifficultyDist] = useState<Record<EliteDifficulty, number>>({
    EASY: 30,
    MEDIUM: 50,
    HARD: 20,
  });
  const [questionCount, setQuestionCount] = useState<number>(100);
  const [autoStage, setAutoStage] = useState<boolean>(false);

  // Telemetry & Output State
  const [loadingSyllabus, setLoadingSyllabus] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const [textbookCtx, setTextbookCtx] = useState<{
    metadata: TextbookMetadataSummary | null;
    previewExcerpt: string;
  }>({ metadata: null, previewExcerpt: '' });
  const [contextError, setContextError] = useState<string | null>(null);

  const [activeJob, setActiveJob] = useState<EliteJobRecord | null>(null);
  const [recentJobs, setRecentJobs] = useState<EliteJobRecord[]>([]);
  const [result, setResult] = useState<EliteGenerationResultPayload | null>(null);
  const [savingStaging, setSavingStaging] = useState(false);
  const [stagingFeedback, setStagingFeedback] = useState<{
    stagedCount: number;
    skippedDuplicates: number;
    batchId: string | null;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  const authHeaders = useMemo(
    () => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    }),
    [token]
  );

  const loadSkillStatusAndJobs = useCallback(async () => {
    try {
      const [statusRes, jobsRes] = await Promise.all([
        apiFetch('/api/admin/elite-mcq-skill/status', { headers: authHeaders }),
        apiFetch('/api/admin/elite-mcq-skill/jobs?limit=8', { headers: authHeaders }),
      ]);
      const [{ data: statusData }, { data: jobsData }] = await Promise.all([
        parseApiResponse(statusRes),
        parseApiResponse(jobsRes),
      ]);
      if (statusData?.skill) {
        const sk = statusData.skill;
        setSkillStatus({
          skillId: sk.skillId || 'tnpsc-elite-question-generator',
          skillName: sk.skillName || 'TNPSC Elite Question Generation Engine',
          skillVersion: sk.skillVersion || '2.0.0-unified',
          enabled: Boolean(sk.enabled),
          statusIndicators: sk.statusIndicators,
          provider: (sk.provider || 'nemotron') as AIProviderKey,
          model: sk.model || 'nvidia/nemotron-3-ultra-550b-a55b',
          supportedProviders: Array.isArray(sk.supportedProviders) ? sk.supportedProviders : [],
          statistics: sk.statistics,
        });
        if (!providerInitialized && sk.provider) {
          setSelectedProvider(sk.provider as AIProviderKey);
          setProviderInitialized(true);
        }
      }
      if (Array.isArray(jobsData?.jobs)) {
        setRecentJobs(jobsData.jobs);
      }
    } catch {
      // ignore non-fatal initial poll errors
    }
  }, [authHeaders, providerInitialized]);

  const handleToggleSkill = async () => {
    if (!skillStatus || togglingSkill) return;
    setTogglingSkill(true);
    try {
      const res = await apiFetch('/api/admin/elite-mcq-skill/toggle', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ enabled: !skillStatus.enabled }),
      });
      const { data } = await parseApiResponse(res);
      if (res.ok && data?.skill) {
        setSkillStatus((prev) => (prev ? { ...prev, enabled: Boolean(data.skill.enabled) } : prev));
      }
    } catch (err: any) {
      setActionError(err?.message || 'Failed to toggle skill state.');
    } finally {
      setTogglingSkill(false);
    }
  };

  const loadSyllabusOptions = useCallback(
    async (overrides?: {
      examGroup?: 'group1' | 'group2' | 'group2a' | 'group4';
      subject?: string;
      standard?: number;
      term?: string;
      unitId?: number;
      lessonId?: string;
      language?: 'english' | 'tamil';
    }) => {
      setLoadingSyllabus(true);
      try {
        const eg = overrides?.examGroup ?? examGroup;
        const subj = overrides?.subject ?? subject;
        const std = overrides?.standard ?? standard;
        const trm = overrides?.term ?? term;
        const uid = overrides?.unitId ?? unitId;
        const lid = overrides?.lessonId ?? lessonId;
        const lang = overrides?.language ?? language;

        const qs = new URLSearchParams({
          examGroup: eg,
          subject: subj,
          standard: String(std),
          term: trm,
          language: lang,
        });
        if (uid) qs.set('unitId', String(uid));
        if (lid) qs.set('lessonId', lid);

        const res = await apiFetch(`/api/admin/elite-mcq-skill/syllabus-options?${qs.toString()}`, {
          headers: authHeaders,
        });
        const { data: payload } = await parseApiResponse(res);
        const data = payload?.data as SyllabusOptionRow | undefined;
        if (!data) return;

        setSyllabus(data);

        // Keep selections consistent with dynamic options
        if (data.subjects.length > 0 && !data.subjects.some((s) => s.name === subj)) {
          setSubject(data.subjects[0].name);
        }
        if (data.terms.length > 0 && trm !== 'all' && !data.terms.includes(trm)) {
          setTerm(data.terms[0]);
        }
        if (data.units.length > 0 && !data.units.some((u) => u.id === uid)) {
          setUnitId(data.units[0].id);
        } else if (data.units.length === 0) {
          setUnitId(0);
        }
        if (data.lessons.length > 0) {
          const matchLesson = data.lessons.find((l) => l.id === lid) || data.lessons[0];
          setLessonId(matchLesson.id);
          setLessonTitle(matchLesson.title);
          if (matchLesson.textbook_id && !selectedTextbookId) {
            setSelectedTextbookId(matchLesson.textbook_id);
          }
        } else {
          setLessonId('');
        }
        if (data.textbooks.length > 0) {
          const exists = data.textbooks.some((t) => t.id === selectedTextbookId);
          if (!exists) {
            setSelectedTextbookId(data.textbooks[0].id);
          }
        } else {
          setSelectedTextbookId('');
        }
      } catch (err: any) {
        setActionError(err?.message || 'Failed to load syllabus hierarchy.');
      } finally {
        setLoadingSyllabus(false);
      }
    },
    [authHeaders, examGroup, language, lessonId, selectedTextbookId, standard, subject, term, unitId]
  );

  useEffect(() => {
    if (!token) return;
    loadSkillStatusAndJobs();
    loadSyllabusOptions();
    return () => {
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const activeUnitObj = useMemo(
    () => syllabus.units.find((u) => u.id === unitId) || null,
    [syllabus.units, unitId]
  );

  const handleInspectTextbook = useCallback(async () => {
    setLoadingContext(true);
    setContextError(null);
    try {
      const effectiveLessonTitle = lessonTitle || activeUnitObj?.title || 'Unit 1';
      const res = await apiFetch('/api/admin/elite-mcq-skill/textbook-context', {
        method: 'POST',
        headers: authHeaders,
        timeoutMs: 90000,
        body: JSON.stringify({
          examGroup,
          subject,
          standard,
          term,
          unitId: activeUnitObj?.unit_number || unitId || 1,
          unitTitle: activeUnitObj?.title || `Unit ${unitId || 1}`,
          lessonId: lessonId || undefined,
          lessonTitle: effectiveLessonTitle,
          topic: topic === 'all' ? undefined : topic,
          language,
          textbookId: selectedTextbookId || undefined,
        }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok || data?.status !== 'ok') {
        throw new Error(data?.message || 'Unable to read Samacheer Kalvi textbook content.');
      }
      setTextbookCtx({
        metadata: data.metadata || null,
        previewExcerpt: data.previewExcerpt || '',
      });
    } catch (err: any) {
      setContextError(err?.message || 'Textbook extraction check failed.');
      setTextbookCtx({ metadata: null, previewExcerpt: '' });
    } finally {
      setLoadingContext(false);
    }
  }, [
    activeUnitObj,
    authHeaders,
    examGroup,
    language,
    lessonId,
    lessonTitle,
    selectedTextbookId,
    standard,
    subject,
    term,
    topic,
    unitId,
  ]);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const pollJobStatus = useCallback(
    async (jobId: string) => {
      try {
        const res = await apiFetch(`/api/admin/elite-mcq-skill/jobs/${encodeURIComponent(jobId)}`, {
          headers: authHeaders,
        });
        const { data } = await parseApiResponse(res);
        const job = data?.job as EliteJobRecord | undefined;
        if (!job) return;
        setActiveJob(job);
        if (job.textbookMetadata) {
          setTextbookCtx((prev) => ({ ...prev, metadata: job.textbookMetadata }));
        }
        if (job.status !== 'running') {
          stopPolling();
          if (job.result) {
            setResult(job.result);
            if (job.result.stagedCount && job.result.stagedCount > 0) {
              setStagingFeedback({
                stagedCount: job.result.stagedCount,
                skippedDuplicates: 0,
                batchId: job.result.generationBatchId || null,
              });
              onQuestionsUpdated?.();
            }
          }
          if (job.failureReason && job.status === 'failed') {
            setActionError(job.failureReason);
          }
          loadSkillStatusAndJobs();
        }
      } catch {
        // retry on next tick
      }
    },
    [authHeaders, loadSkillStatusAndJobs, onQuestionsUpdated]
  );

  const handleGenerateMcqs = async () => {
    setActionError(null);
    setStagingFeedback(null);
    if (questionTypes.length === 0) {
      setActionError('Select at least one TNPSC question type.');
      return;
    }
    const diffSum = difficultyDist.EASY + difficultyDist.MEDIUM + difficultyDist.HARD;
    if (diffSum <= 0) {
      setActionError('Difficulty distribution percentages must sum to greater than 0.');
      return;
    }

    const effectiveUnitNum = activeUnitObj?.unit_number || unitId || 1;
    const effectiveUnitTitle = activeUnitObj?.title || `Unit ${effectiveUnitNum}`;
    const effectiveLessonTitle = lessonTitle || effectiveUnitTitle;

    try {
      stopPolling();
      const res = await apiFetch('/api/admin/elite-mcq-skill/jobs', {
        method: 'POST',
        headers: authHeaders,
        timeoutMs: 45000,
        body: JSON.stringify({
          provider: selectedProvider,
          ...(fallbackProvider && fallbackProvider !== selectedProvider ? { fallbackProvider } : {}),
          examGroup,
          subject,
          standard,
          term,
          unitId: effectiveUnitNum,
          unitTitle: effectiveUnitTitle,
          lessonId: lessonId || undefined,
          lessonTitle: effectiveLessonTitle,
          topic: topic === 'all' ? undefined : topic,
          questionCount,
          subBatchSize: 5,
          difficultyDistribution: difficultyDist,
          questionTypes,
          language,
          textbookId: selectedTextbookId || undefined,
          strictDuplicateCheck: true,
          enableReverseQuestionDetection: true,
          enableCrossLanguageCheck: true,
          autoStage,
        }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok || data?.status !== 'ok' || !data?.job) {
        throw new Error(data?.message || `Failed to launch ${PROVIDER_LABELS[selectedProvider]} generation job.`);
      }
      setActiveJob(data.job);
      setResult(null);
      pollTimerRef.current = window.setInterval(() => {
        pollJobStatus(data.job.jobId);
      }, 2000);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to start generation.');
    }
  };

  const handleCancelJob = async () => {
    if (!activeJob || activeJob.status !== 'running') return;
    try {
      await apiFetch(`/api/admin/elite-mcq-skill/jobs/${encodeURIComponent(activeJob.jobId)}/cancel`, {
        method: 'POST',
        headers: authHeaders,
      });
      await pollJobStatus(activeJob.jobId);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to cancel job.');
    }
  };

  const handleSaveToStaging = async () => {
    if (!result || result.questions.length === 0) return;
    setSavingStaging(true);
    setActionError(null);
    try {
      const effectiveUnitNum = activeUnitObj?.unit_number || unitId || 1;
      const effectiveLessonTitle = lessonTitle || activeUnitObj?.title || 'Unit 1';
      const res = await apiFetch('/api/admin/elite-mcq-skill/save-to-staging', {
        method: 'POST',
        headers: authHeaders,
        timeoutMs: 60000,
        body: JSON.stringify({
          questions: result.questions,
          examGroup,
          subject,
          standard,
          unitId: effectiveUnitNum,
          lessonId: lessonId || undefined,
          lessonTitle: effectiveLessonTitle,
          language,
          term,
          textbookId: result.textbookMetadata?.textbookId || selectedTextbookId || undefined,
          sourcePdf: result.textbookMetadata?.bookName || undefined,
          provider: result.provider || result.providerTelemetry?.provider || selectedProvider,
          modelId: result.providerTelemetry?.model || result.nemotronTelemetry?.model || skillStatus?.model,
          jobId: activeJob?.jobId,
        }),
      });
      const { data } = await parseApiResponse(res);
      if (!res.ok || data?.status !== 'ok') {
        throw new Error(data?.message || 'Failed to save MCQs to PostgreSQL staging.');
      }
      setStagingFeedback({
        stagedCount: Number(data.stagedCount || 0),
        skippedDuplicates: Number(data.skippedDuplicates || 0),
        batchId: data.generationBatchId || null,
      });
      onQuestionsUpdated?.();
    } catch (err: any) {
      setActionError(err?.message || 'Staging persistence failed.');
    } finally {
      setSavingStaging(false);
    }
  };

  const toggleQuestionType = (qt: EliteQuestionType) => {
    setQuestionTypes((prev) =>
      prev.includes(qt) ? prev.filter((item) => item !== qt) : [...prev, qt]
    );
  };

  const isRunning = activeJob?.status === 'running';

  return (
    <div className="elite-skill-root">
      {/* Header & Unified Skill Telemetry */}
      <div className="elite-glass-card elite-hero-bar">
        <div className="elite-title-row">
          <div className="elite-icon-badge">
            <Sparkles size={22} />
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#f8fafc' }}>
              {skillStatus?.skillName || 'TNPSC Elite Question Generation Engine'}
            </h2>
            <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: '#94a3b8' }}>
              ID: <code>{skillStatus?.skillId || 'tnpsc-elite-question-generator'}</code> • v{skillStatus?.skillVersion || '2.0.0-unified'} • Compulsory 100 MCQs/Lesson • 30% Easy / 50% Medium / 20% Hard
            </p>
          </div>
        </div>

        <div className="elite-status-pills">
          <span className="elite-pill sky">
            <Cpu size={14} />
            Active Engine: {PROVIDER_LABELS[selectedProvider]} (
            {skillStatus?.supportedProviders?.find((p) => p.provider === selectedProvider)?.model ||
              skillStatus?.model ||
              'nvidia/nemotron-3-ultra-550b-a55b'}
            )
          </span>
          <span className="elite-pill emerald">
            <CheckCircle2 size={14} />
            Skill Installed
          </span>
          <span className={`elite-pill ${skillStatus?.enabled !== false ? 'emerald' : 'rose'}`}>
            <ShieldCheck size={14} />
            {skillStatus?.enabled !== false ? 'Skill Active' : 'Skill Inactive'}
          </span>
          <span
            className={`elite-pill ${
              skillStatus?.statusIndicators?.aiModelConnected !== false ? 'emerald' : 'rose'
            }`}
          >
            <Cpu size={14} />
            {skillStatus?.statusIndicators?.aiModelConnected !== false
              ? 'AI Model Connected'
              : 'AI Model Offline'}
          </span>
          <span
            className={`elite-pill ${
              skillStatus?.enabled !== false &&
              skillStatus?.statusIndicators?.generationReady !== false
                ? 'sky'
                : 'rose'
            }`}
          >
            <Sparkles size={14} />
            {skillStatus?.enabled !== false &&
            skillStatus?.statusIndicators?.generationReady !== false
              ? 'Generation Ready'
              : 'Generation Paused'}
          </span>
          <button
            type="button"
            className="elite-chip-btn"
            disabled={togglingSkill || isRunning}
            onClick={handleToggleSkill}
          >
            {skillStatus?.enabled !== false ? 'Disable Skill' : 'Enable Skill'}
          </button>
          <span className="elite-pill sky">
            <Database size={14} />
            Staging Required Before Publish
          </span>
        </div>
      </div>

      {/* 12 Configuration Controls */}
      <div className="elite-glass-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Layers size={16} color="#38bdf8" />
            Syllabus, Textbook & Generation Configuration
          </h3>
          <button
            type="button"
            className="elite-secondary-btn"
            onClick={() => loadSyllabusOptions()}
            disabled={loadingSyllabus || isRunning}
          >
            <RefreshCw size={14} className={loadingSyllabus ? 'animate-spin' : ''} />
            Sync Syllabus
          </button>
        </div>

        <div className="elite-form-grid">
          {/* 1. TNPSC Group */}
          <div className="elite-field">
            <label>1. TNPSC Group</label>
            <select
              value={examGroup}
              disabled={isRunning}
              onChange={(e) => {
                const next = e.target.value as 'group1' | 'group2' | 'group2a' | 'group4';
                setExamGroup(next);
                loadSyllabusOptions({ examGroup: next });
              }}
            >
              {syllabus.exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name}
                </option>
              ))}
            </select>
          </div>

          {/* 2. Subject */}
          <div className="elite-field">
            <label>2. Subject</label>
            <select
              value={subject}
              disabled={isRunning}
              onChange={(e) => {
                const next = e.target.value;
                setSubject(next);
                loadSyllabusOptions({ subject: next });
              }}
            >
              {syllabus.subjects.length === 0 ? (
                <option value={subject}>{subject}</option>
              ) : (
                syllabus.subjects.map((s) => (
                  <option key={s.id} value={s.name}>
                    {s.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* 3. Standard (6th-12th) */}
          <div className="elite-field">
            <label>3. Standard (6th–12th)</label>
            <select
              value={standard}
              disabled={isRunning}
              onChange={(e) => {
                const next = Number(e.target.value);
                setStandard(next);
                loadSyllabusOptions({ standard: next });
              }}
            >
              {[6, 7, 8, 9, 10, 11, 12].map((std) => (
                <option key={std} value={std}>
                  {std}th Standard
                </option>
              ))}
            </select>
          </div>

          {/* 4. Term / Volume */}
          <div className="elite-field">
            <label>4. Term / Volume</label>
            <select
              value={term}
              disabled={isRunning}
              onChange={(e) => {
                const next = e.target.value;
                setTerm(next);
                loadSyllabusOptions({ term: next });
              }}
            >
              <option value="all">All Terms / Volumes</option>
              {syllabus.terms.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {/* 5. Unit */}
          <div className="elite-field">
            <label>5. Unit</label>
            <select
              value={unitId}
              disabled={isRunning}
              onChange={(e) => {
                const next = Number(e.target.value);
                setUnitId(next);
                loadSyllabusOptions({ unitId: next });
              }}
            >
              {syllabus.units.length === 0 ? (
                <option value={0}>Unit 1 (Auto)</option>
              ) : (
                syllabus.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    Unit {u.unit_number}: {u.title}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* 6. Lesson */}
          <div className="elite-field">
            <label>6. Lesson</label>
            {syllabus.lessons.length > 0 ? (
              <select
                value={lessonId}
                disabled={isRunning}
                onChange={(e) => {
                  const lid = e.target.value;
                  setLessonId(lid);
                  const found = syllabus.lessons.find((l) => l.id === lid);
                  if (found) {
                    setLessonTitle(found.title);
                    if (found.textbook_id) setSelectedTextbookId(found.textbook_id);
                  }
                  loadSyllabusOptions({ lessonId: lid });
                }}
              >
                {syllabus.lessons.map((l) => (
                  <option key={l.id} value={l.id}>
                    L{l.lesson_number}: {l.title} {l.term ? `(${l.term})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={lessonTitle}
                disabled={isRunning}
                placeholder="Enter Samacheer Kalvi lesson title"
                onChange={(e) => setLessonTitle(e.target.value)}
              />
            )}
          </div>

          {/* 7. Topic */}
          <div className="elite-field">
            <label>7. Syllabus Topic Focus</label>
            <select
              value={topic}
              disabled={isRunning}
              onChange={(e) => setTopic(e.target.value)}
            >
              <option value="all">Full Lesson Coverage (All Topics)</option>
              {syllabus.topics.map((tp) => (
                <option key={tp.id} value={tp.title}>
                  {tp.title}
                </option>
              ))}
            </select>
          </div>

          {/* 8. Language Medium */}
          <div className="elite-field">
            <label>8. Medium / Language</label>
            <select
              value={language}
              disabled={isRunning}
              onChange={(e) => {
                const next = e.target.value as 'english' | 'tamil';
                setLanguage(next);
                loadSyllabusOptions({ language: next });
              }}
            >
              <option value="english">English Medium</option>
              <option value="tamil">Tamil Medium (தமிழ்)</option>
            </select>
          </div>

          {/* AI Provider Selection (Unified Multi-Provider Skill Execution) */}
          <div className="elite-field">
            <label>AI Provider (Shared Master Skill)</label>
            <select
              value={selectedProvider}
              disabled={isRunning}
              onChange={(e) => setSelectedProvider(e.target.value as AIProviderKey)}
            >
              {(Object.keys(PROVIDER_LABELS) as AIProviderKey[]).map((pk) => {
                const info = skillStatus?.supportedProviders?.find((s) => s.provider === pk);
                const stateTag = !info
                  ? ''
                  : info.connected
                  ? 'Connected'
                  : info.configured
                  ? 'Configured'
                  : 'Offline / Unconfigured';
                return (
                  <option key={pk} value={pk}>
                    {PROVIDER_LABELS[pk]}
                    {info?.model ? ` (${info.model})` : ''}
                    {stateTag ? ` — ${stateTag}` : ''}
                  </option>
                );
              })}
            </select>
          </div>

          {/* Explicit Optional Fallback AI Engine (Never Silent) */}
          <div className="elite-field">
            <label>Explicit Fallback Model (Recorded Only on Failure)</label>
            <select
              value={fallbackProvider}
              disabled={isRunning}
              onChange={(e) => setFallbackProvider((e.target.value || '') as AIProviderKey | '')}
            >
              <option value="">None (Strict Single Model — No Silent Fallback)</option>
              {(Object.keys(PROVIDER_LABELS) as AIProviderKey[])
                .filter((pk) => pk !== selectedProvider)
                .map((pk) => {
                  const info = skillStatus?.supportedProviders?.find((s) => s.provider === pk);
                  return (
                    <option key={pk} value={pk}>
                      Fallback: {PROVIDER_LABELS[pk]}
                      {info?.model ? ` (${info.model})` : ''}
                    </option>
                  );
                })}
            </select>
          </div>

          {/* Mapped Samacheer Kalvi Textbook */}
          <div className="elite-field" style={{ gridColumn: 'span 2' }}>
            <label>Samacheer Kalvi Textbook PDF Source</label>
            <select
              value={selectedTextbookId}
              disabled={isRunning}
              onChange={(e) => setSelectedTextbookId(e.target.value ? Number(e.target.value) : '')}
            >
              <option value="">Auto-Resolve Best Matching Textbook PDF</option>
              {syllabus.textbooks.map((tb) => (
                <option key={tb.id} value={tb.id}>
                  #{tb.id} • {tb.bookName} ({tb.extractedPages}/{tb.pageCount || '?'} pages extracted)
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 9. Question Types */}
        <div className="elite-field" style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label>9. TNPSC Question Types ({questionTypes.length}/{ALL_QUESTION_TYPES.length} selected)</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="elite-chip-btn"
                onClick={() => setQuestionTypes([...ALL_QUESTION_TYPES])}
              >
                Select All {ALL_QUESTION_TYPES.length}
              </button>
              <button
                type="button"
                className="elite-chip-btn"
                onClick={() =>
                  setQuestionTypes([
                    'Conceptual Understanding',
                    'Analytical',
                    'Statement-based',
                    'Assertion and Reason',
                    'Match the Following',
                    'Application-based',
                  ])
                }
              >
                Core TNPSC Mix
              </button>
            </div>
          </div>
          <div className="elite-chip-group">
            {ALL_QUESTION_TYPES.map((qt) => {
              const active = questionTypes.includes(qt);
              return (
                <button
                  key={qt}
                  type="button"
                  disabled={isRunning}
                  onClick={() => toggleQuestionType(qt)}
                  className={`elite-chip-btn ${active ? 'selected' : ''}`}
                >
                  {active ? '✓ ' : ''}
                  {qt}
                </button>
              );
            })}
          </div>
        </div>

        {/* 10. Difficulty & 11. Question Count */}
        <div className="elite-form-grid" style={{ marginTop: 16 }}>
          <div className="elite-field">
            <label>10. Difficulty Mix (% Easy / Medium / Hard)</label>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['EASY', 'MEDIUM', 'HARD'] as EliteDifficulty[]).map((lvl) => (
                <input
                  key={lvl}
                  type="number"
                  min={0}
                  max={100}
                  disabled={isRunning}
                  aria-label={`${lvl} percentage`}
                  value={difficultyDist[lvl]}
                  onChange={(e) =>
                    setDifficultyDist((prev) => ({
                      ...prev,
                      [lvl]: Math.max(0, Math.min(100, Number(e.target.value || 0))),
                    }))
                  }
                />
              ))}
            </div>
          </div>

              <div className="elite-field">
            <label>11. Target MCQ Count (Compulsory: 100 / Lesson)</label>
            <div className="elite-chip-group">
              {QUESTION_COUNTS.map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setQuestionCount(cnt)}
                  className={`elite-chip-btn ${questionCount === cnt ? 'count-selected' : ''}`}
                >
                  {cnt === 100 ? '100 MCQs (Compulsory)' : `${cnt} MCQs`}
                </button>
              ))}
            </div>
            {syllabus.hierarchyTotals && (
              <div style={{ marginTop: 6, fontSize: '0.75rem', color: '#94a3b8' }}>
                Std {standard}: <strong style={{ color: '#e2e8f0' }}>{syllabus.hierarchyTotals.standardTotalLessons} lessons</strong> × 100 = <strong style={{ color: '#facc15' }}>{syllabus.hierarchyTotals.standardTargetQuestions} MCQs</strong>
                {(() => {
                  const ut = syllabus.hierarchyTotals.unitTotals.find((u) => u.unitId === unitId);
                  return ut ? ` • Unit ${ut.unitNumber}: ${ut.lessonCount} lessons × 100 = ${ut.unitTargetQuestions} MCQs` : '';
                })()}
              </div>
            )}
          </div>

          <div className="elite-field">
            <label>Staging Safety Policy</label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, textTransform: 'none', color: '#cbd5e1', fontSize: '0.84rem', marginTop: 6 }}>
              <input
                type="checkbox"
                checked={autoStage}
                disabled={isRunning}
                onChange={(e) => setAutoStage(e.target.checked)}
              />
              Auto-save accepted MCQs to PostgreSQL Staging (never auto-publish)
            </label>
          </div>
        </div>

        {/* 12. Action Controls */}
        <div className="elite-actions-row" style={{ marginTop: 18 }}>
          <button
            type="button"
            className="elite-secondary-btn"
            disabled={loadingContext || isRunning}
            onClick={handleInspectTextbook}
          >
            {loadingContext ? <Loader2 size={16} className="animate-spin" /> : <BookOpen size={16} />}
            Verify & Preview Textbook PDF
          </button>

          <button
            type="button"
            className="elite-primary-btn"
            disabled={isRunning}
            onClick={handleGenerateMcqs}
          >
            {isRunning ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
            {isRunning
              ? `Generating (${activeJob?.acceptedCount || 0}/${activeJob?.requestedCount || questionCount})…`
              : `12. Generate ${questionCount} Verified MCQs (${PROVIDER_LABELS[selectedProvider]})`}
          </button>

          {isRunning && (
            <button type="button" className="elite-secondary-btn" onClick={handleCancelJob}>
              <Square size={14} color="#fda4af" />
              Stop Job
            </button>
          )}
        </div>
      </div>

      {/* Errors */}
      {(actionError || contextError) && (
        <div className="elite-glass-card" style={{ borderColor: 'rgba(244, 63, 94, 0.5)', background: 'rgba(136, 19, 55, 0.25)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#fda4af', fontWeight: 600 }}>
            <AlertTriangle size={18} />
            <span>{actionError || contextError}</span>
          </div>
        </div>
      )}

      {/* Samacheer Kalvi Textbook Reading & Page Telemetry */}
      {textbookCtx.metadata && (
        <div className="elite-glass-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: '0.96rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              <FileText size={16} color="#34d399" />
              Selected Samacheer Kalvi Textbook: {textbookCtx.metadata.bookName}
            </h3>
            <span className={`elite-pill ${textbookCtx.metadata.readingStatus === 'UNAVAILABLE' ? 'rose' : 'emerald'}`}>
              Status: {textbookCtx.metadata.readingStatus}
            </span>
          </div>

          <div className="elite-metrics-grid">
            <div className="elite-metric-box">
              <div className="elite-metric-label">Textbook ID</div>
              <div className="elite-metric-val">#{textbookCtx.metadata.textbookId ?? 'N/A'}</div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Extracted Pages</div>
              <div className="elite-metric-val">{textbookCtx.metadata.extractedPageCount}</div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Important Concepts</div>
              <div className="elite-metric-val" style={{ color: '#fcd34d' }}>
                {textbookCtx.metadata.intelligenceSummary?.importantConceptCount ?? '—'}
              </div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Book-Back Items</div>
              <div className="elite-metric-val" style={{ color: '#7dd3fc' }}>
                {textbookCtx.metadata.intelligenceSummary?.bookBackQuestionCount ?? '—'}
              </div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Extracted Content</div>
              <div className="elite-metric-val">{(textbookCtx.metadata.contentCharCount / 1000).toFixed(1)}k chars</div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Pages Read</div>
              <div className="elite-metric-val">
                {textbookCtx.metadata.sourcePages.slice(0, 6).join(', ')}
                {textbookCtx.metadata.sourcePages.length > 6 ? '…' : ''}
              </div>
            </div>
          </div>

          {textbookCtx.metadata.intelligenceSummary && (
            <div style={{ marginTop: 10, fontSize: '0.78rem', color: '#94a3b8' }}>
              <strong style={{ color: '#cbd5e1' }}>Intelligence Analysis:</strong>{' '}
              {textbookCtx.metadata.intelligenceSummary.summaryText}
              {textbookCtx.metadata.intelligenceSummary.bookBackPages.length > 0 &&
                ` • Book-Back Pages: ${textbookCtx.metadata.intelligenceSummary.bookBackPages.join(', ')}`}
            </div>
          )}

          {textbookCtx.previewExcerpt && (
            <pre
              style={{
                marginTop: 12,
                padding: 12,
                borderRadius: 10,
                background: 'rgba(2, 6, 23, 0.72)',
                border: '1px solid rgba(148, 163, 184, 0.16)',
                color: '#cbd5e1',
                fontSize: '0.78rem',
                whiteSpace: 'pre-wrap',
                maxHeight: 180,
                overflowY: 'auto',
              }}
            >
              {textbookCtx.previewExcerpt}
            </pre>
          )}
        </div>
      )}

      {/* Live Background Generation Progress */}
      {activeJob && (
        <div className="elite-glass-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <div>
              <strong>Job {activeJob.jobId}</strong> — Batch {activeJob.currentBatch}/{activeJob.totalBatches} •{' '}
              <span style={{ color: '#7dd3fc' }}>{activeJob.model}</span>
            </div>
            <span
              className={`elite-pill ${
                activeJob.status === 'completed'
                  ? 'emerald'
                  : activeJob.status === 'running'
                  ? 'sky'
                  : activeJob.status === 'partial'
                  ? 'amber'
                  : 'rose'
              }`}
            >
              {activeJob.status.toUpperCase()} ({activeJob.progressPercent}%)
            </span>
          </div>

          <div className="elite-progress-track">
            <div className="elite-progress-fill" style={{ width: `${activeJob.progressPercent}%` }} />
          </div>

          <div className="elite-metrics-grid" style={{ marginTop: 14 }}>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Requested</div>
              <div className="elite-metric-val">{activeJob.requestedCount}</div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Raw Generated</div>
              <div className="elite-metric-val">{activeJob.rawGeneratedCount}</div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Accepted</div>
              <div className="elite-metric-val" style={{ color: '#34d399' }}>
                {activeJob.acceptedCount}
              </div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Rejected</div>
              <div className="elite-metric-val" style={{ color: '#fda4af' }}>
                {activeJob.rejectedCount}
              </div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Duplicates</div>
              <div className="elite-metric-val" style={{ color: '#fcd34d' }}>
                {activeJob.duplicateRejectedCount}
              </div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Reverse Blocked</div>
              <div className="elite-metric-val" style={{ color: '#fb923c' }}>
                {activeJob.reverseQuestionRejectedCount}
              </div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Replacements</div>
              <div className="elite-metric-val">{activeJob.replacementGeneratedCount}</div>
            </div>
            <div className="elite-metric-box">
              <div className="elite-metric-label">Staged in DB</div>
              <div className="elite-metric-val" style={{ color: '#7dd3fc' }}>
                {activeJob.stagedCount}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Results Summary, Nemotron Telemetry, Rejections & MCQ Cards */}
      {result && (
        <>
          <div className="elite-glass-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={18} color="#34d399" />
                Quality Audit Report & Provider Telemetry (
                {result.providerTelemetry?.provider || result.nemotronTelemetry.provider})
              </h3>
              <div className="elite-actions-row">
                <button
                  type="button"
                  className="elite-primary-btn"
                  disabled={savingStaging || result.questions.length === 0}
                  onClick={handleSaveToStaging}
                >
                  {savingStaging ? <Loader2 size={15} className="animate-spin" /> : <UploadCloud size={15} />}
                  Save {result.questions.length} Verified MCQs to Staging
                </button>
                {onNavigateToStaging && (
                  <button type="button" className="elite-secondary-btn" onClick={onNavigateToStaging}>
                    <Database size={15} />
                    Open Question Bank Staging
                  </button>
                )}
              </div>
            </div>

            {stagingFeedback && (
              <div className="elite-pill emerald" style={{ marginBottom: 12, borderRadius: 10 }}>
                <CheckCircle2 size={15} />
                Staged {stagingFeedback.stagedCount} MCQs in PostgreSQL (skipped {stagingFeedback.skippedDuplicates} DB duplicates)
                {stagingFeedback.batchId ? ` • Batch ${stagingFeedback.batchId}` : ''}
              </div>
            )}

            <div className="elite-status-pills" style={{ marginBottom: 12 }}>
              <span className="elite-pill sky">
                Provider: {result.providerTelemetry?.provider || result.nemotronTelemetry.provider}
              </span>
              <span className="elite-pill sky">
                Model: {result.providerTelemetry?.model || result.nemotronTelemetry.model}
              </span>
              {result.intelligenceReport && (
                <>
                  <span className="elite-pill amber">
                    Important Concepts: {result.intelligenceReport.importantConceptCount}
                  </span>
                  <span className="elite-pill sky">
                    Book-Back Items: {result.intelligenceReport.bookBackQuestionCount}
                  </span>
                  <span className="elite-pill emerald">
                    Source: {result.intelligenceReport.sourceVerificationStatus}
                  </span>
                </>
              )}
              <span className="elite-pill emerald">
                Tokens: {result.tokensUsed.input} in / {result.tokensUsed.output} out ({result.tokensUsed.total} total)
              </span>
              <span className="elite-pill">
                HTTP: {(result.providerTelemetry?.apiStatuses || result.nemotronTelemetry.apiStatuses).join(', ') || '200'}
              </span>
              <span className="elite-pill">
                Duration: {(result.generationTimeMs / 1000).toFixed(1)}s • Avg Quality: {result.qualityReport.averageScore}% (Gate {result.qualityReport.minimumThreshold ?? 85}%)
              </span>
              <span className="elite-pill">
                Accepted: {result.acceptedCount}/{result.requestedCount} • Rejected: {result.rejectedCount} • Dupes: {result.duplicateRejectedCount}
              </span>
              <span className="elite-pill">
                Coverage: {result.coverageReport.coveredTopics.length}/{result.coverageReport.totalTopics} topics ({result.coverageReport.coveragePercent}%)
              </span>
            </div>

            {result.warnings.length > 0 && (
              <div style={{ fontSize: '0.82rem', color: '#fcd34d', marginTop: 6 }}>
                {result.warnings.map((w, idx) => (
                  <div key={idx}>• {w}</div>
                ))}
              </div>
            )}
          </div>

          {/* Rejection Diagnostics */}
          {result.rejectionDiagnostics.length > 0 && (
            <div className="elite-glass-card">
              <h3 style={{ margin: '0 0 10px', fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldAlert size={16} color="#fcd34d" />
                Quality & Duplicate Defense Log ({result.rejectionDiagnostics.length} rejected candidates)
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
                {result.rejectionDiagnostics.slice(0, 30).map((rej, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 10,
                      background: 'rgba(2, 6, 23, 0.6)',
                      border: '1px solid rgba(245, 158, 11, 0.2)',
                      fontSize: '0.8rem',
                    }}
                  >
                    <span className="elite-pill amber" style={{ marginRight: 8, padding: '2px 8px' }}>
                      {rej.type}
                    </span>
                    <strong style={{ color: '#f8fafc' }}>{rej.question}</strong>
                    <div style={{ color: '#94a3b8', marginTop: 3 }}>{rej.reason}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Accepted Verified MCQs */}
          <div className="elite-glass-card">
            <h3 style={{ margin: '0 0 14px', fontSize: '0.98rem', fontWeight: 700 }}>
              Verified Textbook-Grounded MCQs ({result.questions.length})
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {result.questions.map((q, idx) => (
                <div key={idx} className="elite-mcq-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ fontWeight: 700, color: '#38bdf8', fontSize: '0.84rem' }}>
                      Q{idx + 1} • {q.questionType} • {q.difficulty}
                      {q.importanceClassification ? ` • ${q.importanceClassification}` : ''}
                    </span>
                    <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                      {q.topic} • Page {q.sourcePage ?? '?'} • Quality {q.qualityScore ?? 85}%
                      {q.bookBackReference ? ' • Book-Back Derived' : ''}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.94rem', fontWeight: 600, color: '#f8fafc', whiteSpace: 'pre-wrap' }}>
                    {q.question}
                  </div>
                  <div className="elite-options-grid">
                    {(['A', 'B', 'C', 'D'] as const).map((key) => (
                      <div
                        key={key}
                        className={`elite-option-item ${q.correctAnswer === key ? 'correct' : ''}`}
                      >
                        <strong>{key}.</strong> {q.options[key]}
                      </div>
                    ))}
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#cbd5e1', background: 'rgba(15, 23, 42, 0.7)', padding: '8px 10px', borderRadius: 8 }}>
                    <strong style={{ color: '#34d399' }}>Explanation:</strong> {q.explanation}
                    <div style={{ marginTop: 4, fontSize: '0.76rem', color: '#94a3b8' }}>
                      Source: {q.sourceReference}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Recent Runs */}
      {recentJobs.length > 0 && (
        <div className="elite-glass-card">
          <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', color: '#cbd5e1' }}>
            Recent Elite MCQ Generation Jobs
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {recentJobs.map((j) => (
              <div
                key={j.jobId}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  padding: '8px 12px',
                  borderRadius: 10,
                  background: 'rgba(2, 6, 23, 0.55)',
                  border: '1px solid rgba(148, 163, 184, 0.14)',
                  fontSize: '0.82rem',
                }}
              >
                <div>
                  <strong>{j.lessonTitle}</strong> ({j.standard}th • {j.language}) —{' '}
                  <span style={{ color: '#7dd3fc' }}>{j.provider}</span>/{j.model} —{' '}
                  {j.acceptedCount}/{j.requestedCount} MCQs
                  {j.qualityScore ? ` • Avg ${j.qualityScore}%` : ''}
                  {j.importantConceptCount != null ? ` • Concepts: ${j.importantConceptCount}` : ''}
                  {j.bookBackCount != null ? ` • Book-Back: ${j.bookBackCount}` : ''}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className={`elite-pill ${j.status === 'completed' ? 'emerald' : 'sky'}`}>
                    {j.status.toUpperCase()}
                  </span>
                  <button
                    type="button"
                    className="elite-chip-btn"
                    onClick={() => pollJobStatus(j.jobId)}
                  >
                    Inspect
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default EliteMcqSkillSection;
