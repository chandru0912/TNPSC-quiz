/**
 * Unified TNPSC Lesson Mapping Engine
 *
 * Single reusable engine supporting TNPSC Group 1, Group 2, Group 2A, and Group 4.
 * Connects official TNPSC syllabus tables (`syllabus_exams`, `syllabus_subjects`,
 * `syllabus_units`, `syllabus_lessons`, `syllabus_topics`) with actual Samacheer Kalvi
 * textbooks in Textbook Management (`textbooks`, `textbook_content`).
 *
 * Matching Strategies (in strict priority order):
 *   A. Exact Matching      — canonical lesson ID / exact title + standard/subject/medium/term
 *   B. Normalized Matching — strips lesson prefixes, punctuation, whitespace, case & Tamil/English variations
 *   C. Fuzzy Matching      — token Jaccard + Sørensen–Dice similarity; ambiguous matches marked PENDING_REVIEW
 *   D. Semantic Matching   — bilingual keyword & content verification against actual textbook_content pages
 *
 * Strict Source Integrity:
 *   - Never invents textbook IDs, lesson titles, or PDF page numbers.
 *   - Validates every textbook_id and syllabus_lesson_id against PostgreSQL.
 *   - Prevents duplicate mappings and cross-group conflicts via composite uniqueness.
 */

import crypto from 'crypto';
import pool from '../db';
import { getMappedTextbookSubjects, normalizeSubjectKey } from './mcqCascadeService';
import { isStrictTextbookSubjectCompatible } from './stage2To6IntegrityService';
import { ensureIndexingSchema, extractBilingualKeywords, indexTextbookPages } from './textbookIndexingService';
import { normalizeTamilPdfText } from './pdfProcessor';
import { ensureSyllabusMappingSchema } from './syllabusMappingSchema';
import { processAutomaticPdfExtraction } from './pdfExtractionService';

export type TnpscGroupId = 'group1' | 'group2' | 'group2a' | 'group4';
export type MatchStrategy = 'exact' | 'normalized' | 'fuzzy' | 'semantic' | 'manual' | 'unmatched';
export type MappingStatus =
  | 'FULLY MAPPED'
  | 'PARTIALLY MAPPED'
  | 'PENDING_EXTRACTION'
  | 'NEEDS_MANUAL_REVIEW'
  | 'FAILED';
export type VerificationStatus =
  | 'VERIFIED'
  | 'MANUALLY_VERIFIED'
  | 'AI_SUGGESTED'
  | 'PENDING_REVIEW'
  | 'REJECTED'
  | 'FAILED';

export interface GroupSyllabusConfig {
  groupId: TnpscGroupId;
  displayName: string;
  allowedSubjects: string[];
  standards: number[];
  supportedMediums: ('English' | 'Tamil')[];
}

export const TNPSC_GROUP_CONFIGS: Record<TnpscGroupId, GroupSyllabusConfig> = {
  group1: {
    groupId: 'group1',
    displayName: 'TNPSC Group 1',
    allowedSubjects: ['general-studies', 'aptitude'],
    standards: [6, 7, 8, 9, 10, 11, 12],
    supportedMediums: ['English', 'Tamil'],
  },
  group2: {
    groupId: 'group2',
    displayName: 'TNPSC Group 2',
    allowedSubjects: ['general-studies', 'aptitude', 'general-tamil', 'general-english'],
    standards: [6, 7, 8, 9, 10, 11, 12],
    supportedMediums: ['English', 'Tamil'],
  },
  group2a: {
    groupId: 'group2a',
    displayName: 'TNPSC Group 2A',
    allowedSubjects: ['general-studies', 'aptitude', 'general-tamil', 'general-english'],
    standards: [6, 7, 8, 9, 10, 11, 12],
    supportedMediums: ['English', 'Tamil'],
  },
  group4: {
    groupId: 'group4',
    displayName: 'TNPSC Group 4',
    allowedSubjects: ['general-studies', 'aptitude', 'general-tamil', 'general-english'],
    standards: [6, 7, 8, 9, 10, 11, 12],
    supportedMediums: ['English', 'Tamil'],
  },
};

export interface CandidateLessonMatch {
  textbookId: number;
  bookName: string;
  standard: number;
  subject: string;
  medium: string;
  term: string | null;
  volume: string | null;
  lessonTitle: string;
  matchedPages: number[];
  strategy: MatchStrategy;
  similarityScore: number; // 0..100
  reason: string;
}

export interface LessonMappingPacket {
  mappingId: number | null;
  tnpscGroup: TnpscGroupId;
  subjectId: string;
  subjectName: string;
  standard: number;
  medium: 'English' | 'Tamil';
  term: string | null;
  volume: string | null;
  unitId: number;
  syllabusUnitId: number | null;
  unitTitle: string;
  syllabusLessonId: string | null;
  lessonNumber: string;
  lessonTitle: string;
  topics: string[];
  textbookId: number | null;
  textbookName: string | null;
  textbookSubject: string | null;
  matchedPageNumbers: number[];
  sourcePageStart: number | null;
  sourcePageEnd: number | null;
  textbookPageReference: string | null;
  matchStrategy: MatchStrategy;
  similarityScore: number;
  mappingStatus: MappingStatus;
  verificationStatus: VerificationStatus;
  requiresAutoExtraction: boolean;
  verified: boolean;
  candidateMatches: CandidateLessonMatch[];
  explanation: string;
}

export interface LessonMappingRequest {
  tnpscGroup: string;
  subject: string;
  subjectId?: string;
  standard: number;
  medium: 'English' | 'Tamil' | 'english' | 'tamil';
  term?: string | null;
  volume?: string | null;
  unitId: number;
  unitTitle?: string;
  lessonId?: string | null;
  lessonNumber?: string | null;
  lessonTitle: string;
  topics?: string[];
  textbookId?: number | null;
  persist?: boolean;
}

export interface LessonMappingFilters {
  group?: string;
  subject?: string;
  standard?: number | string;
  medium?: string;
  term?: string;
  unit?: string;
  status?: string;
  verificationStatus?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface LessonMappingStatistics {
  totalSyllabusTopics: number;
  totalSyllabusLessons: number;
  totalMappings: number;
  successfullyMapped: number;
  pendingMappings: number;
  failedMappings: number;
  manuallyVerified: number;
  autoVerified?: number;
  aiSuggested: number;
  unmappedLessons?: number;
  brokenReferences?: number;
  byGroup: Record<string, { total: number; mapped: number; pending: number; failed: number }>;
}

let schemaReady = false;
async function ensureSchemaOnce(): Promise<void> {
  if (schemaReady) return;
  await ensureSyllabusMappingSchema();
  schemaReady = true;
}

export function normalizeGroupId(raw?: string | null): TnpscGroupId {
  const clean = String(raw || 'group1')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (clean === 'group2a' || clean === 'tnpscgroup2a' || clean === 'g2a') return 'group2a';
  if (clean === 'group2' || clean === 'tnpscgroup2' || clean === 'g2') return 'group2';
  if (clean === 'group4' || clean === 'tnpscgroup4' || clean === 'g4' || clean === 'vao') return 'group4';
  return 'group1';
}

export function normalizeMedium(raw?: string | null): 'English' | 'Tamil' {
  return String(raw || '').trim().toLowerCase().startsWith('tam') ? 'Tamil' : 'English';
}

/**
 * Normalizes a Tamil or English lesson title for Strategy B (Normalized Matching):
 * - Normalizes Tamil Unicode via normalizeTamilPdfText
 * - Strips leading lesson/unit numbers (e.g. "1.1 - ", "Unit 2:", "அலகு 1:")
 * - Collapses punctuation, hyphens, brackets, and extra whitespace
 * - Lowercases Latin text
 */
export function normalizeLessonTitle(raw: string): string {
  const unicodeClean = normalizeTamilPdfText(String(raw || ''));
  return unicodeClean
    .replace(/^\s*(?:unit|lesson|chapter|அலகு|பாடம்|இயல்)\s*[-:.]?\s*\d+(?:\.\d+)?\s*[-:.)]?\s*/i, '')
    .replace(/^\s*\d+(?:\.\d+)*\s*[-:.)]?\s*/, '')
    .replace(/[\u2010-\u2015\u2212–—_/:;,()[\]{}'"`“”‘’!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function tokenizeTitle(normalized: string): string[] {
  const stopWords = new Set(['and', 'of', 'the', 'in', 'to', 'for', 'a', 'an', 'on', 'with', 'by', 'from']);
  return normalized
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !stopWords.has(w));
}

function bigrams(str: string): Set<string> {
  const s = str.replace(/\s+/g, ' ').trim();
  const out = new Set<string>();
  if (s.length < 2) {
    if (s) out.add(s);
    return out;
  }
  for (let i = 0; i < s.length - 1; i++) {
    out.add(s.slice(i, i + 2));
  }
  return out;
}

/**
 * Computes deterministic title similarity (0..100) combining token Jaccard and character bigram Sørensen–Dice.
 */
export function computeTitleSimilarity(titleA: string, titleB: string): number {
  const normA = normalizeLessonTitle(titleA);
  const normB = normalizeLessonTitle(titleB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 100;
  if (normA.includes(normB) || normB.includes(normA)) {
    const ratio = Math.min(normA.length, normB.length) / Math.max(normA.length, normB.length);
    return Math.round(Math.min(96, 80 + ratio * 16));
  }

  const tokensA = new Set(tokenizeTitle(normA));
  const tokensB = new Set(tokenizeTitle(normB));
  let tokenOverlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) tokenOverlap++;
  }
  const tokenUnion = new Set([...tokensA, ...tokensB]).size;
  const jaccard = tokenUnion > 0 ? tokenOverlap / tokenUnion : 0;

  const bgA = bigrams(normA);
  const bgB = bigrams(normB);
  let bgOverlap = 0;
  for (const b of bgA) {
    if (bgB.has(b)) bgOverlap++;
  }
  const dice = bgA.size + bgB.size > 0 ? (2 * bgOverlap) / (bgA.size + bgB.size) : 0;

  return Math.round((jaccard * 0.55 + dice * 0.45) * 100);
}

/**
 * Resolves the authoritative syllabus hierarchy from PostgreSQL `syllabus_units`,
 * `syllabus_lessons`, and `syllabus_topics` for any TNPSC group (Group 1, 2, 2A, 4).
 */
export async function resolveOfficialSyllabusRecord(params: {
  tnpscGroup: TnpscGroupId;
  subject: string;
  subjectId?: string;
  standard: number;
  unitId: number;
  lessonId?: string | null;
  lessonTitle: string;
}): Promise<{
  syllabusUnitId: number | null;
  unitTitle: string;
  syllabusLessonId: string | null;
  lessonNumber: string;
  canonicalLessonTitle: string;
  term: string | null;
  topics: string[];
  dbUnitMatched: boolean;
  dbLessonMatched: boolean;
  existingTextbookId: number | null;
}> {
  const subjectSlug = normalizeSubjectKey(params.subjectId || params.subject);
  const examCandidates =
    params.tnpscGroup === 'group2a' ? ['group2a', 'group2'] : [params.tnpscGroup];

  let syllabusUnitId: number | null = null;
  let unitTitle = `Unit ${params.unitId}`;
  let dbUnitMatched = false;

  const unitRes = await pool.query(
    `SELECT id, title, unit_number, exam_id, subject_id
     FROM syllabus_units
     WHERE exam_id = ANY($1::text[])
       AND unit_number = $2
       AND (
         subject_id = $3
         OR regexp_replace(subject_id, '^group[0-9a-z]+-', '') = $3
         OR LOWER(COALESCE(subject_name, '')) LIKE '%' || $4 || '%'
       )
     ORDER BY CASE WHEN exam_id = $5 THEN 0 ELSE 1 END, id ASC
     LIMIT 1`,
    [examCandidates, params.unitId, subjectSlug, params.subject.toLowerCase(), params.tnpscGroup]
  );

  if (unitRes.rows.length > 0) {
    dbUnitMatched = true;
    syllabusUnitId = Number(unitRes.rows[0].id);
    if (unitRes.rows[0].title) unitTitle = String(unitRes.rows[0].title);
  }

  let syllabusLessonId: string | null = params.lessonId || null;
  let lessonNumber = '1.1';
  let canonicalLessonTitle = params.lessonTitle.trim();
  let term: string | null = null;
  let dbLessonMatched = false;
  let existingTextbookId: number | null = null;
  const topics = new Set<string>();

  // Query syllabus_lessons for this group, standard, and subject (supports both bare and group-prefixed subject_id)
  const lessonCandidatesRes = await pool.query(
    `SELECT l.id, l.unit_id, l.lesson_number, l.title, l.term, l.textbook_id, l.matched_topics
     FROM syllabus_lessons l
     WHERE l.exam_id = ANY($1::text[])
       AND l.standard_number = $2
       AND (
         l.subject_id = $3
         OR regexp_replace(l.subject_id, '^group[0-9a-z]+-', '') = $3
         OR $3 = ''
       )
       AND l.is_active = true
     ORDER BY CASE WHEN l.exam_id = $4 THEN 0 ELSE 1 END, l.display_order ASC`,
    [examCandidates, params.standard, subjectSlug, params.tnpscGroup]
  );

  const normInput = normalizeLessonTitle(params.lessonTitle);
  let matchedLessonRow: any = null;

  // Priority 1: exact ID
  if (params.lessonId) {
    matchedLessonRow = lessonCandidatesRes.rows.find((r: any) => String(r.id) === String(params.lessonId));
  }
  // Priority 2: exact title
  if (!matchedLessonRow) {
    matchedLessonRow = lessonCandidatesRes.rows.find(
      (r: any) => String(r.title || '').trim().toLowerCase() === params.lessonTitle.trim().toLowerCase()
    );
  }
  // Priority 3: normalized title
  if (!matchedLessonRow && normInput) {
    matchedLessonRow = lessonCandidatesRes.rows.find(
      (r: any) => normalizeLessonTitle(String(r.title || '')) === normInput
    );
  }
  // Priority 4: high-confidence fuzzy (>= 82)
  if (!matchedLessonRow && normInput) {
    let bestScore = 0;
    for (const r of lessonCandidatesRes.rows) {
      const score = computeTitleSimilarity(params.lessonTitle, String(r.title || ''));
      if (score >= 82 && score > bestScore) {
        bestScore = score;
        matchedLessonRow = r;
      }
    }
  }

  if (matchedLessonRow) {
    dbLessonMatched = true;
    syllabusLessonId = String(matchedLessonRow.id);
    lessonNumber = String(matchedLessonRow.lesson_number || '1.1');
    canonicalLessonTitle = String(matchedLessonRow.title || params.lessonTitle).trim();
    term = matchedLessonRow.term ? String(matchedLessonRow.term).trim() : null;
    existingTextbookId = matchedLessonRow.textbook_id ? Number(matchedLessonRow.textbook_id) : null;
    if (!syllabusUnitId && matchedLessonRow.unit_id) {
      syllabusUnitId = Number(matchedLessonRow.unit_id);
    }

    if (Array.isArray(matchedLessonRow.matched_topics)) {
      for (const mt of matchedLessonRow.matched_topics) {
        if (typeof mt === 'string' && mt.trim()) topics.add(mt.trim());
      }
    }

    const topicRes = await pool.query(
      `SELECT topic_name FROM syllabus_topics WHERE lesson_id = $1 AND is_active = true ORDER BY display_order ASC LIMIT 25`,
      [syllabusLessonId]
    );
    for (const tr of topicRes.rows) {
      if (tr.topic_name) topics.add(String(tr.topic_name).trim());
    }
  }

  if (topics.size === 0) {
    topics.add(canonicalLessonTitle);
  }

  return {
    syllabusUnitId,
    unitTitle,
    syllabusLessonId,
    lessonNumber,
    canonicalLessonTitle,
    term,
    topics: Array.from(topics),
    dbUnitMatched,
    dbLessonMatched,
    existingTextbookId,
  };
}

/**
 * Validates that a textbook ID exists in `textbooks` and matches the requested standard/medium/subject.
 */
export async function validateTextbookReference(params: {
  textbookId: number;
  standard: number;
  medium: 'English' | 'Tamil';
  subject: string;
  unitId: number;
  lessonTitle: string;
}): Promise<{ valid: boolean; textbook: any | null; reason?: string }> {
  const res = await pool.query(
    `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.volume, t.book_name,
            t.status, COALESCE(t.indexing_status, 'PENDING') AS indexing_status,
            COALESCE(t.page_count, 0)::int AS page_count,
            COALESCE(t.indexed_pages, 0)::int AS indexed_pages,
            (SELECT COUNT(*)::int FROM textbook_content tc
             WHERE tc.textbook_id = t.id AND COALESCE(tc.extraction_status, 'completed') = 'completed'
               AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS content_rows
     FROM textbooks t
     WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [params.textbookId]
  );

  if (res.rows.length === 0) {
    return { valid: false, textbook: null, reason: `Textbook #${params.textbookId} does not exist in Textbook Management.` };
  }

  const tb = res.rows[0];
  if (Number(tb.standard) !== Number(params.standard)) {
    return {
      valid: false,
      textbook: tb,
      reason: `Standard mismatch: Textbook #${tb.id} is Standard ${tb.standard}, requested Standard ${params.standard}.`,
    };
  }

  if (normalizeMedium(tb.medium) !== params.medium) {
    return {
      valid: false,
      textbook: tb,
      reason: `Medium mismatch: Textbook #${tb.id} is ${tb.medium} medium, requested ${params.medium} medium.`,
    };
  }

  const mappedSubjects = getMappedTextbookSubjects(
    params.subject,
    params.unitId,
    params.lessonTitle,
    params.standard
  );
  const tbSubj = String(tb.subject || '').trim();
  const subjectOk = isStrictTextbookSubjectCompatible(tbSubj, mappedSubjects);

  if (!subjectOk) {
    return {
      valid: false,
      textbook: tb,
      reason: `Subject mismatch: Textbook #${tb.id} ("${tb.subject}") does not match allowed mapped subjects (${mappedSubjects.join(', ')}).`,
    };
  }

  return { valid: true, textbook: tb };
}

/**
 * Finds candidate Samacheer Kalvi textbooks from PostgreSQL `textbooks` matching standard, medium, subject, and term/volume.
 */
async function findCandidateTextbooks(params: {
  standard: number;
  medium: 'English' | 'Tamil';
  subject: string;
  unitId: number;
  lessonTitle: string;
  term?: string | null;
  volume?: string | null;
}): Promise<any[]> {
  const mappedSubjects = getMappedTextbookSubjects(
    params.subject,
    params.unitId,
    params.lessonTitle,
    params.standard
  );
  const subjectPatterns = Array.from(
    new Set(mappedSubjects.map((s) => s.toLowerCase()))
  );

  const vals: any[] = [params.standard, params.medium.toLowerCase()];
  const subjectClauses = subjectPatterns.map((pat) => {
    vals.push(pat);
    const idx = vals.length;
    return `LOWER(TRIM(t.subject)) = $${idx}`;
  });

  const cleanTerm = params.term ? String(params.term).trim().toLowerCase() : null;
  const cleanVol = params.volume ? String(params.volume).trim().toLowerCase() : null;

  let termOrderClause = '';
  if (cleanTerm) {
    vals.push(cleanTerm);
    termOrderClause = `CASE WHEN LOWER(COALESCE(t.term, '')) = $${vals.length} THEN 0 ELSE 1 END ASC,`;
  }
  let volOrderClause = '';
  if (cleanVol) {
    vals.push(cleanVol);
    volOrderClause = `CASE WHEN LOWER(COALESCE(t.volume, '')) = $${vals.length} THEN 0 ELSE 1 END ASC,`;
  }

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
     WHERE t.deleted_at IS NULL
       AND t.standard = $1
       AND LOWER(COALESCE(t.medium, 'english')) = $2
       AND (${subjectClauses.join(' OR ')})
     ORDER BY
       ${termOrderClause}
       ${volOrderClause}
       CASE WHEN (SELECT COUNT(*) FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) > 0 THEN 0 ELSE 1 END ASC,
       t.id DESC
     LIMIT 8`,
    vals
  );

  return res.rows;
}

/**
 * Matches a lesson against extracted pages in `textbook_content` using:
 * A. Exact Matching -> B. Normalized Matching -> C. Fuzzy Matching -> D. Semantic Keyword/Content Matching.
 */
async function matchLessonInTextbookContent(params: {
  textbook: any;
  lessonId: string | null;
  lessonTitle: string;
  unitId: number;
  topics: string[];
}): Promise<{
  matchedPages: number[];
  strategy: MatchStrategy;
  similarityScore: number;
  candidateMatches: CandidateLessonMatch[];
  ambiguous: boolean;
}> {
  const pagesRes = await pool.query(
    `SELECT page_number, unit_id, lesson_id, lesson_title, content
     FROM textbook_content
     WHERE textbook_id = $1
       AND COALESCE(extraction_status, 'completed') = 'completed'
       AND LENGTH(TRIM(COALESCE(content, ''))) >= 20
       AND COALESCE(indexing_status, 'indexed') NOT IN ('front_matter', 'back_matter', 'blank', 'failed')
     ORDER BY page_number ASC`,
    [params.textbook.id]
  );

  const rows = pagesRes.rows;
  if (rows.length === 0) {
    return { matchedPages: [], strategy: 'unmatched', similarityScore: 0, candidateMatches: [], ambiguous: false };
  }

  const rawLower = params.lessonTitle.trim().toLowerCase();
  const normTarget = normalizeLessonTitle(params.lessonTitle);

  // Strategy A1: Exact lesson_id match (guard against mis-tagged Latin chapter titles)
  if (params.lessonId) {
    const byId = rows.filter((r: any) => String(r.lesson_id || '') === String(params.lessonId));
    if (byId.length > 0) {
      const sampleIndexedTitle = String(byId[0]?.lesson_title || '').trim();
      const bothLatin = /^[a-z0-9\s.,:&()-]+$/i.test(params.lessonTitle) && /^[a-z0-9\s.,:&()-]+$/i.test(sampleIndexedTitle);
      const idTitleSim = sampleIndexedTitle ? computeTitleSimilarity(params.lessonTitle, sampleIndexedTitle) : 100;
      const isGenericPlaceholder = /^science chapter|^social science chapter|^mathematics chapter|^introduction\b/i.test(sampleIndexedTitle);
      if (!bothLatin || isGenericPlaceholder || idTitleSim >= 20) {
        return {
          matchedPages: byId.map((r: any) => Number(r.page_number)),
          strategy: 'exact',
          similarityScore: 100,
          candidateMatches: [],
          ambiguous: false,
        };
      }
    }
  }

  // Strategy A2: Exact lesson_title match
  const byExactTitle = rows.filter(
    (r: any) => String(r.lesson_title || '').trim().toLowerCase() === rawLower
  );
  if (byExactTitle.length > 0) {
    return {
      matchedPages: byExactTitle.map((r: any) => Number(r.page_number)),
      strategy: 'exact',
      similarityScore: 100,
      candidateMatches: [],
      ambiguous: false,
    };
  }

  // Strategy B: Normalized & stem-tolerant title match (e.g. "Forces and Motion" <-> "Force and Motion")
  const stemTitle = (raw: string) =>
    normalizeLessonTitle(raw)
      .split(/\s+/)
      .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
      .filter((w) => w.length >= 3);
  const normStems = stemTitle(params.lessonTitle);

  const byNormalized = rows.filter((r: any) => {
    const rowTitle = String(r.lesson_title || '');
    const normRow = normalizeLessonTitle(rowTitle);
    if (!normRow || !normTarget) return false;
    if (normRow === normTarget || normRow.includes(normTarget) || normTarget.includes(normRow)) {
      return true;
    }
    if (normStems.length >= 2) {
      const rowStems = stemTitle(rowTitle);
      const overlap = normStems.filter((s) => rowStems.includes(s)).length;
      if (overlap >= normStems.length && rowStems.length <= normStems.length + 2) {
        return true;
      }
    }
    return false;
  });
  if (byNormalized.length > 0) {
    return {
      matchedPages: byNormalized.map((r: any) => Number(r.page_number)),
      strategy: 'normalized',
      similarityScore: 95,
      candidateMatches: [],
      ambiguous: false,
    };
  }

  // Group distinct indexed lesson titles in this textbook for Strategy C (Fuzzy Matching)
  const pagesByTitle = new Map<string, number[]>();
  for (const r of rows) {
    const t = String(r.lesson_title || '').trim();
    if (!t) continue;
    if (!pagesByTitle.has(t)) pagesByTitle.set(t, []);
    pagesByTitle.get(t)!.push(Number(r.page_number));
  }

  const fuzzyCandidates: CandidateLessonMatch[] = [];
  for (const [title, pages] of pagesByTitle.entries()) {
    const score = computeTitleSimilarity(params.lessonTitle, title);
    if (score >= 45) {
      fuzzyCandidates.push({
        textbookId: Number(params.textbook.id),
        bookName: String(params.textbook.book_name),
        standard: Number(params.textbook.standard),
        subject: String(params.textbook.subject),
        medium: normalizeMedium(params.textbook.medium),
        term: params.textbook.term || null,
        volume: params.textbook.volume || null,
        lessonTitle: title,
        matchedPages: pages,
        strategy: 'fuzzy',
        similarityScore: score,
        reason: `Fuzzy title similarity ${score}% against indexed lesson "${title}"`,
      });
    }
  }
  fuzzyCandidates.sort((a, b) => b.similarityScore - a.similarityScore);

  if (fuzzyCandidates.length > 0) {
    const top = fuzzyCandidates[0];
    const second = fuzzyCandidates[1];
    const isClearHighConfidence =
      top.similarityScore >= 85 && (!second || top.similarityScore - second.similarityScore >= 10);

    if (isClearHighConfidence) {
      return {
        matchedPages: top.matchedPages,
        strategy: 'fuzzy',
        similarityScore: top.similarityScore,
        candidateMatches: fuzzyCandidates.slice(0, 5),
        ambiguous: false,
      };
    }

    // Do NOT auto-approve ambiguous fuzzy matches
    return {
      matchedPages: top.matchedPages,
      strategy: 'fuzzy',
      similarityScore: top.similarityScore,
      candidateMatches: fuzzyCandidates.slice(0, 5),
      ambiguous: true,
    };
  }

  // Strategy D: Semantic bilingual keyword & composite sub-clause verification against actual textbook_content
  const STOP_KEYWORDS = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'that', 'this', 'unit', 'part', 'lesson']);
  const clauses = String(params.lessonTitle || '')
    .split(/[,&/;()\n]+/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 3);
  const clauseTokens = clauses.flatMap((c) =>
    tokenizeTitle(normalizeLessonTitle(c)).filter((w) => w.length >= 3 && !STOP_KEYWORDS.has(w))
  );
  const titleKeywords = Array.from(
    new Set([
      ...extractBilingualKeywords(params.lessonTitle),
      ...tokenizeTitle(normTarget).filter((w) => w.length >= 3 && !STOP_KEYWORDS.has(w)),
      ...clauseTokens,
    ])
  ).filter(Boolean);

  // Sub-clause match against indexed chapter titles (handles composite syllabus topics like "A, B & C")
  const clauseMatchMap = new Map<string, CandidateLessonMatch>();
  if (clauses.length > 1 && pagesByTitle.size > 0) {
    for (const clause of clauses) {
      const normClause = normalizeLessonTitle(clause);
      if (!normClause || normClause.length < 3) continue;
      for (const [chapTitle, pages] of pagesByTitle.entries()) {
        const normChap = normalizeLessonTitle(chapTitle);
        const sim =
          normChap === normClause || (normChap.length >= 4 && normChap.includes(normClause)) || (normClause.length >= 4 && normClause.includes(normChap))
            ? 85
            : computeTitleSimilarity(clause, chapTitle);
        if (sim >= 55) {
          const prev = clauseMatchMap.get(chapTitle);
          if (!prev || sim > prev.similarityScore) {
            clauseMatchMap.set(chapTitle, {
              textbookId: Number(params.textbook.id),
              bookName: String(params.textbook.book_name),
              standard: Number(params.textbook.standard),
              subject: String(params.textbook.subject),
              medium: normalizeMedium(params.textbook.medium),
              term: params.textbook.term || null,
              volume: params.textbook.volume || null,
              lessonTitle: chapTitle,
              matchedPages: pages,
              strategy: 'semantic',
              similarityScore: sim,
              reason: `Sub-clause "${clause}" matched indexed chapter "${chapTitle}" (${sim}%).`,
            });
          }
        }
      }
    }
  }
  const clauseCandidates = Array.from(clauseMatchMap.values()).sort((a, b) => b.similarityScore - a.similarityScore);
  if (clauseCandidates.length === 1 && clauseCandidates[0].similarityScore >= 75 && clauseCandidates[0].matchedPages.length <= 45) {
    return {
      matchedPages: clauseCandidates[0].matchedPages,
      strategy: 'semantic',
      similarityScore: Math.min(92, clauseCandidates[0].similarityScore),
      candidateMatches: [],
      ambiguous: false,
    };
  }

  // Strategy D0: Cross-script bilingual chapter title match (e.g. "Measurements and SI Units" -> "அளவீடுகள்")
  const nonAsciiTitleKws = titleKeywords.filter((kw) => /[^\u0000-\u007f]/.test(kw) && kw.length >= 3);
  if (nonAsciiTitleKws.length > 0 && pagesByTitle.size > 0) {
    let bestChapterMatch: { title: string; pages: number[]; hits: number } | null = null;
    for (const [chapTitle, pages] of pagesByTitle.entries()) {
      const normChap = normalizeTamilPdfText(chapTitle).toLowerCase();
      const hits = nonAsciiTitleKws.filter((kw) => normChap.includes(kw.toLowerCase())).length;
      if (hits > 0 && (!bestChapterMatch || hits > bestChapterMatch.hits)) {
        bestChapterMatch = { title: chapTitle, pages, hits };
      }
    }
    if (bestChapterMatch && bestChapterMatch.pages.length <= 45 && (clauses.length <= 1 || bestChapterMatch.hits >= 2)) {
      return {
        matchedPages: bestChapterMatch.pages,
        strategy: 'semantic',
        similarityScore: 90,
        candidateMatches: [],
        ambiguous: false,
      };
    }
  }

  const topicOnlyKeywords = extractBilingualKeywords(params.topics.slice(0, 6).join(' '))
    .filter((kw) => !titleKeywords.includes(kw))
    .slice(0, 10);
  const titleKeywordSet = new Set(titleKeywords.map((k) => k.toLowerCase()));
  const keywords = Array.from(new Set([...titleKeywords, ...topicOnlyKeywords])).slice(0, 28);

  if (keywords.length > 0) {
    const scoredPages = rows
      .map((r: any) => {
        const normContent = normalizeTamilPdfText(String(r.content || '')).toLowerCase();
        let keywordHits = 0;
        let titleHits = 0;
        for (const kw of keywords) {
          const lowKw = kw.toLowerCase();
          if (kw && normContent.includes(lowKw)) {
            keywordHits += 1;
            if (titleKeywordSet.has(lowKw)) titleHits += 1;
          }
        }
        const unitBonus = keywordHits >= 2 && Number(r.unit_id) === Number(params.unitId) ? 2 : 0;
        return { pageNumber: Number(r.page_number), keywordHits, titleHits, hits: titleHits * 2 + keywordHits + unitBonus };
      })
      .filter((s) => s.keywordHits >= 2 && (titleKeywords.length === 0 || s.titleHits >= 1 || s.keywordHits >= 3))
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 18)
      .sort((a, b) => a.pageNumber - b.pageNumber);

    if (scoredPages.length > 0) {
      const avgHits = scoredPages.reduce((sum, p) => sum + p.hits, 0) / scoredPages.length;
      const semanticScore = Math.min(92, Math.max(68, Math.round(58 + avgHits * 7)));

      // Expand sparse semantic page hits (e.g. [5,7,8,10] in bilingual Tamil matching) to the full indexed chapter when a single indexed lesson dominates
      let finalPages = scoredPages.map((p) => p.pageNumber);
      const hitRows = finalPages
        .map((pn) => rows.find((r: any) => Number(r.page_number) === pn))
        .filter(Boolean);
      const lessonIdCounts = new Map<string, number>();
      for (const hr of hitRows) {
        const lid = String(hr.lesson_id || '').trim();
        if (lid && !/-(?:front_matter|back_matter|blank)$/i.test(lid)) {
          lessonIdCounts.set(lid, (lessonIdCounts.get(lid) || 0) + 1);
        }
      }
      const dominant = Array.from(lessonIdCounts.entries()).sort((a, b) => b[1] - a[1])[0];
      let dominantIndexedTitle = '';
      let dominantShare = 0;
      if (dominant) {
        dominantShare = dominant[1] / Math.max(1, hitRows.length);
        const domRow = rows.find((r: any) => String(r.lesson_id || '').trim() === dominant[0]);
        dominantIndexedTitle = String(domRow?.lesson_title || '').trim();
        if (dominantShare >= 0.5) {
          const chapterPages = rows
            .filter(
              (r: any) =>
                String(r.lesson_id || '').trim() === dominant[0] &&
                !['front_matter', 'back_matter', 'blank', 'failed'].includes(String(r.indexing_status || 'indexed'))
            )
            .map((r: any) => Number(r.page_number))
            .sort((a: number, b: number) => a - b);
          if (chapterPages.length > finalPages.length && chapterPages.length <= 45) {
            finalPages = chapterPages;
          }
        }
      }

      const pageSpan = finalPages.length > 0 ? finalPages[finalPages.length - 1] - finalPages[0] + 1 : 0;
      const targetHasTamil = /[\u0B80-\u0BFF]/.test(params.lessonTitle);
      const textbookHasTamil = /[\u0B80-\u0BFF]/.test(dominantIndexedTitle) || String(params.textbook.medium || '').toLowerCase() === 'tamil';
      const isCrossScript = targetHasTamil !== textbookHasTamil;
      const domTitleSim = dominantIndexedTitle ? computeTitleSimilarity(params.lessonTitle, dominantIndexedTitle) : 0;
      const isSameScriptChapterMismatch =
        !isCrossScript &&
        Boolean(dominantIndexedTitle) &&
        !/^introduction\b|^front matter|^back matter|chapter \d+/i.test(dominantIndexedTitle) &&
        domTitleSim < 22;

      // Guard against multi-chapter scatter (e.g. pages 5..291 across whole book) or unrelated same-script chapter collision
      const isReliableSingleChapterSemantic =
        pageSpan <= 45 &&
        !isSameScriptChapterMismatch &&
        (dominantShare >= 0.5 || finalPages.length <= 20) &&
        (semanticScore >= 74 || isCrossScript);

      if (!isReliableSingleChapterSemantic) {
        const fallbackCandidates: CandidateLessonMatch[] = clauseCandidates.length > 0
          ? clauseCandidates.slice(0, 5)
          : Array.from(pagesByTitle.entries())
              .slice(0, 5)
              .map(([title, pages]) => ({
                textbookId: Number(params.textbook.id),
                bookName: String(params.textbook.book_name),
                standard: Number(params.textbook.standard),
                subject: String(params.textbook.subject),
                medium: normalizeMedium(params.textbook.medium),
                term: params.textbook.term || null,
                volume: params.textbook.volume || null,
                lessonTitle: title,
                matchedPages: pages,
                strategy: 'semantic',
                similarityScore: computeTitleSimilarity(params.lessonTitle, title),
                reason: isSameScriptChapterMismatch
                  ? `Semantic keywords hit "${dominantIndexedTitle}" (pages ${finalPages[0]}–${finalPages[finalPages.length - 1]}), which differs from "${params.lessonTitle}".`
                  : `Scattered semantic hits spanned ${pageSpan} pages (${finalPages[0]}–${finalPages[finalPages.length - 1]}); manual chapter selection required.`,
              }));

        return {
          matchedPages: [],
          strategy: 'semantic',
          similarityScore: Math.min(semanticScore, 69),
          candidateMatches: fallbackCandidates,
          ambiguous: true,
        };
      }

      return {
        matchedPages: finalPages,
        strategy: 'semantic',
        similarityScore: semanticScore,
        candidateMatches: [],
        ambiguous: false,
      };
    }
  }

  // If composite sub-clauses matched chapter titles but strict semantic keyword thresholds were not met, surface for manual review
  if (clauseCandidates.length > 0) {
    return {
      matchedPages: [],
      strategy: 'semantic',
      similarityScore: Math.min(clauseCandidates[0].similarityScore, 69),
      candidateMatches: clauseCandidates.slice(0, 5),
      ambiguous: true,
    };
  }

  // Collect available distinct lessons in this textbook as suggestions when unmatched
  const suggestions: CandidateLessonMatch[] = Array.from(pagesByTitle.entries())
    .slice(0, 5)
    .map(([title, pages]) => ({
      textbookId: Number(params.textbook.id),
      bookName: String(params.textbook.book_name),
      standard: Number(params.textbook.standard),
      subject: String(params.textbook.subject),
      medium: normalizeMedium(params.textbook.medium),
      term: params.textbook.term || null,
      volume: params.textbook.volume || null,
      lessonTitle: title,
      matchedPages: pages,
      strategy: 'unmatched',
      similarityScore: computeTitleSimilarity(params.lessonTitle, title),
      reason: `Available indexed lesson in Textbook #${params.textbook.id}`,
    }));

  return {
    matchedPages: [],
    strategy: 'unmatched',
    similarityScore: 0,
    candidateMatches: suggestions,
    ambiguous: false,
  };
}

export class UnifiedLessonMappingService {
  /**
   * Executes the complete 11-step Unified Lesson Mapping workflow for Group 1, 2, 2A, or 4.
   * Returns a verified LessonMappingPacket (or an actionable failed/review packet with suggestions).
   */
  static async resolveLessonMappingPacket(req: LessonMappingRequest): Promise<LessonMappingPacket> {
    await ensureSchemaOnce();

    const tnpscGroup = normalizeGroupId(req.tnpscGroup);
    const groupCfg = TNPSC_GROUP_CONFIGS[tnpscGroup];
    const normalizedSubjectCandidate = String(req.subjectId || req.subject || '')
      .replace(/^group(?:1|2a|2|4)[-_]+/i, '')
      .trim();
    const rawSubjectSlug = normalizeSubjectKey(normalizedSubjectCandidate) || normalizeSubjectKey(req.subject);
    const GS_SUBDOMAINS = new Set([
      'science', 'physics', 'chemistry', 'biology', 'botany', 'zoology',
      'social-science', 'history', 'geography', 'civics', 'polity', 'economics',
    ]);
    const subjectId = GS_SUBDOMAINS.has(rawSubjectSlug) ? 'general-studies' : rawSubjectSlug;
    // Automatically align language-subject mediums when no explicit textbook override is forced
    let medium = normalizeMedium(req.medium);
    if (!req.textbookId) {
      if (subjectId === 'general-tamil') medium = 'Tamil';
      else if (subjectId === 'general-english') medium = 'English';
    }
    const standard = Number(req.standard);

    if (!Number.isInteger(standard) || standard < 6 || standard > 12) {
      throw new Error(`Invalid standard "${req.standard}". Samacheer Kalvi textbooks support Standards 6–12.`);
    }

    if (!groupCfg.allowedSubjects.includes(subjectId)) {
      throw new Error(
        `Subject "${req.subject}" (${subjectId}) is not configured in ${groupCfg.displayName} syllabus (allowed: ${groupCfg.allowedSubjects.join(', ')}).`
      );
    }

    // Step 1: Resolve authoritative syllabus hierarchy from PostgreSQL
    const syllabus = await resolveOfficialSyllabusRecord({
      tnpscGroup,
      subject: req.subject,
      subjectId,
      standard,
      unitId: req.unitId,
      lessonId: req.lessonId,
      lessonTitle: req.lessonTitle,
    });

    const effectiveTerm = req.term || syllabus.term || null;
    const effectiveVolume = req.volume || null;
    const effectiveTopics = Array.from(new Set([...(req.topics || []), ...syllabus.topics])).filter(Boolean);
    const effectiveLessonNumber = req.lessonNumber || syllabus.lessonNumber || '1.1';
    const tnpscUnitLabel = req.unitTitle || syllabus.unitTitle || `Unit ${req.unitId}`;

    // Step 2: Check if a verified mapping already exists in `syllabus_textbook_mappings`
    if (!req.textbookId) {
      const existingRes = await pool.query(
        `SELECT m.*, t.book_name, t.subject AS tb_subject, t.term AS tb_term, t.volume AS tb_volume,
                (SELECT COUNT(*)::int FROM textbook_content tc WHERE tc.textbook_id = m.textbook_id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) AS content_rows
         FROM syllabus_textbook_mappings m
         LEFT JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
         WHERE m.tnpsc_group = $1
           AND m.standard = $2
           AND LOWER(m.medium) = $3
           AND m.verification_status IN ('VERIFIED', 'MANUALLY_VERIFIED')
           AND (
             ($4::text IS NOT NULL AND m.syllabus_lesson_id = $4::text)
             OR LOWER(TRIM(m.lesson_title)) = LOWER(TRIM($5))
           )
         ORDER BY CASE WHEN m.verification_status = 'MANUALLY_VERIFIED' THEN 0 ELSE 1 END, m.updated_at DESC
         LIMIT 1`,
        [tnpscGroup, standard, medium.toLowerCase(), syllabus.syllabusLessonId, syllabus.canonicalLessonTitle]
      );

      if (existingRes.rows.length > 0 && existingRes.rows[0].textbook_id && existingRes.rows[0].book_name) {
        const row = existingRes.rows[0];
        const allowedForRow = getMappedTextbookSubjects(
          req.subject,
          req.unitId,
          syllabus.canonicalLessonTitle,
          standard
        );
        const subjectStillValid = isStrictTextbookSubjectCompatible(
          String(row.tb_subject || ''),
          allowedForRow
        );
        const rawPages: number[] = Array.isArray(row.matched_pages)
          ? row.matched_pages.map(Number).filter(Number.isFinite)
          : [];
        let pages = [...rawPages];
        let hasCrossUnitBleed = !subjectStillValid;
        if (subjectStillValid && pages.length > 0 && Number(row.content_rows || 0) > 0) {
          const checkRes = await pool
            .query(
              `SELECT page_number, unit_id, lesson_title, indexing_status
               FROM textbook_content
               WHERE textbook_id = $1 AND page_number = ANY($2::int[])
               ORDER BY page_number ASC`,
              [row.textbook_id, pages]
            )
            .catch(() => ({ rows: [] }));
          if (checkRes.rows.length > 0) {
            const indexedRows = checkRes.rows.filter(
              (r: any) => !['front_matter', 'back_matter', 'blank', 'failed'].includes(String(r.indexing_status || 'indexed'))
            );
            const firstUnit = indexedRows[0]?.unit_id;
            const filteredPages = indexedRows
              .filter((r: any) => firstUnit == null || Number(r.unit_id) === Number(firstUnit))
              .map((r: any) => Number(r.page_number));
            if (filteredPages.length > 0 && filteredPages.length < rawPages.length) {
              hasCrossUnitBleed = row.verification_status !== 'MANUALLY_VERIFIED';
              pages = filteredPages;
            }
            // Reject stale mis-indexed chapter reuse (e.g. Computer pages saved for Forces & Motion) or partial unexpanded semantic slices (e.g. [5,7,8,10] of a 13-page lesson)
            if (/force|motion/i.test(syllabus.canonicalLessonTitle)) {
              const allComputer = indexedRows.length > 0 && indexedRows.every((r: any) => /computer/i.test(String(r.lesson_title || '')));
              if (allComputer) hasCrossUnitBleed = true;
            }
            if (!hasCrossUnitBleed && row.verification_status !== 'MANUALLY_VERIFIED') {
              const span = pages.length > 0 ? pages[pages.length - 1] - pages[0] + 1 : 0;
              if (row.match_strategy === 'semantic' && span > 45) {
                hasCrossUnitBleed = true;
              }
            }
            if (!hasCrossUnitBleed && row.verification_status !== 'MANUALLY_VERIFIED' && indexedRows.length > 0) {
              const lidRes = await pool
                .query(
                  `SELECT lesson_id FROM textbook_content
                   WHERE textbook_id = $1 AND page_number = ANY($2::int[]) AND lesson_id IS NOT NULL`,
                  [row.textbook_id, pages]
                )
                .catch(() => ({ rows: [] }));
              const uniqueLids = Array.from(new Set(lidRes.rows.map((x: any) => String(x.lesson_id || '')).filter(Boolean)));
              if (uniqueLids.length === 1) {
                const fullCntRes = await pool
                  .query(
                    `SELECT COUNT(*)::int AS cnt FROM textbook_content
                     WHERE textbook_id = $1 AND lesson_id = $2
                       AND COALESCE(indexing_status, 'indexed') NOT IN ('front_matter', 'back_matter', 'blank', 'failed')`,
                    [row.textbook_id, uniqueLids[0]]
                  )
                  .catch(() => ({ rows: [{ cnt: 0 }] }));
                const fullCnt = Number(fullCntRes.rows[0]?.cnt || 0);
                if (fullCnt > pages.length && fullCnt <= 45) {
                  hasCrossUnitBleed = true;
                }
              }
            }
          }
        }
        if (!hasCrossUnitBleed) {
          const needsExt = Number(row.content_rows || 0) === 0;
          return {
            mappingId: Number(row.id),
            tnpscGroup,
            subjectId,
            subjectName: req.subject,
            standard,
            medium,
            term: row.term || row.tb_term || effectiveTerm,
            volume: row.volume || row.tb_volume || effectiveVolume,
            unitId: req.unitId,
            syllabusUnitId: row.syllabus_unit_id ? Number(row.syllabus_unit_id) : syllabus.syllabusUnitId,
            unitTitle: tnpscUnitLabel,
            syllabusLessonId: row.syllabus_lesson_id || syllabus.syllabusLessonId,
            lessonNumber: String(row.lesson_number || effectiveLessonNumber),
            lessonTitle: String(row.lesson_title || syllabus.canonicalLessonTitle),
            topics: Array.isArray(row.matched_topics) && row.matched_topics.length > 0 ? row.matched_topics : effectiveTopics,
            textbookId: Number(row.textbook_id),
            textbookName: String(row.book_name),
            textbookSubject: String(row.tb_subject || req.subject),
            matchedPageNumbers: pages,
            sourcePageStart: pages[0] || (row.source_page_start ? Number(row.source_page_start) : null),
            sourcePageEnd: pages[pages.length - 1] || (row.source_page_end ? Number(row.source_page_end) : null),
            textbookPageReference: row.textbook_page_reference || null,
            matchStrategy: (row.match_strategy as MatchStrategy) || 'exact',
            similarityScore: Number(row.similarity_score || 100),
            mappingStatus: needsExt ? 'PENDING_EXTRACTION' : (row.mapping_status as MappingStatus) || 'FULLY MAPPED',
            verificationStatus: row.verification_status as VerificationStatus,
            requiresAutoExtraction: needsExt,
            verified: !needsExt || pages.length > 0,
            candidateMatches: [],
            explanation: `Reused existing ${row.verification_status} mapping #${row.id} for Textbook #${row.textbook_id} ("${row.book_name}").`,
          };
        }
      }
    }

    // Step 3: Validate explicit textbookId OR find candidate textbooks
    let candidates: any[] = [];
    if (req.textbookId) {
      const check = await validateTextbookReference({
        textbookId: req.textbookId,
        standard,
        medium,
        subject: req.subject,
        unitId: req.unitId,
        lessonTitle: syllabus.canonicalLessonTitle,
      });
      if (!check.valid || !check.textbook) {
        throw new Error(check.reason || `Invalid textbook reference #${req.textbookId}.`);
      }
      candidates = [check.textbook];
    } else {
      candidates = await findCandidateTextbooks({
        standard,
        medium,
        subject: req.subject,
        unitId: req.unitId,
        lessonTitle: syllabus.canonicalLessonTitle,
        term: effectiveTerm,
        volume: effectiveVolume,
      });
    }

    if (candidates.length === 0) {
      const failedPacket: LessonMappingPacket = {
        mappingId: null,
        tnpscGroup,
        subjectId,
        subjectName: req.subject,
        standard,
        medium,
        term: effectiveTerm,
        volume: effectiveVolume,
        unitId: req.unitId,
        syllabusUnitId: syllabus.syllabusUnitId,
        unitTitle: tnpscUnitLabel,
        syllabusLessonId: syllabus.syllabusLessonId,
        lessonNumber: effectiveLessonNumber,
        lessonTitle: syllabus.canonicalLessonTitle,
        topics: effectiveTopics,
        textbookId: null,
        textbookName: null,
        textbookSubject: null,
        matchedPageNumbers: [],
        sourcePageStart: null,
        sourcePageEnd: null,
        textbookPageReference: null,
        matchStrategy: 'unmatched',
        similarityScore: 0,
        mappingStatus: 'FAILED',
        verificationStatus: 'FAILED',
        requiresAutoExtraction: false,
        verified: false,
        candidateMatches: [],
        explanation: `No Samacheer Kalvi textbook found in Textbook Management for Std ${standard} ${req.subject} (${medium} medium${effectiveTerm ? `, ${effectiveTerm}` : ''}).`,
      };
      if (req.persist !== false) {
        failedPacket.mappingId = await this.upsertMappingRecord(failedPacket);
      }
      return failedPacket;
    }

    // Step 4: Try matching against extracted textbooks first; if none extracted, bind to best Term/Volume textbook & flag auto-extraction
    let chosenTextbook = candidates[0];
    let bestMatchResult: Awaited<ReturnType<typeof matchLessonInTextbookContent>> | null = null;
    const allSuggestions: CandidateLessonMatch[] = [];
    const preferredNormTerm = effectiveTerm ? String(effectiveTerm).trim().toLowerCase() : null;
    const preferredUnextractedTb =
      preferredNormTerm &&
      candidates[0] &&
      Number(candidates[0].content_rows || 0) === 0 &&
      String(candidates[0].term || '').trim().toLowerCase() === preferredNormTerm
        ? candidates[0]
        : null;

    for (const tb of candidates) {
      if (Number(tb.content_rows || 0) === 0) continue;
      const tbNormTerm = String(tb.term || '').trim().toLowerCase();
      const isDifferentTerm =
        Boolean(preferredUnextractedTb) &&
        Boolean(tbNormTerm) &&
        tbNormTerm !== preferredNormTerm &&
        tbNormTerm !== 'full year';

      const match = await matchLessonInTextbookContent({
        textbook: tb,
        lessonId: syllabus.syllabusLessonId,
        lessonTitle: syllabus.canonicalLessonTitle,
        unitId: req.unitId,
        topics: effectiveTopics,
      });

      // Never allow loose fuzzy/semantic guesses inside a different Term's textbook to override the exact unextracted Term textbook
      if (isDifferentTerm && match.strategy !== 'exact' && match.strategy !== 'normalized') {
        continue;
      }

      if (match.matchedPages.length > 0 && !match.ambiguous) {
        chosenTextbook = tb;
        bestMatchResult = match;
        break;
      }
      if (match.candidateMatches.length > 0) {
        allSuggestions.push(...match.candidateMatches);
      }
      if (!bestMatchResult || match.similarityScore > bestMatchResult.similarityScore) {
        chosenTextbook = tb;
        bestMatchResult = match;
      }
    }

    const anyUnextractedCandidate = !req.textbookId
      ? candidates.find((c: any) => Number(c.content_rows || 0) === 0) || null
      : null;

    if (preferredUnextractedTb && (!bestMatchResult || bestMatchResult.matchedPages.length === 0 || bestMatchResult.ambiguous)) {
      chosenTextbook = preferredUnextractedTb;
      bestMatchResult = null;
    } else if (anyUnextractedCandidate && (!bestMatchResult || (bestMatchResult.matchedPages.length === 0 && !bestMatchResult.ambiguous))) {
      chosenTextbook = anyUnextractedCandidate;
      bestMatchResult = null;
    }

    const chosenHasContent = Number(chosenTextbook.content_rows || 0) > 0;
    let packet: LessonMappingPacket;

    if (!chosenHasContent) {
      // Textbook exists in Textbook Management (validated standard/subject/medium/term) but PDF pages not yet extracted
      packet = {
        mappingId: null,
        tnpscGroup,
        subjectId,
        subjectName: req.subject,
        standard,
        medium,
        term: chosenTextbook.term || effectiveTerm,
        volume: chosenTextbook.volume || effectiveVolume,
        unitId: req.unitId,
        syllabusUnitId: syllabus.syllabusUnitId,
        unitTitle: tnpscUnitLabel,
        syllabusLessonId: syllabus.syllabusLessonId,
        lessonNumber: effectiveLessonNumber,
        lessonTitle: syllabus.canonicalLessonTitle,
        topics: effectiveTopics,
        textbookId: Number(chosenTextbook.id),
        textbookName: String(chosenTextbook.book_name),
        textbookSubject: String(chosenTextbook.subject),
        matchedPageNumbers: [],
        sourcePageStart: null,
        sourcePageEnd: null,
        textbookPageReference: `Textbook #${chosenTextbook.id} • ${chosenTextbook.term || 'Full Year'} (PDF extraction pending)`,
        matchStrategy: syllabus.dbLessonMatched ? 'exact' : 'normalized',
        similarityScore: syllabus.dbLessonMatched ? 100 : 90,
        mappingStatus: 'PENDING_EXTRACTION',
        verificationStatus: 'AI_SUGGESTED',
        requiresAutoExtraction: true,
        verified: false,
        candidateMatches: [],
        explanation: `Matched Textbook #${chosenTextbook.id} ("${chosenTextbook.book_name}") for Std ${standard} ${medium} medium. PDF pages are not yet extracted — automatic extraction required before page verification.`,
      };
    } else if (bestMatchResult && bestMatchResult.matchedPages.length > 0 && !bestMatchResult.ambiguous) {
      const startPage = bestMatchResult.matchedPages[0];
      const endPage = bestMatchResult.matchedPages[bestMatchResult.matchedPages.length - 1];
      const pageRef = startPage === endPage ? `Page ${startPage}` : `Pages ${startPage}–${endPage}`;
      packet = {
        mappingId: null,
        tnpscGroup,
        subjectId,
        subjectName: req.subject,
        standard,
        medium,
        term: chosenTextbook.term || effectiveTerm,
        volume: chosenTextbook.volume || effectiveVolume,
        unitId: req.unitId,
        syllabusUnitId: syllabus.syllabusUnitId,
        unitTitle: tnpscUnitLabel,
        syllabusLessonId: syllabus.syllabusLessonId,
        lessonNumber: effectiveLessonNumber,
        lessonTitle: syllabus.canonicalLessonTitle,
        topics: effectiveTopics,
        textbookId: Number(chosenTextbook.id),
        textbookName: String(chosenTextbook.book_name),
        textbookSubject: String(chosenTextbook.subject),
        matchedPageNumbers: bestMatchResult.matchedPages,
        sourcePageStart: startPage,
        sourcePageEnd: endPage,
        textbookPageReference: `${chosenTextbook.book_name} • ${pageRef}`,
        matchStrategy: bestMatchResult.strategy,
        similarityScore: bestMatchResult.similarityScore,
        mappingStatus: 'FULLY MAPPED',
        verificationStatus: bestMatchResult.strategy === 'exact' || bestMatchResult.strategy === 'normalized' ? 'VERIFIED' : 'AI_SUGGESTED',
        requiresAutoExtraction: false,
        verified: true,
        candidateMatches: bestMatchResult.candidateMatches,
        explanation: `Verified via ${bestMatchResult.strategy} matching (${bestMatchResult.similarityScore}%) in Textbook #${chosenTextbook.id} ("${chosenTextbook.book_name}", ${pageRef}).`,
      };
    } else if (bestMatchResult && bestMatchResult.ambiguous) {
      // Ambiguous fuzzy/semantic match — do NOT auto-approve as FULLY MAPPED
      const isSemantic = bestMatchResult.strategy === 'semantic';
      packet = {
        mappingId: null,
        tnpscGroup,
        subjectId,
        subjectName: req.subject,
        standard,
        medium,
        term: chosenTextbook.term || effectiveTerm,
        volume: chosenTextbook.volume || effectiveVolume,
        unitId: req.unitId,
        syllabusUnitId: syllabus.syllabusUnitId,
        unitTitle: tnpscUnitLabel,
        syllabusLessonId: syllabus.syllabusLessonId,
        lessonNumber: effectiveLessonNumber,
        lessonTitle: syllabus.canonicalLessonTitle,
        topics: effectiveTopics,
        textbookId: Number(chosenTextbook.id),
        textbookName: String(chosenTextbook.book_name),
        textbookSubject: String(chosenTextbook.subject),
        matchedPageNumbers: [],
        sourcePageStart: null,
        sourcePageEnd: null,
        textbookPageReference: `Textbook #${chosenTextbook.id} • Manual review required`,
        matchStrategy: bestMatchResult.strategy,
        similarityScore: bestMatchResult.similarityScore,
        mappingStatus: 'NEEDS_MANUAL_REVIEW',
        verificationStatus: isSemantic ? 'AI_SUGGESTED' : 'PENDING_REVIEW',
        requiresAutoExtraction: false,
        verified: false,
        candidateMatches: bestMatchResult.candidateMatches,
        explanation: `Ambiguous ${bestMatchResult.strategy} match (${bestMatchResult.similarityScore}%) for "${syllabus.canonicalLessonTitle}" in Textbook #${chosenTextbook.id}. Manual admin review required before approval.`,
      };
    } else {
      // Textbook has extracted pages, but this lesson was not found in extracted pages
      packet = {
        mappingId: null,
        tnpscGroup,
        subjectId,
        subjectName: req.subject,
        standard,
        medium,
        term: chosenTextbook.term || effectiveTerm,
        volume: chosenTextbook.volume || effectiveVolume,
        unitId: req.unitId,
        syllabusUnitId: syllabus.syllabusUnitId,
        unitTitle: tnpscUnitLabel,
        syllabusLessonId: syllabus.syllabusLessonId,
        lessonNumber: effectiveLessonNumber,
        lessonTitle: syllabus.canonicalLessonTitle,
        topics: effectiveTopics,
        textbookId: Number(chosenTextbook.id),
        textbookName: String(chosenTextbook.book_name),
        textbookSubject: String(chosenTextbook.subject),
        matchedPageNumbers: [],
        sourcePageStart: null,
        sourcePageEnd: null,
        textbookPageReference: null,
        matchStrategy: 'unmatched',
        similarityScore: 0,
        mappingStatus: 'FAILED',
        verificationStatus: 'FAILED',
        requiresAutoExtraction: false,
        verified: false,
        candidateMatches: allSuggestions.slice(0, 5),
        explanation: `Lesson "${syllabus.canonicalLessonTitle}" was not found in extracted pages of Textbook #${chosenTextbook.id} ("${chosenTextbook.book_name}").${allSuggestions.length > 0 ? ` Suggested lessons: ${allSuggestions.slice(0, 3).map((s) => `"${s.lessonTitle}"`).join(', ')}.` : ' Verify the correct Term/Volume textbook or re-index all pages.'}`,
      };
    }

    if (req.persist !== false) {
      packet.mappingId = await this.upsertMappingRecord(packet);
    }

    return packet;
  }

  /**
   * Atomically upserts a mapping packet into `syllabus_textbook_mappings` (preventing duplicates)
   * and links `syllabus_lessons.textbook_id` & page ranges when verified.
   */
  static async upsertMappingRecord(packet: LessonMappingPacket): Promise<number> {
    await ensureSchemaOnce();

    const failureReason =
      packet.mappingStatus === 'FAILED' ? packet.explanation : null;

    // Canonical lookup first: avoid creating duplicate rows when tnpsc_unit, subject, or lesson_number strings differ slightly
    const existingCanonical = await pool.query(
      `SELECT id, verification_status, mapping_status
       FROM syllabus_textbook_mappings
       WHERE tnpsc_group = $1
         AND standard = $2
         AND LOWER(medium) = LOWER($3)
         AND (
           ($4::text IS NOT NULL AND syllabus_lesson_id = $4::text)
           OR LOWER(TRIM(lesson_title)) = LOWER(TRIM($5))
         )
       ORDER BY CASE WHEN verification_status = 'MANUALLY_VERIFIED' THEN 0 ELSE 1 END, id ASC
       LIMIT 1`,
      [
        packet.tnpscGroup,
        packet.standard,
        packet.medium,
        packet.syllabusLessonId,
        packet.lessonTitle,
      ]
    );

    if (existingCanonical.rows.length > 0) {
      const existingRow = existingCanonical.rows[0];
      if (existingRow.verification_status === 'MANUALLY_VERIFIED') {
        return Number(existingRow.id);
      }

      const upd = await pool.query(
        `UPDATE syllabus_textbook_mappings
         SET subject = $1,
             tnpsc_unit = $2,
             term = COALESCE($3, term),
             volume = COALESCE($4, volume),
             syllabus_unit_id = COALESCE($5, syllabus_unit_id),
             syllabus_lesson_id = COALESCE($6, syllabus_lesson_id),
             textbook_id = $7,
             textbook_unit_number = $8,
             textbook_unit_title = $9,
             lesson_number = COALESCE(NULLIF($10, ''), lesson_number),
             matched_topics = $11::jsonb,
             syllabus_reference = $12,
             textbook_page_reference = $13,
             source_page_start = $14,
             source_page_end = $15,
             matched_pages = $16::jsonb,
             match_strategy = $17,
             similarity_score = $18,
             candidate_matches = $19::jsonb,
             mapping_status = $20,
             verification_status = $21,
             failure_reason = $22,
             review_notes = $23,
             audit_history = CASE
               WHEN mapping_status IS DISTINCT FROM $20::varchar OR verification_status IS DISTINCT FROM $21::varchar THEN
                 COALESCE(audit_history, '[]'::jsonb) || jsonb_build_array(
                   jsonb_build_object(
                     'at', CURRENT_TIMESTAMP,
                     'action', 'RESOLVE_UPDATE',
                     'fromStatus', (mapping_status || '/' || verification_status)::text,
                     'toStatus', ($20::text || '/' || $21::text),
                     'note', LEFT(COALESCE($23::text, ''), 240)
                   )
                 )
               ELSE audit_history
             END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $24
         RETURNING id`,
        [
          packet.subjectName,
          packet.unitTitle,
          packet.term,
          packet.volume,
          packet.syllabusUnitId,
          packet.syllabusLessonId,
          packet.textbookId,
          String(packet.unitId),
          packet.unitTitle,
          packet.lessonNumber,
          JSON.stringify(packet.topics || []),
          `${packet.tnpscGroup.toUpperCase()} • ${packet.unitTitle}`,
          packet.textbookPageReference,
          packet.sourcePageStart,
          packet.sourcePageEnd,
          JSON.stringify(packet.matchedPageNumbers || []),
          packet.matchStrategy,
          packet.similarityScore,
          JSON.stringify(packet.candidateMatches || []),
          packet.mappingStatus,
          packet.verificationStatus,
          failureReason,
          packet.explanation,
          Number(existingRow.id),
        ]
      );
      if (upd.rows.length > 0) {
        const mappedId = Number(upd.rows[0].id);
        await this.syncPacketToSyllabusLesson(packet);
        return mappedId;
      }
    }

    const res = await pool.query(
      `INSERT INTO syllabus_textbook_mappings (
         tnpsc_group, subject, tnpsc_unit, standard, medium, term, volume,
         syllabus_unit_id, syllabus_lesson_id, textbook_id,
         textbook_unit_number, textbook_unit_title,
         lesson_number, lesson_title, matched_topics,
         syllabus_reference, textbook_page_reference,
         source_page_start, source_page_end, matched_pages,
         match_strategy, similarity_score, candidate_matches,
         mapping_status, verification_status, failure_reason, review_notes, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10,
         $11, $12,
         $13, $14, $15::jsonb,
         $16, $17,
         $18, $19, $20::jsonb,
         $21, $22, $23::jsonb,
         $24, $25, $26, $27, CURRENT_TIMESTAMP
       )
       ON CONFLICT (tnpsc_group, subject, tnpsc_unit, standard, medium, lesson_number, lesson_title)
       DO UPDATE SET
         term = COALESCE(EXCLUDED.term, syllabus_textbook_mappings.term),
         volume = COALESCE(EXCLUDED.volume, syllabus_textbook_mappings.volume),
         syllabus_unit_id = COALESCE(EXCLUDED.syllabus_unit_id, syllabus_textbook_mappings.syllabus_unit_id),
         syllabus_lesson_id = COALESCE(EXCLUDED.syllabus_lesson_id, syllabus_textbook_mappings.syllabus_lesson_id),
         textbook_id = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.textbook_id ELSE EXCLUDED.textbook_id END,
         matched_topics = EXCLUDED.matched_topics,
         textbook_page_reference = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.textbook_page_reference ELSE EXCLUDED.textbook_page_reference END,
         source_page_start = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.source_page_start ELSE EXCLUDED.source_page_start END,
         source_page_end = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.source_page_end ELSE EXCLUDED.source_page_end END,
         matched_pages = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.matched_pages ELSE EXCLUDED.matched_pages END,
         match_strategy = EXCLUDED.match_strategy,
         similarity_score = EXCLUDED.similarity_score,
         candidate_matches = EXCLUDED.candidate_matches,
         mapping_status = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.mapping_status ELSE EXCLUDED.mapping_status END,
         verification_status = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN 'MANUALLY_VERIFIED' ELSE EXCLUDED.verification_status END,
         failure_reason = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN NULL ELSE EXCLUDED.failure_reason END,
         review_notes = COALESCE(EXCLUDED.review_notes, syllabus_textbook_mappings.review_notes),
         updated_at = CURRENT_TIMESTAMP
       RETURNING id`,
      [
        packet.tnpscGroup,
        packet.subjectName,
        packet.unitTitle,
        packet.standard,
        packet.medium,
        packet.term,
        packet.volume,
        packet.syllabusUnitId,
        packet.syllabusLessonId,
        packet.textbookId,
        String(packet.unitId),
        packet.unitTitle,
        packet.lessonNumber,
        packet.lessonTitle,
        JSON.stringify(packet.topics || []),
        `${packet.tnpscGroup.toUpperCase()} • ${packet.unitTitle}`,
        packet.textbookPageReference,
        packet.sourcePageStart,
        packet.sourcePageEnd,
        JSON.stringify(packet.matchedPageNumbers || []),
        packet.matchStrategy,
        packet.similarityScore,
        JSON.stringify(packet.candidateMatches || []),
        packet.mappingStatus,
        packet.verificationStatus,
        failureReason,
        packet.explanation,
      ]
    );

    await this.syncPacketToSyllabusLesson(packet);
    return Number(res.rows[0].id);
  }

  private static async syncPacketToSyllabusLesson(packet: LessonMappingPacket): Promise<void> {
    if (!packet.syllabusLessonId) return;
    if (packet.textbookId && (packet.verified || packet.requiresAutoExtraction)) {
      await pool
        .query(
          `UPDATE syllabus_lessons
           SET textbook_id = $1,
               source_page_start = $2,
               source_page_end = $3,
               textbook_page_reference = $4,
               mapping_status = $5,
               verification_status = $6,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $7`,
          [
            packet.textbookId,
            packet.sourcePageStart,
            packet.sourcePageEnd,
            packet.textbookPageReference,
            packet.mappingStatus,
            packet.verificationStatus,
            packet.syllabusLessonId,
          ]
        )
        .catch(() => {});
    }
  }

  /**
   * Lists persisted lesson mappings with full filters + real-time statistics.
   */
  static async listLessonMappings(filters: LessonMappingFilters = {}): Promise<{
    items: any[];
    total: number;
    statistics: LessonMappingStatistics;
  }> {
    await ensureSchemaOnce();

    const where: string[] = [];
    const vals: any[] = [];

    if (filters.group && filters.group !== 'all') {
      vals.push(normalizeGroupId(filters.group));
      where.push(`m.tnpsc_group = $${vals.length}`);
    }
    if (filters.subject && filters.subject !== 'all') {
      vals.push(filters.subject.trim().toLowerCase());
      where.push(`LOWER(m.subject) LIKE '%' || $${vals.length} || '%'`);
    }
    if (filters.standard && filters.standard !== 'all') {
      const std = Number(filters.standard);
      if (Number.isInteger(std)) {
        vals.push(std);
        where.push(`m.standard = $${vals.length}`);
      }
    }
    if (filters.medium && filters.medium !== 'all') {
      vals.push(normalizeMedium(filters.medium).toLowerCase());
      where.push(`LOWER(m.medium) = $${vals.length}`);
    }
    if (filters.term && filters.term !== 'all') {
      vals.push(filters.term.trim().toLowerCase());
      where.push(`(LOWER(COALESCE(m.term, '')) = $${vals.length} OR LOWER(COALESCE(m.volume, '')) = $${vals.length})`);
    }
    if (filters.unit && filters.unit !== 'all') {
      vals.push(filters.unit.trim().toLowerCase());
      where.push(`(LOWER(m.tnpsc_unit) LIKE '%' || $${vals.length} || '%' OR m.textbook_unit_number = $${vals.length})`);
    }
    if (filters.status && filters.status !== 'all') {
      vals.push(filters.status.trim().toUpperCase());
      where.push(`UPPER(m.mapping_status) = $${vals.length}`);
    }
    if (filters.verificationStatus && filters.verificationStatus !== 'all') {
      vals.push(filters.verificationStatus.trim().toUpperCase());
      where.push(`UPPER(m.verification_status) = $${vals.length}`);
    }
    if (filters.search && filters.search.trim()) {
      vals.push(`%${filters.search.trim().toLowerCase()}%`);
      where.push(
        `(LOWER(m.lesson_title) LIKE $${vals.length} OR LOWER(m.tnpsc_unit) LIKE $${vals.length} OR LOWER(COALESCE(t.book_name, '')) LIKE $${vals.length})`
      );
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(200, Math.max(1, Number(filters.limit || 50)));
    const offset = Math.max(0, Number(filters.offset || 0));

    const [itemsRes, countRes, stats] = await Promise.all([
      pool.query(
        `SELECT m.*,
                t.book_name AS textbook_name,
                t.subject AS textbook_subject,
                t.medium AS textbook_medium,
                t.term AS textbook_term,
                t.volume AS textbook_volume,
                t.indexing_status AS textbook_indexing_status,
                COALESCE(t.indexed_pages, 0)::int AS textbook_indexed_pages
         FROM syllabus_textbook_mappings m
         LEFT JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
         ${whereClause}
         ORDER BY m.updated_at DESC, m.id DESC
         LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
        [...vals, limit, offset]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total
         FROM syllabus_textbook_mappings m
         LEFT JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
         ${whereClause}`,
        vals
      ),
      this.getMappingStatistics(filters.group && filters.group !== 'all' ? normalizeGroupId(filters.group) : undefined),
    ]);

    return {
      items: itemsRes.rows,
      total: Number(countRes.rows[0]?.total || 0),
      statistics: stats,
    };
  }

  /**
   * Computes real-time mapping statistics from PostgreSQL.
   */
  static async getMappingStatistics(groupFilter?: TnpscGroupId): Promise<LessonMappingStatistics> {
    await ensureSchemaOnce();

    const groupWhereTopics = groupFilter ? `WHERE l.exam_id = $1` : '';
    const groupWhereMappings = groupFilter ? `WHERE m.tnpsc_group = $1` : '';
    const params = groupFilter ? [groupFilter] : [];

    // Mutually exclusive, non-double-counting bucket predicates for syllabus_textbook_mappings:
    // 1. Mapped:   mapping_status = 'FULLY MAPPED' AND verification_status NOT IN ('FAILED', 'REJECTED')
    // 2. Failed:   mapping_status = 'FAILED' OR verification_status IN ('FAILED', 'REJECTED')
    // 3. Pending:  everything else (PENDING_EXTRACTION, NEEDS_MANUAL_REVIEW, PARTIALLY MAPPED)
    const [topicsRes, lessonsRes, unmappedRes, mapAggRes, byGroupRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM syllabus_topics st
         JOIN syllabus_lessons l ON l.id = st.lesson_id
         ${groupWhereTopics}`,
        params
      ),
      pool.query(
        `SELECT COUNT(*)::int AS cnt FROM syllabus_lessons l ${groupWhereTopics}`,
        params
      ),
      pool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM syllabus_lessons l
         ${groupWhereTopics ? `${groupWhereTopics} AND` : 'WHERE'} l.is_active = true
           AND NOT EXISTS (
             SELECT 1 FROM syllabus_textbook_mappings m
             WHERE (m.syllabus_lesson_id = l.id)
                OR (m.tnpsc_group = l.exam_id AND m.standard = l.standard_number AND LOWER(TRIM(m.lesson_title)) = LOWER(TRIM(l.title)))
           )`,
        params
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total_mappings,
           COUNT(*) FILTER (WHERE m.mapping_status = 'FULLY MAPPED' AND m.verification_status NOT IN ('FAILED', 'REJECTED'))::int AS successfully_mapped,
           COUNT(*) FILTER (WHERE m.mapping_status NOT IN ('FULLY MAPPED', 'FAILED') AND m.verification_status NOT IN ('FAILED', 'REJECTED'))::int AS pending_mappings,
           COUNT(*) FILTER (WHERE m.mapping_status = 'FAILED' OR m.verification_status IN ('FAILED', 'REJECTED'))::int AS failed_mappings,
           COUNT(*) FILTER (WHERE m.verification_status = 'MANUALLY_VERIFIED')::int AS manually_verified,
           COUNT(*) FILTER (WHERE m.verification_status = 'VERIFIED')::int AS auto_verified,
           COUNT(*) FILTER (WHERE m.verification_status = 'AI_SUGGESTED')::int AS ai_suggested,
           COUNT(*) FILTER (WHERE m.textbook_id IS NOT NULL AND t.id IS NULL)::int AS broken_references
         FROM syllabus_textbook_mappings m
         LEFT JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
         ${groupWhereMappings}`,
        params
      ),
      pool.query(
        `SELECT
           tnpsc_group,
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE mapping_status = 'FULLY MAPPED' AND verification_status NOT IN ('FAILED', 'REJECTED'))::int AS mapped,
           COUNT(*) FILTER (WHERE mapping_status NOT IN ('FULLY MAPPED', 'FAILED') AND verification_status NOT IN ('FAILED', 'REJECTED'))::int AS pending,
           COUNT(*) FILTER (WHERE mapping_status = 'FAILED' OR verification_status IN ('FAILED', 'REJECTED'))::int AS failed
         FROM syllabus_textbook_mappings
         GROUP BY tnpsc_group`
      ),
    ]);

    const agg = mapAggRes.rows[0] || {};
    const byGroup: LessonMappingStatistics['byGroup'] = {
      group1: { total: 0, mapped: 0, pending: 0, failed: 0 },
      group2: { total: 0, mapped: 0, pending: 0, failed: 0 },
      group2a: { total: 0, mapped: 0, pending: 0, failed: 0 },
      group4: { total: 0, mapped: 0, pending: 0, failed: 0 },
    };
    for (const r of byGroupRes.rows) {
      byGroup[String(r.tnpsc_group)] = {
        total: Number(r.total || 0),
        mapped: Number(r.mapped || 0),
        pending: Number(r.pending || 0),
        failed: Number(r.failed || 0),
      };
    }

    return {
      totalSyllabusTopics: Number(topicsRes.rows[0]?.cnt || 0),
      totalSyllabusLessons: Number(lessonsRes.rows[0]?.cnt || 0),
      totalMappings: Number(agg.total_mappings || 0),
      successfullyMapped: Number(agg.successfully_mapped || 0),
      pendingMappings: Number(agg.pending_mappings || 0),
      failedMappings: Number(agg.failed_mappings || 0),
      manuallyVerified: Number(agg.manually_verified || 0),
      autoVerified: Number(agg.auto_verified || 0),
      aiSuggested: Number(agg.ai_suggested || 0),
      unmappedLessons: Number(unmappedRes.rows[0]?.cnt || 0),
      brokenReferences: Number(agg.broken_references || 0),
      byGroup,
    };
  }

  /**
   * Repairs broken textbook references, demotes bogus multi-chapter/cross-subject semantic rows,
   * fixes mis-tagged Tamil mediums, relinks missing syllabus IDs, and merges canonical duplicates.
   */
  static async reconcileAndRepairMappings(filters?: {
    group?: string;
    standard?: number;
  }): Promise<{
    removedTestRows: number;
    fixedTamilMediums: number;
    deduplicatedRows: number;
    clearedBrokenRefs: number;
    demotedInvalidMappings: number;
    relinkedSyllabusIds: number;
  }> {
    await ensureSchemaOnce();

    const scopeWhere: string[] = [];
    const scopeVals: any[] = [];
    if (filters?.group && filters.group !== 'all') {
      scopeVals.push(normalizeGroupId(filters.group));
      scopeWhere.push(`m.tnpsc_group = $${scopeVals.length}`);
    }
    if (filters?.standard && Number.isInteger(Number(filters.standard))) {
      scopeVals.push(Number(filters.standard));
      scopeWhere.push(`m.standard = $${scopeVals.length}`);
    }
    const scopeSql = scopeWhere.length > 0 ? `WHERE ${scopeWhere.join(' AND ')}` : '';

    // 1. Delete leftover __test_ artifacts from syllabus_textbook_mappings
    const testDelRes = await pool.query(
      `DELETE FROM syllabus_textbook_mappings WHERE lesson_title LIKE '__test_%'`
    );
    const removedTestRows = testDelRes.rowCount || 0;

    // 2. Fix mis-labeled "General Tamil" rows stored with medium = 'English'
    let fixedTamilMediums = 0;
    const tamilRows = await pool.query(
      `SELECT id, tnpsc_group, subject, tnpsc_unit, standard, lesson_number, lesson_title
       FROM syllabus_textbook_mappings m
       ${scopeSql ? `${scopeSql} AND` : 'WHERE'} LOWER(m.subject) LIKE '%tamil%'
         AND LOWER(COALESCE(m.medium, '')) <> 'tamil'`,
      scopeVals
    );
    for (const tr of tamilRows.rows) {
      const conflict = await pool.query(
        `SELECT id FROM syllabus_textbook_mappings
         WHERE tnpsc_group = $1 AND standard = $2 AND LOWER(medium) = 'tamil'
           AND LOWER(TRIM(lesson_title)) = LOWER(TRIM($3)) AND id <> $4
         LIMIT 1`,
        [tr.tnpsc_group, tr.standard, tr.lesson_title, tr.id]
      );
      if (conflict.rows.length > 0) {
        await pool.query(`DELETE FROM syllabus_textbook_mappings WHERE id = $1`, [tr.id]);
      } else {
        await pool.query(
          `UPDATE syllabus_textbook_mappings SET medium = 'Tamil', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [tr.id]
        );
        fixedTamilMediums++;
      }
    }

    // 3. Deduplicate canonical (tnpsc_group, standard, LOWER(medium), LOWER(TRIM(lesson_title))) collisions
    const dupGroups = await pool.query(
      `SELECT tnpsc_group, standard, LOWER(medium) AS norm_med, LOWER(TRIM(lesson_title)) AS norm_title,
              ARRAY_AGG(id ORDER BY
                CASE WHEN verification_status = 'MANUALLY_VERIFIED' THEN 0
                     WHEN verification_status = 'VERIFIED' THEN 1
                     WHEN mapping_status = 'FULLY MAPPED' THEN 2
                     WHEN mapping_status = 'PENDING_EXTRACTION' THEN 3
                     WHEN mapping_status = 'NEEDS_MANUAL_REVIEW' THEN 4
                     ELSE 5 END,
                COALESCE(similarity_score, 0) DESC,
                CASE WHEN syllabus_lesson_id IS NOT NULL THEN 0 ELSE 1 END,
                id ASC
              ) AS ranked_ids
       FROM syllabus_textbook_mappings m
       ${scopeSql}
       GROUP BY tnpsc_group, standard, LOWER(medium), LOWER(TRIM(lesson_title))
       HAVING COUNT(*) > 1`,
      scopeVals
    );

    let deduplicatedRows = 0;
    for (const dg of dupGroups.rows) {
      const ids: number[] = dg.ranked_ids.map(Number);
      const keepId = ids[0];
      const dropIds = ids.slice(1);
      if (dropIds.length > 0) {
        await pool.query(
          `UPDATE syllabus_textbook_mappings k
           SET syllabus_unit_id = COALESCE(k.syllabus_unit_id, (
                 SELECT d.syllabus_unit_id FROM syllabus_textbook_mappings d
                 WHERE d.id = ANY($1::int[]) AND d.syllabus_unit_id IS NOT NULL LIMIT 1
               )),
               syllabus_lesson_id = COALESCE(k.syllabus_lesson_id, (
                 SELECT d.syllabus_lesson_id FROM syllabus_textbook_mappings d
                 WHERE d.id = ANY($1::int[]) AND d.syllabus_lesson_id IS NOT NULL LIMIT 1
               )),
               audit_history = COALESCE(k.audit_history, '[]'::jsonb) || jsonb_build_array(
                 jsonb_build_object('at', CURRENT_TIMESTAMP, 'action', 'DEDUPLICATE', 'mergedIds', to_jsonb($1::int[]))
               ),
               updated_at = CURRENT_TIMESTAMP
           WHERE k.id = $2`,
          [dropIds, keepId]
        );
        const del = await pool.query(`DELETE FROM syllabus_textbook_mappings WHERE id = ANY($1::int[])`, [dropIds]);
        deduplicatedRows += del.rowCount || 0;
      }
    }

    // 4. Clear stale/broken/soft-deleted textbook_id references cleanly
    const brokenIdsRes = await pool.query(
      `SELECT m.id, m.textbook_id
       FROM syllabus_textbook_mappings m
       LEFT JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
       ${scopeSql ? `${scopeSql} AND` : 'WHERE'} m.textbook_id IS NOT NULL AND t.id IS NULL`,
      scopeVals
    );
    let clearedBrokenRefs = 0;
    if (brokenIdsRes.rows.length > 0) {
      const ids = brokenIdsRes.rows.map((r: any) => Number(r.id));
      const clr = await pool.query(
        `UPDATE syllabus_textbook_mappings
         SET textbook_id = NULL,
             matched_pages = '[]'::jsonb,
             source_page_start = NULL,
             source_page_end = NULL,
             textbook_page_reference = NULL,
             mapping_status = CASE WHEN verification_status = 'MANUALLY_VERIFIED' THEN 'NEEDS_MANUAL_REVIEW' ELSE 'FAILED' END,
             verification_status = CASE WHEN verification_status = 'MANUALLY_VERIFIED' THEN 'PENDING_REVIEW' ELSE 'FAILED' END,
             failure_reason = 'Cleared stale reference to deleted/non-existent textbook #' || COALESCE(textbook_id::text, '?'),
             review_notes = 'Cleared stale reference to non-existent textbook — ready for re-mapping.',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ANY($1::int[])`,
        [ids]
      );
      clearedBrokenRefs = clr.rowCount || 0;
    }

    // 5. Audit existing FULLY MAPPED rows: demote cross-subject, std/medium mismatches, or multi-chapter semantic scatter (>45 page span)
    const mappedCheckRes = await pool.query(
      `SELECT m.id, m.subject, m.standard, m.medium, m.term, m.syllabus_unit_id, m.textbook_unit_number,
              m.lesson_title, m.textbook_id, m.matched_pages, m.source_page_start, m.source_page_end,
              m.match_strategy, m.verification_status,
              su.unit_number AS su_unit_num,
              t.standard AS tb_std, t.medium AS tb_med, t.subject AS tb_subject, t.term AS tb_term
       FROM syllabus_textbook_mappings m
       JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
       LEFT JOIN syllabus_units su ON su.id = m.syllabus_unit_id
       ${scopeSql ? `${scopeSql} AND` : 'WHERE'} m.mapping_status = 'FULLY MAPPED'
         AND m.verification_status <> 'MANUALLY_VERIFIED'`,
      scopeVals
    );
    const demoteIds: number[] = [];
    for (const m of mappedCheckRes.rows) {
      const unitNum = Number(m.su_unit_num || m.textbook_unit_number || 1);
      const allowed = getMappedTextbookSubjects(String(m.subject), unitNum, String(m.lesson_title), Number(m.standard));
      const subjOk = isStrictTextbookSubjectCompatible(String(m.tb_subject || ''), allowed);
      const stdMedOk = Number(m.tb_std) === Number(m.standard) && normalizeMedium(m.tb_med) === normalizeMedium(m.medium);
      const p1 = Number(m.source_page_start || 0);
      const p2 = Number(m.source_page_end || 0);
      const span = p2 >= p1 && p1 > 0 ? p2 - p1 + 1 : 0;
      const termMismatch =
        Boolean(m.term) &&
        Boolean(m.tb_term) &&
        String(m.tb_term).toLowerCase() !== 'full year' &&
        String(m.term).toLowerCase() !== String(m.tb_term).toLowerCase();

      if (!subjOk || !stdMedOk || (m.match_strategy === 'semantic' && (span > 45 || termMismatch))) {
        demoteIds.push(Number(m.id));
      }
    }
    let demotedInvalidMappings = 0;
    if (demoteIds.length > 0) {
      const demRes = await pool.query(
        `UPDATE syllabus_textbook_mappings
         SET mapping_status = 'NEEDS_MANUAL_REVIEW',
             verification_status = 'PENDING_REVIEW',
             matched_pages = '[]'::jsonb,
             source_page_start = NULL,
             source_page_end = NULL,
             failure_reason = 'Audited & queued for re-resolution due to cross-subject, term, or wide multi-chapter span.',
             review_notes = 'Invalidated bogus or cross-term mapping during integrity audit; queued for re-mapping.',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ANY($1::int[])`,
        [demoteIds]
      );
      demotedInvalidMappings = demRes.rowCount || 0;
    }

    // 6. Relink missing syllabus_lesson_id / syllabus_unit_id from canonical syllabus_lessons
    const relinkRes = await pool.query(
      `UPDATE syllabus_textbook_mappings m
       SET syllabus_lesson_id = l.id,
           syllabus_unit_id = COALESCE(m.syllabus_unit_id, l.unit_id),
           term = COALESCE(m.term, l.term),
           updated_at = CURRENT_TIMESTAMP
       FROM syllabus_lessons l
       WHERE m.syllabus_lesson_id IS NULL
         AND l.exam_id = m.tnpsc_group
         AND l.standard_number = m.standard
         AND LOWER(TRIM(l.title)) = LOWER(TRIM(m.lesson_title))`
    );
    const relinkedSyllabusIds = relinkRes.rowCount || 0;

    return {
      removedTestRows,
      fixedTamilMediums,
      deduplicatedRows,
      clearedBrokenRefs,
      demotedInvalidMappings,
      relinkedSyllabusIds,
    };
  }

  /**
   * Bulk-validates & maps syllabus lessons across any Group, Subject, Standard, and Medium.
   */
  static async bulkValidateAndMap(params: {
    group?: string;
    subject?: string;
    standard?: number;
    medium?: 'English' | 'Tamil' | 'all';
    onlyUnmapped?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<{
    processed: number;
    mapped: number;
    pending: number;
    failed: number;
  }> {
    await ensureSchemaOnce();

    const where: string[] = ['l.is_active = true'];
    const vals: any[] = [];
    if (params.group && params.group !== 'all') {
      const gid = normalizeGroupId(params.group);
      const examList = gid === 'group2a' ? ['group2a', 'group2'] : [gid];
      vals.push(examList);
      where.push(`l.exam_id = ANY($${vals.length}::text[])`);
    }
    if (params.subject && params.subject !== 'all') {
      const subjSlug = normalizeSubjectKey(params.subject);
      vals.push(subjSlug);
      where.push(`(l.subject_id = $${vals.length} OR regexp_replace(l.subject_id, '^group[0-9a-z]+-', '') = $${vals.length})`);
    }
    if (params.standard && Number.isInteger(Number(params.standard))) {
      vals.push(Number(params.standard));
      where.push(`l.standard_number = $${vals.length}`);
    }
    if (params.onlyUnmapped) {
      const targetGroup = params.group && params.group !== 'all' ? normalizeGroupId(params.group) : null;
      if (targetGroup) {
        vals.push(targetGroup);
        where.push(`NOT EXISTS (SELECT 1 FROM syllabus_textbook_mappings m WHERE m.tnpsc_group = $${vals.length} AND (m.syllabus_lesson_id = l.id OR (m.standard = l.standard_number AND LOWER(TRIM(m.lesson_title)) = LOWER(TRIM(l.title)))))`);
      } else {
        where.push(`NOT EXISTS (SELECT 1 FROM syllabus_textbook_mappings m WHERE m.syllabus_lesson_id = l.id OR (m.tnpsc_group = l.exam_id AND m.standard = l.standard_number AND LOWER(TRIM(m.lesson_title)) = LOWER(TRIM(l.title))))`);
      }
    }

    const limit = Math.min(500, Math.max(1, Number(params.limit || 100)));
    const offset = Math.max(0, Number(params.offset || 0));
    const lessonsRes = await pool.query(
      `SELECT l.id, l.exam_id, l.subject_id, l.standard_number, l.lesson_number, l.title, l.term,
              u.unit_number, u.title AS unit_title, s.name AS subject_name
       FROM syllabus_lessons l
       JOIN syllabus_units u ON u.id = l.unit_id
       LEFT JOIN syllabus_subjects s ON s.id = l.subject_id AND s.exam_id = l.exam_id
       WHERE ${where.join(' AND ')}
       ORDER BY l.exam_id, l.standard_number, u.unit_number, l.display_order ASC
       LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
      [...vals, limit, offset]
    );

    const requestedGroup = params.group && params.group !== 'all' ? normalizeGroupId(params.group) : null;
    const requestedMedium =
      params.medium && String(params.medium).toLowerCase() !== 'all'
        ? normalizeMedium(params.medium)
        : null;

    let mapped = 0;
    let pending = 0;
    let failed = 0;

    for (const row of lessonsRes.rows) {
      const bareSubj = String(row.subject_id || '').replace(/^group(?:1|2a|2|4)[-_]+/i, '');
      const effectiveMedium: 'English' | 'Tamil' =
        bareSubj === 'general-tamil'
          ? 'Tamil'
          : bareSubj === 'general-english'
            ? 'English'
            : requestedMedium || 'English';

      try {
        const packet = await this.resolveLessonMappingPacket({
          tnpscGroup: requestedGroup || row.exam_id,
          subject: row.subject_name || bareSubj || row.subject_id,
          subjectId: bareSubj || row.subject_id,
          standard: Number(row.standard_number),
          medium: effectiveMedium,
          term: row.term || null,
          unitId: Number(row.unit_number),
          unitTitle: row.unit_title,
          lessonId: String(row.id),
          lessonNumber: String(row.lesson_number || '1.1'),
          lessonTitle: String(row.title),
          persist: true,
        });
        if (packet.verified || packet.mappingStatus === 'FULLY MAPPED') mapped++;
        else if (packet.mappingStatus === 'PENDING_EXTRACTION' || packet.mappingStatus === 'NEEDS_MANUAL_REVIEW') pending++;
        else failed++;
      } catch {
        failed++;
      }
    }

    return { processed: lessonsRes.rows.length, mapped, pending, failed };
  }

  /**
   * Re-runs FAILED, REJECTED, or PENDING_REVIEW mappings matching optional filters (preserving MANUALLY_VERIFIED rows).
   */
  static async rerunFailedMappings(params: {
    group?: string;
    standard?: number;
    limit?: number;
  }): Promise<{
    repaired?: Awaited<ReturnType<typeof UnifiedLessonMappingService.reconcileAndRepairMappings>>;
    rerun: number;
    resolved: number;
    pending?: number;
    stillFailed: number;
  }> {
    await ensureSchemaOnce();

    const repaired = await this.reconcileAndRepairMappings({
      group: params.group,
      standard: params.standard,
    });

    const where: string[] = [
      `verification_status <> 'MANUALLY_VERIFIED'`,
      `(mapping_status IN ('FAILED', 'NEEDS_MANUAL_REVIEW', 'PENDING_EXTRACTION') OR verification_status IN ('FAILED', 'REJECTED', 'PENDING_REVIEW'))`,
    ];
    const vals: any[] = [];
    if (params.group && params.group !== 'all') {
      vals.push(normalizeGroupId(params.group));
      where.push(`tnpsc_group = $${vals.length}`);
    }
    if (params.standard && Number.isInteger(Number(params.standard))) {
      vals.push(Number(params.standard));
      where.push(`standard = $${vals.length}`);
    }

    const limit = Math.min(500, Math.max(1, Number(params.limit || 100)));
    const rowsRes = await pool.query(
      `SELECT * FROM syllabus_textbook_mappings WHERE ${where.join(' AND ')} ORDER BY updated_at ASC LIMIT $${vals.length + 1}`,
      [...vals, limit]
    );

    let resolved = 0;
    let pending = 0;
    let stillFailed = 0;
    for (const r of rowsRes.rows) {
      const bareSubj = normalizeSubjectKey(String(r.subject || ''));
      const effectiveMedium = bareSubj === 'general-tamil' ? 'Tamil' : bareSubj === 'general-english' ? 'English' : normalizeMedium(r.medium);
      try {
        const packet = await this.resolveLessonMappingPacket({
          tnpscGroup: r.tnpsc_group,
          subject: r.subject,
          standard: Number(r.standard),
          medium: effectiveMedium,
          term: r.term || null,
          volume: r.volume || null,
          unitId: Number(r.textbook_unit_number || 1),
          unitTitle: r.tnpsc_unit,
          lessonId: r.syllabus_lesson_id || null,
          lessonNumber: r.lesson_number,
          lessonTitle: r.lesson_title,
          persist: true,
        });
        if (packet.verified || packet.mappingStatus === 'FULLY MAPPED') resolved++;
        else if (packet.mappingStatus === 'PENDING_EXTRACTION' || packet.mappingStatus === 'NEEDS_MANUAL_REVIEW') pending++;
        else stillFailed++;
      } catch {
        stillFailed++;
      }
    }

    return { repaired, rerun: rowsRes.rows.length, resolved, pending, stillFailed };
  }

  /**
   * Manually approves a lesson mapping (with optional verified textbookId & page range override).
   */
  static async approveMapping(
    mappingId: number,
    adminUser: string,
    overrides?: { textbookId?: number; sourcePageStart?: number; sourcePageEnd?: number; reviewNotes?: string }
  ): Promise<any> {
    await ensureSchemaOnce();

    const cur = await pool.query(`SELECT * FROM syllabus_textbook_mappings WHERE id = $1`, [mappingId]);
    if (cur.rows.length === 0) throw new Error(`Lesson mapping #${mappingId} not found.`);
    const row = cur.rows[0];

    const finalTextbookId = overrides?.textbookId ?? row.textbook_id;
    if (!finalTextbookId) {
      throw new Error('Cannot approve a mapping without a valid textbook_id in Textbook Management.');
    }

    const tbCheck = await validateTextbookReference({
      textbookId: Number(finalTextbookId),
      standard: Number(row.standard),
      medium: normalizeMedium(row.medium),
      subject: String(row.subject),
      unitId: Number(row.textbook_unit_number || 1),
      lessonTitle: String(row.lesson_title),
    });
    if (!tbCheck.valid) {
      throw new Error(tbCheck.reason || 'Invalid textbook reference.');
    }

    const startPage = overrides?.sourcePageStart ?? row.source_page_start ?? null;
    const endPage = overrides?.sourcePageEnd ?? row.source_page_end ?? startPage;
    const matchedPages: number[] =
      startPage && endPage && endPage >= startPage && endPage - startPage <= 120
        ? Array.from({ length: endPage - startPage + 1 }, (_, i) => startPage + i)
        : Array.isArray(row.matched_pages)
          ? row.matched_pages
          : [];
    const pageRef =
      startPage && endPage
        ? `${tbCheck.textbook.book_name} • ${startPage === endPage ? `Page ${startPage}` : `Pages ${startPage}–${endPage}`}`
        : row.textbook_page_reference || tbCheck.textbook.book_name;

    const updated = await pool.query(
      `UPDATE syllabus_textbook_mappings
       SET textbook_id = $1,
           source_page_start = $2,
           source_page_end = $3,
           matched_pages = $4::jsonb,
           textbook_page_reference = $5,
           mapping_status = 'FULLY MAPPED',
           verification_status = 'MANUALLY_VERIFIED',
           match_strategy = CASE WHEN $8::boolean THEN 'manual' ELSE match_strategy END,
           failure_reason = NULL,
           review_notes = COALESCE($6, review_notes, 'Manually verified by administrator.'),
           audit_history = COALESCE(audit_history, '[]'::jsonb) || jsonb_build_array(
             jsonb_build_object(
               'at', CURRENT_TIMESTAMP,
               'action', 'MANUAL_APPROVE',
               'actor', $7::text,
               'textbookId', $1::int,
               'pages', COALESCE($5::text, '')
             )
           ),
           reviewed_by = $7,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $9
       RETURNING *`,
      [
        finalTextbookId,
        startPage,
        endPage,
        JSON.stringify(matchedPages),
        pageRef,
        overrides?.reviewNotes || null,
        adminUser,
        Boolean(overrides?.textbookId || overrides?.sourcePageStart),
        mappingId,
      ]
    );

    if (row.syllabus_lesson_id) {
      await pool
        .query(
          `UPDATE syllabus_lessons
           SET textbook_id = $1,
               source_page_start = $2,
               source_page_end = $3,
               textbook_page_reference = $4,
               mapping_status = 'FULLY MAPPED',
               verification_status = 'MANUALLY_VERIFIED',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $5`,
          [finalTextbookId, startPage, endPage, pageRef, row.syllabus_lesson_id]
        )
        .catch(() => {});
    }

    return updated.rows[0];
  }

  /**
   * Rejects a lesson mapping and records reviewer notes & audit history (counted strictly under Failed/Rejected, never double-counted in Pending).
   */
  static async rejectMapping(mappingId: number, adminUser: string, reviewNotes?: string): Promise<any> {
    await ensureSchemaOnce();
    const note = reviewNotes || 'Rejected by administrator for manual remapping.';
    const updated = await pool.query(
      `UPDATE syllabus_textbook_mappings
       SET mapping_status = 'FAILED',
           verification_status = 'REJECTED',
           failure_reason = $1,
           review_notes = $1,
           audit_history = COALESCE(audit_history, '[]'::jsonb) || jsonb_build_array(
             jsonb_build_object('at', CURRENT_TIMESTAMP, 'action', 'MANUAL_REJECT', 'actor', $2::text, 'note', $1::text)
           ),
           reviewed_by = $2,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3
       RETURNING *`,
      [note, adminUser, mappingId]
    );
    if (updated.rows.length === 0) throw new Error(`Lesson mapping #${mappingId} not found.`);
    return updated.rows[0];
  }

  /**
   * Computes real-time PDF extraction + lesson-mapping progress directly from PostgreSQL.
   */
  static async getExtractionAndMappingProgress(): Promise<{
    totalActivePdfs: number;
    extractedPdfs: number;
    pendingPdfs: number;
    blockingPendingPdfs: number;
    failedPdfs: number;
    totalExtractedPages: number;
    activeJob: {
      jobId: string;
      status: string;
      totalItems: number;
      processedItems: number;
      succeededItems: number;
      failedItems: number;
      cursorTextbookId: number;
      summary: any;
      errorLogs: any[];
      updatedAt: string;
      completedAt: string | null;
    } | null;
    statistics: LessonMappingStatistics;
  }> {
    await ensureSchemaOnce();
    await ensureIndexingSchema();

    const [pdfAggRes, pagesRes, blockingRes, jobRes, statistics] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)::int AS total_active,
          COUNT(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM textbook_content tc
            WHERE tc.textbook_id = t.id
              AND COALESCE(tc.extraction_status, 'completed') = 'completed'
              AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
          ) AND COALESCE(t.extraction_status, 'COMPLETED') NOT IN ('FAILED', 'PENDING', 'PROCESSING')
            AND NOT EXISTS (
              SELECT 1 FROM pdf_extractions pe
              WHERE pe.textbook_id = t.id AND pe.extraction_status = 'PROCESSING'
            ))::int AS extracted_pdfs,
          COUNT(*) FILTER (WHERE COALESCE(t.extraction_status, 'PENDING') = 'FAILED'
            AND NOT EXISTS (
              SELECT 1 FROM textbook_content tc
              WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
            ))::int AS failed_pdfs
        FROM textbooks t
        WHERE t.deleted_at IS NULL
      `),
      pool.query(`
        SELECT COUNT(*)::int AS total_pages
        FROM textbook_content tc
        JOIN textbooks t ON t.id = tc.textbook_id AND t.deleted_at IS NULL
        WHERE COALESCE(tc.extraction_status, 'completed') = 'completed'
          AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
      `),
      pool.query(`
        SELECT COUNT(DISTINCT t.id)::int AS blocking_cnt
        FROM syllabus_textbook_mappings m
        JOIN textbooks t ON t.id = m.textbook_id AND t.deleted_at IS NULL
        WHERE m.mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW')
          AND NOT EXISTS (
            SELECT 1 FROM textbook_content tc
            WHERE tc.textbook_id = t.id
              AND COALESCE(tc.extraction_status, 'completed') = 'completed'
              AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
          )
      `),
      pool.query(`
        SELECT job_id, status, total_items, processed_items, succeeded_items, failed_items,
               cursor_textbook_id, summary, error_logs, updated_at, completed_at
        FROM textbook_indexing_jobs
        WHERE job_type = 'pdf_extract_and_remap'
        ORDER BY updated_at DESC
        LIMIT 1
      `),
      this.getMappingStatistics(),
    ]);

    const agg = pdfAggRes.rows[0] || {};
    const job = jobRes.rows[0] || null;

    const totalActivePdfs = Number(agg.total_active || 0);
    const extractedPdfs = Number(agg.extracted_pdfs || 0);
    const failedPdfs = Number(agg.failed_pdfs || 0);

    return {
      totalActivePdfs,
      extractedPdfs,
      pendingPdfs: Math.max(0, totalActivePdfs - extractedPdfs - failedPdfs),
      blockingPendingPdfs: Number(blockingRes.rows[0]?.blocking_cnt || 0),
      failedPdfs,
      totalExtractedPages: Number(pagesRes.rows[0]?.total_pages || 0),
      activeJob: job
        ? {
            jobId: String(job.job_id),
            status: String(job.status),
            totalItems: Number(job.total_items || 0),
            processedItems: Number(job.processed_items || 0),
            succeededItems: Number(job.succeeded_items || 0),
            failedItems: Number(job.failed_items || 0),
            cursorTextbookId: Number(job.cursor_textbook_id || 0),
            summary: job.summary || {},
            errorLogs: Array.isArray(job.error_logs) ? job.error_logs : [],
            updatedAt: job.updated_at ? new Date(job.updated_at).toISOString() : new Date().toISOString(),
            completedAt: job.completed_at ? new Date(job.completed_at).toISOString() : null,
          }
        : null,
      statistics,
    };
  }

  /**
   * Re-evaluates all non-MANUALLY_VERIFIED mappings associated with a newly extracted textbook
   * (either directly linked by textbook_id or pending in a compatible standard/medium/subject).
   */
  static async reEvaluateMappingsForTextbook(textbookId: number): Promise<{
    evaluated: number;
    mapped: number;
    needsReview: number;
    stillPending: number;
    failed: number;
  }> {
    await ensureSchemaOnce();

    const tbRes = await pool.query(
      `SELECT id, standard, subject, medium, term FROM textbooks WHERE id = $1 AND deleted_at IS NULL`,
      [textbookId]
    );
    if (tbRes.rows.length === 0) {
      return { evaluated: 0, mapped: 0, needsReview: 0, stillPending: 0, failed: 0 };
    }
    const tb = tbRes.rows[0];
    const tbMed = normalizeMedium(tb.medium);

    // Ensure every active syllabus_lesson for this standard is represented in syllabus_textbook_mappings before re-evaluating
    const candidateRows = await pool.query(
      `SELECT *
       FROM syllabus_textbook_mappings
       WHERE verification_status <> 'MANUALLY_VERIFIED'
         AND (
           textbook_id = $1
           OR (
             standard = $2
             AND LOWER(medium) = LOWER($3)
             AND mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW', 'FAILED')
           )
         )
       ORDER BY id ASC`,
      [textbookId, Number(tb.standard), tbMed]
    );

    let evaluated = 0;
    let mapped = 0;
    let needsReview = 0;
    let stillPending = 0;
    let failed = 0;

    for (const r of candidateRows.rows) {
      // Only re-evaluate non-linked rows if this textbook's subject is actually compatible with that syllabus row
      if (Number(r.textbook_id || 0) !== textbookId) {
        const allowed = getMappedTextbookSubjects(
          String(r.subject),
          Number(r.textbook_unit_number || 1),
          String(r.lesson_title || ''),
          Number(r.standard)
        );
        if (!isStrictTextbookSubjectCompatible(String(tb.subject || ''), allowed)) {
          continue;
        }
      }

      const bareSubj = normalizeSubjectKey(String(r.subject || ''));
      const effectiveMedium: 'English' | 'Tamil' =
        bareSubj === 'general-tamil'
          ? 'Tamil'
          : bareSubj === 'general-english'
            ? 'English'
            : normalizeMedium(r.medium);

      evaluated++;
      try {
        const packet = await this.resolveLessonMappingPacket({
          tnpscGroup: r.tnpsc_group,
          subject: r.subject,
          standard: Number(r.standard),
          medium: effectiveMedium,
          term: r.term || null,
          volume: r.volume || null,
          unitId: Number(r.textbook_unit_number || 1),
          unitTitle: r.tnpsc_unit,
          lessonId: r.syllabus_lesson_id || null,
          lessonNumber: r.lesson_number,
          lessonTitle: r.lesson_title,
          persist: true,
        });
        if (packet.mappingStatus === 'FULLY MAPPED' && packet.verified) mapped++;
        else if (packet.mappingStatus === 'NEEDS_MANUAL_REVIEW') needsReview++;
        else if (packet.mappingStatus === 'PENDING_EXTRACTION') stillPending++;
        else failed++;
      } catch {
        failed++;
      }
    }

    return { evaluated, mapped, needsReview, stillPending, failed };
  }

  /**
   * Re-evaluates all PENDING_EXTRACTION / NEEDS_MANUAL_REVIEW mappings whose textbook now has extracted pages,
   * and only retries FAILED mappings when a matching active textbook actually exists in Textbook Management.
   */
  static async reEvaluateAllPendingAgainstExtracted(options?: {
    group?: string;
    includeRetryableFailed?: boolean;
    limit?: number;
  }): Promise<{
    evaluated: number;
    mapped: number;
    needsReview: number;
    stillPending: number;
    failed: number;
  }> {
    await ensureSchemaOnce();

    // First backfill any missing syllabus_lessons rows (zero unmapped active lessons)
    if (!options?.group || options.group === 'all') {
      for (const g of ['group1', 'group2', 'group2a', 'group4'] as const) {
        await this.bulkValidateAndMap({ group: g, medium: 'all', onlyUnmapped: true, limit: 500 });
      }
    } else {
      await this.bulkValidateAndMap({ group: options.group, medium: 'all', onlyUnmapped: true, limit: 500 });
    }

    const where: string[] = [
      `m.verification_status <> 'MANUALLY_VERIFIED'`,
      options?.includeRetryableFailed
        ? `(
             (m.mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW') AND EXISTS (
               SELECT 1 FROM textbooks t
               WHERE t.deleted_at IS NULL AND t.standard = m.standard
                 AND EXISTS (SELECT 1 FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20)
             ))
             OR
             (m.mapping_status = 'FAILED' AND EXISTS (
               SELECT 1 FROM textbooks t
               WHERE t.deleted_at IS NULL AND t.standard = m.standard AND LOWER(COALESCE(t.medium, 'english')) = LOWER(m.medium)
             ))
           )`
        : `m.mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW') AND EXISTS (
             SELECT 1 FROM textbook_content tc
             JOIN textbooks t ON t.id = tc.textbook_id AND t.deleted_at IS NULL
             WHERE (t.id = m.textbook_id OR (t.standard = m.standard AND LOWER(COALESCE(t.medium, 'english')) = LOWER(m.medium)))
               AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
           )`,
    ];
    const vals: any[] = [];
    if (options?.group && options.group !== 'all') {
      vals.push(normalizeGroupId(options.group));
      where.push(`m.tnpsc_group = $${vals.length}`);
    }

    const limit = Math.min(2500, Math.max(1, Number(options?.limit || 2000)));
    const rowsRes = await pool.query(
      `SELECT m.*
       FROM syllabus_textbook_mappings m
       WHERE ${where.join(' AND ')}
       ORDER BY m.standard ASC, m.id ASC
       LIMIT $${vals.length + 1}`,
      [...vals, limit]
    );

    let mapped = 0;
    let needsReview = 0;
    let stillPending = 0;
    let failed = 0;

    for (const r of rowsRes.rows) {
      const bareSubj = normalizeSubjectKey(String(r.subject || ''));
      const effectiveMedium: 'English' | 'Tamil' =
        bareSubj === 'general-tamil'
          ? 'Tamil'
          : bareSubj === 'general-english'
            ? 'English'
            : normalizeMedium(r.medium);
      try {
        const packet = await this.resolveLessonMappingPacket({
          tnpscGroup: r.tnpsc_group,
          subject: r.subject,
          standard: Number(r.standard),
          medium: effectiveMedium,
          term: r.term || null,
          volume: r.volume || null,
          unitId: Number(r.textbook_unit_number || 1),
          unitTitle: r.tnpsc_unit,
          lessonId: r.syllabus_lesson_id || null,
          lessonNumber: r.lesson_number,
          lessonTitle: r.lesson_title,
          persist: true,
        });
        if (packet.mappingStatus === 'FULLY MAPPED' && packet.verified) mapped++;
        else if (packet.mappingStatus === 'NEEDS_MANUAL_REVIEW') needsReview++;
        else if (packet.mappingStatus === 'PENDING_EXTRACTION') stillPending++;
        else failed++;
      } catch {
        failed++;
      }
    }

    return {
      evaluated: rowsRes.rows.length,
      mapped,
      needsReview,
      stillPending,
      failed,
    };
  }

  /**
   * Resumable, duplicate-safe batch PDF extraction + indexing + lesson-mapping re-evaluation pipeline.
   * Persists durable state to `textbook_indexing_jobs` after every textbook so interrupted jobs resume safely.
   */
  static async runResumableExtractionAndRemappingBatch(options?: {
    mode?: 'blocking_first' | 'all_unextracted' | 'failed_only';
    batchSize?: number;
    concurrency?: number;
    jobId?: string;
    onlyIds?: number[];
    forceReExtract?: boolean;
    deferScanned?: boolean;
    processAllPages?: boolean;
    retryFailedMappingsAfter?: boolean;
    onProgress?: (event: {
      jobId: string;
      textbookId: number;
      bookName: string;
      index: number;
      totalInBatch: number;
      pagesProcessed: number;
      mappingsMapped: number;
      mappingsNeedsReview: number;
      error?: string;
    }) => void;
  }): Promise<{
    jobId: string;
    status: string;
    processedPdfs: number;
    succeededPdfs: number;
    failedPdfs: number;
    remainingPdfs: number;
    hasMore: boolean;
    pagesProcessed: number;
    mappingsEvaluated: number;
    mappingsCompleted: number;
    mappingsNeedsReview: number;
    mappingsFailed: number;
    errors: Array<{ textbookId: number; bookName: string; error: string }>;
    items: Array<{
      textbookId: number;
      bookName: string;
      status: string;
      pages: number;
      mappingsCompleted: number;
      mappingsNeedsReview: number;
    }>;
  }> {
    await ensureSchemaOnce();
    await ensureIndexingSchema();

    const mode = options?.mode || 'blocking_first';
    const batchSize = Math.min(200, Math.max(1, Number(options?.batchSize || 5)));
    const concurrency = Math.min(3, Math.max(1, Number(options?.concurrency || 2)));
    const processAllPages = options?.processAllPages ?? true;
    const forceReExtract = Boolean(options?.forceReExtract);
    const deferScanned = Boolean(options?.deferScanned);

    // Reuse interrupted job if requested or create durable job record
    const jobId = options?.jobId || `extmap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const whereClauses: string[] = ['t.deleted_at IS NULL'];
    const qVals: any[] = [];
    if (Array.isArray(options?.onlyIds) && options!.onlyIds!.length > 0) {
      qVals.push(options!.onlyIds!.map(Number));
      whereClauses.push(`t.id = ANY($${qVals.length}::int[])`);
    } else if (mode === 'failed_only') {
      whereClauses.push(`COALESCE(t.extraction_status, 'PENDING') = 'FAILED'`);
    } else if (!forceReExtract) {
      whereClauses.push(`(
        NOT EXISTS (
          SELECT 1 FROM textbook_content tc
          WHERE tc.textbook_id = t.id
            AND COALESCE(tc.extraction_status, 'completed') = 'completed'
            AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
        )
        OR COALESCE(t.extraction_status, '') = 'PROCESSING'
        OR EXISTS (SELECT 1 FROM pdf_extractions pe WHERE pe.textbook_id = t.id AND pe.extraction_status = 'PROCESSING')
      ) AND COALESCE(t.extraction_status, 'PENDING') <> 'FAILED'`);
      if (deferScanned) {
        whereClauses.push(`COALESCE((SELECT pe.pdf_type FROM pdf_extractions pe WHERE pe.textbook_id = t.id ORDER BY pe.id DESC LIMIT 1), t.pdf_type, '') <> 'SCANNED'`);
      }
    }

    const candidatesRes = await pool.query(
      `SELECT t.id, t.book_name, t.standard, t.subject, t.medium, t.term, t.pdf_type,
              t.google_drive_file_id, t.file_path,
              (SELECT COUNT(*)::int FROM syllabus_textbook_mappings m
               WHERE m.textbook_id = t.id AND m.mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW')) AS blocking_cnt,
              COALESCE((SELECT pe.pdf_type FROM pdf_extractions pe WHERE pe.textbook_id = t.id ORDER BY pe.id DESC LIMIT 1), t.pdf_type) AS known_pdf_type
       FROM textbooks t
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY
         CASE WHEN COALESCE((SELECT pe.pdf_type FROM pdf_extractions pe WHERE pe.textbook_id = t.id ORDER BY pe.id DESC LIMIT 1), t.pdf_type) = 'SCANNED' THEN 1 ELSE 0 END ASC,
         blocking_cnt DESC,
         t.standard ASC,
         t.id ASC`,
      qVals
    );

    const allRemainingRows = candidatesRes.rows;
    const batchRows = allRemainingRows.slice(0, batchSize);

    await pool.query(
      `INSERT INTO textbook_indexing_jobs (job_id, job_type, status, total_items, cursor_textbook_id, filters, summary)
       VALUES ($1, 'pdf_extract_and_remap', 'PROCESSING', $2, 0, $3::jsonb, $4::jsonb)
       ON CONFLICT (job_id) DO UPDATE SET
         status = 'PROCESSING',
         total_items = GREATEST(textbook_indexing_jobs.total_items, $2),
         updated_at = CURRENT_TIMESTAMP`,
      [
        jobId,
        allRemainingRows.length,
        JSON.stringify({ mode, batchSize, concurrency }),
        JSON.stringify({ remainingPdfs: allRemainingRows.length }),
      ]
    );

    let succeededPdfs = 0;
    let failedPdfs = 0;
    let pagesProcessed = 0;
    let mappingsEvaluated = 0;
    let mappingsCompleted = 0;
    let mappingsNeedsReview = 0;
    let mappingsFailed = 0;
    const errors: Array<{ textbookId: number; bookName: string; error: string }> = [];
    const items: Array<{
      textbookId: number;
      bookName: string;
      status: string;
      pages: number;
      mappingsCompleted: number;
      mappingsNeedsReview: number;
    }> = [];

    let nextIdx = 0;
    const worker = async () => {
      while (nextIdx < batchRows.length) {
        const idx = nextIdx++;
        const tb = batchRows[idx];
        const tbId = Number(tb.id);
        const bookName = String(tb.book_name || `Textbook #${tbId}`);
        try {
          const ext = await processAutomaticPdfExtraction({
            textbookId: tbId,
            forceReExtract,
            deferScanned,
            processAllPages,
          });

          if (deferScanned && ext.inProgress && ext.pdfType === 'SCANNED') {
            items.push({
              textbookId: tbId,
              bookName,
              status: 'DEFERRED_SCANNED',
              pages: 0,
              mappingsCompleted: 0,
              mappingsNeedsReview: 0,
            });
            options?.onProgress?.({
              jobId,
              textbookId: tbId,
              bookName,
              index: idx + 1,
              totalInBatch: batchRows.length,
              pagesProcessed: 0,
              mappingsMapped: 0,
              mappingsNeedsReview: 0,
            });
            continue;
          }

          let tbPages = ext.extractedPagesCount;
          if (!ext.success && tbPages === 0) {
            throw new Error(ext.errorMessage || 'PDF extraction returned 0 pages.');
          }

          await indexTextbookPages(tbId);
          const remap = await this.reEvaluateMappingsForTextbook(tbId);

          succeededPdfs++;
          pagesProcessed += tbPages;
          mappingsEvaluated += remap.evaluated;
          mappingsCompleted += remap.mapped;
          mappingsNeedsReview += remap.needsReview;
          mappingsFailed += remap.failed;

          items.push({
            textbookId: tbId,
            bookName,
            status: ext.inProgress ? 'PARTIALLY_COMPLETED' : ext.status,
            pages: tbPages,
            mappingsCompleted: remap.mapped,
            mappingsNeedsReview: remap.needsReview,
          });

          await pool.query(
            `UPDATE textbook_indexing_jobs
             SET processed_items = processed_items + 1,
                 succeeded_items = succeeded_items + 1,
                 cursor_textbook_id = $2::int,
                 summary = COALESCE(summary, '{}'::jsonb) || jsonb_build_object(
                   'currentTextbookId', $2::int,
                   'currentBookName', $3::text,
                   'pagesProcessed', COALESCE((summary->>'pagesProcessed')::int, 0) + $4::int,
                   'mappingsCompleted', COALESCE((summary->>'mappingsCompleted')::int, 0) + $5::int,
                   'mappingsNeedsReview', COALESCE((summary->>'mappingsNeedsReview')::int, 0) + $6::int
                 ),
                 updated_at = CURRENT_TIMESTAMP
             WHERE job_id = $1::varchar`,
            [jobId, tbId, bookName, tbPages, remap.mapped, remap.needsReview]
          );

          options?.onProgress?.({
            jobId,
            textbookId: tbId,
            bookName,
            index: idx + 1,
            totalInBatch: batchRows.length,
            pagesProcessed: tbPages,
            mappingsMapped: remap.mapped,
            mappingsNeedsReview: remap.needsReview,
          });
        } catch (err: any) {
          failedPdfs++;
          const msg = err?.message || 'PDF extraction failed.';
          errors.push({ textbookId: tbId, bookName, error: msg });
          items.push({
            textbookId: tbId,
            bookName,
            status: 'FAILED',
            pages: 0,
            mappingsCompleted: 0,
            mappingsNeedsReview: 0,
          });

          await pool
            .query(
              `UPDATE textbooks SET extraction_status = 'FAILED', extraction_error = $2::text, error_message = $2::text, updated_at = CURRENT_TIMESTAMP WHERE id = $1::int`,
              [tbId, msg]
            )
            .catch(() => {});

          await pool.query(
            `UPDATE textbook_indexing_jobs
             SET processed_items = processed_items + 1,
                 failed_items = failed_items + 1,
                 cursor_textbook_id = $2::int,
                 error_logs = COALESCE(error_logs, '[]'::jsonb) || jsonb_build_array(
                   jsonb_build_object('textbookId', $2::int, 'bookName', $3::text, 'error', $4::text, 'at', CURRENT_TIMESTAMP)
                 ),
                 updated_at = CURRENT_TIMESTAMP
             WHERE job_id = $1::varchar`,
            [jobId, tbId, bookName, msg]
          );

          options?.onProgress?.({
            jobId,
            textbookId: tbId,
            bookName,
            index: idx + 1,
            totalInBatch: batchRows.length,
            pagesProcessed: 0,
            mappingsMapped: 0,
            mappingsNeedsReview: 0,
            error: msg,
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, Math.max(1, batchRows.length)) }, () => worker())
    );

    if (options?.retryFailedMappingsAfter) {
      const reEval = await this.reEvaluateAllPendingAgainstExtracted({ includeRetryableFailed: true });
      mappingsEvaluated += reEval.evaluated;
      mappingsCompleted += reEval.mapped;
      mappingsNeedsReview += reEval.needsReview;
    }

    const remRes = await pool.query(`
      SELECT COUNT(*)::int AS cnt
      FROM textbooks t
      WHERE t.deleted_at IS NULL
        AND COALESCE(t.extraction_status, 'PENDING') <> 'FAILED'
        ${deferScanned ? `AND COALESCE((SELECT pe.pdf_type FROM pdf_extractions pe WHERE pe.textbook_id = t.id ORDER BY pe.id DESC LIMIT 1), t.pdf_type, '') <> 'SCANNED'` : ''}
        AND (
          NOT EXISTS (
            SELECT 1 FROM textbook_content tc
            WHERE tc.textbook_id = t.id
              AND COALESCE(tc.extraction_status, 'completed') = 'completed'
              AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20
          )
          OR COALESCE(t.extraction_status, '') = 'PROCESSING'
          OR EXISTS (SELECT 1 FROM pdf_extractions pe WHERE pe.textbook_id = t.id AND pe.extraction_status = 'PROCESSING')
        )
    `);
    const remainingPdfs = Number(remRes.rows[0]?.cnt || 0);
    const hasMore = remainingPdfs > 0 && batchRows.length > 0;
    const finalStatus = hasMore ? 'PROCESSING' : failedPdfs > 0 ? 'PARTIALLY_COMPLETED' : 'COMPLETED';

    await pool.query(
      `UPDATE textbook_indexing_jobs
       SET status = $2::varchar,
           summary = COALESCE(summary, '{}'::jsonb) || jsonb_build_object('remainingPdfs', $3::int),
           completed_at = CASE WHEN $2::varchar IN ('COMPLETED', 'PARTIALLY_COMPLETED') THEN CURRENT_TIMESTAMP ELSE completed_at END,
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1::varchar`,
      [jobId, finalStatus, remainingPdfs]
    );

    return {
      jobId,
      status: finalStatus,
      processedPdfs: batchRows.length,
      succeededPdfs,
      failedPdfs,
      remainingPdfs,
      hasMore,
      pagesProcessed,
      mappingsEvaluated,
      mappingsCompleted,
      mappingsNeedsReview,
      mappingsFailed,
      errors,
      items,
    };
  }
}
