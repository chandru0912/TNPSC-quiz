/**
 * Stage 2–6 Integrity, Subject Consistency & Repair Service
 *
 * Ensures:
 * 1. Canonical TNPSC unit/subject integrity across Group 1, 2, 2A, and 4 (`syllabus_units`, `syllabus_lessons`).
 * 2. Strict Science vs Social Science vs Mathematics vs Language textbook isolation (zero cross-subject leakage).
 * 3. Safe repair of orphaned / cross-subject `syllabus_lessons` & `syllabus_textbook_mappings` and mislabeled mediums.
 */

import pool from '../db';
import { getMappedTextbookSubjects, normalizeSubjectKey } from './mcqCascadeService';

export type SubjectDomain =
  | 'science'
  | 'social'
  | 'mathematics'
  | 'tamil'
  | 'english'
  | 'general';

const SCIENCE_SUBJECT_TOKENS = new Set([
  'science',
  'general science',
  'physics',
  'chemistry',
  'biology',
  'botany',
  'zoology',
  'bio botany',
  'bio zoology',
]);

const SOCIAL_SUBJECT_TOKENS = new Set([
  'social science',
  'history',
  'geography',
  'civics',
  'polity',
  'political science',
  'economics',
  'economy',
  'commerce',
  'ethics',
  'indian culture',
  'development administration',
  'indian national movement',
  'current affairs',
]);

const MATH_SUBJECT_TOKENS = new Set([
  'mathematics',
  'maths',
  'math',
  'aptitude',
  'mental ability',
]);

/**
 * Classifies a textbook subject or mapped subject token into a non-overlapping domain.
 * Critically prevents "social science" or "political science" from matching "science"!
 */
export function classifySubjectDomain(rawSubject: string): SubjectDomain {
  const s = String(rawSubject || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!s) return 'general';
  if (s.includes('social') || SOCIAL_SUBJECT_TOKENS.has(s) || /\b(history|geography|civics|polity|political|econom|ethics|commerce)\b/.test(s)) {
    return 'social';
  }
  if (SCIENCE_SUBJECT_TOKENS.has(s) || /\b(general science|science|physics|chemistry|biology|botany|zoology)\b/.test(s)) {
    return 'science';
  }
  if (MATH_SUBJECT_TOKENS.has(s) || /\b(math|aptitude|reasoning|mental ability)\b/.test(s)) {
    return 'mathematics';
  }
  if (s.includes('tamil')) return 'tamil';
  if (s.includes('english')) return 'english';
  return 'general';
}

/**
 * Strict textbook subject compatibility check:
 * Never matches "Social Science" or "Political Science" against "Science"!
 */
export function isStrictTextbookSubjectCompatible(
  textbookSubject: string,
  allowedMappedSubjects: string[]
): boolean {
  const tbNorm = String(textbookSubject || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!tbNorm) return false;
  const tbDomain = classifySubjectDomain(tbNorm);

  const allowedNorms = allowedMappedSubjects
    .map((m) => String(m || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '))
    .filter(Boolean);

  if (allowedNorms.length === 0) return false;
  const allowedDomains = new Set(allowedNorms.map(classifySubjectDomain));

  // Hard cross-domain block: Science must never accept Social Science or Language or Maths, and vice versa.
  if (tbDomain !== 'general' && !allowedDomains.has(tbDomain)) {
    return false;
  }

  for (const ms of allowedNorms) {
    if (tbNorm === ms) return true;
    // Domain match within strict sub-domain
    const msDomain = classifySubjectDomain(ms);
    if (tbDomain === msDomain && tbDomain !== 'general') {
      // Allow Physics/Chemistry/Botany/Zoology when General Science or exact branch is requested
      if (tbDomain === 'science') {
        if (ms === 'science' || ms === 'general science') return true;
        if (tbNorm === 'science' || tbNorm === 'general science') return true;
        // Both are specialized branches (e.g. physics vs botany) -> require exact/same branch
        if (tbNorm.includes(ms) || ms.includes(tbNorm)) return true;
      } else if (tbDomain === 'social') {
        if (ms === 'social science' || tbNorm === 'social science') return true;
        if (tbNorm.includes(ms) || ms.includes(tbNorm)) return true;
      } else {
        return true;
      }
    }
  }

  return false;
}

/**
 * Infers the expected Samacheer domain for a syllabus request or lesson record.
 */
export function inferExpectedLessonDomain(params: {
  subject: string;
  unitId: number;
  lessonTitle: string;
}): SubjectDomain {
  const mapped = getMappedTextbookSubjects(params.subject, params.unitId, params.lessonTitle);
  const domains = mapped.map(classifySubjectDomain).filter((d) => d !== 'general');
  return domains[0] || 'general';
}

export interface IntegrityRepairSummary {
  repairedUnitsCount: number;
  repairedMediumsCount: number;
  clearedOrphanedLessonsCount: number;
  clearedCrossSubjectLessonsCount: number;
  clearedCrossSubjectMappingsCount: number;
  dedupedLessonsCount: number;
}

/**
 * Safely repairs known corrupted syllabus_units names, mislabeled textbook mediums,
 * orphaned textbook links, duplicate lesson rows, and cross-subject poisoned mappings in PostgreSQL.
 * Completely idempotent and non-destructive to valid content/questions.
 */
export async function repairStage2To6IntegrityData(): Promise<IntegrityRepairSummary> {
  const summary: IntegrityRepairSummary = {
    repairedUnitsCount: 0,
    repairedMediumsCount: 0,
    clearedOrphanedLessonsCount: 0,
    clearedCrossSubjectLessonsCount: 0,
    clearedCrossSubjectMappingsCount: 0,
    dedupedLessonsCount: 0,
  };

  // 1. Repair corrupted General Studies syllabus_units titles across Group 1 & Group 2
  const unitFixes: Array<{ id: number; title: string; subjectName: string }> = [
    { id: 289, title: 'General Science', subjectName: 'General Science' },
    { id: 290, title: 'Geography of India', subjectName: 'Geography of India' },
    {
      id: 294,
      title: 'History, Culture, Heritage, and Socio-Political Movements in Tamil Nadu',
      subjectName: 'History, Culture, Heritage, and Socio-Political Movements in Tamil Nadu',
    },
    { id: 322, title: 'General Science', subjectName: 'General Science' },
    { id: 323, title: 'Geography of India', subjectName: 'Geography of India' },
    {
      id: 324,
      title: 'History, Culture of India & National Movement',
      subjectName: 'History, Culture of India & National Movement',
    },
    { id: 325, title: 'Indian Polity', subjectName: 'Indian Polity' },
    {
      id: 326,
      title: 'Indian Economy & Development Administration in Tamil Nadu',
      subjectName: 'Indian Economy & Development Administration in Tamil Nadu',
    },
    {
      id: 327,
      title: 'History, Culture, Heritage & Socio-Political Movements in TN',
      subjectName: 'History, Culture, Heritage & Socio-Political Movements in TN',
    },
    { id: 30, title: 'சொல்லகராதி', subjectName: 'சொல்லகராதி' },
    { id: 32, title: 'கலைச் சொற்கள்', subjectName: 'கலைச் சொற்கள்' },
    { id: 16, title: 'வாசித்தல் – புரிந்து கொள்ளும் திறன்', subjectName: 'வாசித்தல் – புரிந்து கொள்ளும் திறன்' },
    { id: 17, title: 'எளிய மொழிபெயர்ப்பு', subjectName: 'எளிய மொழிபெயர்ப்பு' },
    {
      id: 33,
      title: 'இலக்கியம், தமிழ் அறிஞர்களும், தமிழ்த்தொண்டும்',
      subjectName: 'இலக்கியம், தமிழ் அறிஞர்களும், தமிழ்த்தொண்டும்',
    },
  ];

  for (const fix of unitFixes) {
    const r = await pool.query(
      `UPDATE syllabus_units
       SET title = $2, subject_name = $3, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND (title IS DISTINCT FROM $2 OR subject_name IS DISTINCT FROM $3)`,
      [fix.id, fix.title, fix.subjectName]
    );
    summary.repairedUnitsCount += r.rowCount || 0;
  }

  // 2. Fix mislabeled Tamil-medium textbooks (Class 7 Tamil Mathematics/Science/Social Science labeled English)
  const medFix = await pool.query(`
    UPDATE textbooks
    SET medium = 'Tamil', updated_at = CURRENT_TIMESTAMP
    WHERE deleted_at IS NULL
      AND LOWER(medium) = 'english'
      AND LOWER(subject) IN ('mathematics', 'science', 'social science')
      AND LOWER(book_name) LIKE '%tamil%'
      AND LOWER(book_name) NOT LIKE '%english%'
      AND LOWER(book_name) NOT LIKE '%tamil nadu%'
  `);
  summary.repairedMediumsCount = medFix.rowCount || 0;

  // 3. Deactivate redundant duplicate Group 2 Std 8 Tamil lessons (keep canonical dotted form `group2-group2-...`)
  const dupRes = await pool.query(`
    UPDATE syllabus_lessons sl
    SET is_active = false, updated_at = CURRENT_TIMESTAMP
    WHERE sl.exam_id = 'group2'
      AND sl.subject_id = 'general-tamil'
      AND sl.standard_number = 8
      AND sl.is_active = true
      AND sl.id LIKE 'group2-general-tamil-u%-s8-%'
      AND EXISTS (
        SELECT 1 FROM syllabus_lessons sl2
        WHERE sl2.exam_id = sl.exam_id
          AND sl2.subject_id = sl.subject_id
          AND sl2.standard_number = sl.standard_number
          AND sl2.is_active = true
          AND LOWER(TRIM(sl2.title)) = LOWER(TRIM(sl.title))
          AND sl2.id <> sl.id
      )
  `);
  summary.dedupedLessonsCount = dupRes.rowCount || 0;

  // 4. Clear orphaned textbook_id links on syllabus_lessons pointing to deleted/missing textbooks
  const orphanRes = await pool.query(`
    UPDATE syllabus_lessons l
    SET textbook_id = NULL,
        source_page_start = NULL,
        source_page_end = NULL,
        textbook_title = NULL,
        textbook_page_reference = NULL,
        mapping_status = 'PENDING',
        verification_status = 'PENDING_REVIEW',
        updated_at = CURRENT_TIMESTAMP
    WHERE l.textbook_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM textbooks t WHERE t.id = l.textbook_id AND t.deleted_at IS NULL
      )
  `);
  summary.clearedOrphanedLessonsCount = orphanRes.rowCount || 0;

  // 5. Inspect and clear cross-subject poisoned links in syllabus_lessons
  const linkedLessons = await pool.query(`
    SELECT l.id, l.subject_id, l.title, su.unit_number, t.id AS tb_id, t.subject AS tb_subject
    FROM syllabus_lessons l
    LEFT JOIN syllabus_units su ON su.id = l.unit_id
    JOIN textbooks t ON t.id = l.textbook_id AND t.deleted_at IS NULL
    WHERE l.textbook_id IS NOT NULL
  `);

  const badLessonIds: string[] = [];
  for (const row of linkedLessons.rows) {
    const subjClean = normalizeSubjectKey(String(row.subject_id || '').replace(/^group(?:1|2a|2|4)-/i, ''));
    const unitNum = Number(row.unit_number || 1);
    const allowed = getMappedTextbookSubjects(subjClean || 'general-studies', unitNum, String(row.title || ''));
    if (!isStrictTextbookSubjectCompatible(String(row.tb_subject || ''), allowed)) {
      badLessonIds.push(String(row.id));
    }
  }

  if (badLessonIds.length > 0) {
    const clrRes = await pool.query(
      `UPDATE syllabus_lessons
       SET textbook_id = NULL,
           source_page_start = NULL,
           source_page_end = NULL,
           textbook_title = NULL,
           textbook_page_reference = NULL,
           mapping_status = 'PENDING',
           verification_status = 'PENDING_REVIEW',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ANY($1::text[])`,
      [badLessonIds]
    );
    summary.clearedCrossSubjectLessonsCount = clrRes.rowCount || 0;
  }

  // 6. Inspect and clear cross-subject or orphaned rows in syllabus_textbook_mappings
  const stmRes = await pool.query(`
    SELECT m.id, m.subject, m.standard, m.syllabus_unit_id, m.textbook_unit_number,
           su.unit_number AS su_unit_num,
           m.lesson_title, m.textbook_id, m.matched_pages, m.mapping_status,
           t.id AS tb_exists_id, t.subject AS tb_subject, t.deleted_at AS tb_deleted
    FROM syllabus_textbook_mappings m
    LEFT JOIN syllabus_units su ON su.id = m.syllabus_unit_id
    LEFT JOIN textbooks t ON t.id = m.textbook_id
  `);

  const badMappingIds: number[] = [];
  const deadTbMappingIds: number[] = [];
  for (const m of stmRes.rows) {
    const hasMissingOrDeletedTb = m.textbook_id != null && (!m.tb_exists_id || m.tb_deleted != null);
    if (hasMissingOrDeletedTb) {
      deadTbMappingIds.push(Number(m.id));
    }
    if (!m.textbook_id || hasMissingOrDeletedTb) {
      if (m.mapping_status === 'FULLY MAPPED') {
        badMappingIds.push(Number(m.id));
      }
      continue;
    }
    const effectiveUnitNum = Number(m.su_unit_num || m.textbook_unit_number || 1);
    const allowed = getMappedTextbookSubjects(
      String(m.subject || 'General Studies'),
      effectiveUnitNum,
      String(m.lesson_title || ''),
      m.standard ? Number(m.standard) : undefined
    );
    if (!isStrictTextbookSubjectCompatible(String(m.tb_subject || ''), allowed)) {
      deadTbMappingIds.push(Number(m.id));
      badMappingIds.push(Number(m.id));
      continue;
    }
    // Also invalidate TB#1779 Forces and Motion -> p100-106 Computer bug (or generic multi-lesson blob)
    if (
      Number(m.textbook_id) === 1779 &&
      /force/i.test(String(m.lesson_title || '')) &&
      Array.isArray(m.matched_pages) &&
      m.matched_pages.some((p: any) => Number(p) >= 95)
    ) {
      badMappingIds.push(Number(m.id));
    }
  }

  if (deadTbMappingIds.length > 0) {
    await pool.query(
      `UPDATE syllabus_textbook_mappings
       SET textbook_id = NULL,
           matched_pages = '[]'::jsonb,
           source_page_start = NULL,
           source_page_end = NULL,
           textbook_page_reference = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ANY($1::int[])`,
      [deadTbMappingIds]
    );
  }

  if (badMappingIds.length > 0) {
    const delMap = await pool.query(
      `UPDATE syllabus_textbook_mappings
       SET mapping_status = 'FAILED',
           verification_status = 'FAILED',
           failure_reason = COALESCE(failure_reason, 'Automatically invalidated due to missing, deleted, cross-subject, or mis-indexed chapter reference.'),
           review_notes = 'Automatically invalidated due to cross-subject or mis-indexed chapter mismatch.',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ANY($1::int[])`,
      [badMappingIds]
    );
    summary.clearedCrossSubjectMappingsCount = delMap.rowCount || 0;
  }

  // 7. Fix TB#1779 mis-tagged pages 100-106 (`Computer - An Introduction Unit`) away from Forces & Motion
  await pool
    .query(`
      UPDATE textbook_content
      SET lesson_id = 'tb1779-u7-computer-an-introduction'
      WHERE textbook_id = 1779
        AND page_number BETWEEN 100 AND 106
        AND lesson_id = 'group1-group1-general-studies-u1-s6-l1.2-forces-and-motion'
    `)
    .catch(() => {});

  return summary;
}
