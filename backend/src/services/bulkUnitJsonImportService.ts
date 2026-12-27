/**
 * bulkUnitJsonImportService.ts
 *
 * Bulk Unit-wise JSON Import with AI-Powered Automatic Syllabus Mapping.
 * Analyzes 10–50+ JSON files simultaneously, extracts multi-signal syllabus cues
 * (filename, JSON root/exam metadata, per-question metadata, and question content),
 * splits multi-lesson files if needed, maps onto the canonical PostgreSQL syllabus
 * hierarchy (Exam Group -> Subject -> Standard -> Unit -> Lesson -> Topic),
 * enforces 7-layer Question Bank duplicate detection + schema validation,
 * and executes safe transactional per-file imports into Question Bank staging.
 */

import crypto from 'crypto';
import pool from '../db';
import { naturalCompare } from '../utils/naturalSort';
import {
  canonicalizeBilingualConceptTokens,
  checkQuestionDuplicate,
  computeConceptFingerprint,
  computeNormalizedQuestionHash,
  DuplicateCheckResult,
  ExistingDbQuestionRecord,
  isValidQuestionText,
  normalizeOptionForComparison,
  normalizeText,
  resolveCorrectAnswerIndex,
  tokenSet,
} from './questionValidator';
import { validateAndNormalizeJsonSource } from './previousPaperAIService';
import {
  computeTitleSimilarity,
  normalizeGroupId,
  normalizeLessonTitle,
  TnpscGroupId,
} from './unifiedLessonMappingService';
import { invalidateQuestionCountCaches } from './questionCountService';
import { invalidateCachePrefix } from '../utils/cache';
import { dedupeCanonicalLessons } from './canonicalLessonCatalog';

// ---------------------------------------------------------------------------
// Types & Interfaces
// ---------------------------------------------------------------------------

export type BulkFileMappingStatus = 'MAPPED' | 'MANUAL_REVIEW' | 'UNMAPPED' | 'INVALID';
export type BulkFileImportStatus = 'PENDING' | 'IMPORTING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
export type BulkQuestionValidationStatus = 'valid' | 'duplicate' | 'invalid' | 'needs_review';

export interface SyllabusLessonNode {
  examGroup: TnpscGroupId;
  subjectId: string;
  subjectName: string;
  standard: number;
  unitId: number;
  syllabusUnitId: number;
  unitTitle: string;
  unitDisplayOrder: number;
  lessonId: string;
  lessonNumber: string;
  lessonTitle: string;
  lessonDisplayOrder: number;
  term: string | null;
  topics: string[];
}

export interface SyllabusDestinationRef {
  examGroup: TnpscGroupId;
  subjectId: string;
  subjectName: string;
  standard: number;
  unitId: number;
  syllabusUnitId: number | null;
  unitTitle: string;
  lessonId: string | null;
  lessonNumber: string;
  lessonTitle: string;
  topic: string;
  availableTopics?: string[];
}

export interface CandidateMappingOption extends SyllabusDestinationRef {
  confidence: number;
  reason: string;
}

export interface BulkDefaultContext {
  fullImportMode?: boolean;
  category?: string;
  subject?: string;
  classId?: number;
  unitId?: number;
  medium?: 'English' | 'Tamil' | 'Bilingual';
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  targetSystem?: 'study_materials' | 'main_practice';
  sourceReference?: string;
}

export interface BulkAnalyzedQuestion {
  questionKey: string;
  sourceOrder: number;
  sourceQuestionId: string;
  questionNumber: string;
  questionText: string;
  options: [string, string, string, string];
  rawOptionsList?: string[];
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: number | null;
  correctAnswerLetter: 'A' | 'B' | 'C' | 'D' | null;
  explanation: string | null;
  questionType?: string | null;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  language: 'english' | 'tamil' | 'bilingual';
  sourceReference: string | null;
  detectedHints: {
    examGroup?: string | null;
    subject?: string | null;
    standard?: number | null;
    unit?: number | null;
    lessonNumber?: string | null;
    lessonTitle?: string | null;
    lessonId?: string | null;
    topic?: string | null;
  };
  mappingStatus: BulkFileMappingStatus;
  mappingConfidence: number;
  mappingReason: string;
  destination: SyllabusDestinationRef | null;
  validationStatus: BulkQuestionValidationStatus;
  duplicateInfo: {
    isDuplicate: boolean;
    reason: string | null;
    method: string | null;
    matchedQuestion: string | null;
    inBatchFile?: string | null;
  } | null;
  issues: string[];
  warnings: string[];
  approvedForImport: boolean;
  importedQuestionId: number | null;
  rawOriginal?: Record<string, any>;
}

export interface BulkAnalyzedFileRecord {
  fileId: string;
  uploadOrder: number;
  filename: string;
  byteSize: number;
  mappingStatus: BulkFileMappingStatus;
  importStatus: BulkFileImportStatus;
  mappingConfidence: number;
  mappingStrategy: string;
  mappingExplanation: string;
  conflicts: string[];
  isSplitAcrossLessons: boolean;
  detectedHints: {
    examGroup: string | null;
    subject: string | null;
    standard: number | null;
    unit: number | null;
    unitTitle: string | null;
    lessonNumber: string | null;
    lessonTitle: string | null;
    topic: string | null;
    language: string | null;
  };
  primaryDestination: SyllabusDestinationRef | null;
  candidates: CandidateMappingOption[];
  lessonGroups: Array<{
    groupKey: string;
    destination: SyllabusDestinationRef | null;
    mappingStatus: BulkFileMappingStatus;
    questionCount: number;
    validCount: number;
    duplicateCount: number;
    invalidCount: number;
    reviewCount: number;
  }>;
  stats: {
    detectedQuestions: number;
    validQuestions: number;
    invalidQuestions: number;
    missingAnswers: number;
    missingOptions: number;
    duplicateQuestions: number;
    reviewQuestions: number;
  };
  errors: string[];
  warnings: string[];
  questions: BulkAnalyzedQuestion[];
  importResult: {
    importedCount: number;
    updatedCount: number;
    skippedDuplicates: number;
    invalidSkipped: number;
    reviewSkipped: number;
    savedIds: number[];
    error: string | null;
    importedAt: string | null;
  };
}

export interface BulkSessionSummary {
  fullImportMode: boolean;
  totalFiles: number;
  analyzedFiles: number;
  mappedFiles: number;
  manualReviewFiles: number;
  unmappedFiles: number;
  invalidFiles: number;
  totalQuestions: number;
  readyToImportQuestions: number;
  mappingReviewQuestions: number;
  validQuestions: number;
  invalidQuestions: number;
  missingAnswers: number;
  missingOptions: number;
  duplicateQuestions: number;
  reviewQuestions: number;
  filesProcessed: number;
  questionsImported: number;
  questionsRejected: number;
  questionsSkipped: number;
  duplicatesSkipped: number;
  failedFiles: number;
}

export interface UnitGroupedBucket {
  unitKey: string;
  examGroup: string;
  subjectId: string;
  subjectName: string;
  standard: number;
  unitId: number;
  unitTitle: string;
  lessons: Array<{
    lessonKey: string;
    lessonId: string | null;
    lessonNumber: string;
    lessonTitle: string;
    topics: string[];
    fileIds: string[];
    filenames: string[];
    totalQuestions: number;
    validQuestions: number;
    duplicateQuestions: number;
    invalidQuestions: number;
    reviewQuestions: number;
    importedQuestions: number;
    mappingStatus: BulkFileMappingStatus;
  }>;
  totalQuestions: number;
  validQuestions: number;
  importedQuestions: number;
}

export interface BulkSessionSnapshot {
  sessionId: string;
  status: string;
  defaultContext: BulkDefaultContext;
  summary: BulkSessionSummary;
  unitGroups: UnitGroupedBucket[];
  files: BulkAnalyzedFileRecord[];
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Schema Initialization
// ---------------------------------------------------------------------------

let schemaEnsured = false;

export async function ensureBulkUnitJsonSchema(): Promise<void> {
  if (schemaEnsured) return;
  const client = await pool.connect();
  try {
    await client.query(`
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_question_id VARCHAR(64);
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_type VARCHAR(48);
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS raw_original_json JSONB;
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS question_type VARCHAR(64);
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS bulk_import_batch_id VARCHAR(80);
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS bulk_source_file_id VARCHAR(80);
      ALTER TABLE questions ADD COLUMN IF NOT EXISTS bulk_source_order INT;

      -- Allow missing answers & explanations to be preserved faithfully without fabricating data
      ALTER TABLE questions ALTER COLUMN correct_answer DROP NOT NULL;
      ALTER TABLE questions DROP CONSTRAINT IF EXISTS questions_correct_answer_check;
      ALTER TABLE questions ADD CONSTRAINT questions_correct_answer_check
        CHECK (correct_answer IS NULL OR (correct_answer >= 0 AND correct_answer <= 3));
      ALTER TABLE questions ALTER COLUMN explanation DROP NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_bulk_import_source_record
        ON questions (bulk_import_batch_id, bulk_source_file_id, bulk_source_order)
        WHERE bulk_import_batch_id IS NOT NULL
          AND bulk_source_file_id IS NOT NULL
          AND bulk_source_order IS NOT NULL;

      CREATE TABLE IF NOT EXISTS bulk_json_import_sessions (
        session_id VARCHAR(80) PRIMARY KEY,
        admin_user_id INT,
        default_context JSONB NOT NULL DEFAULT '{}'::jsonb,
        status VARCHAR(32) NOT NULL DEFAULT 'ready',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS bulk_json_import_files (
        file_id VARCHAR(80) PRIMARY KEY,
        session_id VARCHAR(80) NOT NULL REFERENCES bulk_json_import_sessions(session_id) ON DELETE CASCADE,
        upload_order INT NOT NULL DEFAULT 1,
        filename TEXT NOT NULL,
        byte_size INT NOT NULL DEFAULT 0,
        file_sha256 VARCHAR(64) NOT NULL,
        mapping_status VARCHAR(32) NOT NULL DEFAULT 'UNMAPPED',
        import_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
        analysis_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        import_result JSONB NOT NULL DEFAULT '{}'::jsonb,
        retry_count INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_bulk_json_import_files_session
        ON bulk_json_import_files (session_id, upload_order);
    `);

    // Scope unique_lesson_question so bulk_unit_json can store duplicate question texts as independent records
    // while keeping ON CONFLICT (lesson_title, question_text) intact for all non-bulk workflows.
    const conRes = await client.query(
      `SELECT 1 FROM pg_constraint c JOIN pg_class t ON c.conrelid = t.oid
       WHERE t.relname = 'questions' AND c.conname = 'unique_lesson_question'`
    );
    if (conRes.rows.length > 0) {
      await client.query(`ALTER TABLE questions DROP CONSTRAINT IF EXISTS unique_lesson_question;`);
    }
    const idxRes = await client.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'questions' AND indexname = 'unique_lesson_question'`
    );
    if (idxRes.rows.length === 0 || !String(idxRes.rows[0].indexdef || '').includes('bulk_unit_json')) {
      await client.query(`DROP INDEX IF EXISTS unique_lesson_question;`);
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS unique_lesson_question
          ON questions (lesson_title, question_text)
          WHERE COALESCE(source_type, '') <> 'bulk_unit_json';
      `);
    }

    schemaEnsured = true;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Syllabus Normalization & Catalog Loading
// ---------------------------------------------------------------------------

const SUBJECT_NAMES: Record<string, string> = {
  'general-studies': 'General Studies',
  aptitude: 'Aptitude and Mental Ability',
  'general-tamil': 'General Tamil',
  'general-english': 'General English',
};

export function normalizeSubjectSlug(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (
    s === 'general-studies' ||
    s === 'gs' ||
    /general\s*studies|general\s*science|\bscience\b|physics|chemistry|biology|botany|zoology|history|polity|civics|geography|econom|heritage|\binm\b|indian\s+national\s+movement|tn\s+admin/.test(
      s
    )
  ) {
    return 'general-studies';
  }
  if (s === 'aptitude' || /aptitude|mental\s*ability|math|reasoning|quantitative/.test(s)) {
    return 'aptitude';
  }
  if (s === 'general-tamil' || /general\s*tamil|\btamil\b|தமிழ்|இலக்கணம்|இலக்கியம்/.test(s)) {
    return 'general-tamil';
  }
  if (s === 'general-english' || /general\s*english|\benglish\b/.test(s)) {
    return 'general-english';
  }
  return s.replace(/\s+/g, '-');
}

function normalizeSubjectIdCol(rawSubjectId: string, rawUnitTitle?: string | null): string {
  const bare = String(rawSubjectId || '')
    .toLowerCase()
    .replace(/^group[0-9a-z]+-/, '')
    .trim();
  if (['general-studies', 'aptitude', 'general-tamil', 'general-english'].includes(bare)) {
    return bare;
  }
  return normalizeSubjectSlug(bare || rawUnitTitle || 'general-studies') || 'general-studies';
}

function parseMatchedTopicsJson(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          return String((item as any).topic_name || (item as any).title || (item as any).name || '').trim();
        }
        return '';
      })
      .filter(Boolean);
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parseMatchedTopicsJson(parsed);
    } catch {
      return raw
        .split(/[,;]/)
        .map((t) => t.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function cleanStringList(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const t = String(raw || '').trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(t);
    }
  }
  return out;
}

export async function loadSyllabusCatalog(): Promise<SyllabusLessonNode[]> {
  const res = await pool.query(`
    SELECT
      l.id AS lesson_id,
      l.exam_id,
      l.subject_id,
      l.standard_number,
      l.lesson_number,
      l.title AS lesson_title,
      l.term,
      l.display_order AS lesson_display_order,
      l.matched_topics,
      u.id AS syllabus_unit_id,
      u.unit_number,
      u.title AS unit_title,
      u.display_order AS unit_display_order,
      COALESCE(
        ARRAY_AGG(t.topic_name ORDER BY t.display_order ASC, t.id ASC)
        FILTER (WHERE t.id IS NOT NULL AND t.is_active = true),
        '{}'::text[]
      ) AS topic_names
    FROM syllabus_lessons l
    LEFT JOIN syllabus_units u ON u.id = l.unit_id
    LEFT JOIN syllabus_topics t ON t.lesson_id = l.id
    WHERE l.is_active = true
      AND COALESCE(u.is_active, true) = true
    GROUP BY l.id, u.id
    ORDER BY l.standard_number ASC, COALESCE(u.unit_number, 999) ASC, l.display_order ASC, l.lesson_number ASC, l.exam_id ASC, l.id ASC
  `);

  const nodes: SyllabusLessonNode[] = res.rows.map((r: any) => {
    const subjectId = normalizeSubjectIdCol(String(r.subject_id || ''), r.unit_title);
    const dbTopics = Array.isArray(r.topic_names) ? r.topic_names.map(String) : [];
    const matchedTopics = parseMatchedTopicsJson(r.matched_topics);
    const topics = cleanStringList(dbTopics.length > 0 ? dbTopics : matchedTopics);

    return {
      examGroup: normalizeGroupId(r.exam_id),
      subjectId,
      subjectName: SUBJECT_NAMES[subjectId] || 'General Studies',
      standard: Number(r.standard_number || 6),
      unitId: Number(r.unit_number || 1),
      syllabusUnitId: Number(r.syllabus_unit_id || 0),
      unitTitle: String(r.unit_title || `Unit ${r.unit_number || 1}`).trim(),
      unitDisplayOrder: Number(r.unit_display_order || r.unit_number || 0),
      lessonId: String(r.lesson_id),
      lessonNumber: String(r.lesson_number || '').trim(),
      lessonTitle: String(r.lesson_title || '').trim(),
      lessonDisplayOrder: Number(r.lesson_display_order || 0),
      term: r.term ? String(r.term) : null,
      topics,
    };
  });

  // Legacy duplicate DB rows for the same lesson identity can carry
  // divergent titles; collapse them deterministically (canonical seed
  // row wins) so importer, filter and modal always see one title.
  const deduped = dedupeCanonicalLessons(nodes, (n) => ({
    examId: n.examGroup,
    subjectId: n.subjectId,
    standard: n.standard,
    unitNumber: n.unitId,
    lessonNumber: n.lessonNumber,
    lessonId: n.lessonId,
    title: n.lessonTitle,
  }));

  deduped.sort((a, b) => {
    if (a.standard !== b.standard) return a.standard - b.standard;
    if (a.unitId !== b.unitId) return a.unitId - b.unitId;
    return naturalCompare(a.lessonNumber || a.lessonTitle, b.lessonNumber || b.lessonTitle);
  });

  return deduped;
}

// ---------------------------------------------------------------------------
// Signal Extraction (Filename, JSON Root Meta, Question Item Meta, Content)
// ---------------------------------------------------------------------------

interface ExtractedSyllabusHints {
  examGroup: TnpscGroupId | null;
  subjectSlug: string | null;
  subjectRaw: string | null;
  standard: number | null;
  unit: number | null;
  unitTitle: string | null;
  lessonNumber: string | null;
  lessonTitle: string | null;
  lessonId: string | null;
  topic: string | null;
  language: 'english' | 'tamil' | 'bilingual' | null;
  difficulty: 'Easy' | 'Medium' | 'Hard' | null;
  sourceReference: string | null;
  slugKeywords: string[];
}

const FILENAME_NOISE_TOKENS = new Set([
  'json', 'tnpsc', 'mcq', 'mcqs', 'question', 'questions', 'qns', 'qs', 'set', 'batch',
  'import', 'staging', 'final', 'v1', 'v2', 'group', 'group1', 'group2', 'group2a', 'group4',
  'g1', 'g2', 'g4', 'std', 'class', 'standard', 'unit', 'lesson', 'chapter', 'part', 'term',
  'general', 'studies', 'gs', 'tamil', 'english', 'medium', 'aptitude', 'mental', 'ability',
  'prelims', 'main', 'the', 'and', 'of', 'in', 'for', 'with',
]);

function extractHintsFromFilename(filename: string): Partial<ExtractedSyllabusHints> {
  const base = String(filename || '').replace(/\.json$/i, '').trim();
  if (!base) return {};
  const normalized = base.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();

  let examGroup: TnpscGroupId | null = null;
  if (/\bgroup\s*2\s*a\b|\bg2a\b/i.test(normalized)) examGroup = 'group2a';
  else if (/\bgroup\s*2\b|\bg2\b/i.test(normalized)) examGroup = 'group2';
  else if (/\bgroup\s*4\b|\bg4\b|\bvao\b/i.test(normalized)) examGroup = 'group4';
  else if (/\bgroup\s*1\b|\bg1\b/i.test(normalized)) examGroup = 'group1';

  let standard: number | null = null;
  const stdMatch =
    normalized.match(/\b(?:std|class|standard)\s*0?([6-9]|1[0-2])\b/i) ||
    normalized.match(/\b0?([6-9]|1[0-2])(?:th|st|nd|rd)\b/i);
  if (stdMatch && stdMatch[1]) {
    standard = Number(stdMatch[1]);
  }

  let subjectSlug: string | null = null;
  let subjectRaw: string | null = null;
  if (/general\s*tamil|\bg\s*tamil\b|tamil\s*ilakkanam|tamil\s*ilakkiyam|தமிழ்/i.test(normalized)) {
    subjectSlug = 'general-tamil';
    subjectRaw = 'General Tamil';
  } else if (/general\s*english|\bg\s*english\b/i.test(normalized)) {
    subjectSlug = 'general-english';
    subjectRaw = 'General English';
  } else if (/aptitude|mental\s*ability|reasoning|\bmaths?\b/i.test(normalized)) {
    subjectSlug = 'aptitude';
    subjectRaw = 'Aptitude and Mental Ability';
  } else if (/general\s*studies|\bgs\b|science|physics|chemistry|biology|history|polity|civics|geography|econom|heritage/i.test(normalized)) {
    subjectSlug = 'general-studies';
    subjectRaw = 'General Studies';
  }

  let unit: number | null = null;
  const unitMatch = normalized.match(/\b(?:unit|u)\s*0?(\d{1,2})\b/i);
  if (unitMatch && unitMatch[1]) {
    unit = Number(unitMatch[1]);
  }

  let lessonNumber: string | null = null;
  const explicitLessonMatch = base.match(/(?:lesson|ch|chapter|lsn)[_\s-]*(\d{1,2})[._-](\d{1,2})\b/i);
  const compactDotMatch = base.match(/(?:^|[_\-\s])(\d{1,2})\.(\d{1,2})(?:[_\-\s]|$)/);
  // e.g. tnpsc_group1_7th_1_2_motion_velocity_and_acceleration_50_mcqs
  const compactStdUnitLesson = base.match(
    /(?:(?:6|7|8|9|10|11|12)(?:th)?|std[_\s-]*\d{1,2})[_\s-]+(\d{1,2})[_\s-]+(\d{1,2})(?=[_\s-]+(?:[a-z\u0B80-\u0BFF]))/i
  );

  if (explicitLessonMatch) {
    lessonNumber = `${Number(explicitLessonMatch[1])}.${Number(explicitLessonMatch[2])}`;
    if (unit === null) unit = Number(explicitLessonMatch[1]);
  } else if (compactDotMatch) {
    lessonNumber = `${Number(compactDotMatch[1])}.${Number(compactDotMatch[2])}`;
    if (unit === null) unit = Number(compactDotMatch[1]);
  } else if (compactStdUnitLesson) {
    const uNum = Number(compactStdUnitLesson[1]);
    const lNum = Number(compactStdUnitLesson[2]);
    if (uNum >= 1 && uNum <= 10 && lNum >= 1 && lNum <= 30) {
      lessonNumber = `${uNum}.${lNum}`;
      if (unit === null) unit = uNum;
    }
  }

  let language: 'english' | 'tamil' | 'bilingual' | null = null;
  if (/[\u0B80-\u0BFF]/.test(base) || /\b(?:tamil_med|ta_med|tamil_medium)\b/i.test(base)) {
    language = 'tamil';
  } else if (/\bbilingual\b/i.test(normalized)) {
    language = 'bilingual';
  } else if (/\b(?:eng_med|en_med|english_medium)\b/i.test(base)) {
    language = 'english';
  }

  const slugKeywords = normalized
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !FILENAME_NOISE_TOKENS.has(w));

  return {
    examGroup,
    subjectSlug,
    subjectRaw,
    standard,
    unit,
    lessonNumber,
    language,
    slugKeywords,
  };
}

function parseUnitNumberFromRaw(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 20) return raw;
  const s = String(raw).trim();
  const m = s.match(/(?:unit|அலகு|u)?\s*[:#-]?\s*(\d{1,2})\b/i);
  if (m && m[1]) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 20) return n;
  }
  return null;
}

function parseStandardFromRaw(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 6 && raw <= 12) return raw;
  const m = String(raw).match(/\b([6-9]|1[0-2])\b/);
  if (m && m[1]) return Number(m[1]);
  return null;
}

function parseLanguageFromRaw(raw: unknown): 'english' | 'tamil' | 'bilingual' | null {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('bilingual')) return 'bilingual';
  if (s.includes('tam') || s === 'ta') return 'tamil';
  if (s.includes('eng') || s === 'en') return 'english';
  return null;
}

function parseDifficultyFromRaw(raw: unknown): 'Easy' | 'Medium' | 'Hard' | null {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'easy' || s === 'simple' || s === 'basic') return 'Easy';
  if (s === 'hard' || s === 'difficult' || s === 'advanced') return 'Hard';
  if (s === 'medium' || s === 'moderate') return 'Medium';
  return null;
}

function extractHintsFromObject(obj: Record<string, any> | null | undefined): Partial<ExtractedSyllabusHints> {
  if (!obj || typeof obj !== 'object') return {};
  const metaSources = [
    obj.syllabus && typeof obj.syllabus === 'object' ? obj.syllabus : null,
    obj.metadata && typeof obj.metadata === 'object' ? obj.metadata : null,
    obj.meta && typeof obj.meta === 'object' ? obj.meta : null,
    obj.exam && typeof obj.exam === 'object' ? obj.exam : null,
    obj,
  ].filter(Boolean) as Array<Record<string, any>>;

  const merged: Record<string, any> = {};
  // Lowest precedence first -> highest precedence last
  for (let i = metaSources.length - 1; i >= 0; i--) {
    Object.assign(merged, metaSources[i]);
  }

  const rawGroup = merged.examGroup ?? merged.exam_group ?? merged.examGroupId ?? merged.exam_id ?? merged.group ?? merged.category;
  const rawSubj = merged.subject ?? merged.subjectName ?? merged.subject_name ?? merged.subjectId ?? merged.subject_id;
  const rawStd = merged.standard ?? merged.standardNumber ?? merged.standard_number ?? merged.classId ?? merged.class_id ?? merged.class;
  const rawUnit = merged.unitId ?? merged.unit_id ?? merged.unitNumber ?? merged.unit_number ?? merged.unit;
  const rawUnitTitle = merged.unitTitle ?? merged.unit_title ?? merged.unitName ?? merged.unit_name;
  const rawLessonNum = merged.lessonNumber ?? merged.lesson_number ?? merged.lessonNo ?? merged.lesson_no ?? merged.lessonCode;
  const rawLessonTitle = merged.lessonTitle ?? merged.lesson_title ?? merged.lessonName ?? merged.lesson_name ?? merged.lesson;
  const rawLessonId = merged.lessonId ?? merged.lesson_id;
  const rawTopic = merged.topic ?? merged.topicName ?? merged.topic_name ?? merged.subtopic;
  const rawLang = merged.medium ?? merged.language ?? merged.lang;
  const rawDiff = merged.difficulty ?? merged.level;
  const rawRef = merged.sourceReference ?? merged.source_reference ?? merged.reference;

  let lessonNumStr: string | null = rawLessonNum ? String(rawLessonNum).trim() : null;
  let cleanLessonTitle: string | null = rawLessonTitle ? String(rawLessonTitle).trim() : null;

  // If lessonTitle embeds number like "1.2 Matter & Atomic Structure", extract both
  if (cleanLessonTitle) {
    const m = cleanLessonTitle.match(/^\s*(?:lesson|பாடம்)?\s*(\d{1,2}\.\d{1,2})\s*[-:.]?\s*(.+)$/i);
    if (m) {
      if (!lessonNumStr) lessonNumStr = m[1];
      if (m[2]?.trim()) cleanLessonTitle = m[2].trim();
    }
  }
  if (lessonNumStr) {
    const mNum = lessonNumStr.match(/(\d{1,2})[._](\d{1,2})/);
    if (mNum) lessonNumStr = `${Number(mNum[1])}.${Number(mNum[2])}`;
  }

  const parsedUnit = parseUnitNumberFromRaw(rawUnit) ?? (lessonNumStr ? parseUnitNumberFromRaw(lessonNumStr.split('.')[0]) : null);

  return {
    examGroup: rawGroup ? normalizeGroupId(String(rawGroup)) : null,
    subjectSlug: rawSubj ? normalizeSubjectSlug(String(rawSubj)) : null,
    subjectRaw: rawSubj ? String(rawSubj).trim() : null,
    standard: parseStandardFromRaw(rawStd),
    unit: parsedUnit,
    unitTitle: rawUnitTitle ? String(rawUnitTitle).trim() : null,
    lessonNumber: lessonNumStr,
    lessonTitle: cleanLessonTitle,
    lessonId: rawLessonId ? String(rawLessonId).trim() : null,
    topic: rawTopic ? String(rawTopic).trim() : null,
    language: parseLanguageFromRaw(rawLang),
    difficulty: parseDifficultyFromRaw(rawDiff),
    sourceReference: rawRef ? String(rawRef).trim() : null,
  };
}

function mergeHints(
  base: Partial<ExtractedSyllabusHints>,
  override: Partial<ExtractedSyllabusHints>
): ExtractedSyllabusHints {
  return {
    examGroup: override.examGroup ?? base.examGroup ?? null,
    subjectSlug: override.subjectSlug ?? base.subjectSlug ?? null,
    subjectRaw: override.subjectRaw ?? base.subjectRaw ?? null,
    standard: override.standard ?? base.standard ?? null,
    unit: override.unit ?? base.unit ?? null,
    unitTitle: override.unitTitle ?? base.unitTitle ?? null,
    lessonNumber: override.lessonNumber ?? base.lessonNumber ?? null,
    lessonTitle: override.lessonTitle ?? base.lessonTitle ?? null,
    lessonId: override.lessonId ?? base.lessonId ?? null,
    topic: override.topic ?? base.topic ?? null,
    language: override.language ?? base.language ?? null,
    difficulty: override.difficulty ?? base.difficulty ?? null,
    sourceReference: override.sourceReference ?? base.sourceReference ?? null,
    slugKeywords: Array.from(new Set([...(base.slugKeywords || []), ...(override.slugKeywords || [])])),
  };
}

// ---------------------------------------------------------------------------
// Intelligent Syllabus Mapping Engine
// ---------------------------------------------------------------------------

function tokenizePlain(text: string): string[] {
  const stop = new Set(['and', 'the', 'of', 'in', 'to', 'for', 'with', 'from', 'unit', 'lesson', 'which', 'what', 'following']);
  return normalizeLessonTitle(text)
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !stop.has(w));
}

function resolveBestTopicForNode(
  node: SyllabusLessonNode,
  topicHint: string | null | undefined,
  sampleQuestionTexts: string[]
): { topic: string; topicMatched: boolean } {
  if (node.topics.length === 0) {
    return { topic: (topicHint || node.lessonTitle || 'General').trim(), topicMatched: false };
  }

  if (topicHint && topicHint.trim()) {
    const cleanHint = topicHint.trim();
    const exact = node.topics.find((t) => normalizeLessonTitle(t) === normalizeLessonTitle(cleanHint));
    if (exact) return { topic: exact, topicMatched: true };

    let best: { topic: string; score: number } | null = null;
    for (const t of node.topics) {
      const sim = computeTitleSimilarity(cleanHint, t);
      if (!best || sim > best.score) best = { topic: t, score: sim };
    }
    if (best && best.score >= 55) {
      return { topic: best.topic, topicMatched: true };
    }
  }

  // Score node topics against question text keywords if no explicit topic hint matched
  if (sampleQuestionTexts.length > 0) {
    const combinedText = normalizeText(sampleQuestionTexts.slice(0, 12).join(' '));
    let bestContentTopic: { topic: string; hits: number } | null = null;
    for (const t of node.topics) {
      const toks = tokenizePlain(t);
      if (toks.length === 0) continue;
      const hits = toks.filter((tok) => combinedText.includes(tok.toLowerCase())).length;
      if (hits > 0 && (!bestContentTopic || hits > bestContentTopic.hits)) {
        bestContentTopic = { topic: t, hits };
      }
    }
    if (bestContentTopic) {
      return { topic: bestContentTopic.topic, topicMatched: true };
    }
  }

  return { topic: node.topics[0], topicMatched: false };
}

interface ResolutionOutcome {
  mappingStatus: BulkFileMappingStatus;
  confidence: number;
  strategy: string;
  explanation: string;
  conflicts: string[];
  destination: SyllabusDestinationRef | null;
  candidates: CandidateMappingOption[];
}

const preparedNodeCache = new WeakMap<
  SyllabusLessonNode,
  { normTitle: string; haystack: string; conceptTokens: string[] }
>();

function getPreparedNodeInfo(node: SyllabusLessonNode) {
  let cached = preparedNodeCache.get(node);
  if (!cached) {
    const normTitle = normalizeLessonTitle(node.lessonTitle);
    const haystack = `${normTitle} ${node.topics.map(normalizeLessonTitle).join(' ')}`;
    const conceptTokens = cleanStringList([
      ...tokenizePlain(node.lessonTitle),
      ...node.topics.flatMap((t) => tokenizePlain(t)),
      ...Array.from(canonicalizeBilingualConceptTokens(`${node.lessonTitle} ${node.topics.join(' ')}`)),
    ]).filter((tok) => tok.length >= 3);
    cached = { normTitle, haystack, conceptTokens };
    preparedNodeCache.set(node, cached);
  }
  return cached;
}

export function resolveHintsAgainstCatalog(
  hints: ExtractedSyllabusHints,
  catalog: SyllabusLessonNode[],
  sampleQuestionTexts: string[],
  defaultContext: BulkDefaultContext
): ResolutionOutcome {
  const effectiveGroup = hints.examGroup || (defaultContext.category ? normalizeGroupId(defaultContext.category) : null);
  const groupCandidates =
    effectiveGroup === 'group2a'
      ? new Set<TnpscGroupId>(['group2a', 'group2'])
      : effectiveGroup
        ? new Set<TnpscGroupId>([effectiveGroup])
        : null;

  const combinedSampleText = normalizeText(sampleQuestionTexts.slice(0, 15).join(' '));
  const sampleConceptSet = combinedSampleText
    ? canonicalizeBilingualConceptTokens(sampleQuestionTexts.slice(0, 15).join(' '))
    : new Set<string>();
  const slugAndTitleTokens = Array.from(
    new Set([
      ...(hints.slugKeywords || []),
      ...tokenizePlain(hints.lessonTitle || ''),
      ...tokenizePlain(hints.topic || ''),
    ])
  );
  // Skip slow full-catalog content scan when filename/metadata already states explicit lessonTitle or lessonNumber
  const shouldScanContent = Boolean(combinedSampleText && (!hints.lessonTitle || slugAndTitleTokens.length < 2));

  // Score all active syllabus lesson nodes
  interface ScoredNode {
    node: SyllabusLessonNode;
    score: number;
    reasons: string[];
    conflicts: string[];
    exactMatch: boolean;
    titleSimilarity: number;
  }

  const scored: ScoredNode[] = [];

  for (const node of catalog) {
    let score = 0;
    const reasons: string[] = [];
    const conflicts: string[] = [];
    let exactMatch = false;
    let titleSimilarity = 0;

    // HARD FILTERS: explicit hierarchy metadata must never be overridden by
    // fuzzy title/keyword similarity. A Std 8 file must not map to Std 6,
    // a Unit 7 lesson must not map to Unit 6, etc. Group 2 / 2A are the
    // only equivalence (combined TNPSC Group 2, 2A paper).
    const groupEquivalent =
      !hints.examGroup ||
      node.examGroup === hints.examGroup ||
      ((hints.examGroup === 'group2' || hints.examGroup === 'group2a') &&
        (node.examGroup === 'group2' || node.examGroup === 'group2a'));
    if (!groupEquivalent) continue;
    if (hints.standard !== null && node.standard !== hints.standard) continue;
    if (hints.subjectSlug && node.subjectId !== hints.subjectSlug) continue;
    if (hints.unit !== null && node.unitId !== hints.unit) continue;
    if (
      hints.lessonNumber &&
      node.lessonNumber &&
      node.lessonNumber.toLowerCase() !== hints.lessonNumber.toLowerCase()
    ) continue;

    // Group preference / filter
    const groupMatches = !groupCandidates || groupCandidates.has(node.examGroup);
    if (hints.examGroup && node.examGroup === hints.examGroup) {
      score += 12;
      reasons.push(`Exam group match (${node.examGroup})`);
    } else if (groupMatches) {
      score += 6;
    } else if (hints.examGroup) {
      score -= 18;
    }

    // Standard match or conflict
    if (hints.standard !== null) {
      if (node.standard === hints.standard) {
        score += 22;
        reasons.push(`Standard ${node.standard} match`);
      } else {
        score -= 35;
        conflicts.push(`Standard mismatch: file indicates Std ${hints.standard}, syllabus lesson belongs to Std ${node.standard}`);
      }
    }

    // Subject match or conflict
    if (hints.subjectSlug) {
      if (node.subjectId === hints.subjectSlug) {
        score += 18;
        reasons.push(`Subject match (${node.subjectName})`);
      } else {
        score -= 35;
        conflicts.push(`Subject mismatch: file indicates "${hints.subjectRaw || hints.subjectSlug}", lesson belongs to "${node.subjectName}"`);
      }
    }

    // Unit match or conflict
    if (hints.unit !== null) {
      if (node.unitId === hints.unit) {
        score += 16;
        reasons.push(`Unit ${node.unitId} match`);
      } else {
        score -= 22;
        conflicts.push(`Unit mismatch: file indicates Unit ${hints.unit}, lesson belongs to Unit ${node.unitId}`);
      }
    }

    // Unit title bonus
    if (hints.unitTitle) {
      const unitSim = computeTitleSimilarity(hints.unitTitle, node.unitTitle);
      if (unitSim >= 75) {
        score += 10;
        reasons.push(`Unit title similarity ${unitSim}%`);
      }
    }

    // 1. Exact lesson ID match
    if (hints.lessonId && node.lessonId.toLowerCase() === hints.lessonId.toLowerCase()) {
      score += 130;
      exactMatch = true;
      reasons.push(`Exact lesson_id "${node.lessonId}"`);
    }

    // 2. Lesson number match (e.g. "1.2")
    if (hints.lessonNumber && node.lessonNumber) {
      if (node.lessonNumber.toLowerCase() === hints.lessonNumber.toLowerCase()) {
        score += 48;
        reasons.push(`Lesson number ${node.lessonNumber} match`);
      }
    }

    // 3. Lesson title similarity
    if (hints.lessonTitle) {
      const sim = computeTitleSimilarity(hints.lessonTitle, node.lessonTitle);
      titleSimilarity = sim;
      if (sim >= 95) {
        score += 85;
        exactMatch = true;
        reasons.push(`Exact normalized lesson title ("${node.lessonTitle}")`);
      } else if (sim >= 70) {
        score += Math.round(sim * 0.8);
        reasons.push(`Normalized title similarity ${sim}%`);
      } else if (sim >= 45) {
        score += Math.round(sim * 0.5);
        reasons.push(`Partial title similarity ${sim}%`);
      }
    }

    // 4. Slug / keyword matching against lesson title + topics
    const prep = getPreparedNodeInfo(node);
    if (slugAndTitleTokens.length > 0) {
      const hits = slugAndTitleTokens.filter((kw) => prep.haystack.includes(kw.toLowerCase()));
      if (hits.length > 0) {
        const ratio = hits.length / slugAndTitleTokens.length;
        score += Math.round(hits.length * 14 + ratio * 22);
        reasons.push(`Matched keywords: ${hits.slice(0, 4).join(', ')}`);
      }
    }

    // 5. Topic match
    if (hints.topic && node.topics.length > 0) {
      let bestTopicSim = 0;
      for (const t of node.topics) {
        const sim = computeTitleSimilarity(hints.topic, t);
        if (sim > bestTopicSim) bestTopicSim = sim;
      }
      if (bestTopicSim >= 85) {
        score += 48;
        reasons.push(`Exact/high topic match (${bestTopicSim}%)`);
      } else if (bestTopicSim >= 60) {
        score += 28;
        reasons.push(`Topic similarity (${bestTopicSim}%)`);
      }
    }

    // 6. Question content verification against precomputed lesson + topic tokens
    if (shouldScanContent && prep.conceptTokens.length > 0 && conflicts.length === 0) {
      const contentHits = prep.conceptTokens.filter(
        (tok) => combinedSampleText.includes(tok.toLowerCase()) || sampleConceptSet.has(tok.toLowerCase())
      );
      if (contentHits.length >= 2) {
        score += Math.min(36, contentHits.length * 6);
        reasons.push(`Question content overlap (${contentHits.length} concept tokens)`);
      } else if (contentHits.length === 1 && !hints.lessonTitle && slugAndTitleTokens.length === 0) {
        score += 8;
      }
    }

    if (score > 15) {
      scored.push({ node, score, reasons, conflicts, exactMatch, titleSimilarity });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const buildCandidateOption = (s: ScoredNode): CandidateMappingOption => {
    const resolvedTopic = resolveBestTopicForNode(s.node, hints.topic, sampleQuestionTexts);
    return {
      examGroup: effectiveGroup || s.node.examGroup,
      subjectId: s.node.subjectId,
      subjectName: s.node.subjectName,
      standard: s.node.standard,
      unitId: s.node.unitId,
      syllabusUnitId: s.node.syllabusUnitId,
      unitTitle: s.node.unitTitle,
      lessonId: s.node.lessonId,
      lessonNumber: s.node.lessonNumber,
      lessonTitle: s.node.lessonTitle,
      topic: resolvedTopic.topic,
      availableTopics: s.node.topics,
      confidence: Math.min(100, Math.max(10, Math.round(s.score))),
      reason: s.reasons.join(' · ') || 'Syllabus hierarchy match',
    };
  };

  const candidates = scored.slice(0, 6).map(buildCandidateOption);

  if (scored.length === 0) {
    return {
      mappingStatus: 'UNMAPPED',
      confidence: 0,
      strategy: 'unmatched',
      explanation: 'No matching syllabus lesson or topic was found in PostgreSQL TNPSC catalog. Select a destination manually.',
      conflicts: [],
      destination: null,
      candidates: [],
    };
  }

  const top = scored[0];
  const second = scored[1];
  const normalizedConfidence = Math.min(
    100,
    Math.max(
      15,
      top.exactMatch
        ? 98
        : Math.round((top.score / 135) * 100)
    )
  );

  // Conflict flag when metadata explicitly contradicts matched lesson (Standard, Subject, or Unit conflict)
  const hasExplicitLessonIdMatch = Boolean(
    hints.lessonId && top.node.lessonId.toLowerCase() === hints.lessonId.toLowerCase()
  );
  if (top.conflicts.length > 0 && !hasExplicitLessonIdMatch) {
    return {
      mappingStatus: 'MANUAL_REVIEW',
      confidence: Math.min(68, normalizedConfidence),
      strategy: 'conflict',
      explanation: `Conflicting syllabus metadata detected: ${top.conflicts.join('; ')}. Please confirm target lesson.`,
      conflicts: top.conflicts,
      destination: null,
      candidates,
    };
  }

  // Title gate: an explicit lesson title that does not closely match the
  // catalog title (website lesson renamed since generation) must be held
  // for manual review with NO destination, never auto-imported under the
  // closest-sounding lesson.
  if (hints.lessonTitle && !hasExplicitLessonIdMatch && top.titleSimilarity < 70) {
    return {
      mappingStatus: 'MANUAL_REVIEW',
      confidence: Math.min(68, normalizedConfidence),
      strategy: 'title_mismatch',
      explanation: `Lesson title mismatch: file indicates "${hints.lessonTitle}", closest catalog lesson is "${top.node.lessonNumber} ${top.node.lessonTitle}" (${top.titleSimilarity}% similarity). Held for manual mapping; not imported.`,
      conflicts: [`Lesson title mismatch (${top.titleSimilarity}% similarity)`],
      destination: null,
      candidates,
    };
  }

  // Require sufficient signal threshold unless exactMatch
  const hasMeaningfulLessonSignal =
    top.exactMatch ||
    top.reasons.some((r) =>
      r.includes('Lesson number') ||
      r.includes('title similarity') ||
      r.includes('Matched keywords') ||
      r.includes('topic match') ||
      r.includes('content overlap')
    );

  if (!hasMeaningfulLessonSignal || top.score < 45) {
    return {
      mappingStatus: 'UNMAPPED',
      confidence: Math.min(40, normalizedConfidence),
      strategy: 'low_confidence',
      explanation: `Insufficient syllabus match confidence (${normalizedConfidence}%). Closest candidate: ${top.node.lessonNumber} ${top.node.lessonTitle}.`,
      conflicts: top.conflicts,
      destination: null,
      candidates,
    };
  }

  // Ambiguity check: close runner-up in different lessonId without exactMatch
  const isAmbiguousRunnerUp =
    !top.exactMatch &&
    second &&
    second.node.lessonId !== top.node.lessonId &&
    top.score - second.score < 8 &&
    normalizedConfidence < 88;

  if (isAmbiguousRunnerUp) {
    return {
      mappingStatus: 'MANUAL_REVIEW',
      confidence: normalizedConfidence,
      strategy: 'ambiguous',
      explanation: `Ambiguous mapping between "${top.node.lessonNumber} ${top.node.lessonTitle}" and "${second.node.lessonNumber} ${second.node.lessonTitle}". Please confirm.`,
      conflicts: top.conflicts,
      destination: null,
      candidates,
    };
  }

  const resolvedDest = candidates[0];
  return {
    mappingStatus: 'MAPPED',
    confidence: normalizedConfidence,
    strategy: top.exactMatch ? 'exact' : 'syllabus_ai',
    explanation: top.reasons.join(' · ') || 'Automatically mapped to TNPSC syllabus hierarchy.',
    conflicts: [],
    destination: resolvedDest,
    candidates,
  };
}

// ---------------------------------------------------------------------------
// File Parsing, Multi-Lesson Splitting & 7-Layer Validation/Duplicate Engine
// ---------------------------------------------------------------------------

interface DbDupContext {
  recordsByLessonKey: Map<string, ExistingDbQuestionRecord[]>;
  recordsByUnitKey: Map<string, ExistingDbQuestionRecord[]>;
  exactHashMap: Map<string, { id: number; status: string; question: string; targetSystem: string }>;
  fingerprintMap: Map<string, { id: number; question: string; targetSystem: string }>;
  recordMeta: WeakMap<ExistingDbQuestionRecord, { tokens: Set<string>; normText: string; normAns: string }>;
}

async function loadDbDuplicateContext(targetSystem: string): Promise<DbDupContext> {
  const res = await pool.query(
    `SELECT id, lesson_title, class_id, standard_id, unit_id, subject, target_system, status,
            question_text, options, option_a, option_b, option_c, option_d, correct_answer,
            normalized_question_hash, concept_fingerprint
     FROM questions
     WHERE deleted_at IS NULL
       AND status IN ('staging', 'published')
       AND (target_system = $1 OR target_system IS NULL)
     ORDER BY id DESC
     LIMIT 8000`,
    [targetSystem]
  );

  const recordsByLessonKey = new Map<string, ExistingDbQuestionRecord[]>();
  const recordsByUnitKey = new Map<string, ExistingDbQuestionRecord[]>();
  const exactHashMap = new Map<string, { id: number; status: string; question: string; targetSystem: string }>();
  const fingerprintMap = new Map<string, { id: number; question: string; targetSystem: string }>();
  const recordMeta = new WeakMap<ExistingDbQuestionRecord, { tokens: Set<string>; normText: string; normAns: string }>();

  for (const r of res.rows as any[]) {
    let opts: string[] = [];
    try {
      const parsedOpts = typeof r.options === 'string' ? JSON.parse(r.options) : r.options;
      if (Array.isArray(parsedOpts)) opts = parsedOpts.map((o: any) => String(o || ''));
    } catch {
      opts = [];
    }
    if (opts.length !== 4) {
      opts = [r.option_a, r.option_b, r.option_c, r.option_d].map((o: any) => String(o || ''));
    }
    const ansIdx = Number(r.correct_answer);
    const ansText = Number.isInteger(ansIdx) && ansIdx >= 0 && ansIdx <= 3 ? opts[ansIdx] : undefined;
    const rec: ExistingDbQuestionRecord = {
      id: Number(r.id),
      question: String(r.question_text || ''),
      correctAnswerText: ansText,
      options: opts,
    };
    recordMeta.set(rec, {
      tokens: tokenSet(`${rec.question} ${ansText || ''}`),
      normText: normalizeText(rec.question),
      normAns: ansText ? normalizeText(ansText) : '',
    });

    const lessonKey = normalizeLessonTitle(String(r.lesson_title || ''));
    if (lessonKey) {
      if (!recordsByLessonKey.has(lessonKey)) recordsByLessonKey.set(lessonKey, []);
      recordsByLessonKey.get(lessonKey)!.push(rec);
    }

    const std = Number(r.class_id || r.standard_id || 0);
    const unitId = Number(r.unit_id || 0);
    const subjSlug = normalizeSubjectSlug(String(r.subject || ''));
    if (std > 0 && unitId > 0) {
      const unitKey = `${std}|${subjSlug}|${unitId}`;
      if (!recordsByUnitKey.has(unitKey)) recordsByUnitKey.set(unitKey, []);
      recordsByUnitKey.get(unitKey)!.push(rec);
    }

    const normHash = String(r.normalized_question_hash || '') || computeNormalizedQuestionHash(rec.question);
    if (normHash && !exactHashMap.has(normHash)) {
      exactHashMap.set(normHash, {
        id: Number(r.id),
        status: String(r.status || 'staging'),
        question: rec.question,
        targetSystem: String(r.target_system || targetSystem),
      });
    }

    const fp = String(r.concept_fingerprint || '') || (ansText ? computeConceptFingerprint(rec.question, ansText) : '');
    if (fp && !fingerprintMap.has(fp)) {
      fingerprintMap.set(fp, {
        id: Number(r.id),
        question: rec.question,
        targetSystem: String(r.target_system || targetSystem),
      });
    }
  }

  return { recordsByLessonKey, recordsByUnitKey, exactHashMap, fingerprintMap, recordMeta };
}

function getCandidateDbRecordsForDest(
  dest: SyllabusDestinationRef | null,
  dbCtx: DbDupContext
): ExistingDbQuestionRecord[] {
  if (!dest) return [];
  const merged: ExistingDbQuestionRecord[] = [];
  const seenIds = new Set<number | string>();

  const addList = (list?: ExistingDbQuestionRecord[]) => {
    if (!list) return;
    for (const item of list) {
      const k = item.id ?? item.question;
      if (!seenIds.has(k)) {
        seenIds.add(k);
        merged.push(item);
      }
    }
  };

  addList(dbCtx.recordsByLessonKey.get(normalizeLessonTitle(dest.lessonTitle)));
  addList(dbCtx.recordsByUnitKey.get(`${dest.standard}|${dest.subjectId}|${dest.unitId}`));
  return merged;
}

const PLACEHOLDER_OPT_REGEX = /^(?:option\s*[a-d]|n\/a|tbd|todo|none|placeholder|undefined|null|\.+|-+)$/i;

function countSetOverlap(a: Set<string>, b: Set<string>): number {
  let hits = 0;
  for (const t of a) {
    if (b.has(t)) hits++;
  }
  return hits;
}

function validateSingleQuestionAndDuplicates(
  q: BulkAnalyzedQuestion,
  dbCtx: DbDupContext,
  batchAccepted: Array<{
    question: string;
    correctAnswerText?: string;
    options?: string[];
    filename: string;
    tokens?: Set<string>;
    normText?: string;
    normAns?: string;
  }>,
  currentFilename: string
): void {
  const issues: string[] = [];
  const warnings: string[] = [];

  const qText = q.questionText.trim();
  let qVal = isValidQuestionText(qText);
  if (
    !qVal.valid &&
    qText.length >= 5 &&
    !/\[(?:வினா|question)\s*\d+\]|\uFFFD|\[object Object\]/i.test(qText)
  ) {
    qVal = { valid: true, normalizedQuestion: qText };
  }
  if (!qVal.valid) {
    issues.push(qVal.reason || 'Invalid or empty question text.');
  }

  const cleanedOpts = q.options.map((o) => String(o || '').trim());
  const hasFourOpts =
    cleanedOpts.length === 4 && cleanedOpts.every((o) => o.length > 0 && !PLACEHOLDER_OPT_REGEX.test(o));
  if (!hasFourOpts) {
    issues.push('Missing one or more valid options (A–D).');
  } else {
    const normOpts = cleanedOpts.map((o) => normalizeOptionForComparison(o));
    if (new Set(normOpts).size < 4) {
      issues.push('Duplicate options found within the same question.');
    }
  }

  if (
    q.correctAnswer === null ||
    q.correctAnswer === undefined ||
    !Number.isInteger(q.correctAnswer) ||
    q.correctAnswer < 0 ||
    q.correctAnswer > 3
  ) {
    issues.push('Missing or invalid correct answer (must resolve to A, B, C, or D).');
  }

  if (!q.explanation || q.explanation.trim().length < 5) {
    warnings.push('No detailed explanation in JSON; default verified explanation placeholder will be attached on import.');
  }

  // Structural failure short-circuit before duplicate scoring
  if (issues.length > 0) {
    q.issues = issues;
    q.warnings = warnings;
    q.validationStatus = 'invalid';
    q.duplicateInfo = null;
    q.approvedForImport = false;
    return;
  }

  // 7-Layer Duplicate Check (Exact hash, DB semantic/reverse/option-rearranged/cross-language, & cross-file batch)
  const ansText = cleanedOpts[q.correctAnswer!];
  const normHash = computeNormalizedQuestionHash(qText);
  const exactDbHit = dbCtx.exactHashMap.get(normHash);
  if (exactDbHit) {
    q.validationStatus = 'duplicate';
    q.duplicateInfo = {
      isDuplicate: true,
      reason: 'EXACT',
      method: 'EXACT_HASH',
      matchedQuestion: exactDbHit.question,
    };
    q.issues = ['Exact duplicate already exists in Question Bank.'];
    q.warnings = warnings;
    q.approvedForImport = false;
    return;
  }

  const candNorm = normalizeText(qText);
  const candNormAns = normalizeText(ansText);
  const candTokens = tokenSet(`${qText} ${ansText}`);
  const candIsTamil = /[\u0B80-\u0BFF]/.test(`${qText} ${ansText}`);

  // Fast prefilter for batch items so 500+ question batches stay O(N) instead of O(N^2)
  const exactBatchHit = batchAccepted.find((b) => (b.normText || normalizeText(b.question)) === candNorm);
  if (exactBatchHit) {
    q.validationStatus = 'duplicate';
    q.duplicateInfo = {
      isDuplicate: true,
      reason: 'EXACT',
      method: 'EXACT_NORMALIZED',
      matchedQuestion: exactBatchHit.question,
      inBatchFile: exactBatchHit.filename !== currentFilename ? exactBatchHit.filename : null,
    };
    q.issues = [
      `Duplicate (EXACT) of question in ${exactBatchHit.filename === currentFilename ? 'this file' : `"${exactBatchHit.filename}"`}.`,
    ];
    q.warnings = warnings;
    q.approvedForImport = false;
    return;
  }

  const shortlistBatch = batchAccepted.filter((b) => {
    const bTokens = b.tokens || tokenSet(`${b.question} ${b.correctAnswerText || ''}`);
    const bIsTamil = /[\u0B80-\u0BFF]/.test(`${b.question} ${b.correctAnswerText || ''}`);
    if (bIsTamil !== candIsTamil) return true; // Keep cross-language candidates for bilingual detector
    if (candNormAns.length >= 4 && (b.normAns || '') === candNormAns) return true;
    return countSetOverlap(candTokens, bTokens) >= 2;
  }).slice(0, 45);

  const scopedDbRecords = getCandidateDbRecordsForDest(q.destination, dbCtx);
  const shortlistDb = scopedDbRecords.length <= 30
    ? scopedDbRecords
    : scopedDbRecords.filter((rec) => {
        const meta = dbCtx.recordMeta.get(rec);
        if (!meta) return true;
        const rIsTamil = /[\u0B80-\u0BFF]/.test(`${rec.question} ${rec.correctAnswerText || ''}`);
        if (rIsTamil !== candIsTamil) return true;
        if (candNormAns.length >= 4 && meta.normAns === candNormAns) return true;
        return countSetOverlap(candTokens, meta.tokens) >= 2;
      }).slice(0, 45);

  const dupCheck: DuplicateCheckResult = checkQuestionDuplicate(
    qText,
    shortlistBatch.map((b) => ({
      question: b.question,
      correctAnswerText: b.correctAnswerText,
      options: b.options,
    })),
    shortlistDb,
    ansText,
    cleanedOpts
  );

  if (dupCheck.isDuplicate) {
    const matchedBatch = shortlistBatch.find((b) => (b.normText || normalizeText(b.question)) === normalizeText(dupCheck.matchedQuestion || ''));
    q.validationStatus = 'duplicate';
    q.duplicateInfo = {
      isDuplicate: true,
      reason: dupCheck.reason || 'SEMANTIC',
      method: dupCheck.detectionMethod || 'SEMANTIC_JACCARD',
      matchedQuestion: dupCheck.matchedQuestion || null,
      inBatchFile: matchedBatch && matchedBatch.filename !== currentFilename ? matchedBatch.filename : null,
    };
    q.issues = [
      matchedBatch
        ? `Duplicate (${dupCheck.reason || 'EXACT'}) of question in ${matchedBatch.filename === currentFilename ? 'this file' : `"${matchedBatch.filename}"`}.`
        : `${dupCheck.reason || 'SEMANTIC'} duplicate already exists in Question Bank.`,
    ];
    q.warnings = warnings;
    q.approvedForImport = false;
    return;
  }

  // Also check concept fingerprint across global Question Bank (catches reverse/cross-unit identical facts)
  const fp = computeConceptFingerprint(qText, ansText);
  const fpHit = dbCtx.fingerprintMap.get(fp);
  if (fpHit && fpHit.question) {
    const crossCheck = checkQuestionDuplicate(qText, [], [{ question: fpHit.question }], ansText, cleanedOpts);
    if (crossCheck.isDuplicate) {
      q.validationStatus = 'duplicate';
      q.duplicateInfo = {
        isDuplicate: true,
        reason: crossCheck.reason || 'REVERSE_QUESTION',
        method: crossCheck.detectionMethod || 'CONCEPT_FINGERPRINT',
        matchedQuestion: fpHit.question,
      };
      q.issues = [`${crossCheck.reason || 'Concept'} duplicate matches existing Question Bank question.`];
      q.warnings = warnings;
      q.approvedForImport = false;
      return;
    }
  }

  // Passed validation & duplicate checks! Now verify mapping status:
  q.issues = [];
  q.warnings = warnings;
  q.duplicateInfo = null;
  if (q.mappingStatus === 'MAPPED' && q.destination) {
    q.validationStatus = 'valid';
    q.approvedForImport = true;
  } else {
    q.validationStatus = 'needs_review';
    q.approvedForImport = false;
  }

  batchAccepted.push({
    question: qText,
    correctAnswerText: ansText,
    options: cleanedOpts,
    filename: currentFilename,
    tokens: candTokens,
    normText: candNorm,
    normAns: candNormAns,
  });
}

function parseRawJsonArraySafely(rawContent: string): {
  parsedRoot: any;
  rawArray: any[];
} {
  const clean = String(rawContent || '').replace(/^\uFEFF/, '').trim();
  const parsedRoot = JSON.parse(clean);
  if (Array.isArray(parsedRoot)) {
    return { parsedRoot: null, rawArray: parsedRoot };
  }
  if (parsedRoot && typeof parsedRoot === 'object') {
    const rawArray =
      (Array.isArray(parsedRoot.questions) && parsedRoot.questions) ||
      (Array.isArray(parsedRoot.mcqs) && parsedRoot.mcqs) ||
      (Array.isArray(parsedRoot.items) && parsedRoot.items) ||
      (Array.isArray(parsedRoot.data) && parsedRoot.data) ||
      [];
    return { parsedRoot, rawArray };
  }
  return { parsedRoot: null, rawArray: [] };
}

function buildGroupKeyForDest(dest: SyllabusDestinationRef | null, fallbackGroupKey: string): string {
  if (!dest) return fallbackGroupKey;
  return `${dest.examGroup}|${dest.subjectId}|${dest.standard}|${dest.unitId}|${dest.lessonId || dest.lessonTitle}|${dest.topic}`;
}

function recomputeFileLessonGroupsAndStats(file: BulkAnalyzedFileRecord): void {
  const groupMap = new Map<
    string,
    {
      groupKey: string;
      destination: SyllabusDestinationRef | null;
      mappingStatus: BulkFileMappingStatus;
      questionCount: number;
      validCount: number;
      duplicateCount: number;
      invalidCount: number;
      reviewCount: number;
    }
  >();

  let validQuestions = 0;
  let invalidQuestions = 0;
  let missingAnswers = 0;
  let missingOptions = 0;
  let duplicateQuestions = 0;
  let reviewQuestions = 0;

  for (const q of file.questions) {
    const optsOk =
      q.options.length === 4 && q.options.every((o) => Boolean(String(o || '').trim()) && !PLACEHOLDER_OPT_REGEX.test(o.trim()));
    if (!optsOk) missingOptions += 1;
    if (q.correctAnswer === null || q.correctAnswer === undefined || q.correctAnswer < 0 || q.correctAnswer > 3) {
      missingAnswers += 1;
    }

    if (q.validationStatus === 'valid') validQuestions += 1;
    else if (q.validationStatus === 'duplicate') duplicateQuestions += 1;
    else if (q.validationStatus === 'invalid') invalidQuestions += 1;
    else if (q.validationStatus === 'needs_review') reviewQuestions += 1;

    const gKey = buildGroupKeyForDest(q.destination, `unmapped:${file.fileId}`);
    if (!groupMap.has(gKey)) {
      groupMap.set(gKey, {
        groupKey: gKey,
        destination: q.destination,
        mappingStatus: q.mappingStatus,
        questionCount: 0,
        validCount: 0,
        duplicateCount: 0,
        invalidCount: 0,
        reviewCount: 0,
      });
    }
    const g = groupMap.get(gKey)!;
    g.questionCount += 1;
    if (q.validationStatus === 'valid') g.validCount += 1;
    else if (q.validationStatus === 'duplicate') g.duplicateCount += 1;
    else if (q.validationStatus === 'invalid') g.invalidCount += 1;
    else if (q.validationStatus === 'needs_review') g.reviewCount += 1;
  }

  file.lessonGroups = Array.from(groupMap.values());
  const distinctMappedLessons = new Set(
    file.questions.filter((q) => q.destination?.lessonId).map((q) => q.destination!.lessonId)
  );
  file.isSplitAcrossLessons = distinctMappedLessons.size > 1;

  if (file.questions.length === 0) {
    file.mappingStatus = 'INVALID';
  } else if (file.questions.some((q) => q.mappingStatus === 'MANUAL_REVIEW')) {
    file.mappingStatus = 'MANUAL_REVIEW';
  } else if (file.questions.every((q) => q.mappingStatus === 'UNMAPPED')) {
    file.mappingStatus = 'UNMAPPED';
  } else if (file.questions.some((q) => q.mappingStatus === 'UNMAPPED')) {
    file.mappingStatus = 'MANUAL_REVIEW';
  } else {
    file.mappingStatus = 'MAPPED';
  }

  file.stats = {
    detectedQuestions: file.questions.length,
    validQuestions,
    invalidQuestions,
    missingAnswers,
    missingOptions,
    duplicateQuestions,
    reviewQuestions,
  };
}

// ---------------------------------------------------------------------------
// Public Session API
// ---------------------------------------------------------------------------

export async function createBulkJsonSession(
  defaultContext: BulkDefaultContext,
  adminUserId?: number | null
): Promise<{ sessionId: string; defaultContext: BulkDefaultContext }> {
  await ensureBulkUnitJsonSchema();
  const normalizedContext: BulkDefaultContext = {
    ...(defaultContext || {}),
    fullImportMode: defaultContext?.fullImportMode !== false,
  };
  const sessionId = `bjson_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  await pool.query(
    `INSERT INTO bulk_json_import_sessions (session_id, admin_user_id, default_context, status)
     VALUES ($1, $2, $3::jsonb, 'ready')`,
    [sessionId, adminUserId ?? null, JSON.stringify(normalizedContext)]
  );
  return { sessionId, defaultContext: normalizedContext };
}

function extractRawOptionsList(rawItem: Record<string, any>, fallbackOpts: [string, string, string, string]): string[] {
  const opts = rawItem?.options ?? rawItem?.choices;
  if (Array.isArray(opts)) {
    return opts
      .map((o) => String(o ?? '').normalize('NFC').trim())
      .filter((s) => s.length > 0);
  }
  return fallbackOpts.map((s) => String(s || '').trim()).filter((s) => s.length > 0);
}

function prepareQuestionForFullImport(q: BulkAnalyzedQuestion): void {
  q.issues = [];
  q.duplicateInfo = null;
  if (q.mappingStatus !== 'MAPPED' || !q.destination) {
    // Full Import preserves duplicates/incomplete records, but must NEVER
    // insert a question under a guessed/mismatched lesson. Hold for review.
    q.validationStatus = 'needs_review';
    q.approvedForImport = false;
    q.warnings = ['Syllabus mapping needs review; held and NOT imported until manually mapped to the correct lesson.'];
  } else {
    q.validationStatus = 'valid';
    q.approvedForImport = true;
    q.warnings = [];
  }
}

export async function setBulkSessionFullImportMode(
  sessionId: string,
  fullImportMode: boolean
): Promise<BulkSessionSnapshot> {
  await ensureBulkUnitJsonSchema();
  const sessRes = await pool.query(
    `SELECT default_context FROM bulk_json_import_sessions WHERE session_id = $1`,
    [sessionId]
  );
  if (sessRes.rows.length === 0) throw new Error('Session not found.');
  const ctx: BulkDefaultContext = { ...(sessRes.rows[0].default_context || {}), fullImportMode };
  await pool.query(
    `UPDATE bulk_json_import_sessions SET default_context = $1::jsonb, updated_at = NOW() WHERE session_id = $2`,
    [JSON.stringify(ctx), sessionId]
  );

  const filesRes = await pool.query(
    `SELECT file_id, filename, analysis_payload FROM bulk_json_import_files WHERE session_id = $1 ORDER BY upload_order ASC`,
    [sessionId]
  );
  const dbCtx = fullImportMode
    ? null
    : await loadDbDuplicateContext(ctx.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials');
  const batchAccepted: Array<{ question: string; correctAnswerText?: string; options?: string[]; filename: string }> = [];

  for (const row of filesRes.rows) {
    const fileRecord = row.analysis_payload as BulkAnalyzedFileRecord;
    for (const q of fileRecord.questions) {
      if (fullImportMode) {
        prepareQuestionForFullImport(q);
      } else if (dbCtx) {
        validateSingleQuestionAndDuplicates(q, dbCtx, batchAccepted, row.filename);
      }
    }
    recomputeFileLessonGroupsAndStats(fileRecord);
    await pool.query(
      `UPDATE bulk_json_import_files SET analysis_payload = $1::jsonb, updated_at = NOW() WHERE file_id = $2`,
      [JSON.stringify(fileRecord), row.file_id]
    );
  }
  return getBulkJsonSessionSnapshot(sessionId);
}

export interface UploadedJsonFileInput {
  filename: string;
  content: string;
  byteSize?: number;
}

export async function analyzeAndAddFilesToBulkSession(
  sessionId: string,
  files: UploadedJsonFileInput[]
): Promise<BulkSessionSnapshot> {
  await ensureBulkUnitJsonSchema();

  const sessRes = await pool.query(
    `SELECT session_id, default_context FROM bulk_json_import_sessions WHERE session_id = $1`,
    [sessionId]
  );
  if (sessRes.rows.length === 0) {
    throw new Error(`Bulk JSON import session "${sessionId}" not found.`);
  }
  const defaultContext: BulkDefaultContext = sessRes.rows[0].default_context || {};
  const fullImportMode = defaultContext.fullImportMode !== false;
  const targetSystem = defaultContext.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials';

  // Load existing files in session so cross-file uploadOrder and batch duplicate check stay cumulative
  const existingFilesRes = await pool.query(
    `SELECT file_id, upload_order, filename, analysis_payload
     FROM bulk_json_import_files
     WHERE session_id = $1
     ORDER BY upload_order ASC`,
    [sessionId]
  );

  let nextOrder = existingFilesRes.rows.reduce((max, r) => Math.max(max, Number(r.upload_order || 0)), 0) + 1;

  const batchAccepted: Array<{
    question: string;
    correctAnswerText?: string;
    options?: string[];
    filename: string;
  }> = [];

  if (!fullImportMode) {
    for (const existingRow of existingFilesRes.rows) {
      const payload = existingRow.analysis_payload as BulkAnalyzedFileRecord;
      if (payload && Array.isArray(payload.questions)) {
        for (const q of payload.questions) {
          if (q.validationStatus === 'valid' && q.questionText) {
            batchAccepted.push({
              question: q.questionText,
              correctAnswerText: q.correctAnswer !== null ? q.options[q.correctAnswer] : undefined,
              options: q.options,
              filename: existingRow.filename,
            });
          }
        }
      }
    }
  }

  const [catalog, dbCtx] = await Promise.all([
    loadSyllabusCatalog(),
    fullImportMode ? Promise.resolve(null) : loadDbDuplicateContext(targetSystem),
  ]);

  for (const f of files) {
    const uploadOrder = nextOrder++;
    const fileId = `f_${uploadOrder}_${crypto.randomBytes(3).toString('hex')}`;
    const rawContent = String(f.content || '');
    const byteSize = Number(f.byteSize || Buffer.byteLength(rawContent, 'utf8'));
    const fileSha256 = crypto.createHash('sha256').update(rawContent, 'utf8').digest('hex');

    const baseValidation = validateAndNormalizeJsonSource(rawContent, { filename: f.filename });
    if (!baseValidation.valid) {
      const invalidRecord: BulkAnalyzedFileRecord = {
        fileId,
        uploadOrder,
        filename: f.filename,
        byteSize,
        mappingStatus: 'INVALID',
        importStatus: 'FAILED',
        mappingConfidence: 0,
        mappingStrategy: 'invalid_json',
        mappingExplanation: baseValidation.errors.join(' ') || 'Invalid JSON file.',
        conflicts: [],
        isSplitAcrossLessons: false,
        detectedHints: {
          examGroup: null,
          subject: null,
          standard: null,
          unit: null,
          unitTitle: null,
          lessonNumber: null,
          lessonTitle: null,
          topic: null,
          language: null,
        },
        primaryDestination: null,
        candidates: [],
        lessonGroups: [],
        stats: {
          detectedQuestions: 0,
          validQuestions: 0,
          invalidQuestions: 0,
          missingAnswers: 0,
          missingOptions: 0,
          duplicateQuestions: 0,
          reviewQuestions: 0,
        },
        errors: baseValidation.errors,
        warnings: baseValidation.warnings,
        questions: [],
        importResult: {
          importedCount: 0,
          updatedCount: 0,
          skippedDuplicates: 0,
          invalidSkipped: 0,
          reviewSkipped: 0,
          savedIds: [],
          error: baseValidation.errors.join(' '),
          importedAt: null,
        },
      };

      await pool.query(
        `INSERT INTO bulk_json_import_files (
           file_id, session_id, upload_order, filename, byte_size, file_sha256,
           mapping_status, import_status, analysis_payload, import_result
         ) VALUES ($1, $2, $3, $4, $5, $6, 'INVALID', 'FAILED', $7::jsonb, $8::jsonb)`,
        [
          fileId,
          sessionId,
          uploadOrder,
          f.filename,
          byteSize,
          fileSha256,
          JSON.stringify(invalidRecord),
          JSON.stringify(invalidRecord.importResult),
        ]
      );
      continue;
    }

    const { parsedRoot, rawArray } = parseRawJsonArraySafely(rawContent);
    const filenameHints = extractHintsFromFilename(f.filename);
    const rootHints = extractHintsFromObject(parsedRoot);
    const fileHints = mergeHints(filenameHints, rootHints);

    const sampleTexts = baseValidation.previewQuestions.slice(0, 15).map((pq) => `${pq.questionText} ${pq.options.A} ${pq.options.B}`);
    const fileResolution = resolveHintsAgainstCatalog(fileHints, catalog, sampleTexts, defaultContext);

    // Inspect individual question hints to detect whether a single JSON file spans multiple lessons/topics
    const perQuestionHints = rawArray.map((item) => extractHintsFromObject(item && typeof item === 'object' ? item : {}));
    const distinctQuestionTargets = new Set(
      perQuestionHints
        .map((qh) =>
          [
            qh.lessonId || '',
            qh.lessonNumber || '',
            qh.lessonTitle ? normalizeLessonTitle(qh.lessonTitle) : '',
          ]
            .filter(Boolean)
            .join('|')
        )
        .filter(Boolean)
    );
    const hasMixedPerQuestionLessons = distinctQuestionTargets.size > 1;
    const qResolutionCache = new Map<string, ResolutionOutcome>();
    const nodeByLessonId = new Map<string, SyllabusLessonNode>(catalog.map((n) => [n.lessonId, n]));

    const analyzedQuestions: BulkAnalyzedQuestion[] = [];
    for (let i = 0; i < baseValidation.previewQuestions.length; i++) {
      const pq = baseValidation.previewQuestions[i];
      const rawItem = rawArray[i] && typeof rawArray[i] === 'object' ? rawArray[i] : {};
      const qOwnHints = perQuestionHints[i] || {};

      // Decide per-question destination (with memoization so repeated metadata across 50 Qs resolves in O(1)):
      let qResolution: ResolutionOutcome = fileResolution;
      const mergedQHints = mergeHints(fileHints, qOwnHints);
      const hasDistinctLessonSignal = Boolean(
        qOwnHints.lessonId || qOwnHints.lessonNumber || qOwnHints.lessonTitle || qOwnHints.topic
      );

      if (hasMixedPerQuestionLessons && hasDistinctLessonSignal) {
        const splitKey = `split|${qOwnHints.examGroup || ''}|${qOwnHints.subjectSlug || ''}|${qOwnHints.standard || ''}|${qOwnHints.unit || ''}|${qOwnHints.lessonId || ''}|${qOwnHints.lessonNumber || ''}|${normalizeLessonTitle(qOwnHints.lessonTitle || '')}|${normalizeLessonTitle(qOwnHints.topic || '')}`;
        const cachedSplit = qResolutionCache.get(splitKey);
        if (cachedSplit) {
          qResolution = cachedSplit;
        } else {
          const splitHints: ExtractedSyllabusHints = {
            ...fileHints,
            ...qOwnHints,
            examGroup: qOwnHints.examGroup ?? fileHints.examGroup,
            subjectSlug: qOwnHints.subjectSlug ?? fileHints.subjectSlug,
            subjectRaw: qOwnHints.subjectRaw ?? fileHints.subjectRaw,
            standard: qOwnHints.standard ?? fileHints.standard,
            unit: qOwnHints.unit ?? fileHints.unit,
            lessonNumber: qOwnHints.lessonNumber ?? null,
            lessonTitle: qOwnHints.lessonTitle ?? null,
            lessonId: qOwnHints.lessonId ?? null,
            topic: qOwnHints.topic ?? null,
            slugKeywords: qOwnHints.lessonTitle || qOwnHints.topic ? [] : fileHints.slugKeywords,
          };
          qResolution = resolveHintsAgainstCatalog(
            splitHints,
            catalog,
            [`${pq.questionText} ${pq.options.A} ${pq.options.B}`],
            defaultContext
          );
          qResolutionCache.set(splitKey, qResolution);
        }
      } else if (hasDistinctLessonSignal && fileResolution.destination) {
        const matchingNode = fileResolution.destination.lessonId
          ? nodeByLessonId.get(fileResolution.destination.lessonId)
          : undefined;
        if (matchingNode && qOwnHints.topic && (!qOwnHints.lessonTitle || computeTitleSimilarity(qOwnHints.lessonTitle, matchingNode.lessonTitle) >= 70)) {
          const resolvedTopic = resolveBestTopicForNode(matchingNode, qOwnHints.topic, [pq.questionText]);
          qResolution = {
            ...fileResolution,
            destination: {
              ...fileResolution.destination,
              topic: resolvedTopic.topic,
            },
          };
        } else if (qOwnHints.lessonTitle || qOwnHints.lessonNumber || qOwnHints.lessonId) {
          const qKey = `q|${mergedQHints.lessonId || ''}|${mergedQHints.lessonNumber || ''}|${normalizeLessonTitle(mergedQHints.lessonTitle || '')}|${normalizeLessonTitle(mergedQHints.topic || '')}`;
          const cachedQ = qResolutionCache.get(qKey);
          if (cachedQ) {
            qResolution = cachedQ;
          } else {
            qResolution = resolveHintsAgainstCatalog(
              mergedQHints,
              catalog,
              [`${pq.questionText} ${pq.options.A} ${pq.options.B}`],
              defaultContext
            );
            qResolutionCache.set(qKey, qResolution);
          }
        }
      } else if (fileResolution.mappingStatus === 'MAPPED' && fileResolution.destination) {
        const matchingNode = fileResolution.destination.lessonId
          ? nodeByLessonId.get(fileResolution.destination.lessonId)
          : undefined;
        if (matchingNode && matchingNode.topics.length > 1) {
          const contentTopic = resolveBestTopicForNode(matchingNode, qOwnHints.topic || mergedQHints.topic, [pq.questionText]);
          qResolution = {
            ...fileResolution,
            destination: {
              ...fileResolution.destination,
              topic: contentTopic.topic,
            },
          };
        }
      }

      const opts: [string, string, string, string] = [pq.options.A, pq.options.B, pq.options.C, pq.options.D];
      const rawOptionsList = extractRawOptionsList(rawItem, opts);
      const resolvedAns = resolveCorrectAnswerIndex(pq.answer, opts);
      const validAnsIdx = resolvedAns >= 0 && resolvedAns <= 3 ? resolvedAns : null;
      const validAnsLetter =
        validAnsIdx !== null ? (['A', 'B', 'C', 'D'][validAnsIdx] as 'A' | 'B' | 'C' | 'D') : null;

      const hasTamilScript = /[\u0B80-\u0BFF]/.test(`${pq.questionText} ${opts.join(' ')}`);
      const qLang: 'english' | 'tamil' | 'bilingual' =
        mergedQHints.language ||
        (hasTamilScript ? 'tamil' : defaultContext.medium === 'Tamil' ? 'tamil' : defaultContext.medium === 'Bilingual' ? 'bilingual' : 'english');

      const qDiff: 'Easy' | 'Medium' | 'Hard' =
        mergedQHints.difficulty || defaultContext.difficulty || 'Medium';

      const rawQType = String(
        rawItem?.questionType ?? rawItem?.question_type ?? rawItem?.type ?? ''
      ).trim() || null;

      const analyzedQ: BulkAnalyzedQuestion = {
        questionKey: `${fileId}_q${i + 1}`,
        sourceOrder: i + 1,
        sourceQuestionId: pq.sourceQuestionId || `Q${i + 1}`,
        questionNumber: pq.questionNumber || String(i + 1),
        questionText: pq.questionText,
        options: opts,
        rawOptionsList,
        optionA: opts[0],
        optionB: opts[1],
        optionC: opts[2],
        optionD: opts[3],
        correctAnswer: validAnsIdx,
        correctAnswerLetter: validAnsLetter,
        explanation: pq.explanation ? pq.explanation : null,
        questionType: rawQType,
        difficulty: qDiff,
        language: qLang,
        sourceReference: mergedQHints.sourceReference || defaultContext.sourceReference || null,
        detectedHints: {
          examGroup: mergedQHints.examGroup || null,
          subject: mergedQHints.subjectRaw || mergedQHints.subjectSlug || null,
          standard: mergedQHints.standard,
          unit: mergedQHints.unit,
          lessonNumber: mergedQHints.lessonNumber || null,
          lessonTitle: mergedQHints.lessonTitle || null,
          lessonId: mergedQHints.lessonId || null,
          topic: mergedQHints.topic || null,
        },
        mappingStatus: qResolution.mappingStatus,
        mappingConfidence: qResolution.confidence,
        mappingReason: qResolution.explanation,
        destination: qResolution.destination,
        validationStatus: 'needs_review',
        duplicateInfo: null,
        issues: [],
        warnings: [],
        approvedForImport: false,
        importedQuestionId: null,
        rawOriginal: rawItem,
      };

      if (fullImportMode) {
        prepareQuestionForFullImport(analyzedQ);
      } else if (dbCtx) {
        validateSingleQuestionAndDuplicates(analyzedQ, dbCtx, batchAccepted, f.filename);
      }
      analyzedQuestions.push(analyzedQ);
    }

    const fileRecord: BulkAnalyzedFileRecord = {
      fileId,
      uploadOrder,
      filename: f.filename,
      byteSize,
      mappingStatus: fileResolution.mappingStatus,
      importStatus: 'PENDING',
      mappingConfidence: fileResolution.confidence,
      mappingStrategy: fileResolution.strategy,
      mappingExplanation: fileResolution.explanation,
      conflicts: fileResolution.conflicts,
      isSplitAcrossLessons: false,
      detectedHints: {
        examGroup: fileHints.examGroup || null,
        subject: fileHints.subjectRaw || fileHints.subjectSlug || null,
        standard: fileHints.standard,
        unit: fileHints.unit,
        unitTitle: fileHints.unitTitle || null,
        lessonNumber: fileHints.lessonNumber || null,
        lessonTitle: fileHints.lessonTitle || null,
        topic: fileHints.topic || null,
        language: fileHints.language || null,
      },
      primaryDestination: fileResolution.destination,
      candidates: fileResolution.candidates,
      lessonGroups: [],
      stats: {
        detectedQuestions: analyzedQuestions.length,
        validQuestions: 0,
        invalidQuestions: 0,
        missingAnswers: 0,
        missingOptions: 0,
        duplicateQuestions: 0,
        reviewQuestions: 0,
      },
      errors: [],
      warnings: baseValidation.warnings,
      questions: analyzedQuestions,
      importResult: {
        importedCount: 0,
        updatedCount: 0,
        skippedDuplicates: 0,
        invalidSkipped: 0,
        reviewSkipped: 0,
        savedIds: [],
        error: null,
        importedAt: null,
      },
    };

    recomputeFileLessonGroupsAndStats(fileRecord);
    if (!fileRecord.primaryDestination) {
      const firstMappedDest = analyzedQuestions.find((q) => q.destination)?.destination || null;
      if (firstMappedDest) fileRecord.primaryDestination = firstMappedDest;
    }

    await pool.query(
      `INSERT INTO bulk_json_import_files (
         file_id, session_id, upload_order, filename, byte_size, file_sha256,
         mapping_status, import_status, analysis_payload, import_result
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)`,
      [
        fileId,
        sessionId,
        uploadOrder,
        f.filename,
        byteSize,
        fileSha256,
        fileRecord.mappingStatus,
        fileRecord.importStatus,
        JSON.stringify(fileRecord),
        JSON.stringify(fileRecord.importResult),
      ]
    );
  }

  await pool.query(`UPDATE bulk_json_import_sessions SET updated_at = NOW() WHERE session_id = $1`, [sessionId]);
  return getBulkJsonSessionSnapshot(sessionId);
}

export async function removeFileFromBulkSession(sessionId: string, fileId: string): Promise<BulkSessionSnapshot> {
  await ensureBulkUnitJsonSchema();
  await pool.query(`DELETE FROM bulk_json_import_files WHERE session_id = $1 AND file_id = $2`, [sessionId, fileId]);
  return getBulkJsonSessionSnapshot(sessionId);
}

export async function updateFileManualMapping(
  sessionId: string,
  fileId: string,
  destination: SyllabusDestinationRef,
  options?: { applyToAllQuestions?: boolean; questionKeys?: string[] }
): Promise<BulkSessionSnapshot> {
  await ensureBulkUnitJsonSchema();

  const sessRes = await pool.query(`SELECT default_context FROM bulk_json_import_sessions WHERE session_id = $1`, [sessionId]);
  if (sessRes.rows.length === 0) throw new Error('Session not found.');
  const defaultContext: BulkDefaultContext = sessRes.rows[0].default_context || {};
  const fullImportMode = defaultContext.fullImportMode !== false;
  const targetSystem = defaultContext.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials';

  const fileRes = await pool.query(
    `SELECT analysis_payload, import_status FROM bulk_json_import_files WHERE session_id = $1 AND file_id = $2`,
    [sessionId, fileId]
  );
  if (fileRes.rows.length === 0) throw new Error('File not found in session.');

  const fileRecord = fileRes.rows[0].analysis_payload as BulkAnalyzedFileRecord;
  const dbCtx = fullImportMode ? null : await loadDbDuplicateContext(targetSystem);

  const otherFilesRes = await pool.query(
    `SELECT filename, analysis_payload FROM bulk_json_import_files WHERE session_id = $1 AND file_id <> $2 ORDER BY upload_order ASC`,
    [sessionId, fileId]
  );
  const batchAccepted: Array<{ question: string; correctAnswerText?: string; options?: string[]; filename: string }> = [];
  if (!fullImportMode) {
    for (const row of otherFilesRes.rows) {
      const rec = row.analysis_payload as BulkAnalyzedFileRecord;
      for (const q of rec?.questions || []) {
        if (q.validationStatus === 'valid' && q.questionText) {
          batchAccepted.push({
            question: q.questionText,
            correctAnswerText: q.correctAnswer !== null ? q.options[q.correctAnswer] : undefined,
            options: q.options,
            filename: row.filename,
          });
        }
      }
    }
  }

  const targetKeys = options?.questionKeys ? new Set(options.questionKeys) : null;
  const normalizedDest: SyllabusDestinationRef = {
    examGroup: normalizeGroupId(destination.examGroup),
    subjectId: normalizeSubjectSlug(destination.subjectId || destination.subjectName) || 'general-studies',
    subjectName: destination.subjectName || SUBJECT_NAMES[normalizeSubjectSlug(destination.subjectId)] || 'General Studies',
    standard: Number(destination.standard || 6),
    unitId: Number(destination.unitId || 1),
    syllabusUnitId: destination.syllabusUnitId ?? null,
    unitTitle: destination.unitTitle || `Unit ${destination.unitId || 1}`,
    lessonId: destination.lessonId || null,
    lessonNumber: destination.lessonNumber || '',
    lessonTitle: destination.lessonTitle.trim(),
    topic: (destination.topic || destination.lessonTitle).trim(),
    availableTopics: destination.availableTopics || [],
  };

  for (const q of fileRecord.questions) {
    if (!targetKeys || targetKeys.has(q.questionKey)) {
      q.destination = normalizedDest;
      q.mappingStatus = 'MAPPED';
      q.mappingConfidence = 100;
      q.mappingReason = 'Manually mapped by administrator';
    }
    if (fullImportMode) {
      prepareQuestionForFullImport(q);
    } else if (dbCtx) {
      validateSingleQuestionAndDuplicates(q, dbCtx, batchAccepted, fileRecord.filename);
    }
  }

  if (!targetKeys || options?.applyToAllQuestions !== false) {
    fileRecord.primaryDestination = normalizedDest;
    fileRecord.mappingStrategy = 'manual_override';
    fileRecord.mappingConfidence = 100;
    fileRecord.mappingExplanation = `Manually mapped to ${normalizedDest.examGroup.toUpperCase()} → ${normalizedDest.subjectName} → Std ${normalizedDest.standard} → Unit ${normalizedDest.unitId} → ${normalizedDest.lessonTitle}`;
    fileRecord.conflicts = [];
  }

  recomputeFileLessonGroupsAndStats(fileRecord);

  const hasPendingUnimportedValid = fileRecord.questions.some(
    (q) => q.validationStatus === 'valid' && !q.importedQuestionId
  );
  const nextImportStatus: BulkFileImportStatus = hasPendingUnimportedValid
    ? 'PENDING'
    : fileRecord.importStatus;
  fileRecord.importStatus = nextImportStatus;

  await pool.query(
    `UPDATE bulk_json_import_files
     SET mapping_status = $1, import_status = $2, analysis_payload = $3::jsonb, updated_at = NOW()
     WHERE session_id = $4 AND file_id = $5`,
    [fileRecord.mappingStatus, nextImportStatus, JSON.stringify(fileRecord), sessionId, fileId]
  );

  return getBulkJsonSessionSnapshot(sessionId);
}

export async function replaceFileInBulkSession(
  sessionId: string,
  fileId: string,
  replacement: UploadedJsonFileInput
): Promise<BulkSessionSnapshot> {
  await removeFileFromBulkSession(sessionId, fileId);
  return analyzeAndAddFilesToBulkSession(sessionId, [replacement]);
}

// ---------------------------------------------------------------------------
// Transactional Per-File Question Bank Import & Retry
// ---------------------------------------------------------------------------

export async function importBulkJsonSessionBatch(
  sessionId: string,
  options?: { fileIds?: string[]; retryFailedOnly?: boolean; batchFileLimit?: number }
): Promise<{
  session: BulkSessionSnapshot;
  processedInBatch: Array<{
    fileId: string;
    filename: string;
    importStatus: BulkFileImportStatus;
    importedCount: number;
    updatedCount: number;
    skippedDuplicates: number;
    error: string | null;
  }>;
}> {
  await ensureBulkUnitJsonSchema();

  const sessRes = await pool.query(
    `SELECT session_id, default_context FROM bulk_json_import_sessions WHERE session_id = $1`,
    [sessionId]
  );
  if (sessRes.rows.length === 0) throw new Error('Bulk JSON import session not found.');
  const defaultContext: BulkDefaultContext = sessRes.rows[0].default_context || {};
  const fullImportMode = defaultContext.fullImportMode !== false;
  const targetSystem = defaultContext.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials';

  const statusFilter = options?.retryFailedOnly ? ['FAILED', 'PARTIAL'] : ['PENDING'];
  const fileLimit = Math.max(1, Math.min(20, Number(options?.batchFileLimit || 5)));

  const filesRes = await pool.query(
    `SELECT file_id, filename, analysis_payload, import_status, retry_count
     FROM bulk_json_import_files
     WHERE session_id = $1
       AND ($2::text[] IS NULL OR file_id = ANY($2::text[]))
       AND import_status = ANY($3::text[])
     ORDER BY upload_order ASC
     LIMIT $4`,
    [
      sessionId,
      options?.fileIds && options.fileIds.length > 0 ? options.fileIds : null,
      options?.fileIds && options.fileIds.length > 0 ? ['PENDING', 'FAILED', 'PARTIAL'] : statusFilter,
      fileLimit,
    ]
  );

  const processedInBatch: Array<{
    fileId: string;
    filename: string;
    importStatus: BulkFileImportStatus;
    importedCount: number;
    updatedCount: number;
    skippedDuplicates: number;
    error: string | null;
  }> = [];

  if (filesRes.rows.length === 0) {
    return { session: await getBulkJsonSessionSnapshot(sessionId), processedInBatch };
  }

  await pool.query(`UPDATE bulk_json_import_sessions SET status = 'importing', updated_at = NOW() WHERE session_id = $1`, [sessionId]);

  for (const row of filesRes.rows) {
    const fileId = String(row.file_id);
    const fileRecord = row.analysis_payload as BulkAnalyzedFileRecord;
    const isRetry = row.import_status === 'FAILED' || row.import_status === 'PARTIAL';

    if (fileRecord.mappingStatus === 'INVALID') {
      processedInBatch.push({
        fileId,
        filename: fileRecord.filename,
        importStatus: 'FAILED',
        importedCount: 0,
        updatedCount: 0,
        skippedDuplicates: 0,
        error: fileRecord.errors.join(' ') || 'Invalid JSON file.',
      });
      continue;
    }

    const client = await pool.connect();
    let importedCount = Number(fileRecord.importResult?.importedCount || 0);
    let updatedCount = Number(fileRecord.importResult?.updatedCount || 0);
    let skippedDuplicates = Number(fileRecord.importResult?.skippedDuplicates || 0);
    let invalidSkipped = 0;
    let reviewSkipped = 0;
    const savedIds: number[] = Array.isArray(fileRecord.importResult?.savedIds)
      ? [...fileRecord.importResult.savedIds]
      : [];

    try {
      await client.query(`UPDATE bulk_json_import_files SET import_status = 'IMPORTING', updated_at = NOW() WHERE file_id = $1`, [fileId]);
      await client.query('BEGIN');

      const seenNormInFile = new Set<string>();

      const buildFallbackDest = (q: BulkAnalyzedQuestion): SyllabusDestinationRef => {
        if (q.destination) return q.destination;
        if (fileRecord.primaryDestination) return fileRecord.primaryDestination;
        if (fileRecord.candidates?.[0]) return fileRecord.candidates[0];
        const fallbackGroup = normalizeGroupId(
          q.detectedHints?.examGroup || fileRecord.detectedHints?.examGroup || defaultContext.category || 'group1'
        );
        const fallbackSubjSlug =
          normalizeSubjectSlug(q.detectedHints?.subject || fileRecord.detectedHints?.subject || defaultContext.subject) ||
          'general-studies';
        const fallbackStd =
          Number(q.detectedHints?.standard || fileRecord.detectedHints?.standard || defaultContext.classId || 6) || 6;
        const fallbackUnit =
          Number(q.detectedHints?.unit || fileRecord.detectedHints?.unit || defaultContext.unitId || 1) || 1;
        const fallbackLessonTitle =
          String(
            q.detectedHints?.lessonTitle ||
              fileRecord.detectedHints?.lessonTitle ||
              fileRecord.filename.replace(/\.json$/i, '')
          ).trim() || 'Unmapped Bulk Import Lesson';
        return {
          examGroup: fallbackGroup,
          subjectId: fallbackSubjSlug,
          subjectName: SUBJECT_NAMES[fallbackSubjSlug] || 'General Studies',
          standard: fallbackStd,
          unitId: fallbackUnit,
          syllabusUnitId: null,
          unitTitle: fileRecord.detectedHints?.unitTitle || `Unit ${fallbackUnit}`,
          lessonId: q.detectedHints?.lessonId || null,
          lessonNumber: q.detectedHints?.lessonNumber || fileRecord.detectedHints?.lessonNumber || '',
          lessonTitle: fallbackLessonTitle,
          topic: String(q.detectedHints?.topic || fileRecord.detectedHints?.topic || fallbackLessonTitle).trim(),
          availableTopics: [],
        };
      };

      for (const q of fileRecord.questions) {
        if (q.importedQuestionId && q.importedQuestionId > 0) {
          continue; // Retry idempotency: same source record already committed
        }

        if (fullImportMode) {
          if (q.mappingStatus !== 'MAPPED' || !q.destination) {
            reviewSkipped += 1;
            continue;
          }
          // Full Import: import every correctly-mapped record without
          // validation/duplicate rejection. Mismatched records above are
          // skipped, never inserted under a fallback/guessed lesson.
          const dest = buildFallbackDest(q);
          const verificationStatus = q.mappingStatus === 'MAPPED' && q.destination ? 'verified' : 'needs_review';
          const preservedOptions =
            Array.isArray(q.rawOptionsList)
              ? q.rawOptionsList
              : [q.optionA, q.optionB, q.optionC, q.optionD].map((s) => String(s || '').trim()).filter(Boolean);
          const explanationValue = q.explanation ?? null;

          const insFull = await client.query(
            `INSERT INTO questions (
               category, exam_group_id, unit_id, class_id, standard_id, subject, subject_id,
               lesson_title, lesson_id, topic, difficulty, tag, question_text,
               options, option_a, option_b, option_c, option_d, correct_answer,
               explanation, source_reference, status, verification_status,
               target_system, language, lesson_number,
               normalized_question_hash, concept_fingerprint, duplicate_check_status,
               generation_batch_id, source_question_id, source_type,
               raw_original_json, question_type,
               bulk_import_batch_id, bulk_source_file_id, bulk_source_order
             )
             VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               $8, $9, $10, $11, $12, $13,
               $14::jsonb, $15, $16, $17, $18, $19,
               $20, $21, 'staging', $22,
               $23, $24, $25,
               NULL, NULL, 'bypassed_full_import',
               $26, $27, 'bulk_unit_json',
               $28::jsonb, $29,
               $30, $31, $32
             )
             ON CONFLICT (bulk_import_batch_id, bulk_source_file_id, bulk_source_order)
             WHERE bulk_import_batch_id IS NOT NULL
               AND bulk_source_file_id IS NOT NULL
               AND bulk_source_order IS NOT NULL
             DO NOTHING
             RETURNING id`,
            [
              dest.examGroup,
              dest.examGroup,
              dest.unitId,
              dest.standard,
              dest.standard,
              dest.subjectName,
              dest.subjectId,
              dest.lessonTitle,
              dest.lessonId,
              dest.topic,
              q.difficulty,
              `TNPSC ${dest.examGroup.toUpperCase()} • Std ${dest.standard} • Unit ${dest.unitId}: ${dest.subjectName}`,
              q.questionText ?? '',
              JSON.stringify(preservedOptions),
              q.optionA ? q.optionA : null,
              q.optionB ? q.optionB : null,
              q.optionC ? q.optionC : null,
              q.optionD ? q.optionD : null,
              q.correctAnswer,
              explanationValue,
              q.sourceReference || null,
              verificationStatus,
              targetSystem,
              q.language,
              dest.lessonNumber || null,
              sessionId,
              q.sourceQuestionId,
              q.rawOriginal ? JSON.stringify(q.rawOriginal) : null,
              q.questionType || null,
              sessionId,
              fileId,
              q.sourceOrder,
            ]
          );

          if (insFull.rowCount && insFull.rowCount > 0) {
            const rid = Number(insFull.rows[0].id);
            importedCount += 1;
            savedIds.push(rid);
            q.importedQuestionId = rid;
          } else {
            // Same source record already existed from an earlier retry attempt of this batch
            const existingSourceRes = await client.query(
              `SELECT id FROM questions
               WHERE bulk_import_batch_id = $1 AND bulk_source_file_id = $2 AND bulk_source_order = $3
               LIMIT 1`,
              [sessionId, fileId, q.sourceOrder]
            );
            if (existingSourceRes.rows.length > 0) {
              const existingRid = Number(existingSourceRes.rows[0].id);
              savedIds.push(existingRid);
              q.importedQuestionId = existingRid;
            }
          }
          continue;
        }

        if (q.validationStatus === 'invalid') {
          invalidSkipped += 1;
          continue;
        }
        if (q.validationStatus === 'duplicate') {
          skippedDuplicates += 1;
          continue;
        }
        if (q.validationStatus === 'needs_review' || !q.approvedForImport || !q.destination) {
          reviewSkipped += 1;
          continue;
        }

        const dest = q.destination;
        const normHash = computeNormalizedQuestionHash(q.questionText);
        if (seenNormInFile.has(normHash)) {
          skippedDuplicates += 1;
          q.validationStatus = 'duplicate';
          continue;
        }
        seenNormInFile.add(normHash);

        const correctAnswerIdx = q.correctAnswer!;
        const ansText = q.options[correctAnswerIdx];
        const conceptFp = computeConceptFingerprint(q.questionText, ansText);
        const explanation = q.explanation?.trim() || 'Verified from Samacheer Kalvi syllabus import.';

        // Check DB atomically for duplicate/existing row inside transaction
        const existingRes = await client.query(
          `SELECT id, status, target_system, deleted_at
           FROM questions
           WHERE (LOWER(TRIM(lesson_title)) = LOWER(TRIM($1)) AND LOWER(TRIM(question_text)) = LOWER(TRIM($2)))
              OR ($3::text IS NOT NULL AND normalized_question_hash = $3)
           ORDER BY (deleted_at IS NULL) DESC, id DESC
           LIMIT 1`,
          [dest.lessonTitle, q.questionText.trim(), normHash]
        );

        if (existingRes.rows.length > 0) {
          const ex = existingRes.rows[0];
          if (ex.deleted_at === null) {
            // Active row already exists in Question Bank (published or staging): prevent duplicate insertion
            skippedDuplicates += 1;
            q.validationStatus = 'duplicate';
            q.duplicateInfo = {
              isDuplicate: true,
              reason: 'EXACT',
              method: 'EXACT_HASH',
              matchedQuestion: q.questionText,
            };
            continue;
          }

          // Restore soft-deleted row into staging with mapped syllabus hierarchy
          const upd = await client.query(
            `UPDATE questions
             SET deleted_at = NULL,
                 deleted_by = NULL,
                 status = 'staging',
                 verification_status = 'verified',
                 target_system = $2,
                 category = $3,
                 exam_group_id = $4,
                 unit_id = $5,
                 class_id = $6,
                 standard_id = $7,
                 subject = $8,
                 subject_id = $9,
                 lesson_title = $10,
                 lesson_id = $11,
                 topic = $12,
                 difficulty = $13,
                 tag = $14,
                 options = $15,
                 option_a = $16,
                 option_b = $17,
                 option_c = $18,
                 option_d = $19,
                 correct_answer = $20,
                 explanation = $21,
                 source_reference = $22,
                 language = $23,
                 lesson_number = $24,
                 normalized_question_hash = $25,
                 concept_fingerprint = $26,
                 duplicate_check_status = 'passed',
                 generation_batch_id = $27,
                 source_question_id = $28,
                 source_type = 'bulk_unit_json',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1
             RETURNING id`,
            [
              Number(ex.id),
              targetSystem,
              dest.examGroup,
              dest.examGroup,
              dest.unitId,
              dest.standard,
              dest.standard,
              dest.subjectName,
              dest.subjectId,
              dest.lessonTitle,
              dest.lessonId,
              dest.topic,
              q.difficulty,
              `TNPSC ${dest.examGroup.toUpperCase()} • Std ${dest.standard} • Unit ${dest.unitId}: ${dest.subjectName}`,
              JSON.stringify(q.options),
              q.optionA,
              q.optionB,
              q.optionC,
              q.optionD,
              correctAnswerIdx,
              explanation,
              q.sourceReference || `Samacheer Kalvi Class ${dest.standard} • ${dest.lessonTitle}`,
              q.language,
              dest.lessonNumber || null,
              normHash,
              conceptFp,
              sessionId,
              q.sourceQuestionId,
            ]
          );
          if (upd.rowCount && upd.rowCount > 0) {
            const rid = Number(upd.rows[0].id);
            updatedCount += 1;
            savedIds.push(rid);
            q.importedQuestionId = rid;
          }
          continue;
        }

        const ins = await client.query(
          `INSERT INTO questions (
             category, exam_group_id, unit_id, class_id, standard_id, subject, subject_id,
             lesson_title, lesson_id, topic, difficulty, tag, question_text,
             options, option_a, option_b, option_c, option_d, correct_answer,
             explanation, source_reference, status, verification_status,
             target_system, language, lesson_number,
             normalized_question_hash, concept_fingerprint, duplicate_check_status,
             generation_batch_id, source_question_id, source_type
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12, $13,
             $14, $15, $16, $17, $18, $19,
             $20, $21, 'staging', 'verified',
             $22, $23, $24,
             $25, $26, 'passed',
             $27, $28, 'bulk_unit_json'
           )
           ON CONFLICT (lesson_title, question_text) WHERE COALESCE(source_type, '') <> 'bulk_unit_json' DO UPDATE
           SET deleted_at = NULL,
               deleted_by = NULL,
               status = 'staging',
               verification_status = 'verified',
               updated_at = CURRENT_TIMESTAMP
           WHERE questions.deleted_at IS NOT NULL OR questions.status <> 'published'
           RETURNING id, (xmax = 0) AS was_inserted`,
          [
            dest.examGroup,
            dest.examGroup,
            dest.unitId,
            dest.standard,
            dest.standard,
            dest.subjectName,
            dest.subjectId,
            dest.lessonTitle,
            dest.lessonId,
            dest.topic,
            q.difficulty,
            `TNPSC ${dest.examGroup.toUpperCase()} • Std ${dest.standard} • Unit ${dest.unitId}: ${dest.subjectName}`,
            q.questionText.trim(),
            JSON.stringify(q.options),
            q.optionA,
            q.optionB,
            q.optionC,
            q.optionD,
            correctAnswerIdx,
            explanation,
            q.sourceReference || `Samacheer Kalvi Class ${dest.standard} • ${dest.lessonTitle}`,
            targetSystem,
            q.language,
            dest.lessonNumber || null,
            normHash,
            conceptFp,
            sessionId,
            q.sourceQuestionId,
          ]
        );

        if (ins.rowCount && ins.rowCount > 0) {
          const rid = Number(ins.rows[0].id);
          const wasInserted = Boolean(ins.rows[0].was_inserted);
          if (wasInserted) importedCount += 1;
          else updatedCount += 1;
          savedIds.push(rid);
          q.importedQuestionId = rid;
        } else {
          skippedDuplicates += 1;
        }
      }

      await client.query('COMMIT');

      const finalImportStatus: BulkFileImportStatus =
        reviewSkipped > 0 && importedCount + updatedCount === 0 && fileRecord.mappingStatus !== 'MAPPED'
          ? 'PARTIAL'
          : reviewSkipped > 0
            ? 'PARTIAL'
            : 'COMPLETED';

      fileRecord.importStatus = finalImportStatus;
      fileRecord.importResult = {
        importedCount,
        updatedCount,
        skippedDuplicates,
        invalidSkipped,
        reviewSkipped,
        savedIds: Array.from(new Set(savedIds)),
        error: null,
        importedAt: new Date().toISOString(),
      };
      recomputeFileLessonGroupsAndStats(fileRecord);

      await pool.query(
        `UPDATE bulk_json_import_files
         SET import_status = $1,
             analysis_payload = $2::jsonb,
             import_result = $3::jsonb,
             retry_count = CASE WHEN $4 THEN retry_count + 1 ELSE retry_count END,
             updated_at = NOW()
         WHERE file_id = $5`,
        [finalImportStatus, JSON.stringify(fileRecord), JSON.stringify(fileRecord.importResult), isRetry, fileId]
      );

      processedInBatch.push({
        fileId,
        filename: fileRecord.filename,
        importStatus: finalImportStatus,
        importedCount,
        updatedCount,
        skippedDuplicates,
        error: null,
      });
    } catch (err: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      const errMsg = err?.message || 'Database transaction failed during file import.';
      fileRecord.importStatus = 'FAILED';
      fileRecord.importResult = {
        importedCount,
        updatedCount,
        skippedDuplicates,
        invalidSkipped,
        reviewSkipped,
        savedIds,
        error: errMsg,
        importedAt: null,
      };
      await pool.query(
        `UPDATE bulk_json_import_files
         SET import_status = 'FAILED',
             import_result = $1::jsonb,
             retry_count = CASE WHEN $2 THEN retry_count + 1 ELSE retry_count END,
             updated_at = NOW()
         WHERE file_id = $3`,
        [JSON.stringify(fileRecord.importResult), isRetry, fileId]
      );
      processedInBatch.push({
        fileId,
        filename: fileRecord.filename,
        importStatus: 'FAILED',
        importedCount,
        updatedCount,
        skippedDuplicates,
        error: errMsg,
      });
    } finally {
      client.release();
    }
  }

  invalidateQuestionCountCaches();
  invalidateCachePrefix('syllabus:');

  const snapshot = await getBulkJsonSessionSnapshot(sessionId);
  await pool.query(
    `UPDATE bulk_json_import_sessions SET status = $1, updated_at = NOW() WHERE session_id = $2`,
    [snapshot.status, sessionId]
  );

  return { session: snapshot, processedInBatch };
}

// ---------------------------------------------------------------------------
// Session Snapshot & Completion Report Aggregation
// ---------------------------------------------------------------------------

export async function getBulkJsonSessionSnapshot(sessionId: string): Promise<BulkSessionSnapshot> {
  await ensureBulkUnitJsonSchema();
  const sessRes = await pool.query(
    `SELECT session_id, default_context, status, created_at, updated_at
     FROM bulk_json_import_sessions
     WHERE session_id = $1`,
    [sessionId]
  );
  if (sessRes.rows.length === 0) {
    throw new Error(`Bulk JSON import session "${sessionId}" not found.`);
  }
  const sessRow = sessRes.rows[0];

  const filesRes = await pool.query(
    `SELECT file_id, upload_order, filename, byte_size, mapping_status, import_status, analysis_payload, import_result
     FROM bulk_json_import_files
     WHERE session_id = $1
     ORDER BY upload_order ASC`,
    [sessionId]
  );

  const files: BulkAnalyzedFileRecord[] = filesRes.rows.map((r: any) => {
    const rec = (r.analysis_payload || {}) as BulkAnalyzedFileRecord;
    return {
      ...rec,
      fileId: r.file_id,
      uploadOrder: Number(r.upload_order),
      filename: r.filename,
      byteSize: Number(r.byte_size || 0),
      mappingStatus: r.mapping_status as BulkFileMappingStatus,
      importStatus: r.import_status as BulkFileImportStatus,
      importResult: r.import_result || rec.importResult,
    };
  });

  // Sort files in preview according to canonical TNPSC syllabus hierarchy (NOT upload/alphabetical order)
  const sortedFiles = [...files].sort((a, b) => {
    const da = a.primaryDestination;
    const db = b.primaryDestination;
    if (!da && !db) return a.uploadOrder - b.uploadOrder;
    if (!da) return 1;
    if (!db) return -1;
    if (da.standard !== db.standard) return da.standard - db.standard;
    if (da.subjectId !== db.subjectId) return da.subjectId.localeCompare(db.subjectId);
    if (da.unitId !== db.unitId) return da.unitId - db.unitId;
    return naturalCompare(da.lessonNumber || da.lessonTitle, db.lessonNumber || db.lessonTitle);
  });

  const defaultContext: BulkDefaultContext = sessRow.default_context || {};
  const fullImportMode = defaultContext.fullImportMode !== false;

  const summary: BulkSessionSummary = {
    fullImportMode,
    totalFiles: files.length,
    analyzedFiles: files.filter((f) => f.mappingStatus !== 'INVALID').length,
    mappedFiles: files.filter((f) => f.mappingStatus === 'MAPPED').length,
    manualReviewFiles: files.filter((f) => f.mappingStatus === 'MANUAL_REVIEW').length,
    unmappedFiles: files.filter((f) => f.mappingStatus === 'UNMAPPED').length,
    invalidFiles: files.filter((f) => f.mappingStatus === 'INVALID').length,
    totalQuestions: 0,
    readyToImportQuestions: 0,
    mappingReviewQuestions: 0,
    validQuestions: 0,
    invalidQuestions: 0,
    missingAnswers: 0,
    missingOptions: 0,
    duplicateQuestions: 0,
    reviewQuestions: 0,
    filesProcessed: files.filter((f) => ['COMPLETED', 'PARTIAL', 'FAILED'].includes(f.importStatus)).length,
    questionsImported: 0,
    questionsRejected: 0,
    questionsSkipped: 0,
    duplicatesSkipped: 0,
    failedFiles: files.filter((f) => f.importStatus === 'FAILED').length,
  };

  // Unit-wise & Lesson-wise grouping sorted in official syllabus order
  const unitMap = new Map<string, UnitGroupedBucket>();

  for (const f of sortedFiles) {
    summary.totalQuestions += f.stats.detectedQuestions;
    summary.validQuestions += f.stats.validQuestions;
    summary.invalidQuestions += fullImportMode ? 0 : f.stats.invalidQuestions;
    summary.missingAnswers += fullImportMode ? 0 : f.stats.missingAnswers;
    summary.missingOptions += fullImportMode ? 0 : f.stats.missingOptions;
    summary.duplicateQuestions += fullImportMode ? 0 : f.stats.duplicateQuestions;
    summary.reviewQuestions += f.stats.reviewQuestions;
    summary.questionsImported += Number(f.importResult?.importedCount || 0) + Number(f.importResult?.updatedCount || 0);
    summary.duplicatesSkipped += fullImportMode ? 0 : Number(f.importResult?.skippedDuplicates || 0);
    summary.questionsSkipped +=
      Number(f.importResult?.reviewSkipped || 0) +
      (fullImportMode
        ? 0
        : Number(f.importResult?.skippedDuplicates || 0) +
          Number(f.importResult?.invalidSkipped || 0));

    for (const q of f.questions) {
      if (q.mappingStatus !== 'MAPPED') summary.mappingReviewQuestions += 1;
    }

    for (const q of f.questions) {
      const dest = q.destination;
      const unitKey = dest ? `${dest.examGroup}|${dest.subjectId}|${dest.standard}|${dest.unitId}` : 'unmapped|0|0';
      if (!unitMap.has(unitKey)) {
        unitMap.set(unitKey, {
          unitKey,
          examGroup: dest ? dest.examGroup : 'unmapped',
          subjectId: dest ? dest.subjectId : 'unmapped',
          subjectName: dest ? dest.subjectName : 'Unmapped / Review Required',
          standard: dest ? dest.standard : 999,
          unitId: dest ? dest.unitId : 999,
          unitTitle: dest ? dest.unitTitle : 'Unmapped Questions (Manual Mapping Required)',
          lessons: [],
          totalQuestions: 0,
          validQuestions: 0,
          importedQuestions: 0,
        });
      }
      const uBucket = unitMap.get(unitKey)!;
      uBucket.totalQuestions += 1;
      if (q.validationStatus === 'valid') uBucket.validQuestions += 1;
      if (q.importedQuestionId && q.importedQuestionId > 0) uBucket.importedQuestions += 1;

      const lessonKey = dest ? `${dest.lessonId || dest.lessonTitle}` : `unmapped:${f.fileId}`;
      let lBucket = uBucket.lessons.find((l) => l.lessonKey === lessonKey);
      if (!lBucket) {
        lBucket = {
          lessonKey,
          lessonId: dest?.lessonId || null,
          lessonNumber: dest?.lessonNumber || '-',
          lessonTitle: dest?.lessonTitle || `Unmapped (${f.filename})`,
          topics: [],
          fileIds: [],
          filenames: [],
          totalQuestions: 0,
          validQuestions: 0,
          duplicateQuestions: 0,
          invalidQuestions: 0,
          reviewQuestions: 0,
          importedQuestions: 0,
          mappingStatus: q.mappingStatus,
        };
        uBucket.lessons.push(lBucket);
      }
      if (dest?.topic && !lBucket.topics.includes(dest.topic)) lBucket.topics.push(dest.topic);
      if (!lBucket.fileIds.includes(f.fileId)) lBucket.fileIds.push(f.fileId);
      if (!lBucket.filenames.includes(f.filename)) lBucket.filenames.push(f.filename);

      lBucket.totalQuestions += 1;
      if (q.validationStatus === 'valid') lBucket.validQuestions += 1;
      else if (q.validationStatus === 'duplicate') lBucket.duplicateQuestions += 1;
      else if (q.validationStatus === 'invalid') lBucket.invalidQuestions += 1;
      else if (q.validationStatus === 'needs_review') lBucket.reviewQuestions += 1;
      if (q.importedQuestionId && q.importedQuestionId > 0) lBucket.importedQuestions += 1;
    }
  }

  const unitGroups = Array.from(unitMap.values()).sort((a, b) => {
    if (a.standard !== b.standard) return a.standard - b.standard;
    if (a.subjectId !== b.subjectId) return a.subjectId.localeCompare(b.subjectId);
    return a.unitId - b.unitId;
  });

  for (const ug of unitGroups) {
    ug.lessons.sort((a, b) => naturalCompare(a.lessonNumber || a.lessonTitle, b.lessonNumber || b.lessonTitle));
  }

  summary.readyToImportQuestions = summary.validQuestions;
  summary.questionsRejected = 0;

  const computedStatus =
    files.length === 0
      ? 'ready'
      : summary.filesProcessed === 0
        ? 'ready'
        : summary.filesProcessed < files.length
          ? 'importing'
          : summary.failedFiles > 0
            ? 'partial'
            : 'completed';

  return {
    sessionId: sessRow.session_id,
    status: computedStatus,
    defaultContext: sessRow.default_context || {},
    summary,
    unitGroups,
    files: sortedFiles,
    createdAt: sessRow.created_at,
    updatedAt: sessRow.updated_at,
  };
}

export async function buildBulkImportReport(sessionId: string) {
  const snapshot = await getBulkJsonSessionSnapshot(sessionId);
  const unitWiseCounts = snapshot.unitGroups.map((ug) => ({
    examGroup: ug.examGroup,
    subject: ug.subjectName,
    standard: ug.standard === 999 ? null : ug.standard,
    unitNumber: ug.unitId === 999 ? null : ug.unitId,
    unitTitle: ug.unitTitle,
    lessonsCount: ug.lessons.length,
    totalQuestions: ug.totalQuestions,
    validQuestions: ug.validQuestions,
    importedQuestions: ug.importedQuestions,
  }));

  const lessonWiseCounts = snapshot.unitGroups.flatMap((ug) =>
    ug.lessons.map((l) => ({
      examGroup: ug.examGroup,
      subject: ug.subjectName,
      standard: ug.standard === 999 ? null : ug.standard,
      unitNumber: ug.unitId === 999 ? null : ug.unitId,
      unitTitle: ug.unitTitle,
      lessonId: l.lessonId,
      lessonNumber: l.lessonNumber,
      lessonTitle: l.lessonTitle,
      topics: l.topics,
      files: l.filenames,
      totalQuestions: l.totalQuestions,
      validQuestions: l.validQuestions,
      duplicateQuestions: l.duplicateQuestions,
      invalidQuestions: l.invalidQuestions,
      reviewQuestions: l.reviewQuestions,
      importedQuestions: l.importedQuestions,
      mappingStatus: l.mappingStatus,
    }))
  );

  return {
    generatedAt: new Date().toISOString(),
    sessionId: snapshot.sessionId,
    status: snapshot.status,
    summary: snapshot.summary,
    unitWiseCounts,
    lessonWiseCounts,
    files: snapshot.files.map((f) => ({
      filename: f.filename,
      mappingStatus: f.mappingStatus,
      importStatus: f.importStatus,
      destination: f.primaryDestination,
      stats: f.stats,
      importResult: f.importResult,
    })),
  };
}

export function formatBulkReportAsCsv(report: Awaited<ReturnType<typeof buildBulkImportReport>>): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = [
    'Exam Group',
    'Subject',
    'Standard',
    'Unit Number',
    'Unit Title',
    'Lesson Number',
    'Lesson Title',
    'Topics',
    'Source Files',
    'Total Questions',
    'Valid',
    'Imported',
    'Duplicates Skipped',
    'Invalid',
    'Needs Review',
    'Mapping Status',
  ].join(',');

  const rows = report.lessonWiseCounts.map((l) =>
    [
      esc(l.examGroup),
      esc(l.subject),
      esc(l.standard ?? ''),
      esc(l.unitNumber ?? ''),
      esc(l.unitTitle),
      esc(l.lessonNumber),
      esc(l.lessonTitle),
      esc(l.topics.join(' | ')),
      esc(l.files.join(' | ')),
      esc(l.totalQuestions),
      esc(l.validQuestions),
      esc(l.importedQuestions),
      esc(l.duplicateQuestions),
      esc(l.invalidQuestions),
      esc(l.reviewQuestions),
      esc(l.mappingStatus),
    ].join(',')
  );

  return [header, ...rows].join('\r\n');
}
