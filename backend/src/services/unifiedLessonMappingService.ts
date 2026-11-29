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

import pool from '../db';
import { getMappedTextbookSubjects, normalizeSubjectKey } from './mcqCascadeService';
import { extractBilingualKeywords } from './textbookIndexingService';
import { normalizeTamilPdfText } from './pdfProcessor';
import { ensureSyllabusMappingSchema } from './syllabusMappingSchema';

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
  aiSuggested: number;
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
       AND (subject_id = $3 OR LOWER(COALESCE(subject_name, '')) LIKE '%' || $4 || '%')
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

  // Query syllabus_lessons for this group, standard, and subject
  const lessonCandidatesRes = await pool.query(
    `SELECT l.id, l.unit_id, l.lesson_number, l.title, l.term, l.textbook_id, l.matched_topics
     FROM syllabus_lessons l
     WHERE l.exam_id = ANY($1::text[])
       AND l.standard_number = $2
       AND (l.subject_id = $3 OR $3 = '')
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

  const mappedSubjects = getMappedTextbookSubjects(params.subject, params.unitId, params.lessonTitle).map((s) =>
    s.toLowerCase()
  );
  const tbSubj = String(tb.subject || '').toLowerCase();
  const subjectOk =
    tbSubj === params.subject.toLowerCase() ||
    mappedSubjects.some((ms) => tbSubj === ms || tbSubj.includes(ms) || ms.includes(tbSubj));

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
  const mappedSubjects = getMappedTextbookSubjects(params.subject, params.unitId, params.lessonTitle);
  const subjectPatterns = Array.from(
    new Set([params.subject.toLowerCase(), ...mappedSubjects.map((s) => s.toLowerCase())])
  );

  const vals: any[] = [params.standard, params.medium.toLowerCase()];
  const subjectClauses = subjectPatterns.map((pat) => {
    vals.push(pat);
    const idx = vals.length;
    return `(LOWER(t.subject) = $${idx} OR LOWER(t.subject) LIKE '%' || $${idx} || '%')`;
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

  // Strategy A1: Exact lesson_id match
  if (params.lessonId) {
    const byId = rows.filter((r: any) => String(r.lesson_id || '') === String(params.lessonId));
    if (byId.length > 0) {
      return {
        matchedPages: byId.map((r: any) => Number(r.page_number)),
        strategy: 'exact',
        similarityScore: 100,
        candidateMatches: [],
        ambiguous: false,
      };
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

  // Strategy B: Normalized title match
  const byNormalized = rows.filter((r: any) => {
    const normRow = normalizeLessonTitle(String(r.lesson_title || ''));
    return Boolean(normRow && normTarget && (normRow === normTarget || normRow.includes(normTarget) || normTarget.includes(normRow)));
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

  // Strategy D: Semantic bilingual keyword verification against actual textbook_content
  const keywords = Array.from(
    new Set([
      ...extractBilingualKeywords(`${params.lessonTitle} ${params.topics.join(' ')}`),
      ...tokenizeTitle(normTarget).filter((w) => w.length >= 4),
    ])
  ).slice(0, 20);

  if (keywords.length > 0) {
    const scoredPages = rows
      .map((r: any) => {
        const normContent = normalizeTamilPdfText(String(r.content || '')).toLowerCase();
        let keywordHits = 0;
        for (const kw of keywords) {
          if (kw && normContent.includes(kw.toLowerCase())) keywordHits += 1;
        }
        const unitBonus = keywordHits >= 2 && Number(r.unit_id) === Number(params.unitId) ? 2 : 0;
        return { pageNumber: Number(r.page_number), keywordHits, hits: keywordHits + unitBonus };
      })
      .filter((s) => s.keywordHits >= 2)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 18)
      .sort((a, b) => a.pageNumber - b.pageNumber);

    if (scoredPages.length > 0) {
      const avgHits = scoredPages.reduce((sum, p) => sum + p.hits, 0) / scoredPages.length;
      const semanticScore = Math.min(92, Math.max(68, Math.round(58 + avgHits * 7)));
      return {
        matchedPages: scoredPages.map((p) => p.pageNumber),
        strategy: 'semantic',
        similarityScore: semanticScore,
        candidateMatches: [],
        ambiguous: false,
      };
    }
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
    const medium = normalizeMedium(req.medium);
    const subjectId = normalizeSubjectKey(req.subjectId || req.subject);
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
        const pages: number[] = Array.isArray(row.matched_pages)
          ? row.matched_pages.map(Number).filter(Number.isFinite)
          : [];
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
          sourcePageStart: row.source_page_start ? Number(row.source_page_start) : pages[0] || null,
          sourcePageEnd: row.source_page_end ? Number(row.source_page_end) : pages[pages.length - 1] || null,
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

    for (const tb of candidates) {
      if (Number(tb.content_rows || 0) === 0) continue;
      const match = await matchLessonInTextbookContent({
        textbook: tb,
        lessonId: syllabus.syllabusLessonId,
        lessonTitle: syllabus.canonicalLessonTitle,
        unitId: req.unitId,
        topics: effectiveTopics,
      });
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
      // Ambiguous fuzzy match — do NOT auto-approve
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
        matchStrategy: 'fuzzy',
        similarityScore: bestMatchResult.similarityScore,
        mappingStatus: 'NEEDS_MANUAL_REVIEW',
        verificationStatus: 'PENDING_REVIEW',
        requiresAutoExtraction: false,
        verified: false,
        candidateMatches: bestMatchResult.candidateMatches,
        explanation: `Ambiguous fuzzy match (${bestMatchResult.similarityScore}%) for "${syllabus.canonicalLessonTitle}" in Textbook #${chosenTextbook.id}. Manual admin review required before approval.`,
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

    const res = await pool.query(
      `INSERT INTO syllabus_textbook_mappings (
         tnpsc_group, subject, tnpsc_unit, standard, medium, term, volume,
         syllabus_unit_id, syllabus_lesson_id, textbook_id,
         textbook_unit_number, textbook_unit_title,
         lesson_number, lesson_title, matched_topics,
         syllabus_reference, textbook_page_reference,
         source_page_start, source_page_end, matched_pages,
         match_strategy, similarity_score, candidate_matches,
         mapping_status, verification_status, review_notes, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10,
         $11, $12,
         $13, $14, $15::jsonb,
         $16, $17,
         $18, $19, $20::jsonb,
         $21, $22, $23::jsonb,
         $24, $25, $26, CURRENT_TIMESTAMP
       )
       ON CONFLICT (tnpsc_group, subject, tnpsc_unit, standard, medium, lesson_number, lesson_title)
       DO UPDATE SET
         term = COALESCE(EXCLUDED.term, syllabus_textbook_mappings.term),
         volume = COALESCE(EXCLUDED.volume, syllabus_textbook_mappings.volume),
         syllabus_unit_id = COALESCE(EXCLUDED.syllabus_unit_id, syllabus_textbook_mappings.syllabus_unit_id),
         syllabus_lesson_id = COALESCE(EXCLUDED.syllabus_lesson_id, syllabus_textbook_mappings.syllabus_lesson_id),
         textbook_id = COALESCE(EXCLUDED.textbook_id, syllabus_textbook_mappings.textbook_id),
         matched_topics = EXCLUDED.matched_topics,
         textbook_page_reference = COALESCE(EXCLUDED.textbook_page_reference, syllabus_textbook_mappings.textbook_page_reference),
         source_page_start = COALESCE(EXCLUDED.source_page_start, syllabus_textbook_mappings.source_page_start),
         source_page_end = COALESCE(EXCLUDED.source_page_end, syllabus_textbook_mappings.source_page_end),
         matched_pages = CASE WHEN jsonb_array_length(EXCLUDED.matched_pages) > 0 THEN EXCLUDED.matched_pages ELSE syllabus_textbook_mappings.matched_pages END,
         match_strategy = EXCLUDED.match_strategy,
         similarity_score = EXCLUDED.similarity_score,
         candidate_matches = EXCLUDED.candidate_matches,
         mapping_status = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN syllabus_textbook_mappings.mapping_status ELSE EXCLUDED.mapping_status END,
         verification_status = CASE WHEN syllabus_textbook_mappings.verification_status = 'MANUALLY_VERIFIED' THEN 'MANUALLY_VERIFIED' ELSE EXCLUDED.verification_status END,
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
        packet.explanation,
      ]
    );

    // Sync verified textbook_id & page range back to syllabus_lessons (preserving existing lesson data)
    if (packet.syllabusLessonId && packet.textbookId && (packet.verified || packet.requiresAutoExtraction)) {
      await pool
        .query(
          `UPDATE syllabus_lessons
           SET textbook_id = COALESCE(textbook_id, $1),
               source_page_start = COALESCE($2, source_page_start),
               source_page_end = COALESCE($3, source_page_end),
               textbook_page_reference = COALESCE($4, textbook_page_reference),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $5`,
          [
            packet.textbookId,
            packet.sourcePageStart,
            packet.sourcePageEnd,
            packet.textbookPageReference,
            packet.syllabusLessonId,
          ]
        )
        .catch(() => {});
    }

    return Number(res.rows[0].id);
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
    const groupWhereMappings = groupFilter ? `WHERE tnpsc_group = $1` : '';
    const params = groupFilter ? [groupFilter] : [];

    const [topicsRes, lessonsRes, mapAggRes, byGroupRes] = await Promise.all([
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
        `SELECT
           COUNT(*)::int AS total_mappings,
           COUNT(*) FILTER (WHERE mapping_status = 'FULLY MAPPED' OR verification_status IN ('VERIFIED', 'MANUALLY_VERIFIED'))::int AS successfully_mapped,
           COUNT(*) FILTER (WHERE verification_status IN ('PENDING_REVIEW') OR mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW'))::int AS pending_mappings,
           COUNT(*) FILTER (WHERE mapping_status = 'FAILED' OR verification_status IN ('FAILED', 'REJECTED'))::int AS failed_mappings,
           COUNT(*) FILTER (WHERE verification_status = 'MANUALLY_VERIFIED')::int AS manually_verified,
           COUNT(*) FILTER (WHERE verification_status = 'AI_SUGGESTED')::int AS ai_suggested
         FROM syllabus_textbook_mappings
         ${groupWhereMappings}`,
        params
      ),
      pool.query(
        `SELECT
           tnpsc_group,
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE mapping_status = 'FULLY MAPPED' OR verification_status IN ('VERIFIED', 'MANUALLY_VERIFIED'))::int AS mapped,
           COUNT(*) FILTER (WHERE verification_status = 'PENDING_REVIEW' OR mapping_status IN ('PENDING_EXTRACTION', 'NEEDS_MANUAL_REVIEW'))::int AS pending,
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
      aiSuggested: Number(agg.ai_suggested || 0),
      byGroup,
    };
  }

  /**
   * Bulk-validates & maps syllabus lessons across any Group, Subject, Standard, and Medium.
   */
  static async bulkValidateAndMap(params: {
    group?: string;
    subject?: string;
    standard?: number;
    medium?: 'English' | 'Tamil';
    limit?: number;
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
      vals.push(normalizeGroupId(params.group));
      where.push(`l.exam_id = $${vals.length}`);
    }
    if (params.subject && params.subject !== 'all') {
      vals.push(normalizeSubjectKey(params.subject));
      where.push(`l.subject_id = $${vals.length}`);
    }
    if (params.standard && Number.isInteger(Number(params.standard))) {
      vals.push(Number(params.standard));
      where.push(`l.standard_number = $${vals.length}`);
    }

    const limit = Math.min(150, Math.max(1, Number(params.limit || 50)));
    const lessonsRes = await pool.query(
      `SELECT l.id, l.exam_id, l.subject_id, l.standard_number, l.lesson_number, l.title, l.term,
              u.unit_number, u.title AS unit_title, s.name AS subject_name
       FROM syllabus_lessons l
       JOIN syllabus_units u ON u.id = l.unit_id
       LEFT JOIN syllabus_subjects s ON s.id = l.subject_id AND s.exam_id = l.exam_id
       WHERE ${where.join(' AND ')}
       ORDER BY l.exam_id, l.standard_number, u.unit_number, l.display_order ASC
       LIMIT $${vals.length + 1}`,
      [...vals, limit]
    );

    const medium = normalizeMedium(params.medium || 'English');
    let mapped = 0;
    let pending = 0;
    let failed = 0;

    for (const row of lessonsRes.rows) {
      try {
        const packet = await this.resolveLessonMappingPacket({
          tnpscGroup: row.exam_id,
          subject: row.subject_name || row.subject_id,
          subjectId: row.subject_id,
          standard: Number(row.standard_number),
          medium,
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
   * Re-runs all FAILED or PENDING_REVIEW mappings matching optional filters.
   */
  static async rerunFailedMappings(params: {
    group?: string;
    standard?: number;
    limit?: number;
  }): Promise<{ rerun: number; resolved: number; stillFailed: number }> {
    await ensureSchemaOnce();

    const where: string[] = [`(mapping_status IN ('FAILED', 'NEEDS_MANUAL_REVIEW', 'PENDING_EXTRACTION') OR verification_status IN ('FAILED', 'PENDING_REVIEW'))`];
    const vals: any[] = [];
    if (params.group && params.group !== 'all') {
      vals.push(normalizeGroupId(params.group));
      where.push(`tnpsc_group = $${vals.length}`);
    }
    if (params.standard && Number.isInteger(Number(params.standard))) {
      vals.push(Number(params.standard));
      where.push(`standard = $${vals.length}`);
    }

    const limit = Math.min(100, Math.max(1, Number(params.limit || 50)));
    const rowsRes = await pool.query(
      `SELECT * FROM syllabus_textbook_mappings WHERE ${where.join(' AND ')} ORDER BY updated_at ASC LIMIT $${vals.length + 1}`,
      [...vals, limit]
    );

    let resolved = 0;
    let stillFailed = 0;
    for (const r of rowsRes.rows) {
      try {
        const packet = await this.resolveLessonMappingPacket({
          tnpscGroup: r.tnpsc_group,
          subject: r.subject,
          standard: Number(r.standard),
          medium: normalizeMedium(r.medium),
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
        else stillFailed++;
      } catch {
        stillFailed++;
      }
    }

    return { rerun: rowsRes.rows.length, resolved, stillFailed };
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
    const pageRef =
      startPage && endPage
        ? `${tbCheck.textbook.book_name} • ${startPage === endPage ? `Page ${startPage}` : `Pages ${startPage}–${endPage}`}`
        : row.textbook_page_reference || tbCheck.textbook.book_name;

    const updated = await pool.query(
      `UPDATE syllabus_textbook_mappings
       SET textbook_id = $1,
           source_page_start = $2,
           source_page_end = $3,
           textbook_page_reference = $4,
           mapping_status = 'FULLY MAPPED',
           verification_status = 'MANUALLY_VERIFIED',
           review_notes = COALESCE($5, review_notes),
           reviewed_by = $6,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $7
       RETURNING *`,
      [finalTextbookId, startPage, endPage, pageRef, overrides?.reviewNotes || null, adminUser, mappingId]
    );

    return updated.rows[0];
  }

  /**
   * Rejects a lesson mapping and records reviewer notes.
   */
  static async rejectMapping(mappingId: number, adminUser: string, reviewNotes?: string): Promise<any> {
    await ensureSchemaOnce();
    const updated = await pool.query(
      `UPDATE syllabus_textbook_mappings
       SET mapping_status = 'NEEDS_MANUAL_REVIEW',
           verification_status = 'REJECTED',
           review_notes = COALESCE($1, 'Rejected by administrator for manual remapping.'),
           reviewed_by = $2,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3
       RETURNING *`,
      [reviewNotes || null, adminUser, mappingId]
    );
    if (updated.rows.length === 0) throw new Error(`Lesson mapping #${mappingId} not found.`);
    return updated.rows[0];
  }
}
