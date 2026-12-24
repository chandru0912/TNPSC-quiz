/**
 * MCQ Question Generation & Strict Duplicate Prevention Service
 * Generates exam-oriented TNPSC MCQs with:
 * - Exactly 4 distinct options (A, B, C, D)
 * - 1 verified correct answer index (0..3)
 * - Clear explanation & difficulty
 * - Multi-level semantic deduplication against existing PostgreSQL records and current batch
 * - Replacement generation loop for rejected or duplicate questions
 */

import pool from '../db';
import { SchemaType } from '@google/generative-ai';
import { CloudAIService } from './cloudAi/cloudAiService';
import { AIProviderFactory } from './ai/ai-provider.factory';
import { AIProviderName } from './ai/ai-provider.interface';
import { getOllamaBaseUrl } from './ai/providers/ollama/ollama.config';
import { getNvidiaBaseUrl, getNvidiaModel, getNvidiaTimeoutMs } from './ai/providers/nemotron/nemotron.config';
import { NemotronService } from './ai/providers/nemotron/nemotron.service';
import { AILogsService } from './ai/ai-logs.service';
import { GeminiJsonParseError } from './ai/providers/gemini/gemini.validator';
import { GeminiProviderService, getModelAwareGeminiTimeoutMs } from './ai/providers/gemini/gemini.service';
import {
  GeminiResponseError,
  GeminiResponseMetadata,
  logGeminiGenerationAttempt,
  parseGeminiMcqPayload,
} from './ai/providers/gemini/geminiResponseHandler';
import { buildConceptCoveragePlan } from './conceptCoverageAndFingerprintService';
import {
  analyzeLessonIntelligence,
  buildSharedSkillIntelligenceBlock,
  evaluateMcqQualityWeighted,
  UNIFIED_SKILL_NAME,
  UNIFIED_SKILL_VERSION,
} from './tnpscQuestionIntelligenceService';

export class SourceContentMissingError extends Error {
  readonly errorCode = 'SOURCE_CONTENT_MISSING';
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'SourceContentMissingError';
  }
}
import {
  cleanOption,
  computeConceptFingerprint,
  computeNormalizedQuestionHash,
  extractLessonTopicChecklist,
  isValidQuestionText,
  normalizeText,
  parsePdfPagePassages,
  resolveCorrectAnswerIndex,
  validateMcqCompletenessAndConsistency,
  ExistingDbQuestionRecord,
  Difficulty,
} from './questionValidator';
import {
  auditMcqQuality,
  QualityScoreBreakdown,
} from './mcqQualityAuditor';
import { cleanTamilUnicodeText } from './tamilUnicodeCleaner';
import { randomizeQuestionOptions } from './ai/shared/option-randomizer';
import { OptionKey } from './ai/shared/mcq-schema';

export interface DifficultyDistribution {
  easy: number;      // default 15%
  moderate: number;  // Medium — default 35%
  difficult: number; // Hard — default 35%
  advanced: number;  // default 15%
}

export const DEFAULT_DIFFICULTY_DISTRIBUTION: DifficultyDistribution = {
  easy: 15,
  moderate: 35,
  difficult: 35,
  advanced: 15,
};

export interface McqGenerationRequest {
  provider?: AIProviderName;
  modelId?: string;
  category: string;
  standard: number;
  subject: string;
  term?: string;
  volume?: string;
  textbookName?: string;
  textbookSubject?: string;
  sourcePdf?: string;
  sourcePages?: number[];
  unitId: number;
  unitTitle?: string;
  lessonTitle: string;
  lessonId?: string;
  lessonNumber?: string;
  topic?: string;
  selectedTopics?: string[];
  language: 'tamil' | 'english';
  count: number;
  subBatchSize?: number;
  difficulty: 'Easy' | 'Medium' | 'Moderate' | 'Hard' | 'Difficult' | 'Advanced' | 'Mixed';
  difficultyDistribution?: Partial<DifficultyDistribution>;
  minQualityScore?: number;
  textbookContent: string;
  textbookId?: number;
}

export interface GeneratedMcqItem {
  id?: number;
  questionNumber?: number;
  uniqueQuestionId?: string;
  sourceReference?: string | null;
  category: string;
  standard: number;
  subject: string;
  unitId: number;
  lessonTitle: string;
  lessonId?: string | null;
  topic?: string;
  difficulty: Difficulty;
  question: string;
  options: string[];
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: number;
  correctAnswerText: string;
  explanation: string;
  language: 'tamil' | 'english';
  textbookId?: number | null;
  term?: string | null;
  volume?: string | null;
  sourcePdf?: string | null;
  sourcePage?: number | null;
  lessonNumber?: string | null;
  status: 'staging' | 'published';
  targetSystem: 'study_materials';
  aiProvider?: AIProviderName;
  modelId?: string | null;
  questionType?: string;
  importanceClassification?: string;
  bookBackReference?: string | null;
  qualityScore?: number;
  qualityBreakdown?: QualityScoreBreakdown & { weightedRubric?: unknown };
  validationStatus?: 'verified' | 'rejected';
  normalizedQuestionHash?: string;
  conceptFingerprint?: string;
  duplicateCheckStatus?: 'passed';
  generationBatchId?: string | null;
}

export interface QualityAuditSummary {
  minAcceptanceScore: number;
  averageScore: number;
  minScore: number;
  maxScore: number;
  acceptedCount: number;
  rejectedLowQualityCount: number;
  rejectedDuplicateCount: number;
  rejectedReverseCount: number;
  rejectedUnsupportedCount: number;
  difficultyCounts: Record<string, number>;
  patternCounts: Record<string, number>;
  rejectedSamples: Array<{ question: string; score: number; reasons: string[] }>;
}

export interface TopicCoverageAudit {
  totalTopics: number;
  coveredTopics: string[];
  uncoveredTopics: string[];
  coveragePercent: number;
  coverageLimitedByCount: boolean;
  limitationNote: string | null;
}

export interface RejectedCandidateDiagnostic {
  originalQuestion: string;
  normalizedQuestion: string;
  duplicateQuestionId: number | string | null;
  duplicateReason: string | null;
  similarityScore: number | null;
  detectionMethod: string | null;
  batchNumber: number;
  attemptNumber: number;
  matchedQuestion?: string | null;
  rejectionCategory: 'EXACT_DUPLICATE' | 'SEMANTIC_DUPLICATE' | 'REVERSE_DUPLICATE' | 'INVALID' | 'LOW_QUALITY';
}

export interface McqGenerationResult {
  questions: GeneratedMcqItem[];
  requestedCount: number;
  totalAttemptedGenerated: number;
  generatedCount: number;
  shortfallCount: number;
  completedTarget?: boolean;
  subBatchSize?: number;
  insufficientSourceWarning: string | null;
  duplicateCount: number;
  exactDuplicateCount?: number;
  semanticDuplicateCount?: number;
  reverseQuestionRejectedCount: number;
  unsupportedRejectedCount: number;
  lowQualityRejectedCount: number;
  invalidCount: number;
  attemptsUsed?: number;
  rejectionDiagnostics?: RejectedCandidateDiagnostic[];
  coverageAudit: TopicCoverageAudit;
  qualityReport: QualityAuditSummary;
  skillName?: string;
  skillVersion?: string;
  importantConceptCount?: number;
  bookBackQuestionCount?: number;
  bookBackPages?: number[];
  estimatedTokens: { inputChars: number; outputChars: number };
}

/**
 * Fetches existing questions from PostgreSQL across ALL sessions, batches, and groups
 * for this textbook/lesson so duplicate & reverse-question checks persist across sessions.
 */
async function fetchExistingDbQuestions(params: {
  category: string;
  lessonTitle: string;
  lessonId?: string;
  standard: number;
  subject: string;
  unitId: number;
  textbookId?: number;
}): Promise<ExistingDbQuestionRecord[]> {
  try {
    const cleanTitle = String(params.lessonTitle || '').trim();
    const res = await pool.query(
      `SELECT id, question_text, options, correct_answer, option_a, option_b, option_c, option_d
       FROM questions
       WHERE status IN ('staging', 'published')
         AND (
           ($3::text IS NOT NULL AND lesson_id = $3)
           OR (
             LOWER(TRIM(lesson_title)) = LOWER($2)
             AND (
               ($1::int IS NOT NULL AND textbook_id = $1)
               OR class_id = $4
               OR standard_id = $4
             )
           )
         )
       ORDER BY created_at DESC
       LIMIT 1500`,
      [
        params.textbookId ?? null,
        cleanTitle,
        params.lessonId || null,
        Number(params.standard) || 6,
      ]
    );

    return res.rows.map((row: any) => {
      let opts: string[] = [];
      if (Array.isArray(row.options)) {
        opts = row.options.map((o: unknown) => cleanOption(o));
      } else if (typeof row.options === 'string') {
        try {
          const parsed = JSON.parse(row.options);
          if (Array.isArray(parsed)) opts = parsed.map((o: unknown) => cleanOption(o));
        } catch {
          opts = [];
        }
      }
      if (opts.length < 4) {
        opts = [row.option_a, row.option_b, row.option_c, row.option_d].map((o) => cleanOption(o));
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
    console.warn('[MCQ Deduplication] Could not fetch DB questions for deduplication:', err);
    return [];
  }
}

/**
 * Validates a single question item against quality and formatting rules.
 */
export function validateMcqItem(rawQ: any): { valid: boolean; question?: GeneratedMcqItem; reason?: string } {
  const rawText = cleanTamilUnicodeText(String(rawQ.question || rawQ.question_text || '')).trim();
  const qVal = isValidQuestionText(rawText);
  if (!qVal.valid) {
    return { valid: false, reason: qVal.reason };
  }

  let optionsList: string[] = [];
  if (Array.isArray(rawQ.options) && rawQ.options.length >= 4) {
    optionsList = rawQ.options.slice(0, 4).map((o: any) => cleanTamilUnicodeText(String(o || '')).trim());
  } else if (rawQ.optionA && rawQ.optionB && rawQ.optionC && rawQ.optionD) {
    optionsList = [
      cleanTamilUnicodeText(String(rawQ.optionA)).trim(),
      cleanTamilUnicodeText(String(rawQ.optionB)).trim(),
      cleanTamilUnicodeText(String(rawQ.optionC)).trim(),
      cleanTamilUnicodeText(String(rawQ.optionD)).trim(),
    ];
  }

  if (optionsList.length !== 4 || optionsList.some((o) => o.length === 0)) {
    return { valid: false, reason: 'Must have exactly 4 non-empty options.' };
  }

  // Check for duplicate options (e.g. Option A equals Option B)
  const uniqueOptions = new Set(optionsList.map((o) => o.toLowerCase()));
  if (uniqueOptions.size < 4) {
    return { valid: false, reason: 'Duplicate options detected within question.' };
  }

  const rawCorrect = rawQ.correctAnswer !== undefined ? rawQ.correctAnswer : rawQ.correct_answer;
  if (rawCorrect === undefined || rawCorrect === null || rawCorrect === '') {
    return { valid: false, reason: 'Missing correct answer.' };
  }
  const correctIdx = resolveCorrectAnswerIndex(rawCorrect, optionsList);
  if (correctIdx < 0 || correctIdx > 3) {
    return { valid: false, reason: 'Correct answer does not match any of the four options.' };
  }

  const rawExplanation = cleanTamilUnicodeText(String(rawQ.explanation || '')).trim();
  const explanation = rawExplanation || `சரியான விடை: ${optionsList[correctIdx]}`;

  let diff: Difficulty = 'Moderate';
  const rawDiff = String(rawQ.difficulty || '').toLowerCase().trim();
  if (rawDiff === 'easy') diff = 'Easy';
  else if (rawDiff === 'advanced') diff = 'Advanced';
  else if (rawDiff === 'hard' || rawDiff === 'difficult') diff = 'Difficult';
  else if (rawDiff === 'medium' || rawDiff === 'moderate') diff = 'Moderate';

  return {
    valid: true,
    question: {
      category: rawQ.category || 'group4',
      standard: Number(rawQ.standard) || 6,
      subject: rawQ.subject || 'General Studies',
      unitId: Number(rawQ.unitId) || 1,
      lessonTitle: rawQ.lessonTitle || '',
      lessonId: rawQ.lessonId || null,
      topic: rawQ.topic || rawQ.lessonTitle || null,
      difficulty: diff,
      question: rawText,
      options: optionsList,
      optionA: optionsList[0],
      optionB: optionsList[1],
      optionC: optionsList[2],
      optionD: optionsList[3],
      correctAnswer: correctIdx,
      correctAnswerText: optionsList[correctIdx],
      explanation,
      language: rawQ.language || 'tamil',
      textbookId: rawQ.textbookId || null,
      status: 'staging',
      targetSystem: 'study_materials',
    },
  };
}

export const MCQ_RESPONSE_SCHEMA = {
  type: SchemaType.OBJECT,
  properties: {
    questions: {
      type: SchemaType.ARRAY,
      description: 'List of TNPSC Multiple Choice Questions',
      items: {
        type: SchemaType.OBJECT,
        properties: {
          question: {
            type: SchemaType.STRING,
            description: 'Clear, complete MCQ question stem',
          },
          options: {
            type: SchemaType.ARRAY,
            description: 'Exactly 4 distinct answer options (A, B, C, D)',
            items: {
              type: SchemaType.STRING,
            },
          },
          correctAnswer: {
            type: SchemaType.INTEGER,
            description: 'Zero-based index of the correct option: 0, 1, 2, or 3',
          },
          explanation: {
            type: SchemaType.STRING,
            description:
              'Mandatory detailed explanation in the requested language: explain why the correct answer is right with concept, key facts, and reasoning.',
          },
          incorrectOptionReasons: {
            type: SchemaType.OBJECT,
            description:
              'Brief factual reason why each incorrect option (A, B, C, D) is wrong. Omit the correct option.',
            properties: {
              A: { type: SchemaType.STRING },
              B: { type: SchemaType.STRING },
              C: { type: SchemaType.STRING },
              D: { type: SchemaType.STRING },
            },
          },
          syllabusReference: {
            type: SchemaType.STRING,
            description:
              'Verified syllabus & textbook reference (Standard, Subject, Unit, Lesson, and actual PDF page if present in source text; never fabricate page numbers).',
          },
          difficulty: {
            type: SchemaType.STRING,
            description: 'Easy, Moderate, Difficult, or Advanced',
          },
          questionType: {
            type: SchemaType.STRING,
            description: 'TNPSC pattern: Conceptual, Analytical, Logical Application, Statement-Based, Assertion-Reason, Match the Following, Cause and Effect, Comparison, Scientific Principle, Situation-Based, Correct/Incorrect Statement, or Multi-Concept',
          },
          subject: {
            type: SchemaType.STRING,
            description: 'TNPSC subject name',
          },
          standard: {
            type: SchemaType.STRING,
            description: 'Samacheer Kalvi standard (e.g., 6th Standard)',
          },
          unit: {
            type: SchemaType.STRING,
            description: 'Unit identifier (e.g., Unit 1)',
          },
          lesson: {
            type: SchemaType.STRING,
            description: 'Exact lesson title',
          },
          topic: {
            type: SchemaType.STRING,
            description: 'Specific lesson topic or subtopic from the Topic Coverage Checklist',
          },
          sourcePage: {
            type: SchemaType.INTEGER,
            description: 'Exact PDF page number from the [PDF Page N] markers where this fact appears',
          },
        },
        required: ['question', 'options', 'correctAnswer', 'explanation', 'difficulty', 'topic'],
      },
    },
  },
  required: ['questions'],
};

export function formatStructuredMcqExplanation(params: {
  rawExplanation: string;
  incorrectOptionReasons?: Record<string, string> | null;
  correctAnswerIdx: number;
  language: 'english' | 'tamil';
  standard: number;
  subject: string;
  unitId: number;
  lessonTitle: string;
  verifiedPage?: number | null;
  syllabusReference?: string | null;
}): string {
  const base = String(params.rawExplanation || '').trim();
  if (!base) return '';

  const isTamil = params.language === 'tamil';
  const letters = ['A', 'B', 'C', 'D'];
  const tamilLetters = ['அ', 'ஆ', 'இ', 'ஈ'];

  // Avoid duplicating headers if Gemini already returned the full structured format
  const hasDetailedHeader = /^(?:Detailed Explanation|விரிவான விளக்கம்)\s*:/i.test(base);
  const hasIncorrectHeader = /(?:Why Other Options Are Incorrect|பிற விருப்பங்கள் தவறானதற்கான காரணம்)\s*:/i.test(base);
  const hasRefHeader = /(?:Textbook Reference|பாடநூல் குறிப்பு)\s*:/i.test(base);

  const sections: string[] = [];
  sections.push(
    hasDetailedHeader
      ? base
      : `${isTamil ? 'விரிவான விளக்கம்' : 'Detailed Explanation'}:\n${base}`
  );

  // Append per-option distractor elimination reasons if provided and not already present
  if (!hasIncorrectHeader && params.incorrectOptionReasons && typeof params.incorrectOptionReasons === 'object') {
    const lines: string[] = [];
    for (let i = 0; i < 4; i++) {
      if (i === params.correctAnswerIdx) continue;
      const key = letters[i];
      const reason = String(
        params.incorrectOptionReasons[key] ??
          params.incorrectOptionReasons[key.toLowerCase()] ??
          params.incorrectOptionReasons[tamilLetters[i]] ??
          ''
      ).trim();
      if (reason.length >= 4) {
        lines.push(`- ${isTamil ? tamilLetters[i] : key}: ${reason}`);
      }
    }
    if (lines.length > 0) {
      sections.push(
        `${isTamil ? 'பிற விருப்பங்கள் தவறானதற்கான காரணம்' : 'Why Other Options Are Incorrect'}:\n${lines.join('\n')}`
      );
    }
  }

  // Append verified Textbook / Syllabus Reference (never fabricate page numbers)
  if (!hasRefHeader) {
    const pagePart =
      params.verifiedPage != null && Number.isFinite(Number(params.verifiedPage)) && Number(params.verifiedPage) > 0
        ? isTamil
          ? ` • பக்கம் ${Number(params.verifiedPage)}`
          : ` • Page ${Number(params.verifiedPage)}`
        : '';
    const refText =
      (params.syllabusReference && String(params.syllabusReference).trim().length >= 8
        ? String(params.syllabusReference).trim()
        : isTamil
        ? `வகுப்பு ${params.standard} • ${params.subject} • அலகு ${params.unitId} • ${params.lessonTitle}${pagePart}`
        : `Std ${params.standard} • ${params.subject} • Unit ${params.unitId} • ${params.lessonTitle}${pagePart}`);
    sections.push(`${isTamil ? 'பாடநூல் குறிப்பு' : 'Textbook Reference'}:\n${refText}`);
  }

  return sections.join('\n\n');
}

export interface McqBatchProgressInfo {
  batchNumber: number;
  totalBatches: number;
  completedBatches?: number;
  failedBatches?: number;
  subBatchSize?: number;
  requestedCount: number;
  generatedCount: number;
  candidateCount?: number;
  rejectedCount?: number;
  exactDuplicatesCount?: number;
  semanticDuplicatesCount?: number;
  reverseDuplicatesCount?: number;
  invalidOnlyCount?: number;
  lowQualityCount?: number;
  missingCount?: number;
  replacementCount?: number;
  retryAttempt?: number;
  finishReason?: string;
  httpStatus?: number;
  modelUsed?: string;
  lastCheckpointAt?: string;
  progressPct: number;
  milestone: string;
  apiStatus: 'submitting' | 'received' | 'retrying' | 'failed';
  jsonStatus: 'pending' | 'parsed' | 'validated' | 'parse_error';
  validationStatus?: string;
  provider?: string;
  endpoint?: string;
  requestId?: string;
  executionTimestamp?: string;
  generationStatus?: string;
}

export interface McqGenerationControlOptions {
  onBatchProgress?: (info: McqBatchProgressInfo) => void;
  onBatchCheckpoint?: (acceptedSoFar: GeneratedMcqItem[]) => void;
  onHeartbeat?: (info: {
    elapsedMs: number;
    generatedCount: number;
    targetCount: number;
    attempt: number;
    timestamp: string;
  }) => void;
  heartbeatIntervalMs?: number;
  initialAcceptedQuestions?: GeneratedMcqItem[];
  extraExistingQuestions?: ExistingDbQuestionRecord[];
  strictExactCount?: boolean;
  shouldCancel?: () => boolean;
  signal?: AbortSignal;
  maxTotalDurationMs?: number;
}

/**
 * Generates exam-standard MCQs strictly grounded in Samacheer Kalvi textbook content.
 */
export async function generateMcqs(
  req: McqGenerationRequest,
  onProgress?: (progressPct: number, message: string) => void,
  control?: McqGenerationControlOptions
): Promise<McqGenerationResult> {
  const isTamil = req.language === 'tamil';
  const targetCount = Math.max(1, Math.min(100, Number(req.count) || 20));
  const hasSourceText = (req.textbookContent || '').trim().length >= 50;

  if (!hasSourceText) {
    throw new SourceContentMissingError(
      'Source textbook content is missing or insufficient (<50 chars). Upload and index the Samacheer Kalvi lesson PDF before generating MCQs.'
    );
  }

  // STEP 1–4: Parse original PDF passages & build internal Topic Coverage Checklist
  const pdfPassages = parsePdfPagePassages(req.textbookContent, req.sourcePages);
  const topicChecklist = extractLessonTopicChecklist(req.textbookContent, req.selectedTopics);
  const effectiveChecklist =
    topicChecklist.length > 0
      ? topicChecklist
      : req.selectedTopics && req.selectedTopics.length > 0
      ? req.selectedTopics
      : [req.topic || req.lessonTitle];

  // Shared Unified Skill Lesson Intelligence Pass (Important Concept Identification + Book-Back Extraction)
  const lessonIntelligence = await analyzeLessonIntelligence({
    textbookContent: req.textbookContent,
    sourcePages: req.sourcePages,
    subject: req.subject,
    standard: req.standard,
    unitTitle: req.unitTitle || `Unit ${req.unitId}`,
    lessonTitle: req.lessonTitle,
    selectedTopics: effectiveChecklist,
    examGroup: req.category,
  });

  // STEP 5: Fetch ALL existing DB questions across sessions/batches for persistent duplicate & reverse checks
  onProgress?.(10, 'Fetching existing questions from database for duplicate & reverse-question prevention...');
  const fetchedDbQuestions = await fetchExistingDbQuestions({
    category: req.category,
    lessonTitle: req.lessonTitle,
    lessonId: req.lessonId,
    standard: req.standard,
    subject: req.subject,
    unitId: req.unitId,
    textbookId: req.textbookId,
  });
  const existingDbQuestions: ExistingDbQuestionRecord[] = Array.isArray(control?.extraExistingQuestions)
    ? [...fetchedDbQuestions, ...control.extraExistingQuestions]
    : fetchedDbQuestions;

  const acceptedQuestions: GeneratedMcqItem[] = Array.isArray(control?.initialAcceptedQuestions)
    ? [...control.initialAcceptedQuestions]
    : [];
  const coveredTopicsSet = new Set<string>();
  const rejectedSamples: Array<{ question: string; score: number; reasons: string[] }> = [];
  const rejectionDiagnostics: RejectedCandidateDiagnostic[] = [];
  const sessionRejectedCandidates: Array<{ question: string; correctAnswerText?: string; reason: string }> = [];
  const minQualityScore = Math.max(60, Math.min(95, Number(req.minQualityScore ?? 75)));

  const dist: DifficultyDistribution = {
    easy: req.difficultyDistribution?.easy ?? DEFAULT_DIFFICULTY_DISTRIBUTION.easy,
    moderate: req.difficultyDistribution?.moderate ?? DEFAULT_DIFFICULTY_DISTRIBUTION.moderate,
    difficult: req.difficultyDistribution?.difficult ?? DEFAULT_DIFFICULTY_DISTRIBUTION.difficult,
    advanced: req.difficultyDistribution?.advanced ?? DEFAULT_DIFFICULTY_DISTRIBUTION.advanced,
  };
  const distSum = Math.max(1, dist.easy + dist.moderate + dist.difficult + dist.advanced);
  const targetEasy = Math.round((dist.easy / distSum) * targetCount);
  const targetModerate = Math.round((dist.moderate / distSum) * targetCount);
  const targetDifficult = Math.round((dist.difficult / distSum) * targetCount);
  const targetAdvanced = Math.max(0, targetCount - targetEasy - targetModerate - targetDifficult);

  let totalAttemptedGenerated = 0;
  let totalDuplicatesDetected = 0;
  let exactDuplicatesDetected = 0;
  let semanticDuplicatesDetected = 0;
  let totalReverseQuestionsRejected = 0;
  let totalUnsupportedRejected = 0;
  let totalLowQualityRejected = 0;
  let totalInvalidDetected = 0;
  let totalInvalidOnlyDetected = 0;
  let totalInputChars = 0;
  let totalOutputChars = 0;
  let nemotronPromptTokens = 0;
  let nemotronCompletionTokens = 0;
  let nemotronTotalTokens = 0;
  let lastError: Error | null = null;

  const markTopicCovered = (topicStr: string | undefined, questionText: string) => {
    const qNorm = normalizeText(`${topicStr || ''} ${questionText}`);
    for (const checklistTopic of effectiveChecklist) {
      const tNorm = normalizeText(checklistTopic);
      if (!tNorm) continue;
      if (qNorm.includes(tNorm) || (topicStr && normalizeText(topicStr) === tNorm)) {
        coveredTopicsSet.add(checklistTopic);
      } else {
        const tWords = tNorm.split(' ').filter((w) => w.length >= 4);
        if (tWords.length > 0 && tWords.some((w) => qNorm.includes(w))) {
          coveredTopicsSet.add(checklistTopic);
        }
      }
    }
  };

  const systemPrompt = isTamil
    ? `TNPSC Group 1, Group 2/2A மற்றும் Group 4 தேர்வுகளுக்கு வினாத்தாள் வடிவமைக்கும் அனுபவம் வாய்ந்த மூத்த TNPSC வினாத்தாள் அமைப்பாளரும், சமச்சீர் கல்விப் பாடத்திட்ட நிபுணரும் ஆவீர்கள்.
கொடுக்கப்பட்ட சமச்சீர் கல்வி பாடநூல் பாட உள்ளடக்கம் மற்றும் வினாவில் குறிப்பிடப்பட்ட தேர்வு விவரங்கள் (தேர்வுக் குழு, வகுப்பு, பாடம், அலகு, பாடம், மொழி) ஆகியவற்றை மட்டுமே அடிப்படையாகக் கொண்டு, உண்மையான TNPSC போட்டித் தேர்வுத் தரத்திலான புதிய கொள்குறி வினாக்களை (MCQ) உருவாக்க வேண்டும்.

கண்டிப்பான விதிகள்:
1. ஆதார ஒழுக்கம்:
   - கொடுக்கப்பட்ட PDF உள்ளடக்கம் மட்டுமே உண்மைகளுக்கான ஒரே ஆதாரம். உண்மைகள், பாடநூல் குறிப்புகள் அல்லது பக்க எண்களைக் கற்பனையாக உருவாக்கக் கூடாது; ஒரு வினா உண்மையான TNPSC தேர்வில் இடம்பெற்றதாக ஒருபோதும் கூறக்கூடாது.
   - குறிப்பிட்ட வகுப்பு, பாடம், அலகு மற்றும் பாடத்திற்குள் மட்டுமே இருக்க வேண்டும். பிற பாடங்கள் அல்லது பாடத்திட்டத்திற்கு வெளியே உள்ள தகவல்களைப் பயன்படுத்தக் கூடாது.
   - கொடுக்கப்பட்ட உள்ளடக்கம் கேட்கப்பட்ட எண்ணிக்கையை ஆதரிக்கவில்லை என்றால், குறைவான வினாக்களை மட்டும் வழங்கி, காரணத்தை "shortageReport"-இல் குறிப்பிடவும். தரத்தைக் குறைத்தோ பலவீனமான வினாக்களால் எண்ணிக்கையை நிரப்பவோ கூடாது.
2. தேர்வு நிலைப் பொருத்தம் (வினாவில் குறிப்பிடப்பட்ட தேர்வுக் குழுவிற்கு ஏற்ப):
   - Group 1: உயர்நிலைக் கருத்துப் புரிதல், பகுப்பாய்வு மற்றும் பயன்பாட்டு வினாக்கள்; பல கூற்று, கூற்று-காரணம், விளக்கப் பகுப்பாய்வு வடிவங்கள்.
   - Group 2 / 2A: வலுவான கருத்துப் புரிதல் மற்றும் பயன்பாட்டு வினாக்கள்; கூற்று அடிப்படையிலான மற்றும் பகுப்பாய்வு வடிவங்கள்.
   - Group 4: தெளிவான உண்மை அறிவு மற்றும் அடிப்படைக் கருத்து வினாக்கள், பொருத்தமான போட்டித் தேர்வு நிலையில்.
   - அனைத்து வினாக்களையும் கடினமாக்கக் கூடாது; வினாவில் கேட்கப்பட்ட கடினநிலைப் பங்கீட்டைச் சரியாகப் பின்பற்றவும்.
3. வினாத் தரம்:
   - ஒவ்வொரு வினாவும் ஒரு பொருளுள்ள கருத்தை (வரையறை, தத்துவம், சூத்திரம் மற்றும் SI அலகு, மாற்றல், பயன்பாடு, ஒப்பீடு, காரணம்-விளைவு, வகைப்படுத்தல், காலவரிசை அல்லது முக்கிய உண்மை) சோதிக்க வேண்டும்.
   - தெளிவான, ஐயமற்ற, தனித்து நிற்கும் தேர்வு நடை; வினா "?" உடன் முடிய வேண்டும்.
   - பாடநூல் / அலகு / பாடம் சார்ந்த அறிமுகச் சொற்றொடர்கள் முற்றிலும் தடை (கடுமையான நிராகரிப்பு விதி):
     - "பாடநூலின்படி", "இப்பாடத்தில்", "அலகு 1-இன்படி", "கொடுக்கப்பட்ட பாடத்தில்", "பாடநூலின் தகவல்களின்படி" போன்ற சொற்றொடர்களை வினாவில் ஒருபோதும் பயன்படுத்தக் கூடாது. ஆதார விவரங்களை "explanation", "syllabusReference", "sourcePage" ஆகியவற்றில் மட்டும் தெரிவிக்கவும்.
   - ஒரே மாதிரியான வினா வகைகளைத் தவிர்த்து, தொகுப்பில் பல்வேறு வடிவங்களைச் சமநிலையுடன் பயன்படுத்தவும் (கருத்து, உண்மை, பகுப்பாய்வு, பயன்பாடு, கூற்று I & II, பல கூற்று, சரியான/தவறான கூற்று, பொருத்துக, கூற்று-காரணம், காலவரிசை, வகைப்படுத்தல், காரணம்-விளைவு, பாடத்திற்கு ஏற்ற இடத்தில் எண்ணியல்). பாடத்திற்குப் பொருந்தாத வடிவங்களை வலுக்கட்டாயமாகப் பயன்படுத்தக் கூடாது.
   - அற்பமான, செயற்கையான, நிரப்பு வினாக்களோ "இப்பாடத்தில் என்ன கூறப்பட்டுள்ளது" போன்ற பாடநூல் சார்ந்த வினாக்களோ கூடாது.
4. விடைகள்:
   - "options"-இல் சரியாக நான்கு தனித்துவமான, நம்பகமான விடைகள் (A, B, C, D), ஒரே இலக்கண வடிவில்.
   - ஒரே ஒரு சரியான விடை மட்டுமே; "correctAnswer" என்பது அதன் 0 அடிப்படை எண் (0, 1, 2 அல்லது 3).
   - தவறான விடைகள் பாடத்திட்டம் சார்ந்ததாகவும் நம்பத்தகுந்ததாகவும் இருக்க வேண்டும் (ஒத்த சொற்கள், தவறான அலகுகள், தேதிகள், இடங்கள், நபர்கள் போன்ற பொதுவான குழப்பங்கள்); வெளிப்படையாகத் தவறானவை, நகல்கள் அல்லது இரண்டாவது சரியான விடை இருக்கக் கூடாது. இலக்கண அல்லது நீளக் குறிப்புகள் விடையைக் காட்டக் கூடாது.
5. விளக்கம்:
   - ஒவ்வொரு வினாவிற்கும் தனிப்பட்ட, துல்லியமான விளக்கம் கட்டாயம்: சரியான விடை ஏன் சரி, அதன் கருத்து யாது என்பதை விளக்க வேண்டும்.
   - "incorrectOptionReasons"-இல் தவறான ஒவ்வொரு விடையும் ஏன் தவறு என்பதைச் சுருக்கமாகக் குறிப்பிடவும்.
   - "syllabusReference" ஆதாரப் பாடநூல் விதி அல்லது உண்மையைக் கூற வேண்டும்; "sourcePage" என்பது [PDF Page N] குறியீட்டில் உள்ள சரியான முழு எண்ணாக இருக்க வேண்டும். இரண்டையும் கற்பனையாக உருவாக்கக் கூடாது.
6. நகல் மற்றும் எதிர்மாறு வினாக்கள் தடை:
   - வினாவில் வழங்கப்பட்ட ஏற்கனவே உள்ள, ஏற்கனவே உள்ளடக்கப்பட்ட அல்லது நிராகரிக்கப்பட்ட வினாக்களை மீண்டும், மாற்றி எழுதியோ, அல்லது எதிர்மாறு வினாவாகவோ உருவாக்கக் கூடாது (எ.கா. "நீளத்தின் SI அலகு -> மீட்டர்" என்பதிலிருந்து "மீட்டர் எந்த அளவுக்குப் பயன்படும் -> நீளம்" என்ற வினா வரக்கூடாது).
   - பெயர்கள், தேதிகள் அல்லது எண்களை மாற்றுவது நகலாகாது; ஒவ்வொரு வினாவையும் எழுதும் முன் அதன் அடிப்படைக் கருத்தை வழங்கப்பட்ட பட்டியலுடன் ஒப்பிடவும்.
7. மொழி:
   - வினாவில் கேட்கப்பட்ட மொழியில் மட்டும் எழுதவும். ஆங்கிலம்: துல்லியமான தேர்வு ஆங்கிலம். தமிழ்: இயல்பான, இலக்கணச் சரியான அறிவியல் தமிழ்; இயந்திர மொழிபெயர்ப்பு கூடாது. தேவையின்றி மொழிகளைக் கலக்கக் கூடாது.
8. ஒவ்வொரு வினாவையும் வழங்கும் முன் சுயச் சோதனை: பாடத்திட்டத்திற்குள் உள்ளதா? ஆதாரத்தால் ஆதரிக்கப்படுகிறதா? தேர்வு நிலைக்குப் பொருத்தமா? ஒரே தெளிவான விடையா? நான்கு விடைகளும் செல்லுபடியா? விளக்கம் துல்லியமா? ஏற்கனவே உள்ள வினாக்களிலிருந்து வேறுபடுகிறதா? தோல்வியடையும் வினாவை நீக்கவும்.
9. வெளியீடு: செல்லுபடியான JSON மட்டும்; Markdown குறியீடுகள், கூடுதல் விளக்கங்கள் அல்லது வரையறுக்கப்பட்ட புலங்களுக்கு அப்பாற்பட்ட புலங்கள் கூடாது.
JSON வடிவம்: { "questions": [ { "question": "...", "options": ["...","...","...","..."], "correctAnswer": 0, "explanation": "...", "incorrectOptionReasons": { "B": "...", "C": "...", "D": "..." }, "syllabusReference": "...", "difficulty": "Moderate", "questionType": "Analytical", "topic": "...", "sourcePage": 12 } ] }`
    : `Permanent skill active: TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL (TNPSC Ultimate Textbook Intelligence & MCQ Generation Skill) for NVIDIA Nemotron 3 Ultra.
You are a senior TNPSC examination question paper setter and Samacheer Kalvi curriculum expert with years of experience setting papers for TNPSC Group 1, Group 2/2A and Group 4.

Generate original, academically accurate, syllabus-bound TNPSC-standard multiple-choice questions using ONLY the supplied Samacheer Kalvi textbook lesson content and the examination details given in the request (examination group, standard, subject, unit, lesson, language).
QUESTION-FIRST ONLY: SOURCE MATERIAL -> CONCEPT IDENTIFICATION -> QUESTION CONSTRUCTION -> 4 OPTIONS -> ANSWER VERIFICATION -> EXPLANATION -> QUALITY VALIDATION. Never answer-first. Never reverse/copy textbook answers into questions. Read book-back/in-text exercise concepts but do not copy or superficially reword them.

1. SOURCE DISCIPLINE (HARD RULES):
   - The supplied PDF content is the only permitted source of facts. Never invent facts, textbook references or page numbers, and never claim a question appeared in an actual TNPSC paper.
   - Stay strictly inside the given standard, subject, unit and lesson. Do not import content from other lessons or from outside the syllabus.
   - If the excerpt cannot support the requested count, return fewer questions and add "shortageReport" explaining what is missing. Never pad the count with weak questions.

2. EXAM-LEVEL CALIBRATION (match the examination group given in the request):
   - Group 1: higher-order conceptual, analytical and application questions; multi-statement, assertion-reason and interpretation formats.
   - Group 2 / 2A: strong conceptual and application questions; statement-based and analytical formats.
   - Group 4: clear factual and fundamental conceptual questions at standard competitive difficulty.
   - Do not make every question hard; follow the requested difficulty distribution exactly.

3. QUESTION QUALITY:
   - Every question must test a meaningful concept (definition, principle, formula and SI unit, conversion, application, comparison, cause-and-effect, classification, chronology or high-value fact).
   - Clear, unambiguous, standalone wording; the stem must end with "?".
   - ZERO TEXTBOOK / UNIT / LESSON META-PHRASES (HARD REJECTION RULE):
     - NEVER write "According to Unit 1...", "Based on Lesson 1...", "In the textbook...", "From the textbook...", "As described in the chapter...", or "From the given passage...". Put source details only in "explanation", "syllabusReference" and "sourcePage".
   - Vary question types across the batch (conceptual, factual, analytical, application, Statement I & II, multiple statements, correct/incorrect statements, match the following, assertion-reason, chronological order, classification, cause-and-effect, numerical where the subject allows). Use only formats that suit the subject; never force a format.
   - No trivial, artificial, filler or "what does this lesson say" questions.

4. OPTIONS:
   - Exactly four distinct, plausible options in "options": [A, B, C, D], parallel in structure and detail.
   - Exactly one correct answer; "correctAnswer" is its 0-based index (0, 1, 2 or 3).
   - Distractors must be syllabus-relevant and believable: common confusions (similar terms, wrong units, dates, places, persons), never obvious throwaways, duplicates, or a second defensible answer. No grammatical or length clues.

5. EXPLANATION:
   - Mandatory, question-specific "explanation" stating why the correct answer is right and the concept behind it.
   - "incorrectOptionReasons" must briefly explain why each wrong option is wrong.
   - "syllabusReference" states the supporting textbook rule or fact; "sourcePage" must be the exact integer from the [PDF Page N] marker. Never fabricate either.

6. STRICT ANTI-DUPLICATE & ANTI-INVERSION:
   - Do not repeat, paraphrase or reverse-generate from any existing, already-covered or rejected question supplied in the request (e.g., "SI unit of length -> Metre" must NEVER spawn "Which quantity uses metre -> Length").
   - Changing names, dates or numbers does not make a repeated concept acceptable. Compare the underlying concept against the supplied list before writing each question.

7. LANGUAGE:
   - Write only in the requested language. English: precise examination-standard English. Tamil: natural academic Tamil with correct subject terminology, never machine-translated. Do not mix languages unnecessarily.

8. SELF-CHECK EACH QUESTION BEFORE RETURNING IT: in-syllabus? source-supported? correct exam level? one unambiguous answer? all four options valid? explanation accurate and specific? different from existing questions? Drop any question that fails a check.

9. OUTPUT: valid JSON only, no Markdown fences, no commentary, no fields beyond the schema.
JSON schema:
{ "questions": [ { "question": "...", "options": ["...","...","...","..."], "correctAnswer": 0, "explanation": "...", "incorrectOptionReasons": { "B": "...", "C": "...", "D": "..." }, "syllabusReference": "...", "topic": "...", "sourcePage": 5, "difficulty": "Moderate", "questionType": "Conceptual" } ] }`;

  // Controlled model-compatible sub-batch generation:
  // - Gemini: default 10 per batch (with thinkingBudget=0, ~4-10s/batch; configurable up to 20)
  // - Nemotron: default 5 per batch (proven <120s inside 165s breaker; supports controlled wave concurrency)
  // - Ollama: default 10 per batch
  // Automatically halves on truncation/timeout without losing completed batches.
  const configuredMaxRecovery = Number(process.env.MCQ_MAX_RECOVERY_ATTEMPTS);
  const maxRecoverySteps =
    Number.isFinite(configuredMaxRecovery) && configuredMaxRecovery >= 2
      ? Math.min(15, Math.floor(configuredMaxRecovery))
      : 10;
  const configuredSubBatchSize = Number(req.subBatchSize ?? process.env.MCQ_SUB_BATCH_SIZE);
  const defaultGeminiSubBatch =
    Number.isFinite(configuredSubBatchSize) && configuredSubBatchSize >= 1
      ? Math.min(20, Math.max(1, Math.floor(configuredSubBatchSize)))
      : Math.min(10, targetCount);
  const defaultNemotronSubBatch =
    Number.isFinite(configuredSubBatchSize) && configuredSubBatchSize >= 1
      ? Math.min(10, Math.max(1, Math.floor(configuredSubBatchSize)))
      : Math.min(5, targetCount);
  let batchSize =
    req.provider === 'gemini'
      ? Math.min(defaultGeminiSubBatch, targetCount)
      : req.provider === 'nemotron'
      ? Math.min(defaultNemotronSubBatch, targetCount)
      : Math.min(Number.isFinite(configuredSubBatchSize) && configuredSubBatchSize >= 1 ? Math.min(20, Math.floor(configuredSubBatchSize)) : 10, targetCount);
  const initialTotalBatches = Math.max(1, Math.ceil(targetCount / Math.max(1, batchSize)));
  let attempts = 0;
  let completedSubBatches = Math.floor(acceptedQuestions.length / Math.max(1, batchSize));
  let successfulBatchesCount = completedSubBatches;
  let failedBatchesCount = 0;
  let rateLimitEncountered = false;
  let replacementGeneratedCount = 0;
  let consecutiveZeroYieldAttempts = 0;
  let lastFinishReason = 'UNKNOWN';
  let lastHttpStatus = 200;
  let lastModelUsed =
    req.modelId ||
    (req.provider === 'gemini'
      ? 'gemini-3.5-flash'
      : req.provider === 'ollama'
      ? process.env.OLLAMA_MODEL || 'qwen3:8b'
      : req.provider === 'nemotron'
      ? getNvidiaModel()
      : 'claude');
  const maxAttempts = Math.min(
    80,
    Math.max(initialTotalBatches * 3 + maxRecoverySteps, initialTotalBatches + 20)
  );
  const generationStartedAt = Date.now();

  // Seed coveredTopicsSet from any checkpoint-resumed accepted questions so resumed batches don't repeat them
  for (const prevQ of acceptedQuestions) {
    markTopicCovered(prevQ.topic, prevQ.question);
  }
  const configuredMaxDuration = Number(process.env.MCQ_GENERATION_MAX_DURATION_MS);
  const maxTotalDurationMs =
    control?.maxTotalDurationMs ??
    (Number.isFinite(configuredMaxDuration) && configuredMaxDuration >= 30_000
      ? configuredMaxDuration
      : Math.min(1_800_000, Math.max(360_000, targetCount * 18_000)));

  const heartbeatIntervalMs =
    typeof control?.heartbeatIntervalMs === 'number' && control.heartbeatIntervalMs >= 1_000
      ? control.heartbeatIntervalMs
      : 15_000;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  if (control?.onHeartbeat) {
    heartbeatTimer = setInterval(() => {
      try {
        control.onHeartbeat?.({
          elapsedMs: Date.now() - generationStartedAt,
          generatedCount: acceptedQuestions.length,
          targetCount,
          attempt: attempts,
          timestamp: new Date().toISOString(),
        });
      } catch {
        // Never allow heartbeat callback to disrupt generation
      }
    }, heartbeatIntervalMs);
    if (typeof (heartbeatTimer as any).unref === 'function') {
      (heartbeatTimer as any).unref();
    }
  }

  try {
  while (acceptedQuestions.length < targetCount && attempts < maxAttempts) {
    if (control?.shouldCancel?.()) {
      throw new Error('MCQ generation cancelled by administrator.');
    }
    if (Date.now() - generationStartedAt > maxTotalDurationMs) {
      if (acceptedQuestions.length > 0) {
        console.warn(
          `[MCQ Generation] Overall timeout (${maxTotalDurationMs}ms) reached with ${acceptedQuestions.length}/${targetCount} verified MCQs; finalizing partial batch.`
        );
        break;
      }
      const provKey = String(req.provider || 'claude').trim().toLowerCase();
      const provDisplay =
        provKey === 'nemotron'
          ? 'NVIDIA Nemotron 3 Ultra'
          : provKey === 'ollama'
          ? 'Ollama Local AI'
          : provKey === 'gemini'
          ? 'Google Gemini AI'
          : provKey === 'openai'
          ? 'OpenAI'
          : 'Anthropic Claude AI';
      const timeoutErr: any = new Error(
        `${provDisplay} MCQ generation timed out after ${Math.round(maxTotalDurationMs / 1000)}s with 0 generated questions. Click Retry Failed Stage to retry.`
      );
      timeoutErr.statusCode = 504;
      timeoutErr.provider = provKey;
      timeoutErr.modelUsed = lastModelUsed;
      timeoutErr.endpoint =
        provKey === 'nemotron'
          ? `${getNvidiaBaseUrl().replace(/\/+$/, '')}/chat/completions`
          : provKey === 'ollama'
          ? `${getOllamaBaseUrl().replace(/\/+$/, '')}/api/chat`
          : undefined;
      timeoutErr.errorType =
        provKey === 'nemotron'
          ? 'NEMOTRON_TIMEOUT'
          : provKey === 'ollama'
          ? 'OLLAMA_TIMEOUT'
          : provKey === 'gemini'
          ? 'GEMINI_TIMEOUT'
          : 'AI_TIMEOUT';
      throw timeoutErr;
    }

    attempts++;
    const recoveryStep = Math.min(maxRecoverySteps, consecutiveZeroYieldAttempts + 1);
    const needed = targetCount - acceptedQuestions.length;
    // Adaptive sub-batching: use model-compatible batchSize, stepping down only on repeated recovery steps
    // (min 5 for Gemini, min 3 for Nemotron) while preserving all already-accepted questions.
    const minRecoveryFloor = req.provider === 'gemini' ? Math.min(batchSize, 5) : 3;
    const effectiveBatchCap =
      recoveryStep >= 5
        ? Math.min(batchSize, minRecoveryFloor)
        : recoveryStep >= 3
        ? Math.max(minRecoveryFloor, Math.min(batchSize, Math.ceil(batchSize / 2)))
        : batchSize;
    const baseBatchCount = Math.max(1, Math.min(effectiveBatchCap, needed));
    // For local 8B models (Ollama) recovering from duplicates/rejections, request a small surplus pool
    // so top-up attempts produce fresh candidates instead of repeating the single highest-probability fact.
    const currentBatchCount =
      req.provider === 'ollama' && recoveryStep >= 2 && needed <= 3
        ? Math.min(5, Math.max(needed + 2, 3))
        : baseBatchCount;
    const displayBatchNum = Math.min(initialTotalBatches, completedSubBatches + 1);
    const estTotalBatches = initialTotalBatches;
    const isTopUpBatch = attempts > initialTotalBatches;

    const progressPct = Math.min(88, Math.round(20 + (acceptedQuestions.length / targetCount) * 65));
    const milestoneMsg =
      recoveryStep > 1
        ? `Recovery Attempt ${recoveryStep}/${maxRecoverySteps} (Batch ${displayBatchNum}/${estTotalBatches}): Requesting ${currentBatchCount} missing MCQs (${acceptedQuestions.length}/${targetCount} verified, ${needed} missing)`
        : isTopUpBatch
        ? `Top-up Sub-Batch ${attempts} (Batch ${displayBatchNum}/${estTotalBatches}): Requesting ${currentBatchCount} missing MCQs (${acceptedQuestions.length}/${targetCount} verified, ${needed} missing)`
        : `Batch ${displayBatchNum}/${estTotalBatches}: Requesting ${currentBatchCount} MCQs (${acceptedQuestions.length}/${targetCount} verified)`;
    onProgress?.(progressPct, milestoneMsg);
    control?.onBatchProgress?.({
      batchNumber: displayBatchNum,
      totalBatches: estTotalBatches,
      completedBatches: successfulBatchesCount,
      failedBatches: failedBatchesCount,
      subBatchSize: batchSize,
      requestedCount: targetCount,
      generatedCount: acceptedQuestions.length,
      candidateCount: totalAttemptedGenerated,
      rejectedCount: totalInvalidDetected + totalDuplicatesDetected,
      exactDuplicatesCount: exactDuplicatesDetected,
      semanticDuplicatesCount: semanticDuplicatesDetected,
      reverseDuplicatesCount: totalReverseQuestionsRejected,
      invalidOnlyCount: totalInvalidOnlyDetected,
      lowQualityCount: totalLowQualityRejected,
      missingCount: needed,
      replacementCount: replacementGeneratedCount,
      retryAttempt: recoveryStep > 1 ? recoveryStep : 0,
      finishReason: lastFinishReason,
      httpStatus: lastHttpStatus,
      modelUsed: lastModelUsed,
      progressPct,
      milestone: milestoneMsg,
      apiStatus: recoveryStep > 1 ? 'retrying' : 'submitting',
      jsonStatus: 'pending',
      validationStatus: acceptedQuestions.length >= targetCount ? 'passed' : 'pending',
    });

    const uncoveredTopics = effectiveChecklist.filter((t) => !coveredTopicsSet.has(t));
    const priorityTopics = uncoveredTopics.length > 0 ? uncoveredTopics : effectiveChecklist;

    // Build exclusion index once per wave (accepted + prior rejected candidates + existing DB lesson questions)
    const seenSampleKeys = new Set<string>();
    const alreadyUsedSamples: string[] = [];
    let exclusionChars = 0;
    const MAX_EXCLUSION_CHARS = 9500;
    const pushExclusionSample = (qText?: string, ans?: string) => {
      if (alreadyUsedSamples.length >= 180 || exclusionChars >= MAX_EXCLUSION_CHARS) return;
      const key = normalizeText(qText || '').slice(0, 80);
      if (!key || seenSampleKeys.has(key)) return;
      seenSampleKeys.add(key);
      const line = `- ${String(qText || '').replace(/\s+/g, ' ').trim().slice(0, 95)}${ans ? ` [Ans: ${String(ans).replace(/\s+/g, ' ').trim().slice(0, 32)}]` : ''}`;
      alreadyUsedSamples.push(line);
      exclusionChars += line.length + 1;
    };

    for (const q of acceptedQuestions.slice(-30)) {
      pushExclusionSample(q.question, q.correctAnswerText);
    }
    for (const r of sessionRejectedCandidates.slice(-30)) {
      pushExclusionSample(r.question, r.correctAnswerText);
    }
    for (const q of existingDbQuestions) {
      pushExclusionSample(q.question, q.correctAnswerText);
    }

    const recoveryDirective =
      recoveryStep >= 4
        ? `\nCRITICAL RECOVERY DIRECTIVE (Attempt ${recoveryStep}/${maxRecoverySteps}):
- Return STRICTLY valid JSON starting with { "questions": [ and ending with ] }. NO markdown fences, NO prose outside JSON.
- You MUST generate ${currentBatchCount} brand-new, distinct TNPSC questions strictly grounded in the source textbook excerpt.
- Explore UNUSED question formats from the textbook facts: Statement-Based (I & II), Assertion-Reason, Match the Following, Cause-and-Effect, Practical Application, Classification, and Conceptual Comparison.
- Every question stem MUST end with "?", have 4 distinct options, a valid correctAnswer index (0, 1, 2, or 3), and a factual explanation >= 30 characters grounded in the PDF.\n`
        : '';

    const buildWaveSlotPrompt = (slotCount: number, slotAttemptIndex: number) => {
      const slotCoveragePlan = buildConceptCoveragePlan(
        req.textbookContent,
        [
          ...existingDbQuestions,
          ...acceptedQuestions.map((x) => ({ question: x.question, correctAnswerText: x.correctAnswerText })),
        ],
        priorityTopics,
        slotAttemptIndex,
        10000
      );
      const slotPriorityTopics =
        slotCoveragePlan.priorityConcepts.length > 0 ? slotCoveragePlan.priorityConcepts : priorityTopics;
      const slotPrompt = `
TNPSC Examination: ${req.category.toUpperCase()}
Standard: ${req.standard}th Standard
Subject: ${req.subject}${req.textbookSubject && req.textbookSubject !== req.subject ? ` (textbook subject: ${req.textbookSubject})` : ''}
Term: ${req.term || 'Not applicable'}
Volume: ${req.volume || 'Not applicable'}
Unit: ${req.unitId} (${req.unitTitle || 'General'})
Lesson: ${req.lessonTitle}${req.lessonNumber ? ` (Lesson ${req.lessonNumber})` : ''}
Textbook: ${req.textbookName || req.sourcePdf || 'Processed PDF'}
Source pages: ${req.sourcePages && req.sourcePages.length > 0 ? req.sourcePages.join(', ') : 'Indexed lesson pages'}
Language: ${req.language.toUpperCase()}
Difficulty Preference: ${req.difficulty}
Target Difficulty Distribution across full set (${targetCount} questions): Easy=${targetEasy} (${dist.easy}%), Moderate=${targetModerate} (${dist.moderate}%), Difficult=${targetDifficult} (${dist.difficult}%), Advanced=${targetAdvanced} (${dist.advanced}%)
Requested Question Count for this batch: ${slotCount}

TOPIC & CONCEPT COVERAGE CHECKLIST (prioritize these UNCOVERED concepts from the lesson — ${slotCoveragePlan.summary.conceptsCovered}/${slotCoveragePlan.summary.totalConcepts} concepts covered so far):
${slotPriorityTopics.map((t, i) => `${i + 1}. ${t}`).join('\n')}

${buildSharedSkillIntelligenceBlock(lessonIntelligence, Math.max(1, slotAttemptIndex + 1), isTamil ? 'tamil' : 'english')}

REQUIRED QUESTION FORMAT VARIATION FOR THIS BATCH (distribute across these styles — do NOT repeat the same fact in different wording):
${slotCoveragePlan.requiredStyles.map((s, i) => `${i + 1}. ${s}`).join('\n')}
${
  alreadyUsedSamples.length > 0
    ? `\nALREADY COVERED QUESTIONS & ANSWERS (STRICTLY DO NOT REPEAT, PARAPHRASE, OR REVERSE-GENERATE FROM THESE ANSWERS):\n${alreadyUsedSamples.join('\n')}\n`
    : ''
}
${
  rejectedSamples.length > 0 || sessionRejectedCandidates.length > 0
    ? `\nPREVIOUSLY REJECTED QUESTIONS & FEEDBACK IN THIS SESSION (NEVER REPEAT OR REPHRASE THESE):\n${sessionRejectedCandidates
        .slice(-10)
        .map((r) => `- REJECTED: "${r.question.slice(0, 100)}"${r.correctAnswerText ? ` [Ans: ${r.correctAnswerText.slice(0, 32)}]` : ''} -> ${r.reason.slice(0, 140)}`)
        .join('\n')}${
        rejectedSamples.length > 0
          ? `\n${rejectedSamples
              .slice(-6)
              .map((r) => `- Score ${r.score}/100: ${r.reasons.join('; ')}`)
              .join('\n')}`
          : ''
      }\n`
    : ''
}${recoveryDirective}
SOURCE TEXTBOOK PDF CONTENT (the ONLY permitted factual source — least-covered lesson sections prioritized):
"""
${slotCoveragePlan.focusedExcerpt}
"""

Generate exactly ${slotCount} distinct, PDF-verified TNPSC MCQs using the scientific/subject facts above, systematically covering untouched concepts, analytical angles, applications, comparisons, and priority topics in the checklist.
CRITICAL QUALITY RULES:
- STANDALONE EXAM STEMS ONLY: Every "question" MUST read like a real TNPSC exam paper question. NEVER include phrases referencing the book such as "in the textbook", "according to the textbook", "based on the textbook", "as per the textbook", "textbook description", "Points to Remember", "evaluation section", "ICT activity", "open-ended questions", "in this lesson", or "in this unit" inside the "question" text (put source/page info ONLY in "explanation" / "sourcePage").${req.language === 'tamil' ? ' (தமிழ் வினாவில் "பாடநூலின்படி", "இப்பாடத்தில்" போன்ற சொற்றொடர்களைத் தவிர்க்கவும்.)' : ''}
- NEVER repeat or paraphrase any already-covered question, and NEVER reverse a previous answer into a new question. Include the exact integer "sourcePage" from the [PDF Page N] marker for each question.
Respond strictly in JSON:
{
  "questions": [
    {
      "question": "Standalone TNPSC exam question without mentioning 'textbook', 'unit', 'lesson', or 'section'?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswer": 0,
      "explanation": "Concise explanation directly supported by the PDF.",
      "difficulty": "Medium",
      "topic": "${priorityTopics[0] || req.topic || req.lessonTitle}",
      "sourcePage": ${req.sourcePages?.[0] ?? pdfPassages[0]?.pageNumber ?? 1}
    }
  ]
}`;
      return slotPrompt;
    };

    // Controlled parallel wave dispatch for multi-batch Nemotron (up to 3 concurrent slots) and Gemini (up to 2)
    // on distinct textbook concept windows when recoveryStep === 1 and no 429 rate-limit was observed.
    const maxWaveSlots =
      recoveryStep > 1 || rateLimitEncountered || needed <= currentBatchCount
        ? 1
        : req.provider === 'nemotron'
        ? Math.min(3, Math.ceil(needed / Math.max(1, currentBatchCount)))
        : req.provider === 'gemini'
        ? Math.min(2, Math.ceil(needed / Math.max(1, currentBatchCount)))
        : 1;
    const slotCounts: number[] = [];
    let assignRem = needed;
    for (let s = 0; s < maxWaveSlots && assignRem > 0; s++) {
      const sc = Math.min(currentBatchCount, assignRem);
      if (sc > 0) {
        slotCounts.push(sc);
        assignRem -= sc;
      }
    }
    if (slotCounts.length === 0) slotCounts.push(currentBatchCount);

    const aiProvider = AIProviderFactory.getProvider(req.provider || 'claude');
    const resolvedProviderName = (req.provider || 'claude').toLowerCase();
    const attemptRequestId = `req_${resolvedProviderName}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const attemptExecTimestamp = new Date().toISOString();
    const attemptEndpoint =
      resolvedProviderName === 'ollama'
        ? `${getOllamaBaseUrl().replace(/\/+$/, '')}/api/chat`
        : resolvedProviderName === 'nemotron'
        ? `${getNvidiaBaseUrl().replace(/\/+$/, '')}/chat/completions`
        : resolvedProviderName === 'gemini'
        ? 'https://generativelanguage.googleapis.com'
        : aiProvider.name;
    const attemptStart = Date.now();
    let attemptMeta: GeminiResponseMetadata | null = null;
    let salvagedFromTruncation = false;
    let rawList: any[] = [];
    const acceptedBeforeAttempt = acceptedQuestions.length;
    const rejectedBeforeAttempt = totalInvalidDetected + totalDuplicatesDetected;

    try {
      // On Recovery Step 4+, drop strict responseSchema constraint in case schema serialization caused empty output
      const useResponseSchema = req.provider === 'gemini' && recoveryStep < 4;
      const attemptTemperature =
        req.provider === 'ollama'
          ? Math.min(0.75, 0.25 + Math.max(0, recoveryStep - 1) * 0.12)
          : recoveryStep >= 4
          ? 0.35
          : 0.2;

      const envTimeoutMs = Number(process.env.GEMINI_REQUEST_TIMEOUT_MS);
      const perCallTimeoutMs =
        req.provider === 'ollama'
          ? 120_000
          : req.provider === 'nemotron'
          ? getNvidiaTimeoutMs()
          : getModelAwareGeminiTimeoutMs(
              lastModelUsed,
              Number.isFinite(envTimeoutMs) && envTimeoutMs >= 5_000 ? envTimeoutMs : undefined
            );

      const executeWaveSlot = async (slotCount: number, slotIndex: number) => {
        const slotPrompt = buildWaveSlotPrompt(slotCount, (attempts - 1) + slotIndex);
        totalInputChars += slotPrompt.length + systemPrompt.length;
        const slotMaxTokens =
          req.provider === 'gemini'
            ? slotCount >= 12
              ? 24576
              : 16384
            : req.provider === 'nemotron'
            ? slotCount >= 8
              ? 16384
              : 12288
            : 4096;

        if (req.provider === 'gemini' && aiProvider instanceof GeminiProviderService) {
          const rawRes = await aiProvider.generateTextWithMetadata(slotPrompt, {
            systemPrompt,
            temperature: attemptTemperature,
            maxTokens: slotMaxTokens,
            responseFormat: 'json',
            timeoutMs: perCallTimeoutMs,
            signal: (control as any)?.signal,
            ...(useResponseSchema ? { responseSchema: MCQ_RESPONSE_SCHEMA } : {}),
          });
          totalOutputChars += rawRes.text.length;
          const parsedPayload = parseGeminiMcqPayload(rawRes.text, rawRes.metadata.finishReason);
          if (parsedPayload.parseWarning) {
            console.warn(`[MCQ Generation] ${parsedPayload.parseWarning}`);
          }
          return {
            items: parsedPayload.items,
            salvagedFromTruncation: parsedPayload.salvagedFromTruncation,
            meta: rawRes.metadata,
          };
        }

        const response = await aiProvider.generateJson<any>(slotPrompt, {
          systemPrompt,
          modelOverride: req.modelId || undefined,
          temperature: attemptTemperature,
          maxTokens: slotMaxTokens,
          responseFormat: 'json',
          timeoutMs: perCallTimeoutMs,
          signal: (control as any)?.signal,
          ...(useResponseSchema ? { responseSchema: MCQ_RESPONSE_SCHEMA } : {}),
        });
        totalOutputChars += JSON.stringify(response || '').length;
        if (resolvedProviderName === 'nemotron') {
          const nemMeta = NemotronService.getLastExecutionMeta();
          if (nemMeta?.usage) {
            nemotronPromptTokens += nemMeta.usage.promptTokens;
            nemotronCompletionTokens += nemMeta.usage.completionTokens;
            nemotronTotalTokens += nemMeta.usage.totalTokens;
          }
          if (nemMeta?.model) lastModelUsed = nemMeta.model;
        }
        const items = Array.isArray(response?.questions)
          ? response.questions
          : Array.isArray(response)
          ? response
          : [];
        return {
          items,
          salvagedFromTruncation: false,
          meta: null as GeminiResponseMetadata | null,
        };
      };

      if (slotCounts.length === 1) {
        const single = await executeWaveSlot(slotCounts[0], 0);
        rawList = single.items;
        salvagedFromTruncation = single.salvagedFromTruncation;
        if (single.meta) {
          attemptMeta = single.meta;
          lastFinishReason = single.meta.finishReason;
          lastHttpStatus = single.meta.httpStatus;
          lastModelUsed = single.meta.modelName;
        }
      } else {
        const settled = await Promise.allSettled(slotCounts.map((sc, sIdx) => executeWaveSlot(sc, sIdx)));
        if (slotCounts.length > 1) {
          attempts += slotCounts.length - 1;
        }
        let firstRejection: any = null;
        for (const outcome of settled) {
          if (outcome.status === 'fulfilled') {
            rawList.push(...outcome.value.items);
            if (outcome.value.salvagedFromTruncation) salvagedFromTruncation = true;
            if (outcome.value.meta) {
              attemptMeta = outcome.value.meta;
              lastFinishReason = outcome.value.meta.finishReason;
              lastHttpStatus = outcome.value.meta.httpStatus;
              lastModelUsed = outcome.value.meta.modelName;
            }
          } else {
            failedBatchesCount++;
            if (!firstRejection) firstRejection = outcome.reason;
            if (Number(outcome.reason?.statusCode || outcome.reason?.status) === 429 || /429|rate limit/i.test(String(outcome.reason?.message || ''))) {
              rateLimitEncountered = true;
            }
          }
        }
        if (rawList.length === 0 && firstRejection) {
          throw firstRejection;
        }
      }

      totalAttemptedGenerated += rawList.length;

      // On final recovery step (step 5), allow slightly relaxed non-critical style threshold (min 72)
      // while STILL strictly enforcing textbook grounding, 4 unique options, answer accuracy, and zero duplicates.
      const effectiveMinScore = recoveryStep >= 5 ? Math.min(minQualityScore, 72) : minQualityScore;

      const recordRejectionDiagnostic = (diag: RejectedCandidateDiagnostic) => {
        if (rejectionDiagnostics.length < 100) {
          rejectionDiagnostics.push(diag);
        }
        console.warn('[MCQRejectionDiagnostic]', JSON.stringify(diag));
      };

      for (const item of rawList) {
        if (acceptedQuestions.length >= targetCount) break;

        const val = validateMcqItem({
          ...item,
          category: req.category,
          standard: req.standard,
          subject: req.subject,
          unitId: req.unitId,
          lessonTitle: req.lessonTitle,
          lessonId: req.lessonId,
          language: req.language,
          textbookId: req.textbookId,
        });

        if (!val.valid || !val.question) {
          totalInvalidDetected++;
          totalInvalidOnlyDetected++;
          const origQ = String(item?.question || item?.question_text || '');
          sessionRejectedCandidates.push({ question: origQ, reason: val.reason || 'INVALID_FORMAT' });
          recordRejectionDiagnostic({
            originalQuestion: origQ.slice(0, 220),
            normalizedQuestion: normalizeText(origQ),
            duplicateQuestionId: null,
            duplicateReason: val.reason || 'INVALID_FORMAT',
            similarityScore: null,
            detectionMethod: 'STRUCTURAL_VALIDATION',
            batchNumber: displayBatchNum,
            attemptNumber: attempts,
            matchedQuestion: null,
            rejectionCategory: 'INVALID',
          });
          if (rejectedSamples.length < 15 && val.reason) {
            rejectedSamples.push({
              question: origQ.slice(0, 140),
              score: 0,
              reasons: [val.reason],
            });
          }
          continue;
        }

        const candidate = val.question;
        const rawPageCandidate =
          item.sourcePage != null && Number.isFinite(Number(item.sourcePage)) && Number(item.sourcePage) > 0
            ? Number(item.sourcePage)
            : null;
        const verifiedSourcePage =
          rawPageCandidate !== null && pdfPassages.some((p) => p.pageNumber === rawPageCandidate)
            ? rawPageCandidate
            : null;
        candidate.explanation = formatStructuredMcqExplanation({
          rawExplanation: candidate.explanation,
          incorrectOptionReasons: item.incorrectOptionReasons,
          correctAnswerIdx: candidate.correctAnswer,
          language: req.language === 'tamil' ? 'tamil' : 'english',
          standard: req.standard,
          subject: req.subject,
          unitId: req.unitId,
          lessonTitle: req.lessonTitle,
          verifiedPage: verifiedSourcePage,
          syllabusReference: item.syllabusReference || null,
        });
        const strictCheck = validateMcqCompletenessAndConsistency({
          question: candidate.question,
          options: candidate.options,
          correctAnswer: candidate.correctAnswer,
          explanation: candidate.explanation,
          language: req.language,
        });
        if (!strictCheck.valid) {
          totalInvalidDetected++;
          totalInvalidOnlyDetected++;
          sessionRejectedCandidates.push({
            question: candidate.question,
            correctAnswerText: candidate.correctAnswerText,
            reason: strictCheck.reasons.join('; '),
          });
          recordRejectionDiagnostic({
            originalQuestion: candidate.question.slice(0, 220),
            normalizedQuestion: normalizeText(candidate.question),
            duplicateQuestionId: null,
            duplicateReason: strictCheck.reasons.join('; '),
            similarityScore: null,
            detectionMethod: 'COMPLETENESS_CONSISTENCY',
            batchNumber: displayBatchNum,
            attemptNumber: attempts,
            matchedQuestion: null,
            rejectionCategory: 'INVALID',
          });
          if (rejectedSamples.length < 15) {
            rejectedSamples.push({
              question: candidate.question.slice(0, 140),
              score: 0,
              reasons: strictCheck.reasons,
            });
          }
          continue;
        }
        candidate.textbookId = req.textbookId ?? null;
        candidate.term = req.term ?? null;
        candidate.volume = req.volume ?? null;
        candidate.sourcePdf = req.sourcePdf ?? req.textbookName ?? null;
        candidate.lessonNumber = req.lessonNumber ?? null;
        candidate.questionType = String(item.questionType || 'Conceptual').trim().slice(0, 60);
        candidate.modelId = req.modelId || lastModelUsed || null;
        if (!candidate.topic || candidate.topic === 'General' || candidate.topic === req.lessonTitle) {
          candidate.topic = priorityTopics[acceptedQuestions.length % priorityTopics.length] || req.topic || req.lessonTitle;
        }

        // INDEPENDENT AI QUALITY AUDITOR (10-dimension evidence-based scoring out of 100)
        const aiSuggestedPage =
          item.sourcePage != null && Number.isFinite(Number(item.sourcePage)) ? Number(item.sourcePage) : null;
        const audit = auditMcqQuality({
          question: candidate.question,
          options: candidate.options,
          correctAnswer: candidate.correctAnswer,
          explanation: candidate.explanation,
          difficulty: candidate.difficulty,
          questionType: candidate.questionType,
          topic: candidate.topic,
          category: req.category,
          subject: req.subject,
          lessonTitle: req.lessonTitle,
          aiSuggestedPage,
          passages: pdfPassages,
          existingBatch: acceptedQuestions.map((q) => ({
            question: q.question,
            options: q.options,
            correctAnswer: q.correctAnswer,
            correctAnswerText: q.correctAnswerText,
          })),
          existingDbQuestions,
          minAcceptanceScore: effectiveMinScore,
          language: req.language,
        });

        if (!audit.passed) {
          let rejectionCategory: RejectedCandidateDiagnostic['rejectionCategory'] = 'LOW_QUALITY';
          if (audit.breakdown.reverseQuestionDetection === 0) {
            totalDuplicatesDetected++;
            totalReverseQuestionsRejected++;
            rejectionCategory = 'REVERSE_DUPLICATE';
          } else if (audit.breakdown.duplicateDetection === 0) {
            totalDuplicatesDetected++;
            const dupReason = String(audit.duplicateDetails?.reason || '');
            if (dupReason === 'EXACT') {
              exactDuplicatesDetected++;
              rejectionCategory = 'EXACT_DUPLICATE';
            } else {
              semanticDuplicatesDetected++;
              rejectionCategory = 'SEMANTIC_DUPLICATE';
            }
          } else if (audit.breakdown.answerAccuracy < 8) {
            totalUnsupportedRejected++;
            totalInvalidDetected++;
            totalInvalidOnlyDetected++;
            rejectionCategory = 'INVALID';
          } else {
            totalLowQualityRejected++;
            totalInvalidDetected++;
            rejectionCategory = 'LOW_QUALITY';
          }

          sessionRejectedCandidates.push({
            question: candidate.question,
            correctAnswerText: candidate.correctAnswerText,
            reason: audit.rejectionReasons.join('; '),
          });
          recordRejectionDiagnostic({
            originalQuestion: candidate.question.slice(0, 220),
            normalizedQuestion: normalizeText(candidate.question),
            duplicateQuestionId: audit.duplicateDetails?.duplicateQuestionId ?? null,
            duplicateReason:
              audit.duplicateDetails?.reason ||
              (audit.rejectionReasons.length > 0 ? audit.rejectionReasons.join('; ') : 'LOW_QUALITY'),
            similarityScore:
              typeof audit.duplicateDetails?.similarityScore === 'number'
                ? Math.round(audit.duplicateDetails.similarityScore * 1000) / 1000
                : null,
            detectionMethod: audit.duplicateDetails?.detectionMethod || 'QUALITY_AUDITOR',
            batchNumber: displayBatchNum,
            attemptNumber: attempts,
            matchedQuestion: audit.duplicateDetails?.matchedQuestion?.slice(0, 200) || null,
            rejectionCategory,
          });
          if (rejectedSamples.length < 15) {
            rejectedSamples.push({
              question: candidate.question.slice(0, 140),
              score: audit.totalScore,
              reasons: audit.rejectionReasons,
            });
          }
          continue;
        }

        candidate.sourcePage = audit.verifiedPage ?? req.sourcePages?.[0] ?? null;
        const weightedRubric = evaluateMcqQualityWeighted({
          question: candidate.question,
          options: candidate.options,
          correctAnswerIdx: candidate.correctAnswer,
          explanation: candidate.explanation,
          questionType: candidate.questionType || 'Conceptual',
          topic: candidate.topic,
          lessonTitle: req.lessonTitle,
          sourcePage: candidate.sourcePage,
          bookBackReference: item.bookBackReference || null,
          factualVerified: true,
          answerVerified: true,
          duplicateFree: true,
          sourceTraceable: Boolean(candidate.sourcePage && candidate.sourcePage > 0),
          minimumThreshold: minQualityScore,
        });
        candidate.importanceClassification =
          typeof item.importanceClassification === 'string' && item.importanceClassification.trim()
            ? item.importanceClassification.trim()
            : 'HIGH IMPORTANCE';
        candidate.bookBackReference =
          typeof item.bookBackReference === 'string' && item.bookBackReference.trim()
            ? item.bookBackReference.trim()
            : null;
        candidate.qualityScore = Math.max(audit.totalScore, weightedRubric.totalScore);
        candidate.qualityBreakdown = { ...audit.breakdown, weightedRubric };
        candidate.validationStatus = 'verified';
        candidate.normalizedQuestionHash = computeNormalizedQuestionHash(candidate.question);
        candidate.conceptFingerprint = computeConceptFingerprint(candidate.question, candidate.correctAnswerText);
        candidate.duplicateCheckStatus = 'passed';

        markTopicCovered(candidate.topic, candidate.question);
        acceptedQuestions.push(candidate);
      }

      const newlyAccepted = acceptedQuestions.length - acceptedBeforeAttempt;
      const newlyRejected = (totalInvalidDetected + totalDuplicatesDetected) - rejectedBeforeAttempt;
      if (isTopUpBatch) {
        replacementGeneratedCount += newlyAccepted;
      }
      completedSubBatches = Math.min(initialTotalBatches, Math.floor(acceptedQuestions.length / Math.max(1, batchSize)));

      if (resolvedProviderName === 'ollama' || resolvedProviderName === 'nemotron') {
        const tag = resolvedProviderName === 'nemotron' ? '[NemotronDiagnostics]' : '[OllamaDiagnostics]';
        console.info(
          tag,
          JSON.stringify({
            component: `${resolvedProviderName}_mcq_pipeline`,
            provider: resolvedProviderName,
            model: lastModelUsed,
            endpoint: attemptEndpoint,
            executionTimestamp: attemptExecTimestamp,
            requestId: attemptRequestId,
            generationStatus: acceptedQuestions.length + rawList.length >= targetCount ? 'GENERATED' : 'PARTIAL',
            lessonId: req.lessonId || null,
            lessonTitle: req.lessonTitle,
            batchNumber: attempts,
            attemptNumber: recoveryStep,
            httpStatus: 200,
            rawItemCount: rawList.length,
            validItemCount: newlyAccepted,
            rejectedItemCount: newlyRejected,
            ...(resolvedProviderName === 'nemotron'
              ? {
                  tokenUsage: NemotronService.getLastExecutionMeta()?.usage || null,
                }
              : {}),
            durationMs: Date.now() - attemptStart,
          })
        );
      } else {
        logGeminiGenerationAttempt({
          lessonId: req.lessonId,
          lessonTitle: req.lessonTitle,
          batchNumber: attempts,
          attemptNumber: recoveryStep,
          modelName: attemptMeta?.modelName || lastModelUsed,
          httpStatus: attemptMeta?.httpStatus ?? 200,
          finishReason: attemptMeta?.finishReason || 'STOP',
          blockReason: attemptMeta?.blockReason || null,
          tokenUsage: attemptMeta?.tokenUsage || null,
          rawItemCount: rawList.length,
          validItemCount: newlyAccepted,
          rejectedItemCount: newlyRejected,
          salvagedFromTruncation,
          validationRejectionReason:
            newlyAccepted === 0 && rejectedSamples.length > 0
              ? rejectedSamples[rejectedSamples.length - 1].reasons.join('; ')
              : rawList.length === 0
              ? 'Model returned empty questions array []'
              : null,
          durationMs: Date.now() - attemptStart,
        });
      }

      if (newlyAccepted === 0) {
        consecutiveZeroYieldAttempts++;
        if (consecutiveZeroYieldAttempts >= maxRecoverySteps) {
          console.warn(
            `[MCQ Generation] Stopping after ${consecutiveZeroYieldAttempts} consecutive zero-yield recovery attempts (${acceptedQuestions.length}/${targetCount} verified).`
          );
          break;
        }
        // Exponential backoff with jitter before next recovery step
        const backoffMs = Math.min(6000, 600 * Math.pow(2, consecutiveZeroYieldAttempts - 1));
        await new Promise((r) => setTimeout(r, backoffMs));
      } else {
        consecutiveZeroYieldAttempts = 0;
        successfulBatchesCount++;
        const checkpointAt = new Date().toISOString();
        const afterBatchPct = Math.min(92, Math.round(20 + (acceptedQuestions.length / targetCount) * 72));
        const remainingNow = Math.max(0, targetCount - acceptedQuestions.length);
        control?.onBatchCheckpoint?.([...acceptedQuestions]);
        control?.onBatchProgress?.({
          batchNumber: Math.max(1, Math.min(estTotalBatches, Math.ceil(acceptedQuestions.length / Math.max(1, batchSize)))),
          totalBatches: estTotalBatches,
          completedBatches: successfulBatchesCount,
          failedBatches: failedBatchesCount,
          subBatchSize: batchSize,
          requestedCount: targetCount,
          generatedCount: acceptedQuestions.length,
          candidateCount: totalAttemptedGenerated,
          rejectedCount: totalInvalidDetected + totalDuplicatesDetected,
          exactDuplicatesCount: exactDuplicatesDetected,
          semanticDuplicatesCount: semanticDuplicatesDetected,
          reverseDuplicatesCount: totalReverseQuestionsRejected,
          invalidOnlyCount: totalInvalidOnlyDetected,
          lowQualityCount: totalLowQualityRejected,
          missingCount: remainingNow,
          replacementCount: replacementGeneratedCount,
          retryAttempt: recoveryStep > 1 ? recoveryStep : 0,
          finishReason: lastFinishReason,
          httpStatus: lastHttpStatus,
          modelUsed: lastModelUsed,
          lastCheckpointAt: checkpointAt,
          progressPct: afterBatchPct,
          milestone:
            remainingNow > 0
              ? `Batch ${displayBatchNum}/${estTotalBatches} validated (${acceptedQuestions.length}/${targetCount} MCQs ready, ${remainingNow} missing)`
              : `All ${estTotalBatches}/${estTotalBatches} batches validated (${acceptedQuestions.length}/${targetCount} MCQs ready)`,
          apiStatus: 'received',
          jsonStatus: 'validated',
          validationStatus: remainingNow === 0 ? 'passed' : 'partial',
          provider: resolvedProviderName,
          endpoint: attemptEndpoint,
          requestId: attemptRequestId,
          executionTimestamp: attemptExecTimestamp,
          generationStatus: remainingNow > 0 ? 'BATCH_COMPLETED' : 'COMPLETED',
        });
      }
    } catch (err: any) {
      failedBatchesCount++;
      lastError = err instanceof Error ? err : new Error(String(err?.message || err));
      const isTimeoutLike =
        err?.code === 'ETIMEDOUT' ||
        String(err?.errorType || '').toLowerCase() === 'timeout' ||
        /timed out|timeout|504/i.test(lastError.message);
      const errStatus = Number(
        (err as any)?.statusCode || (err as any)?.status || (isTimeoutLike ? 504 : 500)
      );
      const errType = String(
        (err as any)?.errorType || (err as any)?.category || (isTimeoutLike ? 'timeout' : '')
      ).toLowerCase();
      lastHttpStatus = errStatus;
      if ((err as any)?.metadata?.finishReason) {
        lastFinishReason = (err as any).metadata.finishReason;
      }

      if (resolvedProviderName === 'ollama' || resolvedProviderName === 'nemotron') {
        const tag = resolvedProviderName === 'nemotron' ? '[NemotronDiagnostics]' : '[OllamaDiagnostics]';
        console.error(
          tag,
          JSON.stringify({
            component: `${resolvedProviderName}_mcq_pipeline`,
            provider: resolvedProviderName,
            model: lastModelUsed,
            endpoint: attemptEndpoint,
            executionTimestamp: attemptExecTimestamp,
            requestId: attemptRequestId,
            generationStatus: 'FAILED',
            lessonId: req.lessonId || null,
            lessonTitle: req.lessonTitle,
            batchNumber: attempts,
            attemptNumber: recoveryStep,
            httpStatus: errStatus,
            error: lastError.message,
            durationMs: Date.now() - attemptStart,
          })
        );
      } else {
        logGeminiGenerationAttempt({
          lessonId: req.lessonId,
          lessonTitle: req.lessonTitle,
          batchNumber: attempts,
          attemptNumber: recoveryStep,
          modelName: (err as any)?.metadata?.modelName || lastModelUsed,
          httpStatus: errStatus,
          finishReason: (err as any)?.metadata?.finishReason || 'ERROR',
          blockReason: (err as any)?.metadata?.blockReason || null,
          tokenUsage: (err as any)?.metadata?.tokenUsage || null,
          rawItemCount: 0,
          validItemCount: 0,
          rejectedItemCount: 0,
          validationRejectionReason: lastError.message,
          durationMs: Date.now() - attemptStart,
        });
      }

      const isSafetyBlocked =
        errType === 'safety_blocked' ||
        (err instanceof GeminiResponseError && err.category === 'safety_blocked');
      const isPermanentError =
        isSafetyBlocked ||
        errType === 'invalid_api_key' ||
        errType === 'missing_api_key' ||
        errType === 'model_not_found' ||
        /api key not valid|invalid api key|permission_denied|401|403/i.test(lastError.message);

      control?.onBatchProgress?.({
        batchNumber: attempts,
        totalBatches: estTotalBatches,
        completedBatches: successfulBatchesCount,
        failedBatches: failedBatchesCount,
        subBatchSize: batchSize,
        requestedCount: targetCount,
        generatedCount: acceptedQuestions.length,
        missingCount: Math.max(0, targetCount - acceptedQuestions.length),
        rejectedCount: totalInvalidDetected + totalDuplicatesDetected,
        retryAttempt: recoveryStep,
        finishReason: lastFinishReason,
        httpStatus: errStatus,
        modelUsed: lastModelUsed,
        progressPct: Math.min(82, Math.round(25 + (acceptedQuestions.length / targetCount) * 55)),
        milestone: isPermanentError
          ? `Permanent provider error: ${lastError.message}`
          : `Batch ${attempts} error (recovery ${recoveryStep}/${maxRecoverySteps}): ${lastError.message}`,
        apiStatus: isPermanentError ? 'failed' : 'retrying',
        jsonStatus:
          err instanceof GeminiJsonParseError || err instanceof GeminiResponseError
            ? 'parse_error'
            : 'pending',
        validationStatus: isPermanentError ? 'failed' : 'retrying',
        provider: resolvedProviderName,
        endpoint: attemptEndpoint,
        requestId: attemptRequestId,
        executionTimestamp: attemptExecTimestamp,
        generationStatus: isPermanentError ? 'FAILED' : 'RETRYING',
      });

      if (errStatus === 429 || /rate limit|429/i.test(lastError.message)) {
        rateLimitEncountered = true;
      }
      if (isPermanentError) {
        throw lastError;
      }

      consecutiveZeroYieldAttempts++;
      const isTruncatedOutput = errType === 'truncated_output' || /truncated|finish_reason.*length/i.test(lastError.message);
      if (
        isTimeoutLike ||
        err instanceof GeminiJsonParseError ||
        err instanceof GeminiResponseError ||
        /invalid JSON|truncated|empty content/i.test(lastError.message) ||
        isTruncatedOutput
      ) {
        // Halve batch size cleanly on timeout/truncation/parse error without discarding completed batches
        const minBatchAfterReduction = req.provider === 'gemini' ? 5 : req.provider === 'nemotron' ? 3 : 2;
        batchSize = Math.max(minBatchAfterReduction, Math.floor(batchSize / 2));
        if (isTruncatedOutput || isTimeoutLike) {
          console.warn(
            `[MCQ Generation] ${isTruncatedOutput ? 'Truncation' : 'Timeout'} detected for ${req.provider}, reduced batchSize to ${batchSize}`
          );
        }
      }
      if (consecutiveZeroYieldAttempts >= maxRecoverySteps) {
        break;
      }
      const backoffMs = Math.min(8000, 1000 * Math.pow(2, consecutiveZeroYieldAttempts - 1));
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  if (acceptedQuestions.length === 0) {
    const provName =
      req.provider === 'gemini'
        ? 'Google Gemini AI'
        : req.provider === 'ollama'
        ? 'Ollama Local AI'
        : req.provider === 'nemotron'
        ? 'NVIDIA Nemotron 3 Ultra'
        : req.provider === 'openai'
        ? 'OpenAI'
        : 'Anthropic Claude AI';
    const topRejection =
      rejectedSamples.length > 0 ? `; top rejection: ${rejectedSamples[0].reasons.join('; ')}` : '';
    const diagSummary = `attempts=${attempts}, rawReturned=${totalAttemptedGenerated}, valid=0, exactDuplicates=${exactDuplicatesDetected}, semanticDuplicates=${semanticDuplicatesDetected}, reverseDuplicates=${totalReverseQuestionsRejected}, duplicates=${totalDuplicatesDetected}, invalid=${totalInvalidOnlyDetected}, lowQuality=${totalLowQualityRejected}, finishReason=${lastFinishReason}, httpStatus=${lastHttpStatus}${topRejection}`;
    const err = new Error(
      lastError
        ? `${provName} could not generate valid questions: ${lastError.message} (${diagSummary})`
        : `${provName} returned 0 valid questions after ${attempts} attempt(s) (${diagSummary}).`
    ) as any;
    err.provider = String(req.provider || 'claude').toLowerCase();
    err.modelUsed = lastModelUsed;
    err.httpStatus = lastHttpStatus;
    err.endpoint =
      err.provider === 'nemotron'
        ? `${getNvidiaBaseUrl().replace(/\/+$/, '')}/chat/completions`
        : err.provider === 'ollama'
        ? `${getOllamaBaseUrl().replace(/\/+$/, '')}/api/chat`
        : undefined;
    err.generationDiagnostics = {
      attempts,
      rawReturned: totalAttemptedGenerated,
      validQuestions: 0,
      exactDuplicates: exactDuplicatesDetected,
      semanticDuplicates: semanticDuplicatesDetected,
      reverseDuplicates: totalReverseQuestionsRejected,
      duplicates: totalDuplicatesDetected,
      invalidQuestions: totalInvalidOnlyDetected,
      lowQualityQuestions: totalLowQualityRejected,
      regeneratedQuestions: replacementGeneratedCount,
      remainingRequiredQuestions: targetCount,
      finishReason: lastFinishReason,
      httpStatus: lastHttpStatus,
      topRejectionReason: rejectedSamples[0]?.reasons?.join('; ') || null,
      rejectionDiagnostics: rejectionDiagnostics.slice(0, 25),
    };
    throw err;
  }

  onProgress?.(95, 'Finalizing server-side option randomization & quality review...');

  // Apply Server-Side Option Randomizer & Distribution Balancing (Part 5)
  const randomizedQuestions: GeneratedMcqItem[] = [];
  const counts: Record<OptionKey, number> = { A: 0, B: 0, C: 0, D: 0 };
  let lastPos: OptionKey | null = null;
  let streak = 0;

  const batchSeedTs = Date.now();
  const finalAccepted = acceptedQuestions.slice(0, targetCount);
  for (let idx = 0; idx < finalAccepted.length; idx++) {
    const q = finalAccepted[idx];
    const candidates = (['A', 'B', 'C', 'D'] as OptionKey[]).sort((a, b) => counts[a] - counts[b]);
    let filteredCandidates = candidates;
    if (streak >= 2 && lastPos) {
      filteredCandidates = candidates.filter((k) => k !== lastPos);
    }
    const preferred = (filteredCandidates[0] || 'B') as OptionKey;

    const randomized = randomizeQuestionOptions(
      [q.optionA, q.optionB, q.optionC, q.optionD],
      q.correctAnswer,
      preferred
    );

    const pos = randomized.correctAnswer;
    if (pos === lastPos) {
      streak++;
    } else {
      streak = 1;
      lastPos = pos;
    }
    counts[pos]++;

    const resolvedProviderTag: AIProviderName =
      (req.provider || 'claude').toLowerCase() === 'gemini'
        ? 'gemini'
        : (req.provider || 'claude').toLowerCase() === 'openai'
        ? 'openai'
        : (req.provider || 'claude').toLowerCase() === 'ollama'
        ? 'ollama'
        : (req.provider || 'claude').toLowerCase() === 'nemotron'
        ? 'nemotron'
        : 'claude';
    const seqNumber = idx + 1;
    const defaultSourceRef = `Class ${req.standard} ${req.subject} • Unit ${req.unitId} • ${req.lessonTitle}${
      q.sourcePage ? ` (Page ${q.sourcePage})` : ''
    }`;

    randomizedQuestions.push({
      ...q,
      questionNumber: seqNumber,
      uniqueQuestionId: q.uniqueQuestionId || `mcq_${resolvedProviderTag}_${req.standard}_u${req.unitId}_${batchSeedTs}_${seqNumber}`,
      sourceReference: q.sourceReference || defaultSourceRef,
      options: [randomized.options.A, randomized.options.B, randomized.options.C, randomized.options.D],
      optionA: randomized.options.A,
      optionB: randomized.options.B,
      optionC: randomized.options.C,
      optionD: randomized.options.D,
      correctAnswer: randomized.shuffledIndex,
      correctAnswerText: randomized.options[randomized.correctAnswer],
      modelId: q.modelId || lastModelUsed || null,
      aiProvider: resolvedProviderTag,
    });
  }

  // STEP 9: Compute honest Topic Coverage Audit (never claim 100% unless uncoveredTopics is empty)
  const coveredTopics = effectiveChecklist.filter((t) => coveredTopicsSet.has(t));
  const uncoveredTopics = effectiveChecklist.filter((t) => !coveredTopicsSet.has(t));
  const coveragePercent =
    effectiveChecklist.length > 0
      ? Math.round((coveredTopics.length / effectiveChecklist.length) * 100)
      : 0;
  const coverageLimitedByCount = targetCount < effectiveChecklist.length && uncoveredTopics.length > 0;
  const limitationNote = coverageLimitedByCount
    ? `Requested ${targetCount} questions for ${effectiveChecklist.length} identified lesson topics; ${uncoveredTopics.length} topic(s) could not be covered within the requested count.`
    : uncoveredTopics.length > 0
    ? `${uncoveredTopics.length} of ${effectiveChecklist.length} lesson topics were not covered in this batch.`
    : null;

  const scores = randomizedQuestions.map((q) => Number(q.qualityScore || 0));
  const avgScore = scores.length > 0 ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : 0;
  const minScore = scores.length > 0 ? Math.min(...scores) : 0;
  const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
  const difficultyCounts: Record<string, number> = {};
  const patternCounts: Record<string, number> = {};
  for (const q of randomizedQuestions) {
    difficultyCounts[q.difficulty] = (difficultyCounts[q.difficulty] || 0) + 1;
    const pat = q.questionType || 'Conceptual';
    patternCounts[pat] = (patternCounts[pat] || 0) + 1;
  }

  const shortfallCount = Math.max(0, targetCount - randomizedQuestions.length);
  if (req.provider === 'nemotron') {
    await AILogsService.logGeneration({
      provider: 'nemotron',
      model: lastModelUsed || getNvidiaModel(),
      generationType: 'mcq',
      groupId: req.category,
      standard: req.standard,
      subject: req.subject,
      unitId: req.unitId,
      lessonTitle: req.lessonTitle,
      language: req.language,
      status: randomizedQuestions.length >= targetCount ? 'success' : 'failed',
      itemsCount: randomizedQuestions.length,
      tokenUsage:
        nemotronTotalTokens > 0
          ? {
              promptTokens: nemotronPromptTokens,
              completionTokens: nemotronCompletionTokens,
              totalTokens: nemotronTotalTokens,
            }
          : undefined,
      metadata: {
        requestedCount: targetCount,
        attemptsUsed: attempts,
        duplicatesRejected: totalDuplicatesDetected,
        invalidRejected: totalInvalidOnlyDetected,
        lowQualityRejected: totalLowQualityRejected,
        endpoint: `${getNvidiaBaseUrl().replace(/\/+$/, '')}/chat/completions`,
      },
    }).catch(() => {});
  }
  const insufficientSourceWarning =
    shortfallCount > 0
      ? `Insufficient distinct PDF source facts to generate all ${targetCount} verified questions at quality threshold ${minQualityScore}/100: ${randomizedQuestions.length} verified, ${shortfallCount} short (${totalDuplicatesDetected} duplicates, ${totalLowQualityRejected} low-quality, ${totalUnsupportedRejected} unsupported rejected).`
      : null;

  return {
    questions: randomizedQuestions,
    requestedCount: targetCount,
    totalAttemptedGenerated,
    generatedCount: randomizedQuestions.length,
    shortfallCount,
    completedTarget: shortfallCount === 0,
    subBatchSize: batchSize,
    insufficientSourceWarning,
    duplicateCount: totalDuplicatesDetected,
    exactDuplicateCount: exactDuplicatesDetected,
    semanticDuplicateCount: semanticDuplicatesDetected,
    reverseQuestionRejectedCount: totalReverseQuestionsRejected,
    unsupportedRejectedCount: totalUnsupportedRejected,
    lowQualityRejectedCount: totalLowQualityRejected,
    invalidCount: totalInvalidOnlyDetected,
    attemptsUsed: attempts,
    rejectionDiagnostics: rejectionDiagnostics.slice(0, 40),
    coverageAudit: {
      totalTopics: effectiveChecklist.length,
      coveredTopics,
      uncoveredTopics,
      coveragePercent,
      coverageLimitedByCount,
      limitationNote,
    },
    qualityReport: {
      minAcceptanceScore: minQualityScore,
      averageScore: avgScore,
      minScore,
      maxScore,
      acceptedCount: randomizedQuestions.length,
      rejectedLowQualityCount: totalLowQualityRejected,
      rejectedDuplicateCount: totalDuplicatesDetected,
      rejectedReverseCount: totalReverseQuestionsRejected,
      rejectedUnsupportedCount: totalUnsupportedRejected,
      difficultyCounts,
      patternCounts,
      rejectedSamples,
    },
    skillName: UNIFIED_SKILL_NAME,
    skillVersion: UNIFIED_SKILL_VERSION,
    importantConceptCount: lessonIntelligence.importantConcepts.length,
    bookBackQuestionCount: lessonIntelligence.bookBackQuestions.length,
    bookBackPages: lessonIntelligence.bookBackPages,
    estimatedTokens: {
      inputChars: totalInputChars,
      outputChars: totalOutputChars,
    },
  };
}

