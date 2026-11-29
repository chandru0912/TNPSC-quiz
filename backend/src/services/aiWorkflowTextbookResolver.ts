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
}

export interface ResolvedLessonMapping {
  textbookId: number | null;
  lessonId: string | null;
  lessonTitle: string;
  unitId: number;
  matchedPageNumbers: number[];
  matchedChunkCount: number;
  requiresAutoExtraction: boolean;
  verificationMethod: 'lesson_id' | 'lesson_title' | 'keyword_match' | 'pending_extraction' | 'custom_passage';
  verified: boolean;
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
      indexingStatus: String(r.indexing_status || 'PENDING'),
      pageCount: Number(r.page_count || 0),
      indexedPages,
      contentRows,
      needsExtraction: contentRows === 0,
      needsIndexing: contentRows > 0 && indexedPages === 0,
    };
  }

  const preferredTerm = inferPreferredTerm(input.lessonTitle);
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
     WHERE t.standard = $1
       AND LOWER(COALESCE(t.medium, 'english')) = $2
       AND (${subjectClauses.join(' OR ')})
     ORDER BY
       CASE WHEN (SELECT COUNT(*) FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) > 0 THEN 0 ELSE 1 END ASC,
       ${preferredTermIdx ? `CASE WHEN LOWER(COALESCE(t.term, '')) = $${preferredTermIdx} THEN 0 ELSE 1 END ASC,` : ''}
       CASE WHEN LOWER(COALESCE(t.term, '')) = 'term 1' THEN 0 WHEN LOWER(COALESCE(t.term, '')) = 'full year' THEN 1 ELSE 2 END ASC,
       t.id DESC
     LIMIT 5`,
    vals
  );

  if (tbRes.rows.length > 0) {
    const best = tbRes.rows[0];
    const contentRows = Number(best.content_rows || 0);
    const indexedPages = Number(best.indexed_pages || 0);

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
      indexingStatus: String(best.indexing_status || 'PENDING'),
      pageCount: Number(best.page_count || 0),
      indexedPages,
      contentRows,
      needsExtraction: contentRows === 0,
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
 * STAGE 4 — AI Syllabus Mapping Agent
 * Resolves the exact 9-level mapping hierarchy from PostgreSQL `study_units`, `study_lessons`, `study_topics`.
 */
export async function resolveAiSyllabusMapping(
  input: ResolverInput,
  textbook: ResolvedTextbookRecord
): Promise<ResolvedSyllabusMapping> {
  const topics = new Set<string>();
  if (input.topic) topics.add(input.topic.trim());

  let resolvedUnitTitle = input.unitTitle || `Unit ${input.unitId}`;
  let resolvedLessonId: string | null = input.lessonId || null;
  let dbUnitMatched = false;
  let dbLessonMatched = false;

  try {
    const unitRes = await pool.query(
      `SELECT id, title FROM study_units
       WHERE unit_number = $1
       ORDER BY id ASC
       LIMIT 1`,
      [input.unitId]
    );
    if (unitRes.rows.length > 0) {
      dbUnitMatched = true;
      if (!input.unitTitle && unitRes.rows[0].title) {
        resolvedUnitTitle = String(unitRes.rows[0].title);
      }
    }
  } catch {
    // Non-fatal if study_units schema differs
  }

  try {
    const lessonRes = await pool.query(
      `SELECT l.id, l.title
       FROM study_lessons l
       WHERE LOWER(TRIM(l.title)) = LOWER(TRIM($1))
          OR ($2::text IS NOT NULL AND l.id::text = $2::text)
       LIMIT 1`,
      [input.lessonTitle, input.lessonId || null]
    );
    if (lessonRes.rows.length > 0) {
      dbLessonMatched = true;
      resolvedLessonId = String(lessonRes.rows[0].id);

      const topicRes = await pool.query(
        `SELECT DISTINCT title FROM study_topics WHERE lesson_id = $1 LIMIT 25`,
        [lessonRes.rows[0].id]
      );
      for (const tr of topicRes.rows) {
        if (tr.title) topics.add(String(tr.title).trim());
      }
    }
  } catch {
    // Non-fatal if study_topics / study_lessons not populated for this lesson
  }

  if (topics.size === 0) {
    topics.add(input.lessonTitle);
  }

  return {
    examGroupId: input.examGroupId || input.category,
    subjectId: input.subjectId || 'general-studies',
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
  };
}

/**
 * STAGE 5 — Lesson Mapping Agent
 * Maps the selected lesson to actual indexed textbook pages (or flags auto-extraction if PDF is unindexed).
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
  const lowerLesson = input.lessonTitle.trim().toLowerCase();
  const cleanTitle = lowerLesson.replace(/^\d+(?:\.\d+)?\s*[-.:]?\s*/, '').trim();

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

  // 2. Lesson title match in indexed lesson_title column
  const byTitle = allRows.filter((r: any) => {
    const lt = normalizeTamilPdfText(String(r.lesson_title || '')).toLowerCase();
    return lt && (lt.includes(cleanTitle) || cleanTitle.includes(lt) || lt.includes(lowerLesson));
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

  // 3. Bilingual keyword content match
  const keywords = Array.from(
    new Set([
      ...extractBilingualKeywords(`${input.lessonTitle} ${syllabusMap.topics.join(' ')}`),
      ...cleanTitle.split(/\s+/).filter((w) => w.length >= 4),
    ])
  ).slice(0, 18);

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

  throw new Error(
    `Lesson mapping not found. Please complete AI Syllabus Mapping or Lesson Mapping for "${input.lessonTitle}" in Textbook #${textbook.textbookId} ("${textbook.bookName}").`
  );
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

  // Auto-recovery: if PDF exists in Textbook Management but has 0 extracted pages, run real extraction + indexing
  if (lessonMap.requiresAutoExtraction || textbook.needsExtraction) {
    callbacks?.onProgress?.(
      20,
      `Textbook #${textbook.textbookId} ("${textbook.bookName}") is uploaded but unindexed — starting automatic PDF extraction...`
    );
    try {
      const extResult = await processAutomaticPdfExtraction({
        textbookId: textbook.textbookId,
        materialId: textbook.materialId || undefined,
        pageLimit: 40,
        processAllPages: false,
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

      // Re-resolve lesson pages now that textbook_content is populated
      const refreshedTextbook: ResolvedTextbookRecord = {
        ...textbook,
        contentRows: Math.max(1, idxResult.extractedPages),
        indexedPages: idxResult.indexedPages,
        needsExtraction: false,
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
