/**
 * conceptCoverageAndFingerprintService.ts
 *
 * 1. Smart Textbook Concept Extraction & Coverage Map:
 *    - Splits Samacheer Kalvi lesson content into distinct concept chunks across the ENTIRE lesson
 *      (prevents Batches 2-4 from repeatedly reading only the first 10,000 characters).
 *    - Tracks totalConcepts, conceptsCovered, questionsPerConcept, and uncoveredConcepts.
 *    - Rotates required TNPSC question styles (Definitions, Scientific facts, Concept understanding,
 *      Cause & effect, Comparisons, Applications, Examples, Statement-based, Correct/Incorrect, Factual).
 *
 * 2. Lesson-Level Question Fingerprint Database & PostgreSQL Unique Integrity:
 *    - Maintains `lesson_question_fingerprints` table with UNIQUE (lesson_key, normalized_question_hash).
 *    - Ensures partial unique index `uq_questions_active_norm_hash` on `questions(normalized_question_hash)`
 *      for active staging/published rows so concurrent workers can never insert duplicates.
 *
 * 3. Typed Failure Diagnostics:
 *    - Distinguishes Gemini API, Model Unavailable, Rate Limit, Network Timeout, JSON Parsing,
 *      Duplicate Detection, Quality Verification, and Database Insertion failures.
 */

import dbMod from '../db';
import {
  computeConceptFingerprint,
  computeNormalizedQuestionHash,
  normalizeText,
  tokenSet,
} from './questionValidator';

const pool = (dbMod as any).default || dbMod;

export type FailureCategory =
  | 'GEMINI_API_FAILURE'
  | 'NEMOTRON_API_FAILURE'
  | 'OLLAMA_API_FAILURE'
  | 'AI_API_FAILURE'
  | 'MODEL_UNAVAILABLE'
  | 'RATE_LIMIT_ERROR'
  | 'NETWORK_TIMEOUT'
  | 'JSON_PARSING_ERROR'
  | 'DUPLICATE_DETECTION_FAILURE'
  | 'QUALITY_VERIFICATION_FAILURE'
  | 'DATABASE_INSERTION_FAILURE';

export interface BatchFailureDiagnostics {
  category: FailureCategory;
  lessonId: string | null;
  lessonTitle: string;
  batchNumber: number;
  geminiModel: string | null;
  httpStatus: number | null;
  apiLatencyMs: number | null;
  candidateCount: number;
  validCount: number;
  exactDuplicatesRejected: number;
  semanticDuplicatesRejected: number;
  invalidRejected: number;
  missingCount: number;
  retryCount: number;
  verificationFailureReason: string | null;
}

export interface TextbookConceptUnit {
  index: number;
  title: string;
  excerpt: string;
  pageNumber: number | null;
  tokens: Set<string>;
}

export interface ConceptCoverageSummary {
  totalConcepts: number;
  conceptsCovered: number;
  questionsPerConcept: Record<string, number>;
  uncoveredConcepts: string[];
}

export const TNPSC_QUESTION_STYLE_ROTATION: readonly string[] = [
  'Definitions & Terminology',
  'Scientific / Textbook Facts',
  'Conceptual Understanding',
  'Cause and Effect',
  'Comparisons & Differences',
  'Practical Applications',
  'Real-world Examples',
  'Statement-Based (Statement I & II)',
  'Correct / Incorrect Statements',
  'Match the Following / Classification',
];

export function buildLessonKey(params: {
  category?: string | null;
  subject?: string | null;
  standard?: number | null;
  unitId?: number | null;
  lessonId?: string | null;
  lessonTitle?: string | null;
  language?: string | null;
}): string {
  const cat = String(params.category || 'group1').trim().toLowerCase().replace(/[\s_]+/g, '-');
  const subj = String(params.subject || 'general-studies').trim().toLowerCase().replace(/[\s_]+/g, '-');
  const std = Number(params.standard || 6);
  const lang = String(params.language || 'english').trim().toLowerCase();
  const lid = String(params.lessonId || normalizeText(params.lessonTitle || 'lesson')).trim().toLowerCase().slice(0, 120);
  return `${cat}::${subj}::s${std}::${lang}::${lid}`;
}

/**
 * Extracts concept units across the entire lesson textbook text so Batches 1..4
 * systematically cover all paragraphs/subtopics instead of repeating the opening excerpt.
 */
export function extractTextbookConceptUnits(
  textbookContent: string,
  selectedTopics: string[] = []
): TextbookConceptUnit[] {
  const raw = String(textbookContent || '').trim();
  if (!raw) return [];

  // Split by PDF page markers or double newlines / headings
  const blocks = raw
    .split(/(?=\[PDF Page \d+\])|\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length >= 40);

  const units: TextbookConceptUnit[] = [];
  let currentPage: number | null = null;

  for (const block of blocks) {
    const pageMatch = block.match(/\[PDF Page (\d+)\]/i);
    if (pageMatch) currentPage = Number(pageMatch[1]);

    // If a block is very long (>1400 chars), split into ~900-char concept slices
    if (block.length > 1400) {
      const sentences = block.split(/(?<=[.?!।])\s+/);
      let buf = '';
      for (const s of sentences) {
        if (buf.length + s.length > 900 && buf.length >= 180) {
          units.push(makeConceptUnit(units.length, buf, currentPage));
          buf = s;
        } else {
          buf = buf ? `${buf} ${s}` : s;
        }
      }
      if (buf.trim().length >= 40) {
        units.push(makeConceptUnit(units.length, buf, currentPage));
      }
    } else {
      units.push(makeConceptUnit(units.length, block, currentPage));
    }
  }

  // Fallback if textbook had no paragraph breaks
  if (units.length === 0) {
    const chunkSize = 900;
    for (let offset = 0; offset < raw.length; offset += chunkSize) {
      const slice = raw.slice(offset, offset + chunkSize).trim();
      if (slice.length >= 40) {
        units.push(makeConceptUnit(units.length, slice, currentPage));
      }
    }
  }

  // Enrich titles with selectedTopics if available
  for (let i = 0; i < units.length && i < selectedTopics.length; i++) {
    if (selectedTopics[i] && units[i].title.startsWith('Concept ')) {
      units[i].title = selectedTopics[i].slice(0, 90);
    }
  }

  return units;
}

function makeConceptUnit(index: number, text: string, pageNumber: number | null): TextbookConceptUnit {
  const cleanFirstLine = text
    .replace(/\[PDF Page \d+\]/gi, '')
    .trim()
    .split(/[\n.?!]/)[0]
    .trim()
    .slice(0, 85);
  return {
    index,
    title: cleanFirstLine.length >= 12 ? cleanFirstLine : `Concept ${index + 1}`,
    excerpt: text.trim(),
    pageNumber,
    tokens: tokenSet(text),
  };
}

/**
 * Computes which textbook concepts are already covered by existing questions
 * and selects the least-covered textbook content window (up to maxChars)
 * so every batch explores fresh parts of the lesson.
 */
export function buildConceptCoveragePlan(
  textbookContent: string,
  existingQuestions: Array<{ question: string; correctAnswerText?: string }>,
  selectedTopics: string[] = [],
  batchOffset = 0,
  maxChars = 10000
): {
  summary: ConceptCoverageSummary;
  focusedExcerpt: string;
  priorityConcepts: string[];
  requiredStyles: string[];
} {
  const units = extractTextbookConceptUnits(textbookContent, selectedTopics);
  if (units.length === 0) {
    return {
      summary: {
        totalConcepts: 0,
        conceptsCovered: 0,
        questionsPerConcept: {},
        uncoveredConcepts: [],
      },
      focusedExcerpt: String(textbookContent || '').slice(0, maxChars),
      priorityConcepts: selectedTopics.slice(0, 8),
      requiredStyles: selectRotatedStyles(batchOffset),
    };
  }

  const counts = new Array<number>(units.length).fill(0);
  for (const q of existingQuestions) {
    const qToks = tokenSet(`${q.question || ''} ${q.correctAnswerText || ''}`);
    if (qToks.size === 0) continue;
    let bestIdx = -1;
    let bestOverlap = 0;
    for (let i = 0; i < units.length; i++) {
      let overlap = 0;
      for (const t of qToks) {
        if (units[i].tokens.has(t)) overlap++;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestOverlap >= 2) {
      counts[bestIdx] += 1;
    }
  }

  const questionsPerConcept: Record<string, number> = {};
  const uncoveredConcepts: string[] = [];
  let conceptsCovered = 0;

  for (let i = 0; i < units.length; i++) {
    const key = units[i].title;
    questionsPerConcept[key] = (questionsPerConcept[key] || 0) + counts[i];
    if (counts[i] > 0) conceptsCovered += 1;
    else uncoveredConcepts.push(key);
  }

  // Sort concept indices by least covered first, breaking ties with batchOffset rotation
  const rankedIndices = units
    .map((_, i) => i)
    .sort((a, b) => {
      if (counts[a] !== counts[b]) return counts[a] - counts[b];
      const rotA = (a - (batchOffset % units.length) + units.length) % units.length;
      const rotB = (b - (batchOffset % units.length) + units.length) % units.length;
      return rotA - rotB;
    });

  // Pack the least-covered textbook concept excerpts up to maxChars
  const selectedExcerpts: string[] = [];
  const priorityConcepts: string[] = [];
  let totalLen = 0;
  for (const idx of rankedIndices) {
    const u = units[idx];
    if (totalLen + u.excerpt.length + 4 > maxChars && selectedExcerpts.length > 0) break;
    selectedExcerpts.push(u.excerpt);
    if (priorityConcepts.length < 10) priorityConcepts.push(u.title);
    totalLen += u.excerpt.length + 4;
  }

  return {
    summary: {
      totalConcepts: units.length,
      conceptsCovered,
      questionsPerConcept,
      uncoveredConcepts: uncoveredConcepts.slice(0, 12),
    },
    focusedExcerpt: selectedExcerpts.join('\n\n') || textbookContent.slice(0, maxChars),
    priorityConcepts,
    requiredStyles: selectRotatedStyles(batchOffset),
  };
}

function selectRotatedStyles(batchOffset: number): string[] {
  const n = TNPSC_QUESTION_STYLE_ROTATION.length;
  const start = ((batchOffset * 3) % n + n) % n;
  const out: string[] = [];
  for (let i = 0; i < 6; i++) {
    out.push(TNPSC_QUESTION_STYLE_ROTATION[(start + i) % n]);
  }
  return out;
}

/**
 * Classifies any pipeline error into an explicit diagnostic FailureCategory
 * instead of labeling everything as a generic Gemini API error.
 */
export function classifyFailureCategory(
  err: any,
  stageKey?: string,
  provider?: string | null
): FailureCategory {
  const msg = String(err?.message || err || '').toLowerCase();
  const status = Number(err?.statusCode ?? err?.status ?? err?.httpStatus ?? 0);
  const prov = String(err?.provider || provider || '').trim().toLowerCase();

  if (status === 429 || /rate.?limit|quota|429|resource_exhausted|too many requests/.test(msg)) {
    return 'RATE_LIMIT_ERROR';
  }
  if (status === 404 || /model.?not.?found|404|model unavailable|deprecated/.test(msg)) {
    return 'MODEL_UNAVAILABLE';
  }
  if (status === 408 || status === 504 || /timed?\s*out|timeout|aborted|etimedout|econnreset/.test(msg)) {
    return 'NETWORK_TIMEOUT';
  }
  if (/json|unexpected token|unexpected end of json|parse|malformed/.test(msg)) {
    return 'JSON_PARSING_ERROR';
  }
  if (stageKey === 'duplicate_detector' || /deduplicat|duplicate/.test(msg)) {
    return 'DUPLICATE_DETECTION_FAILURE';
  }
  if (stageKey === 'quality_verifier' || /quality verification|invalid mcq/.test(msg)) {
    return 'QUALITY_VERIFICATION_FAILURE';
  }
  if (
    stageKey === 'database_uploader' ||
    stageKey === 'postgresql_staging' ||
    /postgres|sql|constraint|unique violation|23505|database|staging/.test(msg)
  ) {
    return 'DATABASE_INSERTION_FAILURE';
  }
  if (prov === 'nemotron' || /nemotron|nvidia/.test(msg)) return 'NEMOTRON_API_FAILURE';
  if (prov === 'ollama' || /ollama/.test(msg)) return 'OLLAMA_API_FAILURE';
  if (prov === 'gemini' || /gemini|generativelanguage/.test(msg)) return 'GEMINI_API_FAILURE';
  return 'AI_API_FAILURE';
}

export type AutomationErrorType =
  | 'NEMOTRON_TIMEOUT'
  | 'OLLAMA_TIMEOUT'
  | 'GEMINI_TIMEOUT'
  | 'AI_TIMEOUT'
  | 'WORKER_STOPPED'
  | 'DATABASE_SAVE_FAILED'
  | 'RATE_LIMIT'
  | 'NEMOTRON_OVERLOADED'
  | 'OLLAMA_OVERLOADED'
  | 'GEMINI_OVERLOADED'
  | 'AI_OVERLOADED'
  | 'NETWORK_INTERRUPTION'
  | 'ADMIN_PAUSED'
  | 'SOURCE_CONTENT_MISSING'
  | 'GENERATION_FAILED';

export interface ClassifiedAutomationError {
  errorType: AutomationErrorType;
  userMessage: string;
  actualMessage: string;
  recoveryAvailable: boolean;
}

function getProviderDisplayNameForError(provider?: string | null, lowerMsg?: string): {
  prov: string;
  label: string;
} {
  const raw = String(provider || '').trim().toLowerCase();
  const msg = String(lowerMsg || '').toLowerCase();
  if (raw === 'nemotron' || raw === 'nvidia' || (!raw && /nemotron|nvidia/.test(msg))) {
    return { prov: 'nemotron', label: 'NVIDIA Nemotron 3 Ultra' };
  }
  if (raw === 'ollama' || (!raw && /ollama/.test(msg))) {
    return { prov: 'ollama', label: 'Ollama Local AI' };
  }
  if (raw === 'claude' || (!raw && /claude|anthropic/.test(msg))) {
    return { prov: 'claude', label: 'Anthropic Claude' };
  }
  if (raw === 'openai' || (!raw && /openai/.test(msg))) {
    return { prov: 'openai', label: 'OpenAI' };
  }
  if (raw === 'gemini' || /gemini|generativelanguage/.test(msg) || (!raw && !/max execution ceiling|idle timeout|ai provider/.test(msg))) {
    return { prov: 'gemini', label: 'Gemini' };
  }
  return { prov: raw || 'ai', label: 'AI Provider' };
}

/**
 * Classifies batch/lesson automation errors into user-facing structured categories.
 * Strictly preserves provider identity (never emits GEMINI_TIMEOUT when Nemotron/Ollama executed)
 * and reserves WORKER_STOPPED for verified worker termination or lease expiration.
 */
export function classifyAutomationError(
  err: unknown,
  context?: {
    workflowStatus?: string | null;
    stageKey?: string | null;
    provider?: string | null;
    leaseExpired?: boolean;
    workerTerminated?: boolean;
    adminStopped?: boolean;
  }
): ClassifiedAutomationError {
  const errObj = err as any;
  const actualMessage = String(errObj?.message || err || 'Unknown error').trim();
  const lower = actualMessage.toLowerCase();
  const explicitType = String(errObj?.errorType || '').toUpperCase();
  const stageKey = String(context?.stageKey || '').toLowerCase();
  const { prov, label } = getProviderDisplayNameForError(errObj?.provider || context?.provider, lower);

  if (
    context?.adminStopped ||
    explicitType === 'ADMIN_PAUSED' ||
    /stopped by administrator|stopped by full syllabus automation|paused by administrator|cancelled by administrator/.test(
      lower
    )
  ) {
    return {
      errorType: 'ADMIN_PAUSED',
      userMessage: 'Execution was paused or stopped by an administrator. Safe to resume.',
      actualMessage,
      recoveryAvailable: true,
    };
  }

  if (
    explicitType === 'SOURCE_CONTENT_MISSING' ||
    /source_content_missing|source textbook content is missing|no verified lesson pdf|drive_auth_expired|google drive.*disconnected|textbook pdf unavailable/.test(
      lower
    )
  ) {
    return {
      errorType: 'SOURCE_CONTENT_MISSING',
      userMessage: 'Source textbook PDF content is missing or unavailable.',
      actualMessage,
      recoveryAvailable: false,
    };
  }

  if (
    explicitType === 'DATABASE_SAVE_FAILED' ||
    stageKey === 'database_uploader' ||
    stageKey === 'postgresql_staging' ||
    /postgres|sql|constraint|unique violation|23505|database.*fail|database persistence|database insertion|staging.*fail|connection terminated|pg-pool/.test(
      lower
    )
  ) {
    return {
      errorType: 'DATABASE_SAVE_FAILED',
      userMessage: 'Question generation succeeded, but database persistence failed.',
      actualMessage,
      recoveryAvailable: true,
    };
  }

  if (
    explicitType === 'RATE_LIMIT' ||
    /\b429\b|rate.?limit|quota|too many requests|resource_exhausted/.test(lower)
  ) {
    return {
      errorType: 'RATE_LIMIT',
      userMessage:
        prov === 'gemini'
          ? 'Gemini API quota reached. Waiting before retry.'
          : `${label} API rate limit reached. Waiting before retry.`,
      actualMessage,
      recoveryAvailable: true,
    };
  }

  if (
    explicitType === 'GEMINI_OVERLOADED' ||
    explicitType === 'NEMOTRON_OVERLOADED' ||
    explicitType === 'OLLAMA_OVERLOADED' ||
    explicitType === 'AI_OVERLOADED' ||
    /\b503\b|overloaded|high demand|service unavailable/.test(lower)
  ) {
    const overloadType: AutomationErrorType =
      prov === 'nemotron'
        ? 'NEMOTRON_OVERLOADED'
        : prov === 'ollama'
        ? 'OLLAMA_OVERLOADED'
        : prov === 'gemini'
        ? 'GEMINI_OVERLOADED'
        : 'AI_OVERLOADED';
    return {
      errorType: overloadType,
      userMessage: `${label} API temporarily overloaded (HTTP 503). Safe to retry.`,
      actualMessage,
      recoveryAvailable: true,
    };
  }

  if (
    explicitType === 'GEMINI_TIMEOUT' ||
    explicitType === 'NEMOTRON_TIMEOUT' ||
    explicitType === 'OLLAMA_TIMEOUT' ||
    explicitType === 'AI_TIMEOUT' ||
    /timed?\s*out|timeout|\b504\b|deadline exceeded|max execution ceiling|idle timeout/.test(lower)
  ) {
    const timeoutType: AutomationErrorType =
      prov === 'nemotron'
        ? 'NEMOTRON_TIMEOUT'
        : prov === 'ollama'
        ? 'OLLAMA_TIMEOUT'
        : prov === 'gemini'
        ? 'GEMINI_TIMEOUT'
        : 'AI_TIMEOUT';
    return {
      errorType: timeoutType,
      userMessage: `${label} response exceeded the configured API timeout.`,
      actualMessage,
      recoveryAvailable: true,
    };
  }

  if (
    explicitType === 'NETWORK_INTERRUPTION' ||
    /econnreset|etimedout|econnrefused|enotfound|fetch failed|socket hang up|network error/.test(lower)
  ) {
    return {
      errorType: 'NETWORK_INTERRUPTION',
      userMessage: 'Temporary network interruption occurred. Checkpoint preserved; safe to retry.',
      actualMessage,
      recoveryAvailable: true,
    };
  }

  if (
    context?.leaseExpired ||
    context?.workerTerminated ||
    String(context?.workflowStatus || '').toLowerCase() === 'stopped' ||
    explicitType === 'WORKER_STOPPED' ||
    /ended with status "stopped"|worker stopped|worker lease expired|worker process terminated|worker crashed|server restart/.test(
      lower
    )
  ) {
    return {
      errorType: 'WORKER_STOPPED',
      userMessage: 'Batch worker stopped unexpectedly. Recovery is available.',
      actualMessage,
      recoveryAvailable: true,
    };
  }

  return {
    errorType: 'GENERATION_FAILED',
    userMessage: 'Batch MCQ generation did not complete. Checkpoint preserved; safe to retry.',
    actualMessage,
    recoveryAvailable: true,
  };
}

let integritySchemaReady = false;

/**
 * Additive PostgreSQL integrity migration:
 * 1. Partial unique index on active (staging + published) questions.normalized_question_hash
 *    to guarantee concurrent generation workers can never insert duplicate questions.
 * 2. Persistent `lesson_question_fingerprints` table for cross-batch & cross-run deduplication.
 */
export async function ensureQuestionIntegritySchema(): Promise<void> {
  if (integritySchemaReady) return;
  try {
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_active_norm_hash
        ON questions (normalized_question_hash)
        WHERE status IN ('staging', 'published') AND normalized_question_hash IS NOT NULL;
    `);
  } catch (err: any) {
    console.warn('[IntegritySchema] uq_questions_active_norm_hash notice:', err?.message || err);
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS lesson_question_fingerprints (
        id SERIAL PRIMARY KEY,
        lesson_key VARCHAR(260) NOT NULL,
        lesson_title VARCHAR(255) NOT NULL,
        question_id INT,
        normalized_question_hash VARCHAR(64) NOT NULL,
        concept_fingerprint VARCHAR(160),
        answer_normalized VARCHAR(255),
        topic VARCHAR(200),
        language VARCHAR(24) NOT NULL DEFAULT 'english',
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (lesson_key, normalized_question_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_lqf_lesson_concept
        ON lesson_question_fingerprints (lesson_key, concept_fingerprint);
    `);
    integritySchemaReady = true;
  } catch (err: any) {
    console.warn('[IntegritySchema] lesson_question_fingerprints notice:', err?.message || err);
  }
}

/**
 * Persists accepted question fingerprints into `lesson_question_fingerprints` (idempotent).
 */
export async function recordLessonQuestionFingerprints(
  lessonKey: string,
  lessonTitle: string,
  language: string,
  items: Array<{
    questionId?: number | null;
    question: string;
    correctAnswerText?: string;
    topic?: string;
    normalizedQuestionHash?: string;
    conceptFingerprint?: string;
  }>,
  client?: { query: (sql: string, params?: any[]) => Promise<any> }
): Promise<void> {
  if (!items || items.length === 0) return;
  await ensureQuestionIntegritySchema();
  const executor = client || pool;
  for (const item of items) {
    const normHash = item.normalizedQuestionHash || computeNormalizedQuestionHash(item.question);
    const conceptFp = item.conceptFingerprint || computeConceptFingerprint(item.question, item.correctAnswerText);
    const ansNorm = normalizeText(item.correctAnswerText || '').slice(0, 240);
    await executor.query(
      `INSERT INTO lesson_question_fingerprints (
        lesson_key, lesson_title, question_id, normalized_question_hash,
        concept_fingerprint, answer_normalized, topic, language
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (lesson_key, normalized_question_hash) DO NOTHING`,
      [
        lessonKey.slice(0, 260),
        lessonTitle.slice(0, 255),
        item.questionId ?? null,
        normHash,
        conceptFp.slice(0, 160),
        ansNorm,
        String(item.topic || '').slice(0, 200),
        String(language || 'english').slice(0, 24),
      ]
    );
  }
}

/**
 * Loads all recorded normalized hashes and concept fingerprints for a lesson.
 */
export async function loadLessonQuestionFingerprints(lessonKey: string): Promise<{
  hashes: Set<string>;
  conceptFingerprints: Set<string>;
}> {
  await ensureQuestionIntegritySchema();
  const res = await pool.query(
    `SELECT normalized_question_hash, concept_fingerprint
     FROM lesson_question_fingerprints
     WHERE lesson_key = $1`,
    [lessonKey]
  );
  const hashes = new Set<string>();
  const conceptFingerprints = new Set<string>();
  for (const r of res.rows) {
    if (r.normalized_question_hash) hashes.add(String(r.normalized_question_hash));
    if (r.concept_fingerprint) conceptFingerprints.add(String(r.concept_fingerprint));
  }
  return { hashes, conceptFingerprints };
}
