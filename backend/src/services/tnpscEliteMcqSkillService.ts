/**
 * TNPSC Elite Question Intelligence & Generation Skill Service (Unified Multi-Provider Master Skill)
 *
 * ONE shared, reusable TNPSC MCQ Intelligence & Generation Skill supporting ALL connected AI providers:
 * - NVIDIA Nemotron 3 Ultra
 * - Google Gemini
 * - OpenAI ChatGPT
 * - Ollama Local AI
 * - Anthropic Claude AI
 *
 * Implements Samacheer Kalvi PDF textbook reading, Important Question Intelligence scoring,
 * complete Book-Back exercise extraction & transformation, 15 TNPSC question types,
 * 7-dimension weighted quality evaluation (85/100 threshold + mandatory gates),
 * multi-layer duplicate & reverse-question prevention, exact count recovery, and staging persistence.
 */

import crypto from 'crypto';
import { AIProviderFactory } from './ai/ai-provider.factory';
import { AIProviderConfigInfo, AIProviderName } from './ai/ai-provider.interface';
import {
  AISkillRegistryService,
  ELITE_GENERATOR_SKILL_ID,
  ELITE_GENERATOR_SKILL_NAME,
  ELITE_GENERATOR_SKILL_VERSION,
  SkillStatusIndicators,
  ULTIMATE_TEXTBOOK_SKILL_ID,
} from './ai/ai-skill-registry.service';
import { ClaudeService } from './ai/providers/claude/claude.service';
import { GeminiProviderService } from './ai/providers/gemini/gemini.service';
import { getNvidiaBaseUrl } from './ai/providers/nemotron/nemotron.config';
import { NemotronService, parseNemotronJsonResponse } from './ai/providers/nemotron/nemotron.service';
import { getOllamaBaseUrl, isLocalOllamaEnvironmentAllowed } from './ai/providers/ollama/ollama.config';
import { OllamaService } from './ai/providers/ollama/ollama.service';
import { OpenAIService } from './ai/providers/openai/openai.service';
import pool from '../db';
import {
  checkQuestionDuplicate,
  computeConceptFingerprint,
  computeNormalizedQuestionHash,
  extractLessonTopicChecklist,
  normalizeText,
  parsePdfPagePassages,
  validateMcqCompletenessAndConsistency,
  verifyQuestionAgainstSourcePdf,
  ExistingDbQuestionRecord,
  TextbookPassage,
} from './questionValidator';
import {
  analyzeLessonIntelligence,
  buildSharedSkillIntelligenceBlock,
  evaluateMcqQualityWeighted,
  ImportanceClassification,
  LessonIntelligenceAnalysis,
  WeightedQualityBreakdown,
} from './tnpscQuestionIntelligenceService';
import { buildConceptCoveragePlan } from './conceptCoverageAndFingerprintService';
import {
  extractAndReadTextbookLesson,
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
} from './aiWorkflowTextbookResolver';
import { getMappedTextbookSubjects } from './mcqCascadeService';
import { invalidateQuestionCountCaches } from './questionCountService';
import { normalizeGroupId } from './unifiedLessonMappingService';
import { allocateDifficultyTargets } from './eliteDifficultyAllocation';

export const ELITE_SKILL_ID = ELITE_GENERATOR_SKILL_ID;
export const UNIFIED_SKILL_NAME = ELITE_GENERATOR_SKILL_NAME;
export const UNIFIED_SKILL_VERSION = ELITE_GENERATOR_SKILL_VERSION;
export const COMPULSORY_LESSON_QUESTION_TARGET = 100;
export const DEFAULT_ELITE_DIFFICULTY_DISTRIBUTION: Record<'EASY' | 'MEDIUM' | 'HARD', number> = {
  EASY: 20,   // Moderate: 20%
  MEDIUM: 50, // Advanced: 50%
  HARD: 30,   // Expert: 30%
};
export const SUPPORTED_SKILL_PROVIDERS: AIProviderName[] = ['nemotron', 'gemini', 'openai', 'ollama', 'claude'];
export const SUPPORTED_QUESTION_COUNTS = [10, 20, 25, 50, 80, 100] as const; // UI presets; engine accepts any 1..100

export type EliteQuestionType =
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

export type EliteDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

export interface EliteMcqGenerationRequest {
  provider?: AIProviderName;
  modelOverride?: string;
  fallbackProvider?: AIProviderName;
  fallbackModel?: string;
  examGroup: 'group1' | 'group2' | 'group2a' | 'group4';
  subject: string;
  standard: number;
  term?: string;
  unitId: number;
  unitTitle: string;
  lessonTitle: string;
  lessonId?: string;
  topic?: string;
  selectedTopics?: string[];
  questionCount: number;
  subBatchSize?: number;
  difficultyDistribution: Record<EliteDifficulty, number>;
  questionTypes: EliteQuestionType[];
  language: 'tamil' | 'english';
  textbookContent?: string;
  textbookId?: number;
  sourcePages?: number[];
  minQualityScore?: number;
  strictDuplicateCheck?: boolean;
  enableReverseQuestionDetection?: boolean;
  enableCrossLanguageCheck?: boolean;
  enableIndependentVerifierAgent?: boolean;
  autoStage?: boolean;
}

export interface EliteGeneratedQuestion {
  question: string;
  options: { A: string; B: string; C: string; D: string };
  correctAnswer: 'A' | 'B' | 'C' | 'D';
  explanation: string;
  difficulty: EliteDifficulty;
  questionType: EliteQuestionType;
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
  qualityBreakdown?: WeightedQualityBreakdown;
  importanceClassification?: ImportanceClassification;
  bookBackReference?: string | null;
  conceptFingerprint?: string;
  normalizedQuestionHash?: string;
  correctAnswerText: string;
  provider?: AIProviderName;
  model?: string;
  questionNumber?: number;
  questionId?: string | number;
  examGroup?: string;
  unitNumber?: number;
  aiModelUsed?: string;
  sourceContentCategory?:
    | 'BOOK_BACK_EXERCISE'
    | 'IN_TEXT_QUESTION'
    | 'TABLE_OR_DIAGRAM'
    | 'EXAMPLE_OR_ACTIVITY'
    | 'LESSON_CONTENT';
  verificationScore?: number;
  generationStatus?: 'VALIDATED_UNIQUE' | 'STAGED';
  duplicateVerificationStatus?: 'VERIFIED_UNIQUE';
}

export interface EliteRejectionDiagnostic {
  question: string;
  reason: string;
  type: 'EXACT' | 'SEMANTIC' | 'REVERSE' | 'CROSS_LANG' | 'LOW_QUALITY' | 'INVALID' | 'UNSUPPORTED_FACT';
  similarityScore?: number;
  batchNumber?: number;
}

export interface EliteTextbookContextSummary {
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
  content: string;
  intelligenceSummary?: {
    importantConceptCount: number;
    importanceCounts: Record<ImportanceClassification, number>;
    bookBackQuestionCount: number;
    bookBackPages: number[];
    topConcepts: Array<{
      concept: string;
      category: string;
      sourcePage: number;
      importanceClassification: ImportanceClassification;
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

export interface EliteProviderTelemetry {
  provider: AIProviderName;
  model: string;
  endpoint: string;
  apiStatuses: number[];
  finishReasons: string[];
  requestIds: string[];
  retryCount: number;
  batchCount: number;
  durationMs: number;
}

// Backward-compatible type alias preserved for existing callers
export type EliteNemotronTelemetry = EliteProviderTelemetry;

export interface EliteGenerationResult {
  skillId?: string;
  skillName: string;
  skillVersion: string;
  provider: AIProviderName;
  model: string;
  fallbackUsed?: boolean;
  fallbackReason?: string | null;
  fallbackFromProvider?: AIProviderName | null;
  fallbackToProvider?: AIProviderName | null;
  compulsoryLessonTarget?: number;
  lessonCompletionGate?: {
    target: number;
    generated: number;
    validated: number;
    unique: number;
    approved: number;
    lessonCompleted: boolean;
    compulsory100Met: boolean;
  };
  questions: EliteGeneratedQuestion[];
  requestedCount: number;
  generatedCount: number;
  rawGeneratedCount: number;
  acceptedCount: number;
  rejectedCount: number;
  replacementGeneratedCount: number;
  completedTarget: boolean;
  generationStatus?: 'COMPLETED' | 'INCOMPLETE';
  remainingCount?: number;
  currentSourcePage?: number | null;
  sourceReadingProgress?: number;
  qualityVerificationStatus?: 'PASSED' | 'PARTIAL' | 'FAILED';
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
  nemotronTelemetry: EliteProviderTelemetry;
  providerTelemetry: EliteProviderTelemetry;
  textbookMetadata: Omit<EliteTextbookContextSummary, 'content'> | null;
  intelligenceReport: {
    importantConceptCount: number;
    importanceCounts: Record<ImportanceClassification, number>;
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
    minimumThreshold: number;
    difficultyBreakdown: Record<EliteDifficulty, number>;
    questionTypeBreakdown: Record<EliteQuestionType, number>;
    importanceBreakdown: Record<ImportanceClassification, number>;
    bookBackDerivedCount: number;
  };
  rejectionDiagnostics: EliteRejectionDiagnostic[];
  stagedCount?: number;
  stagedQuestionIds?: number[];
  generationBatchId?: string;
  warnings: string[];
}

export interface EliteSkillStatus {
  skillId: string;
  skillName: string;
  skillVersion: string;
  enabled: boolean;
  statusIndicators: SkillStatusIndicators;
  defaultLessonTarget: number;
  difficultyDistribution: { EASY: number; MEDIUM: number; HARD: number };
  availableIn: string[];
  provider: AIProviderName;
  model: string;
  supportedProviders: Array<
    AIProviderConfigInfo & {
      connected?: boolean;
      status?: string;
      endpoint?: string | null;
    }
  >;
  lastExecution: {
    timestamp: string | null;
    provider?: AIProviderName;
    model?: string;
    questionsGenerated: number;
    successRate: number;
    averageQualityScore: number;
  } | null;
  statistics: {
    totalGenerations: number;
    totalQuestionsGenerated: number;
    totalDuplicatesRejected: number;
    totalReverseQuestionsRejected: number;
    averageGenerationTimeMs: number;
  };
}

export interface EliteGenerationJobRecord {
  jobId: string;
  status: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  skillVersion?: string;
  provider: AIProviderName;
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
  textbookMetadata: Omit<EliteTextbookContextSummary, 'content'> | null;
  result: EliteGenerationResult | null;
  createdAt: string;
  completedAt: string | null;
}

const VALID_QUESTION_TYPES: EliteQuestionType[] = [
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

const ELITE_QUESTION_TYPE_GUIDANCE: Record<EliteQuestionType, string> = {
  'Conceptual Understanding': 'Test deep understanding of core concepts, definitions, principles, and their interrelationships. Ask "why" and "how".',
  'Analytical': 'Require analysis of information, comparison of alternatives, evaluation of evidence, or logical deduction.',
  'Application-based': 'Apply concepts, formulas, SI units, or principles to novel scenarios or experimental situations.',
  'Statement-based': 'Present Statement I and Statement II and ask which statements are correct/incorrect with option combinations.',
  'Multiple-statement Evaluation': 'Present 3–4 numbered statements (i, ii, iii, iv) and evaluate valid combinations.',
  'Assertion and Reason': 'Present Assertion [A] and Reason [R]. Options evaluate whether [A] and [R] are true and whether [R] explains [A].',
  'Match the Following': 'Present Column I (a, b, c, d) and Column II (1, 2, 3, 4) with four structured code combinations.',
  'Chronological Order': 'Arrange 4 events, rulers, reforms, discoveries, or process steps in accurate temporal or logical sequence.',
  'Incorrect Statement Identification': 'Present 4 statements or ask to identify the ONE factually incorrect statement.',
  'Numerical Problem Solving': 'Formulate textbook-based unit conversions or formula calculations with step-by-step reasoning in explanation.',
  'Cause and Effect': 'Evaluate scientifically or historically verified cause-and-effect relationships from the lesson.',
  'Comparison-Based': 'Compare two concepts, quantities, systems, articles, or periods highlighted in the lesson.',
  'Real-Life Application': 'Connect a textbook law, device, or phenomenon directly to an everyday application explained in the textbook.',
  'Concept Combination': 'Synthesize two related concepts within the same lesson into an analytical examination question.',
  'Fact-based Conceptual': 'High-value factual questions grounded in specific textbook data (dates, units, articles, laws, discoveries).',
};

const ELITE_DIFFICULTY_GUIDANCE: Record<EliteDifficulty, string> = {
  EASY: 'Fundamental syllabus knowledge, definitions, formulas, and direct conceptual recall (Group 4 level).',
  MEDIUM: 'Conceptual understanding, comparison, and application in familiar contexts (Group 2/2A level).',
  HARD: 'Deep multi-step reasoning, assertion-reason, multiple statements, and TNPSC exam-level synthesis (Group 1 level).',
};

let eliteSchemaEnsured = false;

async function ensureEliteJobsTable(): Promise<void> {
  if (eliteSchemaEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS elite_mcq_generation_jobs (
      job_id VARCHAR(80) PRIMARY KEY,
      status VARCHAR(32) NOT NULL DEFAULT 'running',
      provider VARCHAR(40) NOT NULL DEFAULT 'nemotron',
      model VARCHAR(160) NOT NULL DEFAULT 'nvidia/nemotron-3-ultra-550b-a55b',
      exam_group VARCHAR(32) NOT NULL,
      subject VARCHAR(160) NOT NULL,
      standard INTEGER NOT NULL,
      term VARCHAR(64),
      unit_id INTEGER NOT NULL,
      unit_title TEXT,
      lesson_title TEXT NOT NULL,
      language VARCHAR(24) NOT NULL,
      requested_count INTEGER NOT NULL,
      raw_generated_count INTEGER NOT NULL DEFAULT 0,
      accepted_count INTEGER NOT NULL DEFAULT 0,
      rejected_count INTEGER NOT NULL DEFAULT 0,
      duplicate_rejected_count INTEGER NOT NULL DEFAULT 0,
      reverse_rejected_count INTEGER NOT NULL DEFAULT 0,
      replacement_generated_count INTEGER NOT NULL DEFAULT 0,
      staged_count INTEGER NOT NULL DEFAULT 0,
      current_batch INTEGER NOT NULL DEFAULT 0,
      total_batches INTEGER NOT NULL DEFAULT 1,
      progress_percent INTEGER NOT NULL DEFAULT 0,
      generation_batch_id VARCHAR(120),
      failure_reason TEXT,
      textbook_metadata JSONB,
      result_payload JSONB,
      admin_username VARCHAR(150),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP WITH TIME ZONE
    );
  `);
  await pool
    .query(`
      ALTER TABLE elite_mcq_generation_jobs
        ADD COLUMN IF NOT EXISTS skill_version VARCHAR(40),
        ADD COLUMN IF NOT EXISTS important_concept_count INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS book_back_count INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS quality_score NUMERIC(5,2),
        ADD COLUMN IF NOT EXISTS source_verified BOOLEAN DEFAULT true;
    `)
    .catch(() => {});
  eliteSchemaEnsured = true;
}

async function fetchExistingDbQuestionsForElite(params: {
  lessonTitle: string;
  lessonId?: string;
  standard: number;
  subject: string;
  textbookId?: number;
}): Promise<ExistingDbQuestionRecord[]> {
  try {
    const cleanTitle = String(params.lessonTitle || '').trim();
    const mappedSubjs = getMappedTextbookSubjects(params.subject, 0, cleanTitle);
    const subjPatterns = Array.from(
      new Set([params.subject.trim().toLowerCase(), ...mappedSubjs.map((s) => s.toLowerCase())])
    );

    const res = await pool.query(
      `SELECT id, question_text, options, correct_answer, option_a, option_b, option_c, option_d
       FROM questions
       WHERE status IN ('staging', 'published')
         AND deleted_at IS NULL
         AND (
           ($3::text IS NOT NULL AND lesson_id = $3)
           OR ($1::int IS NOT NULL AND textbook_id = $1)
           OR LOWER(TRIM(COALESCE(lesson_title, ''))) = LOWER($2)
           OR (
             (class_id = $4 OR standard_id = $4)
             AND LOWER(COALESCE(subject, '')) = ANY($5::text[])
           )
         )
       ORDER BY created_at DESC
       LIMIT 2500`,
      [
        params.textbookId ?? null,
        cleanTitle,
        params.lessonId || null,
        Number(params.standard) || 6,
        subjPatterns,
      ]
    );

    return res.rows.map((row: any) => {
      let opts: string[] = [];
      if (Array.isArray(row.options)) {
        opts = row.options.map((o: unknown) => String(o || '').trim());
      } else if (typeof row.options === 'string') {
        try {
          const parsed = JSON.parse(row.options);
          if (Array.isArray(parsed)) opts = parsed.map((o: unknown) => String(o || '').trim());
        } catch {
          opts = [];
        }
      }
      if (opts.length < 4) {
        opts = [row.option_a, row.option_b, row.option_c, row.option_d].map((o) => String(o || '').trim());
      }
      let optText: string | undefined;
      const idx = typeof row.correct_answer === 'number' ? row.correct_answer : Number(row.correct_answer);
      if (Number.isInteger(idx) && idx >= 0 && idx <= 3 && opts[idx]) {
        optText = opts[idx];
      }
      return {
        id: row.id,
        question: row.question_text,
        correctAnswerText: optText,
        options: opts.length === 4 ? opts : undefined,
      };
    });
  } catch (err) {
    console.warn('[Elite Skill] Could not fetch DB questions for deduplication:', err);
    return [];
  }
}

export class TNPSCEliteMcqSkillService {
  private static instance: TNPSCEliteMcqSkillService;
  private skillEnabled = true;
  private cancelledJobs = new Set<string>();
  private generationStats = {
    totalGenerations: 0,
    totalQuestionsGenerated: 0,
    totalDuplicatesRejected: 0,
    totalReverseQuestionsRejected: 0,
    totalGenerationTimeMs: 0,
    lastExecution: null as EliteSkillStatus['lastExecution'],
  };

  private constructor() {}

  static getInstance(): TNPSCEliteMcqSkillService {
    if (!TNPSCEliteMcqSkillService.instance) {
      TNPSCEliteMcqSkillService.instance = new TNPSCEliteMcqSkillService();
    }
    return TNPSCEliteMcqSkillService.instance;
  }

  async getStatus(): Promise<EliteSkillStatus> {
    const [activeProvider, allStatuses, registrySkill] = await Promise.all([
      AIProviderFactory.getActiveProvider(),
      AIProviderFactory.getAllStatuses(),
      AISkillRegistryService.getSkillById(ELITE_SKILL_ID).catch(() => null),
    ]);
    if (registrySkill) {
      this.skillEnabled = registrySkill.enabled;
    }
    const activeStatus =
      allStatuses.find((s) => s.provider === activeProvider.name) ||
      allStatuses.find((s) => s.provider === 'nemotron') ||
      allStatuses[0];
    const nemotronStatus: any = allStatuses.find((s: any) => s.provider === 'nemotron');
    const anyConnected = allStatuses.some((s: any) => Boolean(s.connected || s.configured));
    const aiModelConnected = Boolean(nemotronStatus?.connected || nemotronStatus?.configured || anyConnected);
    const skillActive = Boolean(this.skillEnabled);
    const statusIndicators: SkillStatusIndicators = registrySkill?.statusIndicators || {
      skillInstalled: true,
      skillActive,
      aiModelConnected,
      generationReady: skillActive && aiModelConnected,
    };
    const avgTime =
      this.generationStats.totalGenerations > 0
        ? Math.round(this.generationStats.totalGenerationTimeMs / this.generationStats.totalGenerations)
        : 0;
    return {
      skillId: ELITE_SKILL_ID,
      skillName: UNIFIED_SKILL_NAME,
      skillVersion: UNIFIED_SKILL_VERSION,
      enabled: skillActive,
      statusIndicators,
      defaultLessonTarget: COMPULSORY_LESSON_QUESTION_TARGET,
      difficultyDistribution: DEFAULT_ELITE_DIFFICULTY_DISTRIBUTION,
      availableIn: registrySkill?.availableIn || [
        'AI Private Hub → Skills Library',
        'NVIDIA Nemotron 3 Ultra',
        'AI Agent Live Workflow',
        'MCQ Generation',
        'Full Syllabus Automation',
        'Admin Question Generation',
      ],
      provider: activeProvider.name,
      model: activeStatus?.model || 'nvidia/nemotron-3-ultra-550b-a55b',
      supportedProviders: allStatuses.map((s: any) => ({
        ...s,
        endpoint:
          s.provider === 'ollama'
            ? s.endpoint || getOllamaBaseUrl()
            : s.provider === 'nemotron'
            ? s.endpoint || `${getNvidiaBaseUrl()}/chat/completions`
            : s.provider === 'gemini'
            ? 'https://generativelanguage.googleapis.com/v1beta'
            : s.provider === 'openai'
            ? 'https://api.openai.com/v1/chat/completions'
            : 'https://api.anthropic.com/v1/messages',
      })),
      lastExecution: this.generationStats.lastExecution,
      statistics: {
        totalGenerations: Math.max(
          this.generationStats.totalGenerations,
          registrySkill?.totalExecutions || 0
        ),
        totalQuestionsGenerated: Math.max(
          this.generationStats.totalQuestionsGenerated,
          registrySkill?.totalQuestionsGenerated || 0
        ),
        totalDuplicatesRejected: this.generationStats.totalDuplicatesRejected,
        totalReverseQuestionsRejected: this.generationStats.totalReverseQuestionsRejected,
        averageGenerationTimeMs: avgTime,
      },
    };
  }

  /**
   * Resolves and strictly validates the selected AI provider adapter.
   * Never silently switches from one AI provider to another.
   */
  private async resolveStrictProviderAdapter(requestedProvider?: AIProviderName): Promise<{
    providerName: AIProviderName;
    displayName: string;
    model: string;
    endpoint: string;
  }> {
    const providerName: AIProviderName = requestedProvider
      ? AIProviderFactory.getProvider(requestedProvider).name
      : await AIProviderFactory.getActiveProviderName();

    const adapter = AIProviderFactory.getProvider(providerName);
    const status: any = await adapter.getStatus();

    if (providerName === 'ollama') {
      if (!isLocalOllamaEnvironmentAllowed()) {
        throw new Error(
          'Ollama Local AI is restricted strictly to localhost development environments (refusing silent provider fallback).'
        );
      }
      if (!status.connected) {
        throw new Error(
          status.status === 'MODEL_NOT_AVAILABLE'
            ? `Ollama Local AI model "${status.model}" is not installed on ${status.endpoint || getOllamaBaseUrl()}. Refusing silent provider fallback.`
            : `Ollama Local AI is offline or unreachable at ${status.endpoint || getOllamaBaseUrl()}. Start local Ollama and retry (refusing silent provider fallback).`
        );
      }
      return {
        providerName,
        displayName: adapter.displayName,
        model: status.model || 'qwen3:8b',
        endpoint: `${String(status.endpoint || getOllamaBaseUrl()).replace(/\/+$/, '')}/api/chat`,
      };
    }

    if (!status.configured) {
      throw new Error(
        `${adapter.displayName} API key is not configured. Set credentials in backend/.env or Admin Panel → AI Private Hub (refusing silent provider fallback).`
      );
    }

    const endpoint =
      providerName === 'nemotron'
        ? `${getNvidiaBaseUrl().replace(/\/+$/, '')}/chat/completions`
        : providerName === 'gemini'
        ? 'https://generativelanguage.googleapis.com'
        : providerName === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : 'https://api.anthropic.com/v1/messages';

    return {
      providerName,
      displayName: adapter.displayName,
      model: status.model,
      endpoint,
    };
  }

  /**
   * Executes ONE shared Skill batch call through the chosen AI provider's adapter.
   */
  private async executeProviderBatch(params: {
    providerName: AIProviderName;
    modelOverride?: string;
    prompt: string;
    systemPrompt: string;
    temperature: number;
  }): Promise<{
    rawText: string;
    model: string;
    endpoint: string;
    statusCode: number;
    finishReason: string;
    requestId: string;
    retryCount: number;
    usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  }> {
    const reqId = `skill_${params.providerName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    if (params.providerName === 'nemotron') {
      const rawText = await NemotronService.generateText(params.prompt, {
        responseFormat: 'json',
        temperature: params.temperature,
        maxTokens: 12288,
        retryCount: 4,
        systemPrompt: params.systemPrompt,
        ...(params.modelOverride ? { modelOverride: params.modelOverride } : {}),
      });
      const nemMeta = NemotronService.getLastExecutionMeta();
      return {
        rawText,
        model: nemMeta?.model || params.modelOverride || 'nvidia/nemotron-3-ultra-550b-a55b',
        endpoint: nemMeta?.endpoint || `${getNvidiaBaseUrl().replace(/\/+$/, '')}/chat/completions`,
        statusCode: nemMeta?.statusCode || 200,
        finishReason: nemMeta?.finishReason || 'stop',
        requestId: nemMeta?.requestId || reqId,
        retryCount: nemMeta?.retryCount || 0,
        usage: nemMeta?.usage || undefined,
      };
    }

    if (params.providerName === 'gemini') {
      const gemini = AIProviderFactory.getProvider('gemini') as GeminiProviderService;
      const res = await gemini.generateTextWithMetadata(params.prompt, {
        systemPrompt: params.systemPrompt,
        temperature: Math.min(0.45, params.temperature),
        maxTokens: 12288,
        responseFormat: 'json',
        timeoutMs: Number(process.env.GEMINI_REQUEST_TIMEOUT_MS) || 45_000,
        ...(params.modelOverride ? { modelOverride: params.modelOverride } : {}),
      });
      return {
        rawText: res.text,
        model: res.metadata?.modelName || params.modelOverride || 'gemini-3.5-flash',
        endpoint: 'https://generativelanguage.googleapis.com',
        statusCode: res.metadata?.httpStatus || 200,
        finishReason: res.metadata?.finishReason || 'STOP',
        requestId: reqId,
        retryCount: 0,
        usage: res.metadata?.tokenUsage
          ? {
              promptTokens: res.metadata.tokenUsage.promptTokenCount || 0,
              completionTokens: res.metadata.tokenUsage.candidatesTokenCount || 0,
              totalTokens: res.metadata.tokenUsage.totalTokenCount || 0,
            }
          : undefined,
      };
    }

    if (params.providerName === 'ollama') {
      const rawText = await OllamaService.generateText(params.prompt, {
        systemPrompt: params.systemPrompt,
        temperature: Math.min(0.55, params.temperature),
        maxTokens: 6144,
        responseFormat: 'json',
        timeoutMs: 120_000,
        ...(params.modelOverride ? { modelOverride: params.modelOverride } : {}),
      });
      const st: any = await OllamaService.getStatus();
      return {
        rawText,
        model: params.modelOverride || st.model || 'qwen3:8b',
        endpoint: `${String(st.endpoint || getOllamaBaseUrl()).replace(/\/+$/, '')}/api/chat`,
        statusCode: 200,
        finishReason: 'stop',
        requestId: reqId,
        retryCount: 0,
      };
    }

    if (params.providerName === 'openai') {
      const rawText = await OpenAIService.generateText(params.prompt, {
        systemPrompt: params.systemPrompt,
        temperature: Math.min(0.45, params.temperature),
        maxTokens: 6144,
        responseFormat: 'json',
      });
      const st = await OpenAIService.getStatus();
      return {
        rawText,
        model: params.modelOverride || st.model || 'gpt-4o-mini',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        statusCode: 200,
        finishReason: 'stop',
        requestId: reqId,
        retryCount: 0,
      };
    }

    // Anthropic Claude
    const rawText = await ClaudeService.generateText(params.prompt, {
      systemPrompt: params.systemPrompt,
      temperature: Math.min(0.45, params.temperature),
      maxTokens: 6144,
      responseFormat: 'json',
    });
    const st = await ClaudeService.getStatus();
    return {
      rawText,
      model: params.modelOverride || st.model || 'claude-3-5-sonnet-20241022',
      endpoint: 'https://api.anthropic.com/v1/messages',
      statusCode: 200,
      finishReason: 'end_turn',
      requestId: reqId,
      retryCount: 0,
    };
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.skillEnabled = enabled;
    await AISkillRegistryService.setSkillEnabled(ELITE_SKILL_ID, enabled).catch((err) => {
      console.warn('[Elite Skill] Failed to persist skill toggle to ai_skills_registry:', err);
    });
  }

  /**
   * Loads official TNPSC syllabus hierarchy + mapped Samacheer Kalvi textbooks & extracted page counts
   * so Admin Panel controls always reflect live database structure.
   */
  async getSyllabusOptions(filters?: {
    examGroup?: string;
    subject?: string;
    standard?: number;
    term?: string;
    unitId?: number;
    lessonId?: string;
    language?: 'tamil' | 'english';
  }) {
    const examGroup = normalizeGroupId(filters?.examGroup || 'group4');
    const standard = filters?.standard ? Number(filters.standard) : null;
    const medium = filters?.language === 'tamil' ? 'Tamil' : 'English';

    const examsRes = await pool.query(
      `SELECT id, name, code, badge FROM syllabus_exams WHERE COALESCE(is_active, true) = true ORDER BY display_order ASC, id ASC`
    );
    const subjectsRes = await pool.query(
      `SELECT DISTINCT id, name FROM syllabus_subjects WHERE LOWER(exam_id) = LOWER($1) AND COALESCE(is_active, true) = true ORDER BY name ASC`,
      [examGroup]
    );

    let subjectName = String(filters?.subject || subjectsRes.rows[0]?.name || 'General Studies').trim();
    const matchedSubj = subjectsRes.rows.find(
      (s: any) =>
        String(s.name).toLowerCase() === subjectName.toLowerCase() ||
        String(s.id).toLowerCase() === subjectName.toLowerCase()
    );
    const subjectId = matchedSubj ? String(matchedSubj.id) : null;
    if (matchedSubj) subjectName = String(matchedSubj.name);

    const unitsParams: any[] = [examGroup];
    let unitWhere = `LOWER(exam_id) = LOWER($1)`;
    if (subjectId) {
      unitsParams.push(subjectId);
      unitWhere += ` AND LOWER(subject_id) = LOWER($${unitsParams.length})`;
    }
    if (standard) {
      unitsParams.push(standard);
      unitWhere += ` AND standard_number = $${unitsParams.length}`;
    }

    const unitsRes = await pool.query(
      `SELECT DISTINCT id, unit_number, title, standard_number, subject_id
       FROM syllabus_units
       WHERE ${unitWhere} AND COALESCE(is_active, true) = true
       ORDER BY standard_number ASC, unit_number ASC`,
      unitsParams
    );

    const lessonsParams: any[] = [examGroup];
    let lessonWhere = `LOWER(l.exam_id) = LOWER($1)`;
    if (subjectId) {
      lessonsParams.push(subjectId);
      lessonWhere += ` AND LOWER(l.subject_id) = LOWER($${lessonsParams.length})`;
    }
    if (standard) {
      lessonsParams.push(standard);
      lessonWhere += ` AND l.standard_number = $${lessonsParams.length}`;
    }
    if (filters?.unitId) {
      lessonsParams.push(Number(filters.unitId));
      lessonWhere += ` AND (l.unit_id = $${lessonsParams.length} OR u.unit_number = $${lessonsParams.length})`;
    }
    if (filters?.term && filters.term !== 'all') {
      lessonsParams.push(`%${filters.term.trim().toLowerCase()}%`);
      lessonWhere += ` AND LOWER(COALESCE(l.term, '')) LIKE $${lessonsParams.length}`;
    }

    const lessonsRes = await pool.query(
      `SELECT l.id, l.unit_id, u.unit_number, u.title AS unit_title, l.standard_number,
              l.lesson_number, l.title, l.term, l.textbook_id, l.matched_topics
       FROM syllabus_lessons l
       LEFT JOIN syllabus_units u ON u.id = l.unit_id
       WHERE ${lessonWhere} AND COALESCE(l.is_active, true) = true
       ORDER BY l.standard_number ASC, COALESCE(u.unit_number, 0) ASC, l.lesson_number ASC, l.title ASC
       LIMIT 300`,
      lessonsParams
    );

    const lessonIdFilter = filters?.lessonId || lessonsRes.rows[0]?.id || null;
    const topicsRes = lessonIdFilter
      ? await pool.query(
          `SELECT id, topic_name AS title FROM syllabus_topics WHERE lesson_id = $1 AND COALESCE(is_active, true) = true ORDER BY display_order ASC, id ASC LIMIT 80`,
          [lessonIdFilter]
        )
      : { rows: [] };

    const mappedSubjs = getMappedTextbookSubjects(subjectName, filters?.unitId || 0, '');
    const subjPatterns = Array.from(new Set([subjectName.toLowerCase(), ...mappedSubjs.map((s) => s.toLowerCase())]));
    const tbParams: any[] = [medium.toLowerCase(), subjPatterns];
    let stdClause = '';
    if (standard) {
      tbParams.push(standard);
      stdClause = `AND t.standard = $${tbParams.length}`;
    }

    const textbooksRes = await pool.query(
      `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.volume, t.book_name,
              t.status, COALESCE(t.indexing_status, 'PENDING') AS indexing_status,
              COALESCE(t.page_count, 0)::int AS page_count,
              (SELECT COUNT(*)::int FROM textbook_content tc
               WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed'
                 AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS extracted_pages,
              (SELECT COALESCE(SUM(LENGTH(tc.content)), 0)::int FROM textbook_content tc
               WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed') AS extracted_chars
       FROM textbooks t
       WHERE t.deleted_at IS NULL
         AND COALESCE(t.is_invalid_pdf, false) = false
         AND LOWER(COALESCE(t.medium, 'english')) = $1
         AND (LOWER(t.subject) = ANY($2::text[]) OR EXISTS (
           SELECT 1 FROM unnest($2::text[]) p WHERE LOWER(t.subject) LIKE '%' || p || '%'
         ))
         ${stdClause}
       ORDER BY extracted_pages DESC, t.standard ASC, t.term ASC NULLS LAST, t.id DESC
       LIMIT 60`,
      tbParams
    );

    const unitLessonCounts = new Map<number, number>();
    for (const l of lessonsRes.rows as any[]) {
      const uid = Number(l.unit_id || 0);
      unitLessonCounts.set(uid, (unitLessonCounts.get(uid) || 0) + 1);
    }
    const unitTotals = (unitsRes.rows as any[]).map((u) => {
      const lCount = unitLessonCounts.get(Number(u.id)) || 0;
      return {
        unitId: Number(u.id),
        unitNumber: Number(u.unit_number),
        title: String(u.title || ''),
        lessonCount: lCount,
        unitTargetQuestions: lCount * COMPULSORY_LESSON_QUESTION_TARGET,
      };
    });
    const standardTotalLessons = lessonsRes.rows.length;

    return {
      exams: examsRes.rows,
      subjects: subjectsRes.rows,
      standards: [6, 7, 8, 9, 10, 11, 12],
      terms: standard && standard >= 11 ? ['Volume 1', 'Volume 2'] : ['Term 1', 'Term 2', 'Term 3'],
      units: unitsRes.rows,
      lessons: lessonsRes.rows,
      topics: topicsRes.rows,
      hierarchyTotals: {
        compulsoryPerLesson: COMPULSORY_LESSON_QUESTION_TARGET,
        totalUnits: unitsRes.rows.length,
        standardTotalLessons,
        standardTargetQuestions: standardTotalLessons * COMPULSORY_LESSON_QUESTION_TARGET,
        unitTotals,
      },
      textbooks: textbooksRes.rows.map((r: any) => ({
        id: Number(r.id),
        standard: Number(r.standard),
        subject: String(r.subject),
        medium: String(r.medium),
        term: r.term || r.volume || null,
        bookName: String(r.book_name),
        indexingStatus: String(r.indexing_status || 'PENDING'),
        pageCount: Number(r.page_count || 0),
        extractedPages: Number(r.extracted_pages || 0),
        extractedChars: Number(r.extracted_chars || 0),
      })),
    };
  }

  private async buildContextIntelligenceSummary(params: {
    content: string;
    sourcePages: number[];
    subject: string;
    standard: number;
    unitTitle: string;
    lessonTitle: string;
    headings: string[];
    examGroup: string;
  }): Promise<NonNullable<EliteTextbookContextSummary['intelligenceSummary']>> {
    const intel = await analyzeLessonIntelligence({
      textbookContent: params.content,
      sourcePages: params.sourcePages,
      subject: params.subject,
      standard: params.standard,
      unitTitle: params.unitTitle,
      lessonTitle: params.lessonTitle,
      selectedTopics: params.headings,
      examGroup: params.examGroup,
    });
    return {
      importantConceptCount: intel.importantConcepts.length,
      importanceCounts: intel.importanceCounts,
      bookBackQuestionCount: intel.bookBackQuestions.length,
      bookBackPages: intel.bookBackPages,
      topConcepts: intel.importantConcepts.slice(0, 10).map((c) => ({
        concept: c.concept,
        category: c.category,
        sourcePage: c.sourcePage,
        importanceClassification: c.importanceClassification,
        totalScore: c.scores.totalImportanceScore,
      })),
      bookBackPreview: intel.bookBackQuestions.slice(0, 10).map((b) => ({
        format: b.format,
        questionNumber: b.questionNumber,
        originalQuestion: b.originalQuestion,
        sourcePage: b.sourcePage,
        bookBackReference: b.bookBackReference,
        needsAnswerVerification: b.needsAnswerVerification,
      })),
      summaryText: intel.intelligenceSummary,
      disclaimer: intel.disclaimer,
    };
  }

  /**
   * Reads and resolves the official Samacheer Kalvi PDF textbook content from PostgreSQL / Drive
   * with [PDF Page N] markers and extracted headings/concepts. Never fabricates missing textbooks.
   */
  async resolveTextbookContextForElite(input: {
    examGroup: 'group1' | 'group2' | 'group2a' | 'group4';
    subject: string;
    standard: number;
    term?: string;
    unitId: number;
    unitTitle?: string;
    lessonId?: string;
    lessonTitle: string;
    topic?: string;
    language: 'tamil' | 'english';
    textbookId?: number;
    textbookContent?: string;
    sourcePages?: number[];
  }): Promise<EliteTextbookContextSummary> {
    if (input.textbookContent && input.textbookContent.trim().length >= 100) {
      const clean = input.textbookContent.trim();
      const pages = parsePdfPagePassages(clean, input.sourcePages).map((p) => p.pageNumber);
      const headings = extractLessonTopicChecklist(clean, input.topic ? [input.topic] : []);
      const intelligenceSummary = await this.buildContextIntelligenceSummary({
        content: clean,
        sourcePages: pages.length > 0 ? pages : [1],
        subject: input.subject,
        standard: input.standard,
        unitTitle: input.unitTitle || `Unit ${input.unitId}`,
        lessonTitle: input.lessonTitle,
        headings: input.topic ? [input.topic] : headings,
        examGroup: input.examGroup,
      });
      let bookName = `Class ${input.standard} ${input.subject} (${input.language === 'tamil' ? 'Tamil' : 'English'})`;
      if (input.textbookId) {
        const tbRow = await pool.query(`SELECT book_name FROM textbooks WHERE id = $1 LIMIT 1`, [input.textbookId]).catch(() => ({ rows: [] }));
        if (tbRow.rows[0]?.book_name) bookName = String(tbRow.rows[0].book_name);
      }
      return {
        textbookId: input.textbookId ?? null,
        bookName,
        standard: input.standard,
        subject: input.subject,
        medium: input.language === 'tamil' ? 'Tamil' : 'English',
        term: input.term || null,
        volume: null,
        extractedPageCount: pages.length || 1,
        totalPages: pages.length || 1,
        readingStatus: input.textbookId ? 'READY' : 'CUSTOM_TEXT',
        contentCharCount: clean.length,
        sourcePages: pages.length > 0 ? pages : [1],
        headings,
        content: clean,
        intelligenceSummary,
      };
    }

    // Resolve textbookId cleanly if term was specified so the exact Term/Volume book is selected
    let resolvedBookId = input.textbookId;
    const medium = input.language === 'tamil' ? 'Tamil' : 'English';
    if (!resolvedBookId && input.term && input.term !== 'all') {
      const mappedSubjs = getMappedTextbookSubjects(input.subject, input.unitId || 0, input.lessonTitle);
      const pats = Array.from(new Set([input.subject.toLowerCase(), ...mappedSubjs.map((s) => s.toLowerCase())]));
      const termMatch = await pool.query(
        `SELECT t.id,
                (SELECT COUNT(*)::int FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS extracted_pages
         FROM textbooks t
         WHERE t.deleted_at IS NULL
           AND t.standard = $1
           AND LOWER(COALESCE(t.medium, 'english')) = $2
           AND LOWER(COALESCE(t.term, COALESCE(t.volume, ''))) LIKE $3
           AND (LOWER(t.subject) = ANY($4::text[]) OR EXISTS (SELECT 1 FROM unnest($4::text[]) p WHERE LOWER(t.subject) LIKE '%' || p || '%'))
         ORDER BY extracted_pages DESC, t.id DESC
         LIMIT 1`,
        [input.standard, medium.toLowerCase(), `%${input.term.trim().toLowerCase()}%`, pats]
      );
      if (termMatch.rows[0]?.id) {
        resolvedBookId = Number(termMatch.rows[0].id);
      }
    }

    const resolverInput = {
      category: input.examGroup,
      examGroupId: input.examGroup,
      subject: input.subject,
      standard: input.standard,
      unitId: input.unitId,
      unitTitle: input.unitTitle || `Unit ${input.unitId}`,
      lessonId: input.lessonId,
      lessonTitle: input.lessonTitle,
      topic: input.topic,
      language: input.language,
      textbookId: resolvedBookId,
    };

    const textbook = await lookupTextbookInManagement(resolverInput);
    if (!textbook.textbookId) {
      throw new Error(
        `Samacheer Kalvi textbook not found for Class ${input.standard} ${input.subject} (${medium}${input.term ? `, ${input.term}` : ''}). Upload or sync the PDF in Textbook Management first.`
      );
    }

    try {
      const syllabusMap = await resolveAiSyllabusMapping(resolverInput, textbook);
      const lessonMap = await resolveLessonMapping(resolverInput, textbook, syllabusMap);
      const extracted = await extractAndReadTextbookLesson(resolverInput, textbook, syllabusMap, lessonMap);
      if (!lessonMap.verified && extracted.chunkCount < 6) {
        throw new Error(`Sparse unmapped extraction (${extracted.chunkCount} pages); expanding within verified textbook.`);
      }
      const headings = extractLessonTopicChecklist(extracted.content, [
        ...(input.topic ? [input.topic] : []),
        ...(syllabusMap.topics || []),
      ]);
      const intelligenceSummary = await this.buildContextIntelligenceSummary({
        content: extracted.content,
        sourcePages: extracted.pages,
        subject: textbook.subject,
        standard: textbook.standard,
        unitTitle: input.unitTitle || syllabusMap.unitTitle || `Unit ${input.unitId}`,
        lessonTitle: input.lessonTitle,
        headings,
        examGroup: input.examGroup,
      });
      return {
        textbookId: extracted.textbookId,
        bookName: extracted.bookName,
        standard: textbook.standard,
        subject: textbook.subject,
        medium: extracted.medium,
        term: extracted.term,
        volume: extracted.volume,
        extractedPageCount: extracted.chunkCount,
        totalPages: textbook.pageCount || extracted.chunkCount,
        readingStatus: extracted.autoExtracted ? 'AUTO_EXTRACTED' : 'READY',
        contentCharCount: extracted.content.length,
        sourcePages: extracted.pages,
        headings,
        content: extracted.content,
        intelligenceSummary,
      };
    } catch (err: any) {
      // Fallback only reads already-extracted pages directly in PostgreSQL textbook_content for this verified textbookId (never fabricates!)
      const kw = [input.lessonTitle, input.topic, input.unitTitle]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 4);
      const pgRes = await pool.query(
        `SELECT page_number, content
         FROM textbook_content
         WHERE textbook_id = $1
           AND COALESCE(extraction_status, 'completed') = 'completed'
           AND LENGTH(TRIM(COALESCE(content, ''))) >= 40
         ORDER BY page_number ASC`,
        [textbook.textbookId]
      );
      if (pgRes.rows.length === 0) {
        throw new Error(
          err?.message ||
            `Textbook #${textbook.textbookId} ("${textbook.bookName}") has 0 extracted pages and could not be extracted.`
        );
      }

      const scored = pgRes.rows.map((r: any) => {
        const txt = String(r.content || '');
        const lower = txt.toLowerCase();
        let score = 0;
        for (const k of kw) {
          if (lower.includes(k)) score += 10;
        }
        return { pageNumber: Number(r.page_number), content: txt.trim(), score };
      });
      const matched = scored.filter((s) => s.score > 0);
      const richPages = scored.filter((s) => s.pageNumber >= 4 && s.content.length >= 100);
      const selected = (matched.length >= 20 ? matched : richPages).slice(0, 85);
      selected.sort((a, b) => a.pageNumber - b.pageNumber);
      const combined = selected.map((s) => `[PDF Page ${s.pageNumber}]\n${s.content}`).join('\n\n');
      const headings = extractLessonTopicChecklist(combined, input.topic ? [input.topic] : []);
      const sourcePages = selected.map((s) => s.pageNumber);
      const intelligenceSummary = await this.buildContextIntelligenceSummary({
        content: combined,
        sourcePages,
        subject: textbook.subject,
        standard: textbook.standard,
        unitTitle: input.unitTitle || `Unit ${input.unitId}`,
        lessonTitle: input.lessonTitle,
        headings,
        examGroup: input.examGroup,
      });
      return {
        textbookId: textbook.textbookId,
        bookName: textbook.bookName,
        standard: textbook.standard,
        subject: textbook.subject,
        medium: textbook.medium,
        term: textbook.term,
        volume: textbook.volume,
        extractedPageCount: selected.length,
        totalPages: textbook.pageCount || pgRes.rows.length,
        readingStatus: 'READY',
        contentCharCount: combined.length,
        sourcePages,
        headings,
        content: combined,
        intelligenceSummary,
      };
    }
  }

  /**
   * Main generation entrypoint for the Unified TNPSC Elite Question Intelligence & Generation Skill.
   * Executes identically across Nemotron, Gemini, OpenAI, Ollama, and Claude adapters.
   */
  async generateEliteMcqs(
    request: EliteMcqGenerationRequest,
    progressCallback?: (state: {
      currentBatch: number;
      totalBatches: number;
      progressPercent: number;
      rawGeneratedCount: number;
      acceptedCount: number;
      rejectedCount: number;
      duplicateRejectedCount: number;
      reverseQuestionRejectedCount: number;
      replacementGeneratedCount: number;
      shouldCancel?: boolean;
    }) => Promise<void> | void,
    shouldCancelFn?: () => boolean
  ): Promise<EliteGenerationResult> {
    const registrySkill = await AISkillRegistryService.getSkillById(ELITE_SKILL_ID).catch(() => null);
    if (registrySkill) {
      this.skillEnabled = registrySkill.enabled;
    }
    if (!this.skillEnabled) {
      throw new Error(`${UNIFIED_SKILL_NAME} (${ELITE_SKILL_ID}) is disabled. Activate it in AI Private Hub → Skills Library.`);
    }

    const startTime = Date.now();
    const warnings: string[] = [];

    this.validateRequestBasic(request, warnings);

    const resolvedProvider = await this.resolveStrictProviderAdapter(request.provider);
    let resolvedFallback:
      | { providerName: AIProviderName; displayName: string; model: string; endpoint: string }
      | null = null;
    if (request.fallbackProvider && request.fallbackProvider !== resolvedProvider.providerName) {
      resolvedFallback = await this.resolveStrictProviderAdapter(request.fallbackProvider);
    }

    const textbookCtx = await this.resolveTextbookContextForElite({
      examGroup: request.examGroup,
      subject: request.subject,
      standard: request.standard,
      term: request.term,
      unitId: request.unitId,
      unitTitle: request.unitTitle,
      lessonId: request.lessonId,
      lessonTitle: request.lessonTitle,
      topic: request.topic,
      language: request.language,
      textbookId: request.textbookId,
      textbookContent: request.textbookContent,
      sourcePages: request.sourcePages,
    });

    if (textbookCtx.content.trim().length < 100) {
      throw new Error(
        `Textbook content is insufficient (< 100 chars) for "${textbookCtx.bookName}". Extract & index PDF pages first.`
      );
    }

    const enrichedRequest: EliteMcqGenerationRequest = {
      ...request,
      provider: resolvedProvider.providerName,
      modelOverride: request.modelOverride || resolvedProvider.model,
      textbookContent: textbookCtx.content,
      textbookId: textbookCtx.textbookId ?? request.textbookId,
      term: textbookCtx.term || request.term,
      sourcePages: textbookCtx.sourcePages,
      selectedTopics:
        request.selectedTopics && request.selectedTopics.length > 0
          ? request.selectedTopics
          : textbookCtx.headings,
    };

    const passages = parsePdfPagePassages(textbookCtx.content, textbookCtx.sourcePages);
    const intelligence = await analyzeLessonIntelligence({
      textbookContent: textbookCtx.content,
      sourcePages: textbookCtx.sourcePages,
      subject: enrichedRequest.subject,
      standard: enrichedRequest.standard,
      unitTitle: enrichedRequest.unitTitle,
      lessonTitle: enrichedRequest.lessonTitle,
      selectedTopics: enrichedRequest.selectedTopics || [],
      examGroup: enrichedRequest.examGroup,
    });

    const initialPlan = buildConceptCoveragePlan(
      textbookCtx.content,
      [],
      enrichedRequest.selectedTopics || [],
      0,
      14000
    );

    const existingDbQuestions = await fetchExistingDbQuestionsForElite({
      lessonTitle: enrichedRequest.lessonTitle,
      lessonId: enrichedRequest.lessonId,
      standard: enrichedRequest.standard,
      subject: enrichedRequest.subject,
      textbookId: enrichedRequest.textbookId,
    });

    const batchResult = await this.generateInBatches(
      enrichedRequest,
      resolvedProvider,
      resolvedFallback,
      textbookCtx,
      passages,
      intelligence,
      initialPlan,
      existingDbQuestions,
      warnings,
      progressCallback,
      shouldCancelFn
    );

    const generationTimeMs = Date.now() - startTime;
    const actualProviderUsed = batchResult.providerTelemetry.provider || resolvedProvider.providerName;

    this.generationStats.totalGenerations++;
    this.generationStats.totalQuestionsGenerated += batchResult.generatedCount;
    this.generationStats.totalDuplicatesRejected += batchResult.duplicateRejectedCount;
    this.generationStats.totalReverseQuestionsRejected += batchResult.reverseQuestionRejectedCount;
    this.generationStats.totalGenerationTimeMs += generationTimeMs;

    const successRate = batchResult.generatedCount / Math.max(1, request.questionCount);
    const avgQuality =
      batchResult.questions.reduce((sum, q) => sum + (q.qualityScore || 0), 0) /
      Math.max(1, batchResult.questions.length);

    this.generationStats.lastExecution = {
      timestamp: new Date().toISOString(),
      provider: actualProviderUsed,
      model: batchResult.providerTelemetry.model,
      questionsGenerated: batchResult.generatedCount,
      successRate,
      averageQualityScore: Math.round(avgQuality * 100) / 100,
    };

    const { content: _omittedContent, ...textbookMetaOnly } = textbookCtx;

    let stagedCount = 0;
    let stagedQuestionIds: number[] = [];
    let generationBatchId: string | undefined;

    if (request.autoStage && batchResult.questions.length > 0) {
      const staged = await this.saveEliteQuestionsToStaging({
        questions: batchResult.questions,
        examGroup: request.examGroup,
        subject: request.subject,
        standard: request.standard,
        unitId: request.unitId,
        lessonId: request.lessonId,
        lessonTitle: request.lessonTitle,
        language: request.language,
        term: textbookCtx.term || request.term,
        textbookId: textbookCtx.textbookId,
        sourcePdf: textbookCtx.bookName,
        provider: actualProviderUsed,
        modelId: batchResult.providerTelemetry.model,
      });
      stagedCount = staged.stagedCount;
      stagedQuestionIds = staged.stagedQuestionIds;
      generationBatchId = staged.generationBatchId;
      for (let i = 0; i < batchResult.questions.length; i++) {
        if (stagedQuestionIds[i]) {
          batchResult.questions[i].questionId = stagedQuestionIds[i];
          batchResult.questions[i].generationStatus = 'STAGED';
        }
      }
    }

    const finalTelemetry: EliteProviderTelemetry = {
      ...batchResult.providerTelemetry,
      durationMs: generationTimeMs,
    };

    await Promise.all([
      AISkillRegistryService.recordSkillExecution({
        skillId: ELITE_SKILL_ID,
        providerUsed: actualProviderUsed,
        modelUsed: finalTelemetry.model,
        fallbackUsed: Boolean(batchResult.fallbackUsed),
        fallbackReason: batchResult.fallbackReason || null,
        status: batchResult.completedTarget
          ? 'completed'
          : batchResult.generatedCount > 0
          ? 'partial'
          : 'failed',
        questionsGenerated: batchResult.generatedCount,
        errorMessage: batchResult.failureReason,
      }),
      AISkillRegistryService.recordSkillExecution({
        skillId: ULTIMATE_TEXTBOOK_SKILL_ID,
        providerUsed: actualProviderUsed,
        modelUsed: finalTelemetry.model,
        fallbackUsed: Boolean(batchResult.fallbackUsed),
        fallbackReason: batchResult.fallbackReason || null,
        status: batchResult.completedTarget
          ? 'completed'
          : batchResult.generatedCount > 0
          ? 'partial'
          : 'failed',
        questionsGenerated: batchResult.generatedCount,
        errorMessage: batchResult.failureReason,
      }),
    ]);

    const lessonCompletionGate = {
      target: request.questionCount,
      generated: batchResult.rawGeneratedCount,
      validated: batchResult.acceptedCount,
      unique: batchResult.acceptedCount,
      approved: stagedCount,
      lessonCompleted: batchResult.completedTarget && batchResult.acceptedCount >= request.questionCount,
      compulsory100Met: batchResult.completedTarget && batchResult.acceptedCount >= COMPULSORY_LESSON_QUESTION_TARGET,
    };

    const generationStatus: 'COMPLETED' | 'INCOMPLETE' = batchResult.completedTarget ? 'COMPLETED' : 'INCOMPLETE';
    const remainingCount = Math.max(0, request.questionCount - batchResult.acceptedCount);
    const qualityVerificationStatus: 'PASSED' | 'PARTIAL' | 'FAILED' =
      batchResult.completedTarget ? 'PASSED' : batchResult.acceptedCount > 0 ? 'PARTIAL' : 'FAILED';

    return {
      ...batchResult,
      skillId: ULTIMATE_TEXTBOOK_SKILL_ID,
      skillName: UNIFIED_SKILL_NAME,
      skillVersion: UNIFIED_SKILL_VERSION,
      provider: actualProviderUsed,
      model: finalTelemetry.model,
      generationStatus,
      remainingCount,
      currentSourcePage: textbookCtx.sourcePages[textbookCtx.sourcePages.length - 1] ?? null,
      sourceReadingProgress: textbookCtx.extractedPageCount > 0 ? 100 : 0,
      qualityVerificationStatus,
      compulsoryLessonTarget: COMPULSORY_LESSON_QUESTION_TARGET,
      lessonCompletionGate,
      generationTimeMs,
      nemotronTelemetry: finalTelemetry,
      providerTelemetry: finalTelemetry,
      textbookMetadata: textbookMetaOnly,
      intelligenceReport: {
        importantConceptCount: intelligence.importantConcepts.length,
        importanceCounts: intelligence.importanceCounts,
        bookBackQuestionCount: intelligence.bookBackQuestions.length,
        bookBackPages: intelligence.bookBackPages,
        sourceVerificationStatus: textbookCtx.sourcePages.length > 0 ? 'VERIFIED' : 'UNVERIFIED',
        disclaimer: intelligence.disclaimer,
      },
      stagedCount,
      stagedQuestionIds,
      generationBatchId,
      warnings,
    };
  }

  private validateRequestBasic(request: EliteMcqGenerationRequest, warnings: string[]): void {
    const qCount = Number(request.questionCount);
    if (!Number.isFinite(qCount) || !Number.isInteger(qCount) || qCount < 1 || qCount > 100) {
      throw new Error('questionCount must be an integer between 1 and 100 (max 100 per generation task).');
    }
    const totalDist = Object.values(request.difficultyDistribution || {}).reduce((a, b) => a + b, 0);
    if (totalDist !== 100) {
      warnings.push(`Difficulty distribution sums to ${totalDist}%, normalizing to 100%.`);
    }
    if (!request.questionTypes || request.questionTypes.length === 0) {
      throw new Error('At least one question type must be selected.');
    }
    if (request.standard < 6 || request.standard > 12) {
      throw new Error('Standard must be between 6 and 12.');
    }
  }

  private async generateInBatches(
    request: EliteMcqGenerationRequest,
    resolvedProvider: { providerName: AIProviderName; displayName: string; model: string; endpoint: string },
    resolvedFallback: { providerName: AIProviderName; displayName: string; model: string; endpoint: string } | null,
    textbookCtx: EliteTextbookContextSummary,
    passages: TextbookPassage[],
    intelligence: LessonIntelligenceAnalysis,
    initialCoveragePlan: ReturnType<typeof buildConceptCoveragePlan>,
    existingDbQuestions: ExistingDbQuestionRecord[],
    warnings: string[],
    progressCallback?: (state: {
      currentBatch: number;
      totalBatches: number;
      progressPercent: number;
      rawGeneratedCount: number;
      acceptedCount: number;
      rejectedCount: number;
      duplicateRejectedCount: number;
      reverseQuestionRejectedCount: number;
      replacementGeneratedCount: number;
    }) => Promise<void> | void,
    shouldCancelFn?: () => boolean
  ) {
    const targetCount = Number(request.questionCount);
    // Controlled sub-batch (default 10 per master spec) prevents truncation/timeout while respecting exact count.
    const requestedBatch = Number(request.subBatchSize || 10);
    const subBatchSize = Math.min(10, Math.max(1, Number.isFinite(requestedBatch) ? requestedBatch : 10));
    const plannedBatches = Math.max(1, Math.ceil(targetCount / subBatchSize));
    const maxBatches = Math.max(12, plannedBatches * 5);

    const acceptedQuestions: EliteGeneratedQuestion[] = [];
    const allRejectedDiagnostics: EliteRejectionDiagnostic[] = [];

    let rawGeneratedCount = 0;
    let replacementGeneratedCount = 0;
    let duplicateRejectedCount = 0;
    let exactDuplicateCount = 0;
    let semanticDuplicateCount = 0;
    let reverseQuestionRejectedCount = 0;
    let crossLanguageDuplicateCount = 0;
    let lowQualityRejectedCount = 0;
    let invalidRejectedCount = 0;
    let unsupportedFactRejectedCount = 0;
    let consecutiveZeroYield = 0;
    let lastErrorReason: string | null = null;

    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    const apiStatuses = new Set<number>();
    const finishReasons: string[] = [];
    const requestIds: string[] = [];
    let totalRetries = 0;
    let activeExecProvider = resolvedProvider;
    let activeModelOverride = request.modelOverride;
    let modelUsed = resolvedProvider.model;
    let endpointUsed = resolvedProvider.endpoint;
    let actualBatchesExecuted = 0;
    let fallbackUsed = false;
    let fallbackReason: string | null = null;
    let fallbackFromProvider: AIProviderName | null = null;
    let fallbackToProvider: AIProviderName | null = null;

    const difficultyTargets = this.calculateDifficultyTargets(request);
    const difficultyGenerated: Record<EliteDifficulty, number> = { EASY: 0, MEDIUM: 0, HARD: 0 };

    for (let batchNum = 1; batchNum <= maxBatches && acceptedQuestions.length < targetCount; batchNum++) {
      if (shouldCancelFn?.()) {
        lastErrorReason = 'Generation cancelled by administrator.';
        warnings.push(lastErrorReason);
        break;
      }

      const remaining = targetCount - acceptedQuestions.length;
      const isReplacementPass = batchNum > plannedBatches || consecutiveZeroYield > 0;
      const focusDifficulty = this.selectFocusDifficulty(difficultyTargets, difficultyGenerated);
      // Never request more than the open quota for this difficulty, so the 30/50/20 split lands exactly.
      const focusRemaining = Math.max(1, difficultyTargets[focusDifficulty] - difficultyGenerated[focusDifficulty]);
      const currentBatchSize = Math.min(subBatchSize, remaining, focusRemaining);
      const batchQuestionTypes = this.selectBatchQuestionTypes(request.questionTypes, batchNum);

      // Rotate textbook concept windows cleanly across ALL pages/chapters so consecutive batches cover new sections
      const estimatedConcepts = Math.max(initialCoveragePlan.summary.totalConcepts || 0, passages.length * 2, 1);
      const conceptStride = Math.max(1, Math.floor(estimatedConcepts / Math.max(1, plannedBatches)));
      const effectiveCursor = (batchNum - 1) * conceptStride;
      let batchCoveragePlan = buildConceptCoveragePlan(
        textbookCtx.content,
        acceptedQuestions.map((q) => ({ question: q.question, correctAnswerText: q.correctAnswerText })),
        request.selectedTopics || [],
        effectiveCursor,
        12000
      );
      if (passages.length >= 12) {
        const pageStride = Math.max(2, Math.floor(passages.length / Math.max(1, plannedBatches)));
        const startIdx = isReplacementPass
          ? ((batchNum - 1) * (pageStride + 2) + 1) % passages.length
          : ((batchNum - 1) * pageStride) % passages.length;
        const rotatedPassages: TextbookPassage[] = [];
        let charBudget = 0;
        for (let step = 0; step < passages.length && charBudget < 12000; step++) {
          const p = passages[(startIdx + step) % passages.length];
          rotatedPassages.push(p);
          charBudget += p.content.length + 20;
        }
        if (rotatedPassages.length > 0) {
          batchCoveragePlan = {
            ...batchCoveragePlan,
            focusedExcerpt: rotatedPassages.map((p) => `[PDF Page ${p.pageNumber}]\n${p.content}`).join('\n\n'),
          };
        }
      }

      actualBatchesExecuted += 1;

      try {
        const prompt = this.composeElitePrompt(
          request,
          textbookCtx,
          intelligence,
          batchCoveragePlan,
          acceptedQuestions,
          currentBatchSize,
          focusDifficulty,
          batchQuestionTypes,
          batchNum,
          isReplacementPass
        );

        let batchExec: Awaited<ReturnType<TNPSCEliteMcqSkillService['executeProviderBatch']>>;
        try {
          batchExec = await this.executeProviderBatch({
            providerName: activeExecProvider.providerName,
            modelOverride: activeModelOverride,
            prompt,
            systemPrompt: this.getEliteSystemPrompt(request.language),
            temperature: Math.min(0.65, 0.25 + (batchNum > plannedBatches ? 0.1 : 0)),
          });
        } catch (primaryErr: any) {
          if (resolvedFallback && !fallbackUsed && activeExecProvider.providerName !== resolvedFallback.providerName) {
            const errText = primaryErr?.message || 'Primary AI engine error';
            fallbackUsed = true;
            fallbackFromProvider = activeExecProvider.providerName;
            fallbackToProvider = resolvedFallback.providerName;
            fallbackReason = `Primary model (${activeExecProvider.displayName} / ${modelUsed}) failed: ${errText}. Switched to explicitly configured fallback (${resolvedFallback.displayName}).`;
            warnings.push(fallbackReason);
            activeExecProvider = resolvedFallback;
            activeModelOverride = request.fallbackModel;
            modelUsed = request.fallbackModel || resolvedFallback.model;
            endpointUsed = resolvedFallback.endpoint;
            batchExec = await this.executeProviderBatch({
              providerName: activeExecProvider.providerName,
              modelOverride: activeModelOverride,
              prompt,
              systemPrompt: this.getEliteSystemPrompt(request.language),
              temperature: Math.min(0.65, 0.25 + (batchNum > plannedBatches ? 0.1 : 0)),
            });
          } else {
            throw primaryErr;
          }
        }

        modelUsed = batchExec.model || modelUsed;
        endpointUsed = batchExec.endpoint || endpointUsed;
        if (batchExec.statusCode) apiStatuses.add(batchExec.statusCode);
        if (batchExec.finishReason) finishReasons.push(batchExec.finishReason);
        if (batchExec.requestId) requestIds.push(batchExec.requestId);
        totalRetries += batchExec.retryCount || 0;
        if (batchExec.usage) {
          promptTokens += batchExec.usage.promptTokens || 0;
          completionTokens += batchExec.usage.completionTokens || 0;
          totalTokens += batchExec.usage.totalTokens || 0;
        }
        if (batchExec.finishReason === 'length') {
          warnings.push(`Batch ${batchNum} hit token length ceiling; salvaged partial valid items and continuing top-up.`);
        }

        let parsed: any;
        try {
          parsed = parseNemotronJsonResponse<any>(batchExec.rawText);
        } catch (parseErr: any) {
          throw new Error(`Invalid ${resolvedProvider.displayName} JSON response: ${parseErr?.message || 'Unparseable output'}`);
        }

        const rawArray: any[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.questions)
          ? parsed.questions
          : [];

        if (rawArray.length === 0) {
          throw new Error(`${resolvedProvider.displayName} response contained 0 MCQ items.`);
        }

        rawGeneratedCount += rawArray.length;
        if (isReplacementPass) {
          replacementGeneratedCount += rawArray.length;
        }

        let acceptedInBatch = 0;

        for (const rawQ of rawArray) {
          if (acceptedQuestions.length >= targetCount) break;

          const validation = this.validateEliteQuestion(rawQ, request, textbookCtx, passages, intelligence);
          if (!validation.valid) {
            if (validation.unsupportedFact) {
              unsupportedFactRejectedCount++;
              invalidRejectedCount++;
              allRejectedDiagnostics.push({
                question: String(rawQ?.question || ''),
                reason: validation.reason || 'Unsupported by textbook PDF',
                type: 'UNSUPPORTED_FACT',
                batchNumber: batchNum,
              });
            } else {
              invalidRejectedCount++;
              allRejectedDiagnostics.push({
                question: String(rawQ?.question || ''),
                reason: validation.reason || 'Invalid question structure',
                type: 'INVALID',
                batchNumber: batchNum,
              });
            }
            continue;
          }

          const eliteQ = validation.question!;

          if (difficultyGenerated[focusDifficulty] >= difficultyTargets[focusDifficulty]) {
            break;
          }
          // The batch was calibrated to focusDifficulty; a drifting model self-label would
          // corrupt the 30/50/20 split, so the batch calibration is authoritative.
          eliteQ.difficulty = focusDifficulty;

          const duplicateCheck =
            request.strictDuplicateCheck === false
              ? { isDuplicate: false }
              : checkQuestionDuplicate(
                  eliteQ.question,
                  acceptedQuestions.map((q) => ({
                    id: q.normalizedQuestionHash,
                    question: q.question,
                    correctAnswerText: q.correctAnswerText,
                    options: Object.values(q.options),
                  })),
                  existingDbQuestions,
                  eliteQ.correctAnswerText,
                  Object.values(eliteQ.options)
                );

          if (duplicateCheck.isDuplicate) {
            const reason = duplicateCheck.reason || 'DUPLICATE';
            if (reason === 'REVERSE_QUESTION' && request.enableReverseQuestionDetection === false) {
              // Skip rejection only if explicitly disabled
            } else if (reason === 'CROSS_LANGUAGE_DUPLICATE' && request.enableCrossLanguageCheck === false) {
              // Skip rejection only if explicitly disabled
            } else {
              duplicateRejectedCount++;
              switch (reason) {
                case 'EXACT':
                  exactDuplicateCount++;
                  break;
                case 'REVERSE_QUESTION':
                  reverseQuestionRejectedCount++;
                  break;
                case 'CROSS_LANGUAGE_DUPLICATE':
                  crossLanguageDuplicateCount++;
                  break;
                default:
                  semanticDuplicateCount++;
                  break;
              }
              allRejectedDiagnostics.push({
                question: eliteQ.question,
                reason: `${reason}${duplicateCheck.detectionMethod ? ` (${duplicateCheck.detectionMethod})` : ''}`,
                type:
                  reason === 'REVERSE_QUESTION'
                    ? 'REVERSE'
                    : reason === 'CROSS_LANGUAGE_DUPLICATE'
                    ? 'CROSS_LANG'
                    : reason === 'EXACT'
                    ? 'EXACT'
                    : 'SEMANTIC',
                similarityScore: duplicateCheck.similarityScore,
                batchNumber: batchNum,
              });
              continue;
            }
          }

          const threshold = request.minQualityScore ?? 85;
          const breakdown = evaluateMcqQualityWeighted({
            question: eliteQ.question,
            options: Object.values(eliteQ.options),
            correctAnswerIdx: ['A', 'B', 'C', 'D'].indexOf(eliteQ.correctAnswer),
            explanation: eliteQ.explanation,
            questionType: eliteQ.questionType,
            topic: eliteQ.topic,
            lessonTitle: request.lessonTitle,
            sourcePage: eliteQ.sourcePage,
            bookBackReference: eliteQ.bookBackReference,
            factualVerified: true,
            answerVerified: true,
            duplicateFree: true,
            sourceTraceable: Boolean(eliteQ.sourcePage && eliteQ.sourcePage > 0 && eliteQ.sourceReference),
            minimumThreshold: threshold,
          });
          if (!breakdown.overallPassed) {
            lowQualityRejectedCount++;
            allRejectedDiagnostics.push({
              question: eliteQ.question,
              reason: `Quality score ${breakdown.totalScore}/100 below threshold ${threshold} (${breakdown.failureReasons.join('; ')})`,
              type: 'LOW_QUALITY',
              batchNumber: batchNum,
            });
            continue;
          }

          eliteQ.qualityScore = breakdown.totalScore;
          eliteQ.verificationScore = breakdown.totalScore;
          eliteQ.qualityBreakdown = breakdown;
          eliteQ.provider = activeExecProvider.providerName;
          eliteQ.model = modelUsed;
          eliteQ.aiModelUsed = `${activeExecProvider.providerName}:${modelUsed}`;
          eliteQ.questionNumber = acceptedQuestions.length + 1;
          eliteQ.examGroup = request.examGroup;
          eliteQ.unitNumber = request.unitId;
          eliteQ.generationStatus = 'VALIDATED_UNIQUE';
          eliteQ.duplicateVerificationStatus = 'VERIFIED_UNIQUE';
          eliteQ.normalizedQuestionHash = computeNormalizedQuestionHash(eliteQ.question);
          eliteQ.conceptFingerprint = computeConceptFingerprint(eliteQ.question, eliteQ.correctAnswerText);

          acceptedQuestions.push(eliteQ);
          difficultyGenerated[eliteQ.difficulty]++;
          acceptedInBatch++;
        }

        if (acceptedInBatch === 0) {
          consecutiveZeroYield++;
          if (consecutiveZeroYield >= 8) {
            lastErrorReason = `Stopped after ${consecutiveZeroYield} consecutive batches produced 0 new valid unique MCQs (${acceptedQuestions.length}/${targetCount} accepted).`;
            warnings.push(lastErrorReason);
            break;
          }
        } else {
          consecutiveZeroYield = 0;
        }
      } catch (err: any) {
        const msg = err?.message || 'Batch execution failed';
        lastErrorReason = msg;
        console.error(`[Elite Skill][${resolvedProvider.providerName}] Batch ${batchNum} error:`, msg);
        warnings.push(`Batch ${batchNum}: ${msg}`);
        if (msg.includes('429') || msg.toLowerCase().includes('rate limit')) {
          await new Promise((r) => setTimeout(r, 8000));
        }
        consecutiveZeroYield++;
        if (consecutiveZeroYield >= 6) {
          break;
        }
      } finally {
        if (progressCallback) {
          const totalRejectedSoFar =
            duplicateRejectedCount + lowQualityRejectedCount + invalidRejectedCount;
          await progressCallback({
            currentBatch: batchNum,
            totalBatches: Math.max(plannedBatches, batchNum),
            progressPercent: Math.min(99, Math.round((acceptedQuestions.length / targetCount) * 100)),
            rawGeneratedCount,
            acceptedCount: acceptedQuestions.length,
            rejectedCount: totalRejectedSoFar,
            duplicateRejectedCount,
            reverseQuestionRejectedCount,
            replacementGeneratedCount,
          });
        }
      }
    }

    const totalRejected = duplicateRejectedCount + lowQualityRejectedCount + invalidRejectedCount;
    const completedTarget = acceptedQuestions.length === targetCount;
    const shortfallCount = Math.max(0, targetCount - acceptedQuestions.length);

    if (!completedTarget && !lastErrorReason) {
      lastErrorReason = `Generated ${acceptedQuestions.length}/${targetCount} valid MCQs after ${actualBatchesExecuted} batches (${shortfallCount} shortfall). Source content may be exhausted or remaining candidates rejected.`;
    }
    if (!completedTarget) {
      warnings.push(lastErrorReason!);
    }

    const providerTelemetry: EliteProviderTelemetry = {
      provider: activeExecProvider.providerName,
      model: modelUsed,
      endpoint: endpointUsed,
      apiStatuses: Array.from(apiStatuses),
      finishReasons,
      requestIds,
      retryCount: totalRetries,
      batchCount: actualBatchesExecuted,
      durationMs: 0,
    };

    return {
      questions: acceptedQuestions,
      fallbackUsed,
      fallbackReason,
      fallbackFromProvider,
      fallbackToProvider,
      requestedCount: targetCount,
      generatedCount: acceptedQuestions.length,
      rawGeneratedCount,
      acceptedCount: acceptedQuestions.length,
      rejectedCount: totalRejected,
      replacementGeneratedCount,
      completedTarget,
      shortfallCount,
      failureReason: completedTarget ? null : lastErrorReason,
      duplicateRejectedCount,
      reverseQuestionRejectedCount,
      exactDuplicateCount,
      semanticDuplicateCount,
      crossLanguageDuplicateCount,
      lowQualityRejectedCount,
      invalidRejectedCount,
      unsupportedFactRejectedCount,
      tokensUsed: { input: promptTokens, output: completionTokens, total: totalTokens },
      nemotronTelemetry: providerTelemetry,
      providerTelemetry,
      coverageReport: this.computeCoverageReport(initialCoveragePlan, acceptedQuestions),
      qualityReport: this.computeQualityReport(acceptedQuestions, request.minQualityScore ?? 85),
      rejectionDiagnostics: allRejectedDiagnostics.slice(0, 60),
    };
  }

  private calculateDifficultyTargets(request: EliteMcqGenerationRequest): Record<EliteDifficulty, number> {
    return allocateDifficultyTargets(
      request.questionCount,
      request.difficultyDistribution || DEFAULT_ELITE_DIFFICULTY_DISTRIBUTION
    );
  }

  private selectFocusDifficulty(
    targets: Record<EliteDifficulty, number>,
    generated: Record<EliteDifficulty, number>
  ): EliteDifficulty {
    const deficits = {
      EASY: targets.EASY - generated.EASY,
      MEDIUM: targets.MEDIUM - generated.MEDIUM,
      HARD: targets.HARD - generated.HARD,
    };
    return (Object.keys(deficits) as EliteDifficulty[]).reduce((a, b) =>
      deficits[a] >= deficits[b] ? a : b
    );
  }

  private selectBatchQuestionTypes(
    availableTypes: EliteQuestionType[],
    batchNum: number
  ): EliteQuestionType[] {
    const typesPerBatch = Math.min(3, availableTypes.length);
    const startIdx = ((batchNum - 1) * 2) % availableTypes.length;
    const selected: EliteQuestionType[] = [];
    for (let i = 0; i < typesPerBatch; i++) {
      selected.push(availableTypes[(startIdx + i) % availableTypes.length]);
    }
    return selected;
  }

  public getEliteSystemPrompt(language: 'tamil' | 'english'): string {
    if (language === 'tamil') {
      return `நீங்கள் "${UNIFIED_SKILL_NAME}" (${UNIFIED_SKILL_VERSION}) மூலம் இயங்கும் TNPSC வினாத்தாள் வல்லுநர் மற்றும் சமச்சீர் கல்வி பாடத்திட்ட நிபுணர். Group 1, 2, 2A, மற்றும் 4 தேர்வுகளுக்கான தரமான கோள்குறி வினாக்களை (MCQ) உருவாக்குங்கள்.
கடுமையான விதிகள்:
1. கொடுக்கப்பட்ட சமச்சீர் கல்வி பாடநூல் உள்ளடக்கத்திலிருந்து மட்டுமே வினாக்களை உருவாக்கவும். உண்மைகள் அல்லது பக்க எண்களைக் கற்பனை செய்யக் கூடாது.
2. "பாடநூலின்படி", "இப்பாடத்தில்", "அலகு 1-இன்படி" போன்ற சொற்றொடர்களை வினாவில் எழுதக் கூடாது.
3. ஏற்கனவே உருவாக்கப்பட்ட வினாக்களின் தலைகீழ் வினாக்கள் (Q<->A inversion), எளிமையான மறுவடிவமைப்பு, அல்லது ஒரே உண்மையின் மறுசுழற்சி கூடாது.
4. A, B, C, D என நான்கு தனித்தனி விடைகளும், ஒரே ஒரு சரியான விடையும், ஏன் சரி மற்றும் மற்ற விடைகள் ஏன் தவறு என்பதற்கான விரிவான விளக்கமும் கட்டாயம்.
5. பாடப் பின்பகுதி பயிற்சி வினாக்களை (Fill in Blanks, True/False, Match, Short Answer) TNPSC தேர்வுத் தர வினாக்களாக மாற்றி "bookBackReference" குறிப்பிடவும்.
6. வெளியீடு: செல்லுபடியான JSON object மட்டுமே ({"questions": [...]}) — markdown fences அல்லது <think> இல்லாமல்.`;
    }
    return `Permanent skill active: TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL (TNPSC Ultimate Textbook Intelligence & MCQ Generation Skill) for NVIDIA Nemotron 3 Ultra.
You are an elite TNPSC examination item writer operating under the "${UNIFIED_SKILL_NAME}" (${UNIFIED_SKILL_VERSION}). Compose high-discrimination, strictly Samacheer Kalvi textbook-grounded MCQs for TNPSC Group 1, 2, 2A, and 4 examinations.
CRITICAL RULES:
1. SOURCE FIDELITY ONLY: Every question, option, answer, explanation, and sourcePage MUST come strictly from the supplied Samacheer Kalvi PDF excerpt. Never invent external facts or answer keys.
2. EXAM STANDARD: Standalone wording ending with "?" (or standard Statement/Assertion/Match prompt). ZERO meta-phrases ("In this textbook", "According to Unit 1", "Based on the lesson").
3. NO DUPLICATES & NO QUESTION-ANSWER INVERSIONS: NEVER reverse an accepted Q->A pair (e.g. if Q asked "Capital of Tamil Nadu?" -> "Chennai", NEVER ask "Which state has Chennai as its capital?" -> "Tamil Nadu"), never rephrase the same fact, never rearrange options, and never turn an explanation into a trivial reverse question.
4. BALANCED QUESTION TYPES & DIVERSITY: Rotate across important lesson concepts proportionally and vary question types (Analytical, Statement I & II, Multiple-statement, Assertion & Reason, Match the Following, Numerical, Cause & Effect, Comparison, Application, Book-Back Transformations).
5. EXPLANATION MANDATE: Provide >60 chars detailed explanation explaining why the answer is right AND why the distractors are incorrect, plus exact sourcePage, syllabusReference, importanceClassification, and bookBackReference (if derived from an exercise).
6. EXACT OUTPUT SCHEMA: Valid JSON object {"questions": [...]} containing EXACTLY the requested count of questions, NO <think> tags, NO markdown fences.`;
  }

  private composeElitePrompt(
    request: EliteMcqGenerationRequest,
    textbookCtx: EliteTextbookContextSummary,
    intelligence: LessonIntelligenceAnalysis,
    coveragePlan: ReturnType<typeof buildConceptCoveragePlan>,
    acceptedSoFar: EliteGeneratedQuestion[],
    batchSize: number,
    focusDifficulty: EliteDifficulty,
    batchQuestionTypes: EliteQuestionType[],
    batchNum: number,
    isReplacement: boolean
  ): string {
    const isTamil = request.language === 'tamil';

    const acceptedSummary =
      acceptedSoFar.length > 0
        ? `\nALREADY ACCEPTED QUESTIONS (${acceptedSoFar.length} total — DO NOT REPEAT, PARAPHRASE, OR REVERSE ANY FACT):\n` +
          acceptedSoFar
            .slice(-85)
            .map((q, i) => `${i + 1}. ${q.question.slice(0, 120)} => ${q.correctAnswerText}`)
            .join('\n')
        : '';

    const typeGuidance = batchQuestionTypes
      .map((t) => `- ${t}: ${ELITE_QUESTION_TYPE_GUIDANCE[t]}`)
      .join('\n');

    const intelligenceBlock = buildSharedSkillIntelligenceBlock(intelligence, batchNum, request.language);
    const defaultSourceRef = `${textbookCtx.bookName} (Std ${request.standard} • ${request.subject} • Unit ${request.unitId} • ${request.lessonTitle})`;

    return `${isTamil ? 'தமிழில்' : 'In English'}, generate EXACTLY ${batchSize} ${focusDifficulty} difficulty TNPSC MCQs (Batch #${batchNum}${isReplacement ? ' — replacement for missing unique items' : ''}):

SYLLABUS TARGET:
- Skill: ${UNIFIED_SKILL_NAME} (${UNIFIED_SKILL_VERSION})
- Exam: TNPSC ${request.examGroup.toUpperCase()}
- Standard: ${request.standard}th Standard | Subject: ${request.subject}${request.term ? ` | ${request.term}` : ''}
- Unit ${request.unitId}: ${request.unitTitle} | Lesson: ${request.lessonTitle}${request.topic ? ` | Topic: ${request.topic}` : ''}
- Source Textbook: ${textbookCtx.bookName}
- Language: ${isTamil ? 'Tamil' : 'English'}

${intelligenceBlock}

SAMACHEER KALVI SOURCE TEXTBOOK EXCERPT (COVER UNEXPLORED FACTS IN THIS WINDOW):
=== TEXTBOOK CONTENT START ===
${coveragePlan.focusedExcerpt}
=== TEXTBOOK CONTENT END ===

UNCOVERED / PRIORITY CONCEPTS TO TARGET:
${(coveragePlan.priorityConcepts.length > 0 ? coveragePlan.priorityConcepts : textbookCtx.headings).slice(0, 10).map((t, i) => `${i + 1}. ${t}`).join('\n')}

REQUIRED QUESTION TYPES FOR THIS BATCH:
${typeGuidance}

DIFFICULTY CALIBRATION (${focusDifficulty}):
${ELITE_DIFFICULTY_GUIDANCE[focusDifficulty]}

REQUIRED JSON SCHEMA (RAW JSON OBJECT ONLY — EXACTLY ${batchSize} ITEMS IN "questions"):
{
  "questions": [
    {
      "question": "Clear TNPSC exam question stem ending with ?",
      "options": { "A": "Choice 1", "B": "Choice 2", "C": "Choice 3", "D": "Choice 4" },
      "correctAnswer": "A",
      "explanation": "Detailed textbook-grounded explanation (>60 chars) stating why the correct answer is right AND why the distractors are wrong.",
      "difficulty": "${focusDifficulty}",
      "questionType": "${batchQuestionTypes[0]}",
      "importanceClassification": "VERY HIGH IMPORTANCE",
      "topic": "Specific textbook topic",
      "sourceReference": "${defaultSourceRef.replace(/"/g, '\\"')}",
      "sourcePage": ${textbookCtx.sourcePages[0] ?? 1},
      "bookBackReference": null
    }
  ]
}
${acceptedSummary}`;
  }

  private normalizeAnswerKey(rawAns: unknown, opts: string[]): 'A' | 'B' | 'C' | 'D' | null {
    const str = String(rawAns ?? '').trim().toUpperCase();
    const letterOnly = str.replace(/^(?:OPTION\s*)?\(?([A-D])\)?[.):]?$/, '$1');
    if (letterOnly === 'A' || letterOnly === 'B' || letterOnly === 'C' || letterOnly === 'D') {
      return letterOnly;
    }
    if (str === '0' || str === '1') return str === '0' ? 'A' : 'B';
    if (str === '2') return 'C';
    if (str === '3') return 'D';
    // Match exact answer text if model emitted text instead of letter
    const normRaw = normalizeText(String(rawAns ?? ''));
    if (normRaw) {
      const idx = opts.findIndex((o) => normalizeText(o) === normRaw);
      if (idx >= 0 && idx <= 3) return (['A', 'B', 'C', 'D'] as const)[idx];
    }
    return null;
  }

  private normalizeQuestionType(rawType: unknown, fallback: EliteQuestionType): EliteQuestionType {
    const clean = String(rawType || '').trim().toLowerCase();
    for (const valid of VALID_QUESTION_TYPES) {
      if (valid.toLowerCase() === clean) return valid;
    }
    if (clean.includes('assertion')) return 'Assertion and Reason';
    if (clean.includes('match')) return 'Match the Following';
    if (clean.includes('chronolog')) return 'Chronological Order';
    if (clean.includes('incorrect')) return 'Incorrect Statement Identification';
    if (clean.includes('multiple')) return 'Multiple-statement Evaluation';
    if (clean.includes('statement')) return 'Statement-based';
    if (clean.includes('numerical')) return 'Numerical Problem Solving';
    if (clean.includes('cause')) return 'Cause and Effect';
    if (clean.includes('compar')) return 'Comparison-Based';
    if (clean.includes('real-life') || clean.includes('real life')) return 'Real-Life Application';
    if (clean.includes('combination')) return 'Concept Combination';
    if (clean.includes('analy')) return 'Analytical';
    if (clean.includes('appli')) return 'Application-based';
    if (clean.includes('fact')) return 'Fact-based Conceptual';
    if (clean.includes('concept')) return 'Conceptual Understanding';
    return fallback;
  }

  private normalizeImportance(
    rawImp: unknown,
    intelligence?: LessonIntelligenceAnalysis,
    topicStr?: string
  ): ImportanceClassification {
    const clean = String(rawImp || '').trim().toUpperCase();
    if (
      clean === 'VERY HIGH IMPORTANCE' ||
      clean === 'HIGH IMPORTANCE' ||
      clean === 'MODERATE IMPORTANCE' ||
      clean === 'BASIC IMPORTANCE'
    ) {
      return clean;
    }
    if (intelligence && topicStr) {
      const normTopic = normalizeText(topicStr);
      const hit = intelligence.importantConcepts.find(
        (c) =>
          normalizeText(c.concept).includes(normTopic) ||
          normTopic.includes(normalizeText(c.concept).slice(0, 20))
      );
      if (hit) return hit.importanceClassification;
    }
    return 'HIGH IMPORTANCE';
  }

  private normalizeDifficulty(rawDiff: unknown, fallback: EliteDifficulty = 'MEDIUM'): EliteDifficulty {
    const up = String(rawDiff || '').trim().toUpperCase();
    if (up === 'EASY') return 'EASY';
    if (up === 'MEDIUM' || up === 'MODERATE' || up === 'ADVANCED') return 'MEDIUM';
    if (up === 'HARD' || up === 'DIFFICULT' || up === 'EXPERT') return 'HARD';
    return fallback;
  }

  private detectAnswerFirstOrLeak(
    questionText: string,
    correctAnswerText: string
  ): { violated: boolean; reason?: string } {
    const normQ = normalizeText(questionText);
    const normAns = normalizeText(correctAnswerText);
    // If answer text >= 6 chars and not a short common unit/number appears verbatim inside stem
    // (outside Statement/Match options listings), flag answer-leak!
    if (
      normAns.length >= 6 &&
      !/^\d+(?:\.\d+)?$/.test(normAns) &&
      !/^(?:only|both|neither|all|none)\b/.test(normAns) &&
      !normQ.includes('statement') &&
      !normQ.includes('list i') &&
      !normQ.includes('column i') &&
      normQ.includes(normAns)
    ) {
      return {
        violated: true,
        reason: 'Answer-first / answer-leak detected: question stem exposes the correct answer text.',
      };
    }
    return { violated: false };
  }

  private classifySourceCategory(
    bookBackReference: string | null,
    questionText: string
  ): EliteGeneratedQuestion['sourceContentCategory'] {
    if (bookBackReference) {
      if (/think|activity|do you know|try these|in-?text/i.test(bookBackReference)) {
        return 'IN_TEXT_QUESTION';
      }
      return 'BOOK_BACK_EXERCISE';
    }
    if (/\b(?:table|diagram|figure|chart|map|graph|illustration)\b/i.test(questionText)) {
      return 'TABLE_OR_DIAGRAM';
    }
    if (/\b(?:example|experiment|activity|calculate|numerical)\b/i.test(questionText)) {
      return 'EXAMPLE_OR_ACTIVITY';
    }
    return 'LESSON_CONTENT';
  }

  private validateEliteQuestion(
    rawQ: any,
    request: EliteMcqGenerationRequest,
    textbookCtx: EliteTextbookContextSummary,
    passages: TextbookPassage[],
    intelligence?: LessonIntelligenceAnalysis
  ): {
    valid: boolean;
    unsupportedFact?: boolean;
    question?: EliteGeneratedQuestion;
    reason?: string;
  } {
    if (!rawQ || typeof rawQ !== 'object') {
      return { valid: false, reason: 'Question item is not an object' };
    }
    const qText = String(rawQ.question || '').trim();
    if (qText.length < 10) {
      return { valid: false, reason: 'Question text missing or too short' };
    }

    let optList: string[] = [];
    if (Array.isArray(rawQ.options) && rawQ.options.length === 4) {
      optList = rawQ.options.map((x: unknown) => String(x || '').trim());
    } else if (rawQ.options && typeof rawQ.options === 'object') {
      optList = ['A', 'B', 'C', 'D'].map((k) => String(rawQ.options[k] || '').trim());
    }
    if (optList.length !== 4 || optList.some((o) => !o)) {
      return { valid: false, reason: 'Expected 4 non-empty options A, B, C, D' };
    }

    const ansKey = this.normalizeAnswerKey(rawQ.correctAnswer, optList);
    if (!ansKey) {
      return { valid: false, reason: `Invalid correctAnswer: ${rawQ.correctAnswer}` };
    }

    const ansIdx = ['A', 'B', 'C', 'D'].indexOf(ansKey);
    const explanation = String(rawQ.explanation || '').trim();

    const strictCheck = validateMcqCompletenessAndConsistency({
      question: qText,
      options: optList,
      correctAnswer: ansIdx,
      explanation,
      language: request.language,
    });
    if (!strictCheck.valid) {
      return { valid: false, reason: strictCheck.reasons.join('; ') };
    }

    const answerLeak = this.detectAnswerFirstOrLeak(qText, optList[ansIdx]);
    if (answerLeak.violated) {
      return { valid: false, reason: answerLeak.reason };
    }

    const parsedPage = Number(rawQ.sourcePage);
    const aiPage = Number.isFinite(parsedPage) && parsedPage > 0 ? Math.floor(parsedPage) : null;

    const grounding = verifyQuestionAgainstSourcePdf({
      question: qText,
      options: optList,
      correctAnswerIdx: ansIdx,
      explanation,
      passages,
      aiSuggestedPage: aiPage,
    });

    if (!grounding.supported) {
      return {
        valid: false,
        unsupportedFact: true,
        reason: grounding.reason || 'Question is not grounded in selected Samacheer Kalvi textbook.',
      };
    }

    const verifiedPage = grounding.verifiedPage || aiPage || textbookCtx.sourcePages[0] || 1;
    const difficulty = this.normalizeDifficulty(rawQ.difficulty, 'MEDIUM');
    const questionType = this.normalizeQuestionType(rawQ.questionType, request.questionTypes[0] || 'Conceptual Understanding');
    const topic = String(rawQ.topic || request.topic || textbookCtx.headings[0] || request.lessonTitle).trim();
    const importanceClassification = this.normalizeImportance(rawQ.importanceClassification, intelligence, topic);
    const bookBackReference =
      typeof rawQ.bookBackReference === 'string' && rawQ.bookBackReference.trim().length > 2
        ? rawQ.bookBackReference.trim()
        : null;
    const defaultSourceRef = `${textbookCtx.bookName} (Std ${request.standard} • ${request.subject} • Unit ${request.unitId} • ${request.lessonTitle})`;
    const sourceReference =
      typeof rawQ.sourceReference === 'string' && rawQ.sourceReference.trim().length >= 5
        ? rawQ.sourceReference.trim()
        : defaultSourceRef;

    return {
      valid: true,
      question: {
        question: qText,
        options: { A: optList[0], B: optList[1], C: optList[2], D: optList[3] },
        correctAnswer: ansKey,
        correctAnswerText: optList[ansIdx],
        explanation,
        difficulty,
        questionType,
        importanceClassification,
        bookBackReference,
        sourceContentCategory: this.classifySourceCategory(bookBackReference, qText),
        subject: request.subject,
        standard: request.standard,
        term: textbookCtx.term || request.term,
        unit: `Unit ${request.unitId}`,
        lesson: request.lessonTitle,
        topic,
        sourceReference,
        textbookSource: textbookCtx.bookName,
        sourcePage: verifiedPage,
      },
    };
  }

  private computeCoverageReport(
    coveragePlan: ReturnType<typeof buildConceptCoveragePlan>,
    questions: EliteGeneratedQuestion[]
  ): EliteGenerationResult['coverageReport'] {
    const coveredTopics = new Set<string>();
    for (const q of questions) {
      for (const topic of coveragePlan.priorityConcepts) {
        if (
          normalizeText(q.topic).includes(normalizeText(topic)) ||
          normalizeText(q.question).includes(normalizeText(topic))
        ) {
          coveredTopics.add(topic);
        }
      }
    }
    return {
      totalTopics: coveragePlan.priorityConcepts.length,
      coveredTopics: Array.from(coveredTopics),
      uncoveredTopics: coveragePlan.priorityConcepts.filter((t) => !coveredTopics.has(t)),
      coveragePercent:
        coveragePlan.priorityConcepts.length > 0
          ? Math.round((coveredTopics.size / coveragePlan.priorityConcepts.length) * 100)
          : 100,
    };
  }

  private computeQualityReport(
    questions: EliteGeneratedQuestion[],
    minimumThreshold: number = 85
  ): EliteGenerationResult['qualityReport'] {
    const importanceBreakdown: Record<ImportanceClassification, number> = {
      'VERY HIGH IMPORTANCE': 0,
      'HIGH IMPORTANCE': 0,
      'MODERATE IMPORTANCE': 0,
      'BASIC IMPORTANCE': 0,
    };
    if (questions.length === 0) {
      return {
        averageScore: 0,
        minScore: 0,
        maxScore: 0,
        minimumThreshold,
        difficultyBreakdown: { EASY: 0, MEDIUM: 0, HARD: 0 },
        questionTypeBreakdown: {} as Record<EliteQuestionType, number>,
        importanceBreakdown,
        bookBackDerivedCount: 0,
      };
    }
    const scores = questions.map((q) => q.qualityScore || 0);
    const difficultyBreakdown: Record<EliteDifficulty, number> = { EASY: 0, MEDIUM: 0, HARD: 0 };
    const questionTypeBreakdown: Record<string, number> = {};
    let bookBackDerivedCount = 0;
    for (const q of questions) {
      difficultyBreakdown[q.difficulty]++;
      questionTypeBreakdown[q.questionType] = (questionTypeBreakdown[q.questionType] || 0) + 1;
      if (q.importanceClassification) {
        importanceBreakdown[q.importanceClassification]++;
      }
      if (q.bookBackReference) bookBackDerivedCount++;
    }
    return {
      averageScore: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100,
      minScore: Math.min(...scores),
      maxScore: Math.max(...scores),
      minimumThreshold,
      difficultyBreakdown,
      questionTypeBreakdown: questionTypeBreakdown as Record<EliteQuestionType, number>,
      importanceBreakdown,
      bookBackDerivedCount,
    };
  }

  /**
   * Saves verified unique Elite MCQs into PostgreSQL `questions` with `status = 'staging'`.
   * Never auto-publishes; prevents duplicates via normalized_question_hash & lesson_question_fingerprints.
   */
  async saveEliteQuestionsToStaging(params: {
    questions: EliteGeneratedQuestion[];
    examGroup: string;
    subject: string;
    standard: number;
    unitId: number;
    lessonId?: string;
    lessonTitle: string;
    language: 'tamil' | 'english';
    term?: string | null;
    textbookId?: number | null;
    sourcePdf?: string | null;
    provider?: AIProviderName;
    modelId?: string;
    jobId?: string;
  }): Promise<{ stagedCount: number; skippedDuplicates: number; stagedQuestionIds: number[]; generationBatchId: string }> {
    const providerTag = (params.provider || params.questions[0]?.provider || 'nemotron').toUpperCase();
    const generationBatchId = `ELITE-${providerTag}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const stagedQuestionIds: number[] = [];
    let skippedDuplicates = 0;

    const category = normalizeGroupId(params.examGroup);
    const resolvedProvider: AIProviderName = params.provider || params.questions[0]?.provider || 'nemotron';
    const modelId = params.modelId || params.questions[0]?.model || 'nvidia/nemotron-3-ultra-550b-a55b';
    const langNormalized = params.language === 'tamil' ? 'tamil' : 'english';

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const q of params.questions) {
        const optsArr = [q.options.A, q.options.B, q.options.C, q.options.D];
        const correctIdx = ['A', 'B', 'C', 'D'].indexOf(q.correctAnswer);
        if (correctIdx < 0) continue;

        const normHash = q.normalizedQuestionHash || computeNormalizedQuestionHash(q.question);
        const conceptFp = q.conceptFingerprint || computeConceptFingerprint(q.question, q.correctAnswerText);

        // Guard against DB duplicate in active staging/published before insert
        const dupCheck = await client.query(
          `SELECT id FROM questions WHERE normalized_question_hash = $1 AND status IN ('staging', 'published') AND deleted_at IS NULL LIMIT 1`,
          [normHash]
        );
        if (dupCheck.rows.length > 0) {
          skippedDuplicates++;
          continue;
        }

        const diffMap: Record<EliteDifficulty, string> = {
          EASY: 'Easy',
          MEDIUM: 'Medium',
          HARD: 'Hard',
        };

        const ins = await client.query(
          `INSERT INTO questions (
             category, exam_group_id, subject_id, standard_id, unit_id, class_id, subject, lesson_title, lesson_id, topic,
             difficulty, tag, question_text, options, option_a, option_b, option_c, option_d,
             correct_answer, explanation, source_reference, status, target_system, language,
             textbook_id, source_page, verification_status, normalized_question_hash, concept_fingerprint,
             quality_score, quality_breakdown, question_type, model_id, validation_status, ai_provider,
             duplicate_check_status, generation_batch_id, generation_job_id, term, source_pdf
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11, $12, $13, $14::jsonb, $15, $16, $17, $18,
             $19, $20, $21, 'staging', $22, $23,
             $24, $25, $26, $27, $28,
             $29, $30::jsonb, $31, $32, $33, $34,
             $35, $36, $37, $38, $39
           )
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            category,
            category,
            q.subject.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
            Number(params.standard),
            Number(params.unitId),
            Number(params.standard),
            q.subject || params.subject,
            params.lessonTitle,
            params.lessonId || null,
            q.topic || params.lessonTitle,
            diffMap[q.difficulty] || 'Medium',
            q.questionType,
            q.question,
            JSON.stringify(optsArr),
            optsArr[0],
            optsArr[1],
            optsArr[2],
            optsArr[3],
            correctIdx,
            q.explanation,
            q.sourceReference,
            langNormalized,
            langNormalized,
            params.textbookId ?? null,
            q.sourcePage ?? 1,
            'verified',
            normHash,
            conceptFp,
            Math.round(q.qualityScore ?? 85),
            JSON.stringify({
              skill: UNIFIED_SKILL_NAME,
              skillVersion: UNIFIED_SKILL_VERSION,
              provider: q.provider || resolvedProvider,
              model: q.model || modelId,
              importanceClassification: q.importanceClassification || 'HIGH IMPORTANCE',
              bookBackReference: q.bookBackReference || null,
              qualityScore: q.qualityScore ?? 85,
              weightedBreakdown: q.qualityBreakdown || null,
            }),
            q.questionType,
            q.model || modelId,
            'VERIFIED',
            q.provider || resolvedProvider,
            'UNIQUE',
            generationBatchId,
            params.jobId || null,
            q.term || params.term || null,
            params.sourcePdf || q.textbookSource || null,
          ]
        );

        if (ins.rows[0]?.id) {
          stagedQuestionIds.push(Number(ins.rows[0].id));
        } else {
          skippedDuplicates++;
        }
      }
      await client.query('COMMIT');
      invalidateQuestionCountCaches();
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (params.jobId) {
      await ensureEliteJobsTable();
      await pool
        .query(
          `UPDATE elite_mcq_generation_jobs
           SET staged_count = staged_count + $1,
               generation_batch_id = $2
           WHERE job_id = $3`,
          [stagedQuestionIds.length, generationBatchId, params.jobId]
        )
        .catch(() => {});
    }

    return {
      stagedCount: stagedQuestionIds.length,
      skippedDuplicates,
      stagedQuestionIds,
      generationBatchId,
    };
  }

  /**
   * Starts a persistent background job for 10/20/25/50/100 generation across any configured AI provider.
   */
  async startEliteGenerationJob(
    request: EliteMcqGenerationRequest,
    adminUsername: string
  ): Promise<EliteGenerationJobRecord> {
    await ensureEliteJobsTable();
    const warnings: string[] = [];
    this.validateRequestBasic(request, warnings);

    const resolvedProvider = await this.resolveStrictProviderAdapter(request.provider);

    const jobId = `elite_job_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const totalBatches = Math.max(1, Math.ceil(request.questionCount / Math.min(10, request.subBatchSize || 10)));

    await pool.query(
      `INSERT INTO elite_mcq_generation_jobs (
         job_id, status, skill_version, provider, model, exam_group, subject, standard, term, unit_id, unit_title,
         lesson_title, language, requested_count, total_batches, admin_username
       ) VALUES ($1, 'running', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        jobId,
        UNIFIED_SKILL_VERSION,
        resolvedProvider.providerName,
        request.modelOverride || resolvedProvider.model,
        request.examGroup,
        request.subject,
        request.standard,
        request.term || null,
        request.unitId,
        request.unitTitle,
        request.lessonTitle,
        request.language,
        request.questionCount,
        totalBatches,
        adminUsername,
      ]
    );

    // Run asynchronously in background worker loop
    setImmediate(async () => {
      try {
        const result = await this.generateEliteMcqs(
          { ...request, provider: resolvedProvider.providerName, modelOverride: request.modelOverride || resolvedProvider.model },
          async (progress) => {
            await pool
              .query(
                `UPDATE elite_mcq_generation_jobs
                 SET current_batch = $1,
                     total_batches = $2,
                     progress_percent = $3,
                     raw_generated_count = $4,
                     accepted_count = $5,
                     rejected_count = $6,
                     duplicate_rejected_count = $7,
                     reverse_rejected_count = $8,
                     replacement_generated_count = $9
                 WHERE job_id = $10`,
                [
                  progress.currentBatch,
                  progress.totalBatches,
                  progress.progressPercent,
                  progress.rawGeneratedCount,
                  progress.acceptedCount,
                  progress.rejectedCount,
                  progress.duplicateRejectedCount,
                  progress.reverseQuestionRejectedCount,
                  progress.replacementGeneratedCount,
                  jobId,
                ]
              )
              .catch(() => {});
          },
          () => this.cancelledJobs.has(jobId)
        );

        const finalStatus = this.cancelledJobs.has(jobId)
          ? 'cancelled'
          : result.completedTarget
          ? 'completed'
          : result.acceptedCount > 0
          ? 'partial'
          : 'failed';

        await pool.query(
          `UPDATE elite_mcq_generation_jobs
           SET status = $1,
               model = $2,
               raw_generated_count = $3,
               accepted_count = $4,
               rejected_count = $5,
               duplicate_rejected_count = $6,
               reverse_rejected_count = $7,
               replacement_generated_count = $8,
               staged_count = $9,
               generation_batch_id = $10,
               progress_percent = $11,
               failure_reason = $12,
               textbook_metadata = $13::jsonb,
               result_payload = $14::jsonb,
               important_concept_count = $15,
               book_back_count = $16,
               quality_score = $17,
               source_verified = $18,
               completed_at = CURRENT_TIMESTAMP
           WHERE job_id = $19`,
          [
            finalStatus,
            result.model,
            result.rawGeneratedCount,
            result.acceptedCount,
            result.rejectedCount,
            result.duplicateRejectedCount,
            result.reverseQuestionRejectedCount,
            result.replacementGeneratedCount,
            result.stagedCount || 0,
            result.generationBatchId || null,
            result.completedTarget ? 100 : Math.round((result.acceptedCount / request.questionCount) * 100),
            result.failureReason,
            JSON.stringify(result.textbookMetadata || null),
            JSON.stringify(result),
            result.intelligenceReport?.importantConceptCount || 0,
            result.intelligenceReport?.bookBackQuestionCount || 0,
            result.qualityReport?.averageScore || 0,
            result.intelligenceReport?.sourceVerificationStatus === 'VERIFIED',
            jobId,
          ]
        );
      } catch (err: any) {
        await pool
          .query(
            `UPDATE elite_mcq_generation_jobs
             SET status = 'failed',
                 failure_reason = $1,
                 completed_at = CURRENT_TIMESTAMP
             WHERE job_id = $2`,
            [err?.message || 'Elite MCQ generation job failed', jobId]
          )
          .catch(() => {});
      } finally {
        this.cancelledJobs.delete(jobId);
      }
    });

    const job = await this.getEliteJob(jobId);
    if (!job) throw new Error('Failed to create Elite MCQ job');
    return job;
  }

  async cancelEliteJob(jobId: string): Promise<void> {
    this.cancelledJobs.add(jobId);
    await ensureEliteJobsTable();
    await pool.query(
      `UPDATE elite_mcq_generation_jobs SET status = 'cancelled', failure_reason = 'Cancelled by admin', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status = 'running'`,
      [jobId]
    );
  }

  async getEliteJob(jobId: string): Promise<EliteGenerationJobRecord | null> {
    await ensureEliteJobsTable();
    const res = await pool.query(`SELECT * FROM elite_mcq_generation_jobs WHERE job_id = $1 LIMIT 1`, [jobId]);
    if (res.rows.length === 0) return null;
    return this.mapJobRow(res.rows[0]);
  }

  async listEliteJobs(limit = 15): Promise<EliteGenerationJobRecord[]> {
    await ensureEliteJobsTable();
    const res = await pool.query(
      `SELECT * FROM elite_mcq_generation_jobs ORDER BY created_at DESC LIMIT $1`,
      [Math.min(50, Math.max(1, limit))]
    );
    return res.rows.map((r: any) => this.mapJobRow(r));
  }

  /**
   * Recovers orphaned 'running' generation jobs after a server restart without losing staged questions.
   */
  async recoverInterruptedJobs(): Promise<number> {
    await ensureEliteJobsTable();
    const res = await pool.query(
      `UPDATE elite_mcq_generation_jobs
       SET status = CASE WHEN staged_count > 0 OR accepted_count > 0 THEN 'partial' ELSE 'failed' END,
           failure_reason = COALESCE(failure_reason, 'Server restarted during generation; already validated/staged MCQs preserved.'),
           completed_at = CURRENT_TIMESTAMP
       WHERE status = 'running'
       RETURNING job_id`
    );
    return res.rows.length;
  }

  private mapJobRow(r: any): EliteGenerationJobRecord {
    return {
      jobId: r.job_id,
      status: r.status,
      skillVersion: r.skill_version || UNIFIED_SKILL_VERSION,
      provider: (r.provider || 'nemotron') as AIProviderName,
      model: r.model,
      examGroup: r.exam_group,
      subject: r.subject,
      standard: Number(r.standard),
      term: r.term || null,
      unitId: Number(r.unit_id),
      unitTitle: r.unit_title || '',
      lessonTitle: r.lesson_title,
      language: r.language,
      requestedCount: Number(r.requested_count),
      rawGeneratedCount: Number(r.raw_generated_count || 0),
      acceptedCount: Number(r.accepted_count || 0),
      rejectedCount: Number(r.rejected_count || 0),
      duplicateRejectedCount: Number(r.duplicate_rejected_count || 0),
      reverseQuestionRejectedCount: Number(r.reverse_rejected_count || 0),
      replacementGeneratedCount: Number(r.replacement_generated_count || 0),
      stagedCount: Number(r.staged_count || 0),
      importantConceptCount: r.important_concept_count != null ? Number(r.important_concept_count) : undefined,
      bookBackCount: r.book_back_count != null ? Number(r.book_back_count) : undefined,
      qualityScore: r.quality_score != null ? Number(r.quality_score) : null,
      sourceVerified: r.source_verified != null ? Boolean(r.source_verified) : undefined,
      currentBatch: Number(r.current_batch || 0),
      totalBatches: Number(r.total_batches || 1),
      progressPercent: Number(r.progress_percent || 0),
      generationBatchId: r.generation_batch_id || null,
      failureReason: r.failure_reason || null,
      textbookMetadata: r.textbook_metadata || null,
      result: r.result_payload || null,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    };
  }
}

export const tnpscEliteMcqSkillService = TNPSCEliteMcqSkillService.getInstance();
