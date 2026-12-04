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
  mappedSubjects: string[];
  dbUnitMatched: boolean;
  dbLessonMatched: boolean;
  syllabusReference?: string | null;
  mappingStatus?: string | null;
  verificationStatus?: string | null;
  mappedTextbookId?: number | null;
  sourcePageStart?: number | null;
  sourcePageEnd?: number | null;
}

export interface ResolvedLessonMapping {
  mappingId?: number | null;
  textbookId: number | null;
  lessonId: string | null;
  lessonTitle: string;
  unitId: number;
  matchedPageNumbers: number[];
  matchedChunkCount: number;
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
  indexingStatus: string;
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
  const mappedSubjects = getMappedTextbookSubjects(input.subject, input.unitId, input.lessonTitle);

  // If admin explicitly pasted a source passage and no textbookId was forced, still try DB lookup first
  // so real textbook metadata is attached whenever available.
  if (input.textbookId) {
    const res = await pool.query(
      `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.volume, t.book_name,
              t.status, COALESCE(t.indexing_status, 'PENDING') AS indexing_status,
              COALESCE(t.page_count, 0)::int AS page_count,
              COALESCE(t.indexed_pages, 0)::int AS indexed_pages,
              t.google_drive_file_id,
              (SELECT COUNT(*)::int FROM textbook_content tc
               WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed'
                 AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS content_rows
       FROM textbooks t
       WHERE t.id = $1`,
      [input.textbookId]
    );
    if (res.rows.length === 0) {
      throw new Error(
        'Matching textbook not found in Textbook Management. Please upload or map the correct textbook.'
      );
    }
    const r = res.rows[0];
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
    new Set([input.subject.toLowerCase(), ...mappedSubjects.map((s) => s.toLowerCase())])
  );

  const vals: any[] = [input.standard, medium.toLowerCase()];
  const subjectClauses = subjectPatterns.map((pat) => {
    vals.push(pat);
    const idx = vals.length;
    return `(LOWER(t.subject) = $${idx} OR LOWER(t.subject) LIKE '%' || $${idx} || '%')`;
  });

  const preferredTermIdx = preferredTerm ? (vals.push(preferredTerm.toLowerCase()), vals.length) : null;

  const tbRes = await pool.query(
    `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.volume, t.book_name,
            t.status, COALESCE(t.indexing_status, 'PENDING') AS indexing_status,
            COALESCE(t.page_count, 0)::int AS page_count,
            COALESCE(t.indexed_pages, 0)::int AS indexed_pages,
            t.google_drive_file_id,
            (SELECT COUNT(*)::int FROM textbook_content tc
             WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed'
               AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS content_rows
     FROM textbooks t
     WHERE t.deleted_at IS NULL
       AND t.standard = $1
       AND LOWER(COALESCE(t.medium, 'english')) = $2
       AND (${subjectClauses.join(' OR ')})
     ORDER BY
       ${preferredTermIdx ? `CASE WHEN LOWER(COALESCE(t.term, '')) = $${preferredTermIdx} THEN 0 ELSE 1 END ASC,` : ''}
       CASE WHEN (SELECT COUNT(*) FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) > 0 THEN 0 ELSE 1 END ASC,
       CASE WHEN LOWER(COALESCE(t.term, '')) = 'term 1' THEN 0 WHEN LOWER(COALESCE(t.term, '')) = 'full year' THEN 1 ELSE 2 END ASC,
       t.id DESC
     LIMIT 5`,
    vals
  );

  if (tbRes.rows.length > 0) {
    const best = tbRes.rows[0];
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

  const examGroupId = (input.examGroupId || input.category || 'group4').toLowerCase();
  const subjectId = (input.subjectId || 'general-studies').toLowerCase();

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

  // 1. Resolve canonical syllabus_units record
  try {
    const unitRes = await pool.query(
      `SELECT id, title
       FROM syllabus_units
       WHERE unit_number = $1
       ORDER BY
         CASE WHEN LOWER(COALESCE(exam_id, '')) = $2 THEN 0 ELSE 1 END ASC,
         CASE WHEN LOWER(COALESCE(subject_id, '')) = $3 THEN 0 ELSE 1 END ASC,
         id ASC
       LIMIT 1`,
      [input.unitId, examGroupId, subjectId]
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

  // 2. Resolve canonical syllabus_lessons record (by lessonId, exact title, or normalized title)
  try {
    const normalizedInputTitle = normalizeLessonTitleForMatch(input.lessonTitle);
    const primarySegment = extractPrimaryTitleSegment(input.lessonTitle);

    const lessonRes = await pool.query(
      `SELECT id, unit_id, exam_id, subject_id, standard_number, title,
              textbook_id, source_page_start, source_page_end,
              matched_topics, syllabus_reference, mapping_status, verification_status
       FROM syllabus_lessons
       WHERE ($1::text IS NOT NULL AND id::text = $1::text)
          OR LOWER(TRIM(title)) = LOWER(TRIM($2))
          OR (
            standard_number = $3
            AND (
              LOWER(REGEXP_REPLACE(title, '[^a-zA-Z0-9\\s]', ' ', 'g')) LIKE '%' || $4 || '%'
              OR LOWER(title) LIKE '%' || $5 || '%'
            )
          )
       ORDER BY
         CASE WHEN $1::text IS NOT NULL AND id::text = $1::text THEN 0 ELSE 1 END ASC,
         CASE WHEN LOWER(TRIM(title)) = LOWER(TRIM($2)) THEN 0 ELSE 1 END ASC,
         CASE WHEN LOWER(COALESCE(exam_id, '')) = $6 THEN 0 ELSE 1 END ASC,
         CASE WHEN standard_number = $3 THEN 0 ELSE 1 END ASC,
         CASE WHEN unit_id = $7 THEN 0 ELSE 1 END ASC
       LIMIT 1`,
      [
        input.lessonId || null,
        input.lessonTitle,
        input.standard,
        primarySegment || normalizedInputTitle,
        normalizedInputTitle,
        examGroupId,
        input.unitId,
      ]
    );

    if (lessonRes.rows.length > 0) {
      const lr = lessonRes.rows[0];
      dbLessonMatched = true;
      resolvedLessonId = String(lr.id);
      syllabusReference = lr.syllabus_reference ? String(lr.syllabus_reference) : null;
      mappingStatus = lr.mapping_status ? String(lr.mapping_status) : null;
      verificationStatus = lr.verification_status ? String(lr.verification_status) : null;
      mappedTextbookId = lr.textbook_id ? Number(lr.textbook_id) : null;
      sourcePageStart = lr.source_page_start ? Number(lr.source_page_start) : null;
      sourcePageEnd = lr.source_page_end ? Number(lr.source_page_end) : null;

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

  if (topics.size === 0) {
    topics.add(input.lessonTitle);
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
    mappedSubjects: textbook.mappedSubjects,
    dbUnitMatched,
    dbLessonMatched,
    syllabusReference,
    mappingStatus,
    verificationStatus,
    mappedTextbookId,
    sourcePageStart,
    sourcePageEnd,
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

  // 0B. Explicit Stage 4 syllabus page range (when source_page_start..source_page_end is recorded in syllabus_lessons)
  if (
    syllabusMap.sourcePageStart &&
    syllabusMap.sourcePageEnd &&
    syllabusMap.sourcePageEnd >= syllabusMap.sourcePageStart
  ) {
    const rangeRows = allRows.filter(
      (r: any) =>
        Number(r.page_number) >= syllabusMap.sourcePageStart! &&
        Number(r.page_number) <= syllabusMap.sourcePageEnd!
    );
    if (rangeRows.length > 0) {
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

  // 1. Exact lesson_id match
  if (syllabusMap.lessonId) {
    const byId = allRows.filter((r: any) => String(r.lesson_id || '') === String(syllabusMap.lessonId));
    if (byId.length > 0) {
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

  // Query verified chunks for the matched page numbers
  const queryParams: any[] = [textbook.textbookId];
  let pageFilter = '';
  if (effectivePageNumbers.length > 0) {
    queryParams.push(effectivePageNumbers);
    pageFilter = `AND page_number = ANY($2::int[])`;
  }

  const chunkRes = await pool.query(
    `SELECT page_number, unit_id, lesson_id, lesson_title, content, COALESCE(indexing_status, 'indexed') AS indexing_status
     FROM textbook_content
     WHERE textbook_id = $1
       AND COALESCE(extraction_status, 'completed') = 'completed'
       AND LENGTH(TRIM(COALESCE(content, ''))) >= 20
       ${pageFilter}
     ORDER BY page_number ASC
     LIMIT 22`,
    queryParams
  );

  const validRows = chunkRes.rows.filter((r: any) => {
    const cleaned = normalizeTamilPdfText(String(r.content || ''));
    return isFrontOrBackMatterPage(cleaned, Number(r.page_number), chunkRes.rows.length) === null;
  });

  // Prevent cross-unit content bleed (e.g. Unit 1 Measurements bleeding into Unit 2 Force & Motion):
  // Once we have collected pages from the target unit, stop before the next unit heading begins.
  const nextUnitNum = Number(input.unitId) + 1;
  const nextUnitHeadingRe = new RegExp(
    `(?:^|\\n)\\s*(?:unit\\s*[-:]?\\s*${nextUnitNum}\\b|அலகு\\s*[-:]?\\s*${nextUnitNum}\\b|lesson\\s*${nextUnitNum}\\b)`,
    'i'
  );
  const unitScopedRows: any[] = [];
  for (const r of validRows) {
    const cleaned = normalizeTamilPdfText(String(r.content || ''));
    if (unitScopedRows.length >= 4 && nextUnitHeadingRe.test(cleaned.slice(0, 450))) {
      break;
    }
    unitScopedRows.push(r);
  }
  const finalRows = unitScopedRows.length > 0 ? unitScopedRows : validRows.length > 0 ? validRows : chunkRes.rows;

  const chunks: ExtractedTextbookChunk[] = finalRows.map((r: any) => ({
    textbookId: textbook.textbookId,
    standardId: textbook.standard,
    subject: textbook.subject,
    medium: textbook.medium,
    term: textbook.term,
    volume: textbook.volume,
    unitId: Number(r.unit_id || input.unitId),
    lessonId: r.lesson_id ? String(r.lesson_id) : syllabusMap.lessonId,
    pageNumber: Number(r.page_number),
    content: normalizeTamilPdfText(String(r.content || '')).trim(),
    indexingStatus: String(r.indexing_status || 'indexed'),
  }));

  const combinedText = chunks
    .map((c) => `[PDF Page ${c.pageNumber}]\n${c.content}`)
    .join('\n\n')
    .trim();

  if (combinedText.length < 50) {
    throw new Error(
      `Lesson mapping not found or extracted content is empty for "${input.lessonTitle}" in Textbook #${textbook.textbookId} ("${textbook.bookName}"). Please complete AI Syllabus Mapping or re-index the textbook.`
    );
  }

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
    autoExtracted,
    autoIndexed,
  };
}
