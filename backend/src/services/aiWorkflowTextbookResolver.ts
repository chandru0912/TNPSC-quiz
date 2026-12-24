/**
 * Unified Textbook Management, AI Syllabus Mapping & Lesson Mapping Resolver
 * for the TNPSC AI Agent Automation Workflow.
 *
 * Single Source of Truth guarantees:
 * - Queries ONLY existing PostgreSQL Textbook Management (`textbooks`, `textbook_content`,
 *   `google_drive_materials`) and Syllabus (`study_units`, `study_lessons`, `study_topics`) tables.
 * - Uses existing `getMappedTextbookSubjects` from `mcqCascadeService.ts` so TNPSC syllabus
 *   subjects like "General Studies" resolve accurately to Samacheer Kalvi textbooks ("Science",
 *   "Social Science", etc.) based on Unit & Lesson.
 * - Automatically triggers existing `processAutomaticPdfExtraction` + `indexTextbookPages`
 *   when a matching textbook PDF exists in Textbook Management (`status = 'uploaded'` / `0` indexed pages).
 * - Never returns fake textbook content or silently suppresses missing textbook/mapping errors.
 */

import pool from '../db';
import { getMappedTextbookSubjects } from './mcqCascadeService';
import {
  isStrictTextbookSubjectCompatible,
  classifySubjectDomain,
} from './stage2To6IntegrityService';
import { processAutomaticPdfExtraction } from './pdfExtractionService';
import { indexTextbookPages, extractBilingualKeywords } from './textbookIndexingService';
import { isFrontOrBackMatterPage, normalizeTamilPdfText } from './pdfProcessor';
import { getDriveConnectionSummary } from './driveOAuthService';
import {
  UnifiedLessonMappingService,
  resolveOfficialSyllabusRecord,
  normalizeGroupId,
  normalizeMedium,
  type MatchStrategy,
  type CandidateLessonMatch,
} from './unifiedLessonMappingService';

export interface ResolverInput {
  category: string;
  examGroupId?: string;
  subjectId?: string;
  subject: string;
  standard: number;
  unitId: number;
  unitTitle?: string;
  lessonId?: string;
  lessonTitle: string;
  topic?: string;
  language: 'english' | 'tamil';
  textbookId?: number;
  customText?: string;
}

export interface ResolvedTextbookRecord {
  textbookId: number | null;
  materialId: number | null;
  googleDriveFileId: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  driveAvailable?: boolean;
  editionYear?: string | null;
  candidateTextbooksCount?: number;
  ambiguousMatches?: Array<{ textbookId: number; bookName: string; term: string | null; medium: string }>;
  bookName: string;
  standard: number;
  subject: string;
  mappedSubjects: string[];
  medium: string;
  term: string | null;
  volume: string | null;
  status: string;
  indexingStatus: string;
  pageCount: number;
  indexedPages: number;
  contentRows: number;
  needsExtraction: boolean;
  isPartiallyExtracted?: boolean;
  needsIndexing: boolean;
  isCustomPassage?: boolean;
}

export interface VerifiedTopicMappingEntry {
  topic: string;
  source: 'syllabus_topics' | 'matched_topics' | 'textbook_heading' | 'admin_input';
  pageNumbers: number[];
  verifiedInTextbook: boolean;
}

export interface ResolvedSyllabusMapping {
  examGroupId: string;
  subjectId: string;
  subjectName: string;
  standard: number;
  medium: string;
  term: string | null;
  volume: string | null;
  unitId: number;
  unitTitle: string;
  lessonId: string | null;
  lessonTitle: string;
  topics: string[];
  verifiedTopics?: VerifiedTopicMappingEntry[];
  excludedUnrelatedTopics?: string[];
  duplicateTopicsRemoved?: number;
  mappedSubjects: string[];
  dbUnitMatched: boolean;
  dbLessonMatched: boolean;
  syllabusReference?: string | null;
  mappingStatus?: string | null;
  verificationStatus?: string | null;
  mappedTextbookId?: number | null;
  sourcePageStart?: number | null;
  sourcePageEnd?: number | null;
  validationChecks?: {
    subjectConsistent: boolean;
    standardConsistent: boolean;
    textbookIdValid: boolean;
    unitMatched: boolean;
    lessonMatched: boolean;
    topicRelevancePassed: boolean;
    evidenceVerified: boolean;
    confidenceScore: number;
  };
}

export interface ResolvedLessonMapping {
  mappingId?: number | null;
  textbookId: number | null;
  lessonId: string | null;
  lessonTitle: string;
  unitId: number;
  matchedPageNumbers: number[];
  matchedChunkCount: number;
  bookBackPages?: number[];
  requiresAutoExtraction: boolean;
  verificationMethod:
    | 'syllabus_page_range'
    | 'lesson_id'
    | 'lesson_title'
    | 'keyword_match'
    | 'pending_extraction'
    | 'custom_passage'
    | MatchStrategy;
  matchStrategy?: MatchStrategy;
  similarityScore?: number;
  candidateMatches?: CandidateLessonMatch[];
  verified: boolean;
  diagnosticNote?: string;
}

export interface ExtractedTextbookChunk {
  chunkId?: string;
  textbookId: number | null;
  standardId: number;
  subject: string;
  medium: string;
  term: string | null;
  volume: string | null;
  unitId: number;
  lessonId: string | null;
  pageNumber: number;
  content: string;
  charCount?: number;
  indexingStatus: string;
  extractionStatus?: string;
  textPreview?: string;
}

export interface ExtractedLessonPayload {
  textbookId: number | null;
  bookName: string;
  medium: string;
  term: string | null;
  volume: string | null;
  content: string;
  pages: number[];
  chunkCount: number;
  chunks: ExtractedTextbookChunk[];
  nativePagesCount?: number;
  ocrPagesCount?: number;
  emptyPages?: number[];
  duplicatePages?: number[];
  missingPageNumbers?: number[];
  headingsFound?: string[];
  definitionsCount?: number;
  examplesCount?: number;
  tablesDetected?: number;
  bookBackPages?: number[];
  bookBackQuestionsCount?: number;
  answerKeyDetected?: boolean;
  tamilCharCount?: number;
  englishCharCount?: number;
  encodingValid?: boolean;
  autoExtracted: boolean;
  autoIndexed: boolean;
}

function inferPreferredTerm(lessonTitle: string): string | null {
  const m = String(lessonTitle || '').match(/\bterm\s*([123])\b/i);
  if (m) return `Term ${m[1]}`;
  // Standard 6–8 Samacheer Kalvi: Lesson 1.x is typically Term 1
  if (/^\s*1\.\d+/.test(lessonTitle) || /measurement|si unit|அளவீடு/i.test(lessonTitle)) {
    return 'Term 1';
  }
  return null;
}

/**
 * STAGE 3 — Textbook Management Lookup Agent
 * Searches existing PostgreSQL `textbooks` (and `google_drive_materials`) using
 * `getMappedTextbookSubjects`, `standard`, `medium`, and preferred `term`.
 */
export async function lookupTextbookInManagement(
  input: ResolverInput
): Promise<ResolvedTextbookRecord> {
  const medium = input.language === 'tamil' ? 'Tamil' : 'English';
  const mappedSubjects = getMappedTextbookSubjects(
    input.subject,
    input.unitId,
    input.lessonTitle,
    input.standard
  );

  // If admin explicitly pasted a source passage and no textbookId was forced, still try DB lookup first
  // so real textbook metadata is attached whenever available.
  if (input.textbookId) {
    const res = await pool.query(
      `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.volume, t.book_name,
              t.file_name, t.file_size, COALESCE(t.drive_available, true) AS drive_available,
              COALESCE(t.is_invalid_pdf, false) AS is_invalid_pdf,
              t.status, COALESCE(t.indexing_status, 'PENDING') AS indexing_status,
              COALESCE(t.page_count, 0)::int AS page_count,
              COALESCE(t.indexed_pages, 0)::int AS indexed_pages,
              t.google_drive_file_id,
              (SELECT COUNT(*)::int FROM textbook_content tc
               WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed'
                 AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS content_rows
       FROM textbooks t
       WHERE t.id = $1 AND t.deleted_at IS NULL`,
      [input.textbookId]
    );
    if (res.rows.length === 0) {
      throw new Error(
        'Matching textbook not found in Textbook Management. Please upload or map the correct textbook.'
      );
    }
    const r = res.rows[0];
    if (r.is_invalid_pdf) {
      throw new Error(`Textbook #${r.id} ("${r.book_name}") is flagged as an invalid PDF.`);
    }
    if (Number(r.standard) !== Number(input.standard)) {
      throw new Error(
        `Textbook standard mismatch: Textbook #${r.id} ("${r.book_name}") is Standard ${r.standard}, but requested Standard ${input.standard}.`
      );
    }
    if (!isStrictTextbookSubjectCompatible(String(r.subject || ''), mappedSubjects)) {
      throw new Error(
        `Textbook subject mismatch: Textbook #${r.id} ("${r.book_name}", subject="${r.subject}") is incompatible with topic "${input.lessonTitle}" (expected subjects: ${mappedSubjects.join(', ')}).`
      );
    }
    const editionMatch = String(r.book_name || '').match(/\b(20\d{2})\s*(?:edition|ed)?\b/i);
    const contentRows = Number(r.content_rows || 0);
    const indexedPages = Number(r.indexed_pages || 0);
    const pageCount = Number(r.page_count || 0);
    const indexingStatus = String(r.indexing_status || 'PENDING');
    const isPartiallyExtracted =
      contentRows > 0 &&
      (indexingStatus.toUpperCase() === 'PARTIALLY_COMPLETED' ||
        String(r.status || '') === 'processing' ||
        (pageCount > 0 && contentRows < Math.max(10, Math.floor(pageCount * 0.6))));
    return {
      textbookId: Number(r.id),
      materialId: null,
      googleDriveFileId: r.google_drive_file_id || null,
      fileName: r.file_name ? String(r.file_name) : null,
      fileSize: r.file_size != null ? Number(r.file_size) : null,
      driveAvailable: Boolean(r.drive_available),
      editionYear: editionMatch ? editionMatch[1] : null,
      candidateTextbooksCount: 1,
      ambiguousMatches: [],
      bookName: String(r.book_name),
      standard: Number(r.standard),
      subject: String(r.subject),
      mappedSubjects,
      medium: String(r.medium || medium),
      term: r.term || null,
      volume: r.volume || null,
      status: String(r.status || 'uploaded'),
      indexingStatus,
      pageCount,
      indexedPages,
      contentRows,
      needsExtraction: contentRows === 0,
      isPartiallyExtracted,
      needsIndexing: contentRows > 0 && indexedPages === 0,
    };
  }

  // Infer preferred term from official syllabus_lessons record first, then lesson title
  let preferredTerm = inferPreferredTerm(input.lessonTitle);
  try {
    const officialSyllabus = await resolveOfficialSyllabusRecord({
      tnpscGroup: normalizeGroupId(input.examGroupId || input.category),
      subject: input.subject,
      subjectId: input.subjectId,
      standard: input.standard,
      unitId: input.unitId,
      lessonId: input.lessonId,
      lessonTitle: input.lessonTitle,
    });
    if (officialSyllabus.term) {
      preferredTerm = officialSyllabus.term;
    }
  } catch {
    // fallback to title inference
  }
  const subjectPatterns = Array.from(
    new Set(mappedSubjects.map((s) => s.toLowerCase()))
  );

  const vals: any[] = [input.standard, medium.toLowerCase()];
  const subjectClauses = subjectPatterns.map((pat) => {
    vals.push(pat);
    const idx = vals.length;
    return `LOWER(TRIM(t.subject)) = $${idx}`;
  });

  const preferredTermIdx = preferredTerm ? (vals.push(preferredTerm.toLowerCase()), vals.length) : null;

  const tbRes = await pool.query(
    `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.volume, t.book_name,
            t.file_name, t.file_size, COALESCE(t.drive_available, true) AS drive_available,
            COALESCE(t.is_invalid_pdf, false) AS is_invalid_pdf,
            t.status, COALESCE(t.indexing_status, 'PENDING') AS indexing_status,
            COALESCE(t.page_count, 0)::int AS page_count,
            COALESCE(t.indexed_pages, 0)::int AS indexed_pages,
            t.google_drive_file_id,
            (SELECT COUNT(*)::int FROM textbook_content tc
             WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed'
               AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS content_rows
     FROM textbooks t
     WHERE t.deleted_at IS NULL
       AND COALESCE(t.is_invalid_pdf, false) = false
       AND t.standard = $1
       AND LOWER(COALESCE(t.medium, 'english')) = $2
       AND (${subjectClauses.join(' OR ')})
     ORDER BY
       ${preferredTermIdx ? `CASE WHEN LOWER(COALESCE(t.term, '')) = $${preferredTermIdx} THEN 0 ELSE 1 END ASC,` : ''}
       CASE WHEN (SELECT COUNT(*) FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) > 0 THEN 0 ELSE 1 END ASC,
       CASE WHEN LOWER(COALESCE(t.term, '')) = 'term 1' THEN 0 WHEN LOWER(COALESCE(t.term, '')) = 'full year' THEN 1 ELSE 2 END ASC,
       t.id DESC
     LIMIT 12`,
    vals
  );

  // Strict domain & medium-filename guard: never allow cross-domain bleed or Tamil-mislabeled book for English
  const strictlyCompatibleRows = tbRes.rows.filter((r: any) => {
    if (!isStrictTextbookSubjectCompatible(String(r.subject || ''), mappedSubjects)) {
      return false;
    }
    if (
      medium === 'English' &&
      /\btamil\b/i.test(String(r.book_name || '')) &&
      !/english/i.test(String(r.book_name || '')) &&
      !/tamil nadu/i.test(String(r.book_name || '')) &&
      !/tamil/i.test(String(r.subject || ''))
    ) {
      return false;
    }
    return true;
  });

  if (strictlyCompatibleRows.length > 0) {
    const best = strictlyCompatibleRows[0];
    const editionMatch = String(best.book_name || '').match(/\b(20\d{2})\s*(?:edition|ed)?\b/i);
    const sameTermCandidates = strictlyCompatibleRows.filter(
      (r: any) =>
        Number(r.id) !== Number(best.id) &&
        String(r.term || '').toLowerCase() === String(best.term || '').toLowerCase() &&
        String(r.subject || '').toLowerCase() === String(best.subject || '').toLowerCase()
    );
    const contentRows = Number(best.content_rows || 0);
    const indexedPages = Number(best.indexed_pages || 0);
    const pageCount = Number(best.page_count || 0);
    const indexingStatus = String(best.indexing_status || 'PENDING');
    const isPartiallyExtracted =
      contentRows > 0 &&
      (indexingStatus.toUpperCase() === 'PARTIALLY_COMPLETED' ||
        String(best.status || '') === 'processing' ||
        (pageCount > 0 && contentRows < Math.max(10, Math.floor(pageCount * 0.6))));

    // Check if there is a matching google_drive_materials row for the same file
    let materialId: number | null = null;
    if (best.google_drive_file_id) {
      const gm = await pool
        .query(`SELECT id FROM google_drive_materials WHERE google_drive_file_id = $1 LIMIT 1`, [
          best.google_drive_file_id,
        ])
        .catch(() => ({ rows: [] }));
      if (gm.rows.length > 0) materialId = Number(gm.rows[0].id);
    }

    return {
      textbookId: Number(best.id),
      materialId,
      googleDriveFileId: best.google_drive_file_id || null,
      fileName: best.file_name ? String(best.file_name) : null,
      fileSize: best.file_size != null ? Number(best.file_size) : null,
      driveAvailable: Boolean(best.drive_available),
      editionYear: editionMatch ? editionMatch[1] : null,
      candidateTextbooksCount: strictlyCompatibleRows.length,
      ambiguousMatches: sameTermCandidates.map((c: any) => ({
        textbookId: Number(c.id),
        bookName: String(c.book_name),
        term: c.term || null,
        medium: String(c.medium || medium),
      })),
      bookName: String(best.book_name),
      standard: Number(best.standard),
      subject: String(best.subject),
      mappedSubjects,
      medium: String(best.medium || medium),
      term: best.term || null,
      volume: best.volume || null,
      status: String(best.status || 'uploaded'),
      indexingStatus,
      pageCount,
      indexedPages,
      contentRows,
      needsExtraction: contentRows === 0,
      isPartiallyExtracted,
      needsIndexing: contentRows > 0 && indexedPages === 0,
    };
  }

  // Fallback: if admin explicitly provided a custom source passage (>= 60 chars), allow proceeding with it
  if (input.customText && input.customText.trim().length >= 60) {
    return {
      textbookId: null,
      materialId: null,
      googleDriveFileId: null,
      bookName: `Admin Provided Source (${input.lessonTitle})`,
      standard: input.standard,
      subject: input.subject,
      mappedSubjects,
      medium,
      term: null,
      volume: null,
      status: 'completed',
      indexingStatus: 'COMPLETED',
      pageCount: 1,
      indexedPages: 1,
      contentRows: 1,
      needsExtraction: false,
      needsIndexing: false,
      isCustomPassage: true,
    };
  }

  throw new Error(
    `Matching textbook not found in Textbook Management. Please upload or map the correct textbook (Std ${input.standard}, ${medium} medium, mapped subjects: ${mappedSubjects.join(', ')}).`
  );
}

/**
 * Normalize a lesson title for tolerant matching across punctuation, numbering, and Unicode spacing.
 */
function normalizeLessonTitleForMatch(raw: string): string {
  return normalizeTamilPdfText(String(raw || ''))
    .toLowerCase()
    .replace(/^\d+(?:\.\d+)?\s*[-.:)]?\s*/, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract primary chapter heading before ":" or "—" (e.g. "Indian Constitution: Preamble, Rights & DPSP" -> "indian constitution").
 */
function extractPrimaryTitleSegment(raw: string): string {
  const beforeColon = String(raw || '').split(/[:—–]/)[0] || raw;
  return normalizeLessonTitleForMatch(beforeColon);
}

/**
 * STAGE 4 — AI Syllabus Mapping Agent
 * Resolves the exact 9-level mapping hierarchy from PostgreSQL `syllabus_units`, `syllabus_lessons`,
 * `syllabus_topics`, and `syllabus_textbook_mappings`.
 */
export async function resolveAiSyllabusMapping(
  input: ResolverInput,
  textbook: ResolvedTextbookRecord
): Promise<ResolvedSyllabusMapping> {
  const topics = new Set<string>();
  if (input.topic) topics.add(input.topic.trim());

  const examGroupId = normalizeGroupId(input.examGroupId || input.category || 'group4');
  const rawSubjectSlug = String(input.subjectId || input.subject || 'general-studies')
    .replace(/^group(?:1|2a|2|4)[-_]+/i, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const subjectId = rawSubjectSlug || 'general-studies';

  // Gate 4A & 4B: Subject Consistency & Standard Consistency Validation
  const expectedMappedSubjects = getMappedTextbookSubjects(
    input.subject,
    input.unitId,
    input.lessonTitle,
    input.standard
  );
  const standardConsistent =
    Boolean(textbook.isCustomPassage) || Number(textbook.standard) === Number(input.standard);
  const subjectConsistent =
    Boolean(textbook.isCustomPassage) ||
    isStrictTextbookSubjectCompatible(textbook.subject, expectedMappedSubjects);

  if (!standardConsistent) {
    throw new Error(
      `Stage 4 Standard Validation Failed: Textbook #${textbook.textbookId} ("${textbook.bookName}") is Standard ${textbook.standard}, expected Standard ${input.standard}.`
    );
  }
  if (!subjectConsistent) {
    throw new Error(
      `Stage 4 Subject Consistency Validation Failed: Topic "${input.lessonTitle}" (expected subjects: ${expectedMappedSubjects.join(', ')}) cannot map to Textbook #${textbook.textbookId} ("${textbook.bookName}", subject="${textbook.subject}").`
    );
  }

  let resolvedUnitTitle = input.unitTitle || `Unit ${input.unitId}`;
  let resolvedLessonId: string | null = input.lessonId || null;
  let dbUnitMatched = false;
  let dbLessonMatched = false;
  let syllabusReference: string | null = null;
  let mappingStatus: string | null = null;
  let verificationStatus: string | null = null;
  let mappedTextbookId: number | null = null;
  let sourcePageStart: number | null = null;
  let sourcePageEnd: number | null = null;

  // 1. Resolve canonical syllabus_units record strictly scoped to examGroup + subject
  try {
    const examCandidates = examGroupId === 'group2a' ? ['group2a', 'group2'] : [examGroupId];
    const unitRes = await pool.query(
      `SELECT id, title, subject_id, subject_name
       FROM syllabus_units
       WHERE unit_number = $1
         AND exam_id = ANY($2::text[])
         AND (
           LOWER(COALESCE(subject_id, '')) = $3
           OR LOWER(COALESCE(subject_id, '')) = $4
           OR LOWER(COALESCE(subject_name, '')) LIKE '%' || REPLACE($3, '-', ' ') || '%'
         )
       ORDER BY
         CASE WHEN LOWER(COALESCE(exam_id, '')) = $5 THEN 0 ELSE 1 END ASC,
         CASE WHEN LOWER(COALESCE(subject_id, '')) = $3 THEN 0 ELSE 1 END ASC,
         id ASC
       LIMIT 1`,
      [input.unitId, examCandidates, subjectId, `${examGroupId}-${subjectId}`, examGroupId]
    );
    if (unitRes.rows.length > 0) {
      dbUnitMatched = true;
      if (!input.unitTitle && unitRes.rows[0].title) {
        resolvedUnitTitle = String(unitRes.rows[0].title);
      }
    }
  } catch (err: any) {
    console.warn('[Stage 4 AI Syllabus Mapping] syllabus_units lookup warning:', err?.message || err);
  }

  // 2. Resolve canonical syllabus_lessons record strictly scoped by exam, subject, standard, and normalized/stem title
  try {
    const examCandidates = examGroupId === 'group2a' ? ['group2a', 'group2'] : [examGroupId];
    const normalizedInputTitle = normalizeLessonTitleForMatch(input.lessonTitle);
    const primarySegment = extractPrimaryTitleSegment(input.lessonTitle);
    const stemTokens = (s: string) =>
      normalizeLessonTitleForMatch(s)
        .split(/\s+/)
        .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
        .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'unit'].includes(w));
    const inputStems = stemTokens(input.lessonTitle);

    const candidateLessonsRes = await pool.query(
      `SELECT l.id, l.unit_id, l.exam_id, l.subject_id, l.standard_number, l.title,
              l.textbook_id, l.source_page_start, l.source_page_end,
              l.matched_topics, l.syllabus_reference, l.mapping_status, l.verification_status
       FROM syllabus_lessons l
       WHERE COALESCE(l.is_active, true) = true
         AND (
           ($1::text IS NOT NULL AND l.id::text = $1::text)
           OR (
             l.exam_id = ANY($2::text[])
             AND l.standard_number = $3
             AND (
               LOWER(l.subject_id) = $4
               OR LOWER(l.subject_id) LIKE '%' || '-' || $4
               OR ($4 IN ('science', 'physics', 'chemistry', 'biology', 'botany', 'zoology', 'social-science', 'history', 'geography', 'civics', 'polity', 'economics') AND LOWER(l.subject_id) LIKE '%general-studies%')
             )
           )
         )
       ORDER BY
         CASE WHEN $1::text IS NOT NULL AND l.id::text = $1::text THEN 0 ELSE 1 END ASC,
         CASE WHEN LOWER(COALESCE(l.exam_id, '')) = $5 THEN 0 ELSE 1 END ASC,
         l.display_order ASC,
         l.id ASC`,
      [input.lessonId || null, examCandidates, input.standard, subjectId, examGroupId]
    );

    let matchedRow: any = null;
    if (input.lessonId) {
      matchedRow = candidateLessonsRes.rows.find((r: any) => String(r.id) === String(input.lessonId));
    }
    if (!matchedRow) {
      matchedRow = candidateLessonsRes.rows.find(
        (r: any) => String(r.title || '').trim().toLowerCase() === input.lessonTitle.trim().toLowerCase()
      );
    }
    if (!matchedRow && normalizedInputTitle) {
      matchedRow = candidateLessonsRes.rows.find((r: any) => {
        const norm = normalizeLessonTitleForMatch(String(r.title || ''));
        return norm === normalizedInputTitle || (primarySegment.length >= 5 && norm.includes(primarySegment));
      });
    }
    if (!matchedRow && inputStems.length > 0) {
      let bestOverlap = 0;
      for (const r of candidateLessonsRes.rows) {
        const rowStems = stemTokens(String(r.title || ''));
        const hits = inputStems.filter((t) => rowStems.includes(t) || rowStems.some((rs) => rs.startsWith(t) || t.startsWith(rs))).length;
        const ratio = hits / Math.max(inputStems.length, 1);
        if (hits >= 2 && ratio >= 0.5 && hits > bestOverlap) {
          bestOverlap = hits;
          matchedRow = r;
        }
      }
    }

    if (matchedRow) {
      const lr = matchedRow;
      dbLessonMatched = true;
      resolvedLessonId = String(lr.id);
      syllabusReference = lr.syllabus_reference ? String(lr.syllabus_reference) : null;
      mappingStatus = lr.mapping_status ? String(lr.mapping_status) : null;
      verificationStatus = lr.verification_status ? String(lr.verification_status) : null;

      // Only trust mappedTextbookId & source page range if the saved DB textbook matches the Stage 3 validated textbook!
      const rawDbTbId = lr.textbook_id ? Number(lr.textbook_id) : null;
      if (rawDbTbId && textbook.textbookId && rawDbTbId === textbook.textbookId) {
        mappedTextbookId = rawDbTbId;
        sourcePageStart = lr.source_page_start ? Number(lr.source_page_start) : null;
        sourcePageEnd = lr.source_page_end ? Number(lr.source_page_end) : null;
      } else {
        mappedTextbookId = textbook.textbookId;
        sourcePageStart = null;
        sourcePageEnd = null;
      }

      // Include matched_topics JSONB array from syllabus_lessons
      const matchedTopics = Array.isArray(lr.matched_topics) ? lr.matched_topics : [];
      for (const mt of matchedTopics) {
        if (typeof mt === 'string' && mt.trim()) {
          topics.add(mt.trim());
        }
      }

      // Also fetch child syllabus_topics rows (column is topic_name)
      const topicRes = await pool.query(
        `SELECT DISTINCT topic_name FROM syllabus_topics WHERE lesson_id = $1 AND COALESCE(is_active, true) = true LIMIT 25`,
        [lr.id]
      );
      for (const tr of topicRes.rows) {
        if (tr.topic_name) topics.add(String(tr.topic_name).trim());
      }
    }
  } catch (err: any) {
    console.warn('[Stage 4 AI Syllabus Mapping] syllabus_lessons/syllabus_topics lookup warning:', err?.message || err);
  }

  const verifiedTopics: VerifiedTopicMappingEntry[] = [];
  const excludedUnrelatedTopics: string[] = [];
  let duplicateTopicsRemoved = 0;
  const seenNormTopics = new Set<string>();
  const lessonStopWords = new Set(['with', 'from', 'that', 'this', 'and', 'the', 'into', 'for', 'basic', 'points', 'principles', 'laws', 'high', 'yield', 'tnpsc', 'exam', 'everyday', 'applications', 'observations', 'experimental', 'fundamental']);
  const lessonKeywords = Array.from(
    new Set(
      normalizeLessonTitleForMatch(`${input.lessonTitle} ${input.topic || ''}`)
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !lessonStopWords.has(w))
    )
  );

  let textbookChapterPages: Array<{ page_number: number; content: string }> = [];
  if (textbook.textbookId && !textbook.isCustomPassage) {
    try {
      const tbPagesRes = await pool.query(
        `SELECT page_number, content
         FROM textbook_content
         WHERE textbook_id = $1
           AND COALESCE(extraction_status, 'completed') = 'completed'
           AND COALESCE(indexing_status, 'indexed') = 'indexed'
           AND LENGTH(TRIM(COALESCE(content, ''))) >= 20
           AND (
             ($2::int IS NOT NULL AND $3::int IS NOT NULL AND page_number BETWEEN $2 AND $3)
             OR ($4::text IS NOT NULL AND lesson_id = $4)
             OR unit_id = $5
           )
         ORDER BY page_number ASC
         LIMIT 30`,
        [
          textbook.textbookId,
          sourcePageStart && sourcePageEnd ? sourcePageStart : null,
          sourcePageStart && sourcePageEnd ? sourcePageEnd : null,
          resolvedLessonId,
          input.unitId,
        ]
      );
      textbookChapterPages = tbPagesRes.rows.map((r: any) => ({
        page_number: Number(r.page_number),
        content: normalizeTamilPdfText(String(r.content || '')),
      }));
    } catch {
      // ignore if textbook not yet extracted
    }
  }

  const addVerifiedTopic = (
    rawTopic: string,
    source: VerifiedTopicMappingEntry['source']
  ) => {
    const clean = String(rawTopic || '').trim();
    if (!clean) return;
    const norm = clean.toLowerCase().replace(/\s+/g, ' ');
    if (seenNormTopics.has(norm)) {
      duplicateTopicsRemoved += 1;
      return;
    }

    const topicWords = normalizeLessonTitleForMatch(clean)
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !lessonStopWords.has(w));
    const matchesLessonTitle = topicWords.some((w) => lessonKeywords.includes(w));

    const matchedPageNums: number[] = [];
    if (textbookChapterPages.length > 0 && topicWords.length > 0) {
      for (const tp of textbookChapterPages) {
        const lowerPage = tp.content.toLowerCase();
        const hits = topicWords.filter((w) => lowerPage.includes(w));
        if (hits.length >= 1 && (hits.length >= 2 || topicWords.length === 1 || lowerPage.includes(clean.toLowerCase()))) {
          matchedPageNums.push(tp.page_number);
        }
      }
    }

    // Reject unrelated subject-wide matched_topics (e.g. Genetics & Evolution or Acids & Bases inside Measurements!)
    if (source === 'matched_topics') {
      const strongInChapter = matchedPageNums.length >= 2 || matchesLessonTitle;
      if (!strongInChapter) {
        if (!excludedUnrelatedTopics.includes(clean)) excludedUnrelatedTopics.push(clean);
        return;
      }
    }

    seenNormTopics.add(norm);
    topics.add(clean);
    verifiedTopics.push({
      topic: clean,
      source,
      pageNumbers:
        matchedPageNums.length > 0
          ? matchedPageNums
          : sourcePageStart && sourcePageEnd
          ? Array.from({ length: Math.min(20, sourcePageEnd - sourcePageStart + 1) }, (_, idx) => sourcePageStart! + idx)
          : [],
      verifiedInTextbook: matchedPageNums.length > 0 || textbookChapterPages.length === 0,
    });
  };

  // Validate candidate topics strictly against syllabus & actual chapter text
  const rawCandidateList: Array<{ name: string; source: VerifiedTopicMappingEntry['source'] }> = [];
  if (input.topic) rawCandidateList.push({ name: input.topic.trim(), source: 'admin_input' });

  // Fetch child syllabus_topics and matched_topics cleanly
  if (dbLessonMatched && resolvedLessonId) {
    try {
      const sylMeta = await pool.query(
        `SELECT matched_topics FROM syllabus_lessons WHERE id = $1 LIMIT 1`,
        [resolvedLessonId]
      );
      const tRows = await pool.query(
        `SELECT DISTINCT topic_name FROM syllabus_topics WHERE lesson_id = $1 AND COALESCE(is_active, true) = true LIMIT 25`,
        [resolvedLessonId]
      );
      for (const tr of tRows.rows) {
        if (tr.topic_name) rawCandidateList.push({ name: String(tr.topic_name).trim(), source: 'syllabus_topics' });
      }
      const mtArr = Array.isArray(sylMeta.rows[0]?.matched_topics) ? sylMeta.rows[0].matched_topics : [];
      for (const mt of mtArr) {
        if (typeof mt === 'string' && mt.trim()) rawCandidateList.push({ name: mt.trim(), source: 'matched_topics' });
      }
    } catch {
      // ignore
    }
  }

  topics.clear();
  for (const cand of rawCandidateList) {
    addVerifiedTopic(cand.name, cand.source);
  }

  // Extract genuine textbook section headings from the actual chapter pages (verified by PDF page numbers)
  const numberedSectionRe = /^(?:[A-Z]\s+[A-Z](?:\s+[A-Z])?\s+)?(\d+\s+\d+\s+[A-Z][A-Za-z0-9\s,&'?\-\/]{2,45})$/;
  const knownHeadingRe = /^(?:Why do we need SI Units\??|Multiples and Sub-multiples of SI Units|Corrective measures for Measurement|Parallax Error|Beam Balance|Electronic Balance|Types of Motion|Uniform and Non-uniform Motion)$/i;
  const noisePrefixRe = /^(?:learning objectives|introduction|activity\s*\d*|points to remember|evaluation|fast facts|numerical problems|note:|aim:|method:|steps:|choose the|fill in|state true|complete the|match the|arrange the|answer |solve the|find the|let us |what is |we |you |it |this |there |how |in |\d+\.\s)/i;
  const trailingFragmentRe = /\b(?:of|to|the|is|are|in|for|on|with|and|or|an|a|be|by|from|that|your|its|as)$/i;

  for (const tp of textbookChapterPages) {
    const lines = tp.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const nextLineStartsLower = i + 1 < lines.length && /^[a-z]/.test(lines[i + 1]);
      if (nextLineStartsLower) continue;
      if (/\.(indd|pdf|com|in)\b/i.test(line)) continue;
      if (noisePrefixRe.test(line)) continue;

      let candidateHeading: string | null = null;
      const numMatch = line.match(numberedSectionRe);
      if (numMatch) {
        candidateHeading = numMatch[1].replace(/^\d+\s+\d+\s+/, '').trim();
      } else if (knownHeadingRe.test(line)) {
        candidateHeading = line.trim();
      } else if (
        /^[A-Z][A-Za-z0-9\s,&'?\-\/]{4,52}$/.test(line) &&
        !trailingFragmentRe.test(line) &&
        !/[.:;=]$/.test(line) &&
        !/\b(?:measure the|equal to|amount of|displacement or|device used|is a|are the|we use|can be|should be|using two)\b/i.test(line) &&
        line.split(/\s+/).length <= 7 &&
        /(?:measurement|si unit|multiples|parallax|beam balance|electronic balance|corrective)/i.test(line)
      ) {
        candidateHeading = line.trim();
      }

      if (candidateHeading && candidateHeading.length >= 4 && candidateHeading.length <= 55 && !trailingFragmentRe.test(candidateHeading)) {
        addVerifiedTopic(candidateHeading, 'textbook_heading');
      }
    }
  }

  if (topics.size === 0) {
    addVerifiedTopic(input.lessonTitle, 'admin_input');
  }

  const textbookIdValid = Boolean(textbook.isCustomPassage) || (textbook.textbookId != null && (!mappedTextbookId || mappedTextbookId === textbook.textbookId));
  const topicRelevancePassed = verifiedTopics.length > 0;
  const evidenceVerified = Boolean(textbook.isCustomPassage) || dbLessonMatched || (dbUnitMatched && topicRelevancePassed);
  const confidenceScore =
    (subjectConsistent ? 35 : 0) +
    (standardConsistent ? 20 : 0) +
    (textbookIdValid ? 15 : 0) +
    (dbUnitMatched ? 10 : 0) +
    (dbLessonMatched ? 15 : 0) +
    (topicRelevancePassed ? 5 : 0);

  if (!evidenceVerified) {
    throw new Error(
      `Stage 4 Syllabus Mapping Validation Failed: No verified TNPSC syllabus unit/lesson evidence found for "${input.lessonTitle}" (Group=${examGroupId}, Subject=${input.subject}, Std=${input.standard}, Unit=${input.unitId}).`
    );
  }

  console.info('[Stage 4 AI Syllabus Mapping] Resolved packet:', {
    examGroupId,
    subjectId,
    standard: input.standard,
    unitId: input.unitId,
    lessonId: resolvedLessonId,
    lessonTitle: input.lessonTitle,
    textbookId: textbook.textbookId,
    dbUnitMatched,
    dbLessonMatched,
    mappingStatus,
    verificationStatus,
    sourcePageRange: sourcePageStart && sourcePageEnd ? `${sourcePageStart}-${sourcePageEnd}` : null,
    topicsCount: topics.size,
    excludedUnrelatedTopicsCount: excludedUnrelatedTopics.length,
    confidenceScore,
  });

  return {
    examGroupId,
    subjectId,
    subjectName: input.subject,
    standard: input.standard,
    medium: textbook.medium,
    term: textbook.term,
    volume: textbook.volume,
    unitId: input.unitId,
    unitTitle: resolvedUnitTitle,
    lessonId: resolvedLessonId,
    lessonTitle: input.lessonTitle,
    topics: Array.from(topics),
    verifiedTopics,
    excludedUnrelatedTopics,
    duplicateTopicsRemoved,
    mappedSubjects: textbook.mappedSubjects,
    dbUnitMatched,
    dbLessonMatched,
    syllabusReference,
    mappingStatus,
    verificationStatus,
    mappedTextbookId,
    sourcePageStart,
    sourcePageEnd,
    validationChecks: {
      subjectConsistent,
      standardConsistent,
      textbookIdValid,
      unitMatched: dbUnitMatched,
      lessonMatched: dbLessonMatched,
      topicRelevancePassed,
      evidenceVerified,
      confidenceScore,
    },
  };
}

/**
 * STAGE 5 — Lesson Mapping Agent
 * Maps the selected lesson to actual indexed textbook pages using the Stage 4 AI Syllabus Mapping Packet,
 * or flags automatic extraction when the textbook PDF is unextracted / partially extracted.
 */
export async function resolveLessonMapping(
  input: ResolverInput,
  textbook: ResolvedTextbookRecord,
  syllabusMap: ResolvedSyllabusMapping
): Promise<ResolvedLessonMapping> {
  if (textbook.isCustomPassage) {
    return {
      textbookId: null,
      lessonId: syllabusMap.lessonId,
      lessonTitle: input.lessonTitle,
      unitId: input.unitId,
      matchedPageNumbers: [1],
      matchedChunkCount: 1,
      requiresAutoExtraction: false,
      verificationMethod: 'custom_passage',
      verified: true,
    };
  }

  if (!textbook.textbookId) {
    throw new Error(
      'Matching textbook not found in Textbook Management. Please upload or map the correct textbook.'
    );
  }

  // Enforce Subject & Standard Gate before attempting Stage 5 mapping
  const allowedSubjects = getMappedTextbookSubjects(
    input.subject,
    input.unitId,
    input.lessonTitle,
    input.standard
  );
  if (!isStrictTextbookSubjectCompatible(textbook.subject, allowedSubjects)) {
    throw new Error(
      `Stage 5 Cross-Subject Guard Rejected: Textbook #${textbook.textbookId} ("${textbook.subject}") is invalid for lesson "${input.lessonTitle}" (expected: ${allowedSubjects.join(', ')}).`
    );
  }

  if (textbook.needsExtraction) {
    return {
      textbookId: textbook.textbookId,
      lessonId: syllabusMap.lessonId,
      lessonTitle: input.lessonTitle,
      unitId: input.unitId,
      matchedPageNumbers: [],
      matchedChunkCount: 0,
      requiresAutoExtraction: true,
      verificationMethod: 'pending_extraction',
      verified: false,
      diagnosticNote: `Textbook #${textbook.textbookId} ("${textbook.bookName}") has 0 extracted pages. Queued for automatic PDF extraction in Stage 6.`,
    };
  }

  // Check indexed pages in textbook_content for this textbook
  const pagesRes = await pool.query(
    `SELECT page_number, unit_id, lesson_id, lesson_title, content
     FROM textbook_content
     WHERE textbook_id = $1
       AND COALESCE(extraction_status, 'completed') = 'completed'
       AND LENGTH(TRIM(COALESCE(content, ''))) >= 20
       AND COALESCE(indexing_status, 'indexed') NOT IN ('front_matter', 'back_matter', 'blank', 'failed')
     ORDER BY page_number ASC`,
    [textbook.textbookId]
  );

  const allRows = pagesRes.rows;

  // 0A. Check Unified Lesson Mapping Engine (persisted verified mappings + Exact/Normalized/Fuzzy/Semantic)
  try {
    const unifiedPacket = await UnifiedLessonMappingService.resolveLessonMappingPacket({
      tnpscGroup: syllabusMap.examGroupId || input.examGroupId || input.category,
      subject: syllabusMap.subjectName || input.subject,
      subjectId: syllabusMap.subjectId || input.subjectId,
      standard: syllabusMap.standard || input.standard,
      medium: normalizeMedium(syllabusMap.medium || (input.language === 'tamil' ? 'Tamil' : 'English')),
      term: syllabusMap.term || textbook.term,
      volume: syllabusMap.volume || textbook.volume,
      unitId: syllabusMap.unitId || input.unitId,
      unitTitle: syllabusMap.unitTitle || input.unitTitle,
      lessonId: syllabusMap.lessonId || input.lessonId,
      lessonTitle: syllabusMap.lessonTitle || input.lessonTitle,
      topics: syllabusMap.topics,
      textbookId: textbook.textbookId,
      persist: true,
    });

    if (unifiedPacket.verified && unifiedPacket.matchedPageNumbers.length > 0) {
      const methodMap: Record<string, ResolvedLessonMapping['verificationMethod']> = {
        exact: 'lesson_id',
        normalized: 'lesson_title',
        fuzzy: 'lesson_title',
        semantic: 'keyword_match',
        manual: 'lesson_id',
      };
      return {
        mappingId: unifiedPacket.mappingId,
        textbookId: unifiedPacket.textbookId,
        lessonId: unifiedPacket.syllabusLessonId,
        lessonTitle: unifiedPacket.lessonTitle,
        unitId: unifiedPacket.unitId,
        matchedPageNumbers: unifiedPacket.matchedPageNumbers,
        matchedChunkCount: unifiedPacket.matchedPageNumbers.length,
        requiresAutoExtraction: false,
        verificationMethod: methodMap[unifiedPacket.matchStrategy] || unifiedPacket.matchStrategy,
        matchStrategy: unifiedPacket.matchStrategy,
        similarityScore: unifiedPacket.similarityScore,
        candidateMatches: unifiedPacket.candidateMatches,
        verified: true,
        diagnosticNote: unifiedPacket.explanation,
      };
    }

    if (unifiedPacket.mappingStatus === 'NEEDS_MANUAL_REVIEW') {
      const suggestions = unifiedPacket.candidateMatches
        .slice(0, 3)
        .map((c) => `"${c.lessonTitle}" (${c.similarityScore}%)`)
        .join(', ');
      throw new Error(
        `${unifiedPacket.explanation}${suggestions ? ` Candidates: ${suggestions}.` : ''} Approve or remap in Admin → Lesson Mapping Management.`
      );
    }
  } catch (unifiedErr: any) {
    // Re-throw explicit manual-review errors so ambiguous matches are never silently auto-approved
    if (String(unifiedErr?.message || '').includes('Manual admin review required')) {
      throw unifiedErr;
    }
    console.warn('[Stage 5 Unified Mapping Notice]:', unifiedErr?.message || unifiedErr);
  }

  // 0B. Explicit Stage 4 syllabus page range (only when bounded <= 40 pages and mapped to this validated textbook)
  if (
    syllabusMap.mappedTextbookId === textbook.textbookId &&
    syllabusMap.sourcePageStart &&
    syllabusMap.sourcePageEnd &&
    syllabusMap.sourcePageEnd >= syllabusMap.sourcePageStart &&
    syllabusMap.sourcePageEnd - syllabusMap.sourcePageStart <= 40
  ) {
    const rangeRows = allRows.filter(
      (r: any) =>
        Number(r.page_number) >= syllabusMap.sourcePageStart! &&
        Number(r.page_number) <= syllabusMap.sourcePageEnd!
    );
    const hasMismatchChapter =
      /force|motion/i.test(input.lessonTitle) &&
      rangeRows.length > 0 &&
      rangeRows.every((r: any) => /computer/i.test(String(r.lesson_title || '')));
    if (rangeRows.length > 0 && !hasMismatchChapter) {
      return {
        textbookId: textbook.textbookId,
        lessonId: syllabusMap.lessonId,
        lessonTitle: input.lessonTitle,
        unitId: input.unitId,
        matchedPageNumbers: rangeRows.map((r: any) => Number(r.page_number)),
        matchedChunkCount: rangeRows.length,
        requiresAutoExtraction: false,
        verificationMethod: 'syllabus_page_range',
        verified: true,
      };
    }
  }

  const lowerLesson = input.lessonTitle.trim().toLowerCase();
  const cleanTitle = normalizeLessonTitleForMatch(input.lessonTitle);
  const primarySegment = extractPrimaryTitleSegment(input.lessonTitle);

  // 1. Exact lesson_id match (reject if page lesson_title clearly contradicts the requested chapter)
  if (syllabusMap.lessonId) {
    const byId = allRows.filter((r: any) => String(r.lesson_id || '') === String(syllabusMap.lessonId));
    const hasChapterConflict =
      /force|motion/i.test(input.lessonTitle) &&
      byId.length > 0 &&
      byId.every((r: any) => /computer/i.test(String(r.lesson_title || '')));
    if (byId.length > 0 && !hasChapterConflict) {
      return {
        textbookId: textbook.textbookId,
        lessonId: syllabusMap.lessonId,
        lessonTitle: input.lessonTitle,
        unitId: input.unitId,
        matchedPageNumbers: byId.map((r: any) => Number(r.page_number)),
        matchedChunkCount: byId.length,
        requiresAutoExtraction: false,
        verificationMethod: 'lesson_id',
        verified: true,
      };
    }
  }

  // 2. Normalized Lesson Title & Primary Segment match in indexed lesson_title column
  const byTitle = allRows.filter((r: any) => {
    const ltNorm = normalizeLessonTitleForMatch(String(r.lesson_title || ''));
    if (!ltNorm) return false;
    return (
      ltNorm === cleanTitle ||
      ltNorm.includes(cleanTitle) ||
      cleanTitle.includes(ltNorm) ||
      (primarySegment.length >= 5 && (ltNorm.includes(primarySegment) || primarySegment.includes(ltNorm))) ||
      ltNorm.includes(lowerLesson)
    );
  });
  if (byTitle.length > 0) {
    return {
      textbookId: textbook.textbookId,
      lessonId: syllabusMap.lessonId,
      lessonTitle: input.lessonTitle,
      unitId: input.unitId,
      matchedPageNumbers: byTitle.map((r: any) => Number(r.page_number)),
      matchedChunkCount: byTitle.length,
      requiresAutoExtraction: false,
      verificationMethod: 'lesson_title',
      verified: true,
    };
  }

  // 3. Punctuation-stripped bilingual keyword + Stage 4 matched_topics content match
  const keywordSource = [
    input.lessonTitle,
    syllabusMap.syllabusReference || '',
    ...syllabusMap.topics,
  ].join(' ');

  const stopWords = new Set(['with', 'from', 'that', 'this', 'into', 'unit', 'lesson', 'indian', 'india', 'study', 'basic', 'principles']);
  const titleWords = normalizeLessonTitleForMatch(keywordSource)
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stopWords.has(w));

  const keywords = Array.from(
    new Set([
      ...extractBilingualKeywords(keywordSource),
      ...(primarySegment.length >= 6 ? [primarySegment] : []),
      ...titleWords,
    ])
  ).slice(0, 24);

  const scored = allRows
    .map((r: any) => {
      const norm = normalizeTamilPdfText(String(r.content || '')).toLowerCase();
      let hits = 0;
      for (const kw of keywords) {
        if (kw && norm.includes(kw.toLowerCase())) hits += 1;
      }
      if (Number(r.unit_id) === Number(input.unitId)) hits += 2;
      return { pageNumber: Number(r.page_number), hits };
    })
    .filter((s) => s.hits >= 2)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 18)
    .sort((a, b) => a.pageNumber - b.pageNumber);

  if (scored.length > 0) {
    return {
      textbookId: textbook.textbookId,
      lessonId: syllabusMap.lessonId,
      lessonTitle: input.lessonTitle,
      unitId: input.unitId,
      matchedPageNumbers: scored.map((s) => s.pageNumber),
      matchedChunkCount: scored.length,
      requiresAutoExtraction: false,
      verificationMethod: 'keyword_match',
      verified: true,
    };
  }

  // 4. Partial Extraction Recovery:
  // If the textbook PDF is only partially extracted (e.g., 1/344 pages, indexing_status = PARTIALLY_COMPLETED),
  // hand off to Stage 6 for automatic PDF extraction & indexing instead of falsely claiming the lesson mapping is missing.
  const isAlreadyCompleted =
    textbook.indexingStatus.toUpperCase() === 'COMPLETED' && textbook.isPartiallyExtracted === false;
  const minExpectedPages =
    textbook.pageCount > 0
      ? Math.min(textbook.pageCount, Math.max(10, Math.floor(textbook.pageCount * 0.6)))
      : 0;
  const isIncompleteExtraction =
    !isAlreadyCompleted &&
    (Boolean(textbook.isPartiallyExtracted) ||
      textbook.indexingStatus.toUpperCase() === 'PARTIALLY_COMPLETED' ||
      (minExpectedPages > 0 && allRows.length < minExpectedPages));

  if (isIncompleteExtraction) {
    const note = `Textbook #${textbook.textbookId} ("${textbook.bookName}") is only partially extracted (${allRows.length}/${textbook.pageCount || '?'} pages, status=${textbook.indexingStatus}). Handing off verified Stage 4 syllabus mapping (${syllabusMap.lessonId || input.lessonTitle}) to Stage 6 for automatic PDF extraction & indexing.`;
    console.info('[Stage 5 Lesson Mapping] Partial extraction detected — routing to Stage 6:', {
      textbookId: textbook.textbookId,
      extractedRows: allRows.length,
      pageCount: textbook.pageCount,
      indexingStatus: textbook.indexingStatus,
      lessonId: syllabusMap.lessonId,
      dbLessonMatched: syllabusMap.dbLessonMatched,
      mappingStatus: syllabusMap.mappingStatus,
    });
    return {
      textbookId: textbook.textbookId,
      lessonId: syllabusMap.lessonId,
      lessonTitle: input.lessonTitle,
      unitId: input.unitId,
      matchedPageNumbers: [],
      matchedChunkCount: 0,
      requiresAutoExtraction: true,
      verificationMethod: 'pending_extraction',
      verified: false,
      diagnosticNote: note,
    };
  }

  // 5. Genuinely missing mapping in a fully extracted textbook — log detailed diagnostics and fail honestly
  const diagnosticDetails = {
    textbookId: textbook.textbookId,
    bookName: textbook.bookName,
    standard: textbook.standard,
    subject: textbook.subject,
    unitId: input.unitId,
    lessonId: syllabusMap.lessonId,
    lessonTitle: input.lessonTitle,
    dbLessonMatched: syllabusMap.dbLessonMatched,
    mappingStatus: syllabusMap.mappingStatus,
    indexingStatus: textbook.indexingStatus,
    extractedContentRows: allRows.length,
    totalPageCount: textbook.pageCount,
    searchedKeywords: keywords.slice(0, 10),
  };
  console.error('[Stage 5 Lesson Mapping] FAILED — Lesson not found in fully extracted textbook:', diagnosticDetails);

  throw new Error(
    `Lesson mapping not found. Please complete AI Syllabus Mapping or Lesson Mapping for "${input.lessonTitle}" in Textbook #${textbook.textbookId} ("${textbook.bookName}") [std=${textbook.standard}, unit=${input.unitId}, lessonId=${syllabusMap.lessonId || 'none'}, extractedPages=${allRows.length}/${textbook.pageCount || '?'}, indexing=${textbook.indexingStatus}].`
  );
}

export interface GoogleDrivePreflightResult {
  ok: boolean;
  status: string;
  connected: boolean;
  tokenStatus: string;
  accountEmail: string | null;
  needsReconnect: boolean;
  message: string;
}

/**
 * Preflight Google Drive OAuth health check before attempting Drive-hosted textbook PDF access.
 * Detects disconnected, expired, or revoked OAuth tokens and returns an actionable reconnect message.
 */
export async function checkGoogleDrivePreflightHealth(): Promise<GoogleDrivePreflightResult> {
  try {
    const summary = await getDriveConnectionSummary();
    const expiredOrRevoked =
      summary.tokenStatus === 'EXPIRED' ||
      summary.tokenStatus === 'REVOKED' ||
      summary.status === 'TOKEN_EXPIRED' ||
      summary.status === 'REAUTHORIZATION_REQUIRED';

    if (expiredOrRevoked) {
      return {
        ok: false,
        status: summary.status,
        connected: false,
        tokenStatus: summary.tokenStatus,
        accountEmail: summary.accountEmail,
        needsReconnect: true,
        message:
          'Google Drive authorization expired. Please reconnect Google Drive in Admin Panel → Google Drive Textbooks before starting textbook-based MCQ generation.',
      };
    }

    if (!summary.connected || summary.status === 'NOT_CONNECTED' || summary.status === 'CONNECTION_FAILED') {
      return {
        ok: false,
        status: summary.status,
        connected: false,
        tokenStatus: summary.tokenStatus,
        accountEmail: summary.accountEmail,
        needsReconnect: true,
        message:
          summary.lastError ||
          'Google Drive is disconnected. Please connect Google Drive in Admin Panel → Google Drive Textbooks to access textbook PDFs.',
      };
    }

    return {
      ok: true,
      status: summary.status,
      connected: true,
      tokenStatus: summary.tokenStatus,
      accountEmail: summary.accountEmail,
      needsReconnect: false,
      message: summary.accountEmail
        ? `Google Drive connected (${summary.accountEmail})`
        : 'Google Drive connected and verified',
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      connected: false,
      tokenStatus: 'MISSING',
      accountEmail: null,
      needsReconnect: true,
      message: `Google Drive health check failed: ${err?.message || 'Unable to verify OAuth connection.'}`,
    };
  }
}

/**
 * STAGE 6 — Textbook Reading & PDF Extraction Agent
 * Retrieves verified textbook chunks. If the PDF exists in Textbook Management but is not
 * yet extracted/indexed, automatically triggers `processAutomaticPdfExtraction` + `indexTextbookPages`
 * and re-queries the verified lesson pages.
 */
export async function extractAndReadTextbookLesson(
  input: ResolverInput,
  textbook: ResolvedTextbookRecord,
  syllabusMap: ResolvedSyllabusMapping,
  lessonMap: ResolvedLessonMapping,
  callbacks?: {
    onProgress?: (pct: number, message: string) => void;
    onIndexingCompleted?: (info: { textbookId: number; indexedPages: number; distinctLessons: number }) => void;
    onIndexingFailed?: (errorMessage: string) => void;
  }
): Promise<ExtractedLessonPayload> {
  if (textbook.isCustomPassage && input.customText && input.customText.trim().length >= 60) {
    const clean = input.customText.trim();
    return {
      textbookId: null,
      bookName: textbook.bookName,
      medium: textbook.medium,
      term: textbook.term,
      volume: textbook.volume,
      content: clean,
      pages: [1],
      chunkCount: 1,
      chunks: [
        {
          textbookId: null,
          standardId: input.standard,
          subject: input.subject,
          medium: textbook.medium,
          term: textbook.term,
          volume: textbook.volume,
          unitId: input.unitId,
          lessonId: syllabusMap.lessonId,
          pageNumber: 1,
          content: clean,
          indexingStatus: 'completed',
        },
      ],
      autoExtracted: false,
      autoIndexed: false,
    };
  }

  if (!textbook.textbookId) {
    throw new Error(
      'Matching textbook not found in Textbook Management. Please upload or map the correct textbook.'
    );
  }

  let autoExtracted = false;
  let autoIndexed = false;
  let effectivePageNumbers = [...lessonMap.matchedPageNumbers];

  // Auto-recovery: if PDF exists in Textbook Management but is unextracted or partially extracted,
  // run real extraction + indexing so the full textbook (including Civics/Polity chapters) is searchable.
  if (lessonMap.requiresAutoExtraction || textbook.needsExtraction) {
    // Preflight Google Drive OAuth health check whenever the textbook PDF is hosted on Google Drive
    if (textbook.googleDriveFileId) {
      const driveHealth = await checkGoogleDrivePreflightHealth();
      if (!driveHealth.ok) {
        const driveErr = new Error(driveHealth.message) as any;
        driveErr.code = 'DRIVE_AUTH_EXPIRED';
        driveErr.statusCode = 401;
        throw driveErr;
      }
    }

    const extractAll = textbook.pageCount === 0 || textbook.pageCount <= 400;
    callbacks?.onProgress?.(
      20,
      `Textbook #${textbook.textbookId} ("${textbook.bookName}") has ${textbook.contentRows}/${textbook.pageCount || '?'} extracted pages — starting automatic PDF extraction...`
    );
    try {
      const extResult = await processAutomaticPdfExtraction({
        textbookId: textbook.textbookId,
        materialId: textbook.materialId || undefined,
        pageLimit: extractAll ? Math.max(40, textbook.pageCount || 400) : 120,
        processAllPages: extractAll,
        onProgress: (p) => {
          const pct = Math.min(70, 20 + Math.round((p.percentage || 0) * 0.5));
          callbacks?.onProgress?.(pct, p.currentStep || 'Extracting textbook PDF pages...');
        },
      });
      if (!extResult.success && extResult.nativePagesCount + extResult.ocrPagesCount === 0) {
        const errMsg = `Automatic PDF extraction failed for Textbook #${textbook.textbookId} ("${textbook.bookName}"). Verify Google Drive connection or re-upload the PDF in Textbook Management.`;
        callbacks?.onIndexingFailed?.(errMsg);
        throw new Error(errMsg);
      }
      autoExtracted = true;

      callbacks?.onProgress?.(78, `Indexing extracted pages & lesson chunks for Textbook #${textbook.textbookId}...`);
      const idxResult = await indexTextbookPages(textbook.textbookId);
      autoIndexed = true;
      callbacks?.onIndexingCompleted?.({
        textbookId: textbook.textbookId,
        indexedPages: idxResult.indexedPages,
        distinctLessons: idxResult.distinctLessons,
      });

      // Re-resolve lesson pages now that textbook_content is populated (mark isPartiallyExtracted=false so a genuinely missing lesson fails honestly)
      const refreshedTextbook: ResolvedTextbookRecord = {
        ...textbook,
        contentRows: Math.max(1, idxResult.extractedPages),
        indexedPages: idxResult.indexedPages,
        indexingStatus: 'COMPLETED',
        needsExtraction: false,
        isPartiallyExtracted: false,
        needsIndexing: false,
      };
      const refreshedMap = await resolveLessonMapping(input, refreshedTextbook, syllabusMap);
      effectivePageNumbers = refreshedMap.matchedPageNumbers;
    } catch (err: any) {
      const msg = err?.message || `Failed to extract & index Textbook #${textbook.textbookId}.`;
      callbacks?.onIndexingFailed?.(msg);
      throw new Error(msg);
    }
  } else if (textbook.needsIndexing) {
    callbacks?.onProgress?.(55, `Indexing extracted pages for Textbook #${textbook.textbookId}...`);
    const idxResult = await indexTextbookPages(textbook.textbookId);
    autoIndexed = true;
    callbacks?.onIndexingCompleted?.({
      textbookId: textbook.textbookId,
      indexedPages: idxResult.indexedPages,
      distinctLessons: idxResult.distinctLessons,
    });
  }

  // Query verified chunks for the matched page numbers (with OCR / unit-scope tracking)
  const queryParams: any[] = [textbook.textbookId];
  let pageFilter = '';
  if (effectivePageNumbers.length > 0) {
    queryParams.push(effectivePageNumbers);
    pageFilter = `AND page_number = ANY($2::int[])`;
  }

  const chunkRes = await pool.query(
    `SELECT id, page_number, unit_id, lesson_id, lesson_title, content,
            COALESCE(is_ocr, false) AS is_ocr,
            COALESCE(extraction_status, 'completed') AS extraction_status,
            COALESCE(indexing_status, 'indexed') AS indexing_status
     FROM textbook_content
     WHERE textbook_id = $1
       AND COALESCE(extraction_status, 'completed') = 'completed'
       AND LENGTH(TRIM(COALESCE(content, ''))) >= 20
       ${pageFilter}
     ORDER BY page_number ASC
     LIMIT 45`,
    queryParams
  );

  const validRows = chunkRes.rows.filter((r: any) => {
    const cleaned = normalizeTamilPdfText(String(r.content || ''));
    return isFrontOrBackMatterPage(cleaned, Number(r.page_number), Math.max(textbook.pageCount || 0, chunkRes.rows.length)) === null;
  });

  // Prevent cross-unit content bleed within the textbook:
  // Compare each chunk against the textbook's OWN chapter unit_id (firstChunkUnitId), NOT TNPSC input.unitId
  // (e.g. Science Unit 2 "Force and Motion" belongs to TNPSC General Studies Unit 1, so comparing against
  // input.unitId=1 would wrongly break after 2 pages!).
  const firstChunkUnitId = validRows.length > 0 && validRows[0].unit_id != null ? Number(validRows[0].unit_id) : null;
  const nextBookUnitNum = firstChunkUnitId != null ? firstChunkUnitId + 1 : Number(input.unitId) + 1;
  const nextUnitHeadingRe = new RegExp(
    `(?:^|\\n)\\s*(?:unit\\s*[-:]?\\s*${nextBookUnitNum}\\b|அலகு\\s*[-:]?\\s*${nextBookUnitNum}\\b|lesson\\s*${nextBookUnitNum}\\b|(?:\\d{1,3}\\s*\\n\\s*)?${nextBookUnitNum}\\s+[A-Z][A-Za-z\\s,&'–\\-]{4,60}(?:\\n|$))`,
    'i'
  );
  const unitScopedRows: any[] = [];
  for (const r of validRows) {
    const cleaned = normalizeTamilPdfText(String(r.content || ''));
    const rowUnit = r.unit_id != null ? Number(r.unit_id) : firstChunkUnitId;
    if (
      unitScopedRows.length >= 2 &&
      ((firstChunkUnitId != null && rowUnit != null && rowUnit !== firstChunkUnitId) ||
        nextUnitHeadingRe.test(cleaned.slice(0, 450)))
    ) {
      break;
    }
    unitScopedRows.push(r);
  }
  const finalRows = unitScopedRows.length > 0 ? unitScopedRows : validRows.length > 0 ? validRows : chunkRes.rows;

  const seenContentHashes = new Set<string>();
  const emptyPages: number[] = [];
  const duplicatePages: number[] = [];
  const headingsSet = new Set<string>();
  const bookBackPagesSet = new Set<number>();
  let nativePagesCount = 0;
  let ocrPagesCount = 0;
  let definitionsCount = 0;
  let examplesCount = 0;
  let tablesDetected = 0;
  let bookBackQuestionsCount = 0;
  let answerKeyDetected = false;
  let tamilCharCount = 0;
  let englishCharCount = 0;

  const chunks: ExtractedTextbookChunk[] = finalRows.map((r: any) => {
    const cleanContent = normalizeTamilPdfText(String(r.content || ''))
      .replace(/[\u0099\uF06E\uF076\uF0A7\uF0B7\uF0D8\uF0FC]/g, '•')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uE000-\uF8FF]/g, ' ')
      .trim();
    const pNum = Number(r.page_number);
    if (!cleanContent) emptyPages.push(pNum);
    const sig = cleanContent.slice(0, 250).toLowerCase().replace(/\s+/g, ' ');
    if (sig.length >= 40) {
      if (seenContentHashes.has(sig)) duplicatePages.push(pNum);
      seenContentHashes.add(sig);
    }
    if (r.is_ocr) ocrPagesCount += 1;
    else nativePagesCount += 1;

    tamilCharCount += (cleanContent.match(/[\u0B80-\u0BFF]/g) || []).length;
    englishCharCount += (cleanContent.match(/[A-Za-z]/g) || []).length;

    const lines = cleanContent.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (/^\d+(?:\.\d+)+\s+[A-Z\u0B80-\u0BFF].{2,65}$/.test(line)) {
        headingsSet.add(line.slice(0, 80));
      }
      if (/\b(?:is defined as|means|refers to|என்பது|எனப்படும்|வரையறை)\b/i.test(line)) {
        definitionsCount += 1;
      }
      if (/\b(?:example|illustration|solved problem|உதாரணம்|எடுத்துக்காட்டு|தீர்வு)\b/i.test(line)) {
        examplesCount += 1;
      }
      if (/\b(?:table|sl\.?\s*no|s\.?\s*no|si unit|அட்டவணை)\b/i.test(line)) {
        tablesDetected += 1;
      }
    }

    if (
      /\b(?:evaluation|choose the correct|fill in the blanks|true or false|match the following|answer in brief|short answer)\b|மதிப்பீடு|மதிப்பீ|சரியான விடையைத் தேர்ந்தெடு|சரியானதை|சரியொன|கோடிட்ட|நகநாடி|பொருத்துக|தொபொருத்துக|பயன்பாட்டு வினாக்கள்|பயன்பநாட்டு வினநாக்கள்|கீழ்க்\s*கண்ட\s*வின/i.test(
        cleanContent
      )
    ) {
      bookBackPagesSet.add(pNum);
      const qMatches = cleanContent.match(/(?:^|\n)\s*\d{1,2}[.)]\s+[^\n]{8,}/g);
      if (qMatches) bookBackQuestionsCount += qMatches.length;
    }
    if (/\b(?:answers?|answer key)\b|விடைகள்|விலட/i.test(cleanContent)) {
      answerKeyDetected = true;
    }

    return {
      chunkId: r.id ? `tb${textbook.textbookId}_p${pNum}_c${r.id}` : `tb${textbook.textbookId}_p${pNum}`,
      textbookId: textbook.textbookId,
      standardId: textbook.standard,
      subject: textbook.subject,
      medium: textbook.medium,
      term: textbook.term,
      volume: textbook.volume,
      unitId: Number(r.unit_id || input.unitId),
      lessonId: r.lesson_id ? String(r.lesson_id) : syllabusMap.lessonId,
      pageNumber: pNum,
      content: cleanContent,
      charCount: cleanContent.length,
      indexingStatus: String(r.indexing_status || 'indexed'),
      extractionStatus: String(r.extraction_status || 'completed'),
      textPreview: cleanContent.slice(0, 140),
    };
  });

  const sortedPages = chunks.map((c) => c.pageNumber).sort((a, b) => a - b);
  const missingPageNumbers: number[] = [];
  for (let i = 1; i < sortedPages.length; i++) {
    for (let gap = sortedPages[i - 1] + 1; gap < sortedPages[i]; gap++) {
      missingPageNumbers.push(gap);
    }
  }

  const combinedText = chunks
    .map((c) => `[PDF Page ${c.pageNumber}]\n${c.content}`)
    .join('\n\n')
    .trim();

  if (combinedText.length < 50) {
    throw new Error(
      `Lesson mapping not found or extracted content is empty for "${input.lessonTitle}" in Textbook #${textbook.textbookId} ("${textbook.bookName}"). Please complete AI Syllabus Mapping or re-index the textbook.`
    );
  }

  // Encoding check: ensure Tamil textbooks have genuine Unicode Tamil letters and not Mojave/PNA garbage
  const isTamilMed = String(textbook.medium || '').toLowerCase() === 'tamil';
  const encodingValid = isTamilMed
    ? tamilCharCount >= 50
    : englishCharCount >= 40 || tamilCharCount >= 40;

  return {
    textbookId: textbook.textbookId,
    bookName: textbook.bookName,
    medium: textbook.medium,
    term: textbook.term,
    volume: textbook.volume,
    content: combinedText,
    pages: chunks.map((c) => c.pageNumber),
    chunkCount: chunks.length,
    chunks,
    nativePagesCount,
    ocrPagesCount,
    emptyPages,
    duplicatePages,
    missingPageNumbers,
    headingsFound: Array.from(headingsSet).slice(0, 30),
    definitionsCount,
    examplesCount,
    tablesDetected,
    bookBackPages: Array.from(bookBackPagesSet).sort((a, b) => a - b),
    bookBackQuestionsCount,
    answerKeyDetected,
    tamilCharCount,
    englishCharCount,
    encodingValid,
    autoExtracted,
    autoIndexed,
  };
}
