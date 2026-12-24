import pool from '../db';
import { getCached, setCached, invalidateCachePrefix } from '../utils/cache';
import { ensureQuestionProtectionSchema } from './questionDeletionProtectionService';

/**
 * SINGLE SOURCE OF TRUTH — STUDENT & ADMIN QUESTION COUNTING RULES
 *
 * Every student-facing question count across Student Dashboard, MCQ Practice,
 * Study Materials, Mock Tests, Performance Analytics, and Progress Tracker MUST use
 * ELIGIBLE_STUDENT_QUESTION_PREDICATE:
 *   - deleted_at IS NULL (excludes all soft-deleted questions)
 *   - status = 'published' (excludes staging, draft, archived, unpublished)
 *   - COALESCE(verification_status, 'verified') <> 'rejected' (excludes rejected)
 *
 * Every active Admin Question Bank count MUST use ACTIVE_ADMIN_QUESTION_PREDICATE:
 *   - deleted_at IS NULL
 *   (soft-deleted rows are counted separately in deletedCount only)
 */
export const ELIGIBLE_STUDENT_QUESTION_PREDICATE =
  "deleted_at IS NULL AND status = 'published' AND COALESCE(verification_status, 'verified') <> 'rejected'";

export const ACTIVE_ADMIN_QUESTION_PREDICATE = 'deleted_at IS NULL';

export const QUESTION_COUNT_CACHE_PREFIXES = [
  'metrics:questions:',
  'syllabus:facets:',
  'analytics:',
  'study_management:',
];

type ContentUpdateHook = () => void;
const contentUpdateListeners = new Set<ContentUpdateHook>();

export function registerQuestionCountUpdateListener(fn: ContentUpdateHook): () => void {
  contentUpdateListeners.add(fn);
  return () => {
    contentUpdateListeners.delete(fn);
  };
}

/**
 * Clears all cached question metrics, syllabus facets, analytics, and study-management counts,
 * and notifies any registered real-time platform sync subscribers (e.g. Student Dashboard SSE).
 */
export function invalidateQuestionCountCaches(options?: { notify?: boolean }): void {
  for (const prefix of QUESTION_COUNT_CACHE_PREFIXES) {
    invalidateCachePrefix(prefix);
  }
  if (options?.notify !== false) {
    for (const listener of contentUpdateListeners) {
      try {
        listener();
      } catch {
        // Listener errors must never block question mutations
      }
    }
  }
}

export function normalizeCanonicalGroupValues(rawGroup?: string | null): string[] | null {
  if (!rawGroup) return null;
  const g = rawGroup.trim().toLowerCase();
  if (!g || g === 'all') return null;
  if (g === 'group2' || g === 'group2a' || g === 'group2_2a' || g === 'group-2' || g === 'group-2a') {
    return ['group2', 'group2a', 'group2_2a'];
  }
  if (g === 'group4' || g === 'vao' || g === 'group4_vao' || g === 'group-4') {
    return ['group4', 'vao', 'group4_vao'];
  }
  if (g === 'group1' || g === 'group-1') {
    return ['group1'];
  }
  return [g];
}

export function normalizeCanonicalSubjectId(rawSubjectId?: string | null, rawSubject?: string | null): string {
  const sid = String(rawSubjectId || '').trim().toLowerCase();
  const sname = String(rawSubject || '').trim().toLowerCase();
  const combined = `${sid} ${sname}`;
  if (combined.includes('tamil') || combined.includes('தமிழ்')) return 'general-tamil';
  if (combined.includes('english')) return 'general-english';
  if (combined.includes('aptitude') || combined.includes('mental ability')) return 'aptitude';
  return 'general-studies';
}

export function normalizeCanonicalLanguage(rawLang?: string | null): string | null {
  if (!rawLang) return null;
  const clean = rawLang.trim().toLowerCase();
  if (!clean || clean === 'all') return null;
  if (clean === 'ta' || clean === 'tamil' || clean === 'தமிழ்') return 'tamil';
  if (clean === 'en' || clean === 'english') return 'english';
  return clean;
}

export interface SyllabusFacetFilters {
  category?: string;
  group?: string;
  subject?: string;
  subjectId?: string;
  classId?: string | number;
  standard?: string | number;
  unitId?: string | number;
  lessonId?: string;
  lesson?: string;
  topic?: string;
  medium?: string;
  language?: string;
  term?: string;
  targetSystem?: 'study_materials' | 'main_practice' | 'all';
}

export interface EligibleSyllabusFacetsResult {
  totalQuestions: number;
  subjects: Array<{ id: string; name: string; questionCount: number }>;
  standards: Array<{ classId: number; questionCount: number }>;
  units: Array<{ unitId: number; questionCount: number }>;
  lessons: Array<{
    lessonId: string | null;
    lessonTitle: string;
    subject: string;
    classId: number | null;
    unitId: number | null;
    questionCount: number;
  }>;
  topics: Array<{
    topic: string;
    lessonId: string | null;
    lessonTitle: string;
    unitId: number | null;
    classId: number | null;
    questionCount: number;
  }>;
}

export interface AdminQuestionMetrics {
  totalQuestions: number;
  stagingCount: number;
  publishedCount: number;
  pendingReviewCount: number;
  rejectedCount: number;
  deletedCount: number;
  unitsCount: number;
  classesCount: number;
}

export interface PlatformQuestionCounts {
  totalPublishedQuestions: number;
  totalPublishedTopics: number;
}

export interface StudentLessonAvailableTotal {
  lessonTitle: string;
  subject: string;
  classId: number | null;
  totalQuestions: number;
}

export class QuestionCountService {
  /**
   * Computes hierarchical live student-eligible MCQ counts (`COUNT(DISTINCT id)`)
   * filtered progressively across Group -> Medium/Term -> Subject -> Standard -> Unit -> Lesson -> Topic.
   */
  static async getEligibleSyllabusFacets(
    filters: SyllabusFacetFilters
  ): Promise<EligibleSyllabusFacetsResult> {
    await ensureQuestionProtectionSchema();

    const rawGroup = filters.category || filters.group || 'all';
    const rawSubject = filters.subjectId || filters.subject || undefined;
    const rawClassId = filters.classId ?? filters.standard;
    const rawUnitId = filters.unitId;
    const rawLessonId = filters.lessonId?.trim() && filters.lessonId !== 'all' ? filters.lessonId.trim() : null;
    const rawLesson = filters.lesson?.trim() && filters.lesson !== 'all' ? filters.lesson.trim() : null;
    const rawTopic = filters.topic?.trim() && filters.topic !== 'all' ? filters.topic.trim() : null;
    const cleanLanguage = normalizeCanonicalLanguage(filters.language || filters.medium);
    const cleanTerm = filters.term?.trim() && filters.term !== 'all' ? filters.term.trim() : null;
    const targetSystem = filters.targetSystem || 'all';

    const cacheKey = `syllabus:facets:${JSON.stringify({
      rawGroup,
      rawSubject: rawSubject || 'all',
      rawClassId: rawClassId ?? 'all',
      rawUnitId: rawUnitId ?? 'all',
      rawLessonId: rawLessonId || 'all',
      rawLesson: rawLesson || 'all',
      rawTopic: rawTopic || 'all',
      cleanLanguage: cleanLanguage || 'all',
      cleanTerm: cleanTerm || 'all',
      targetSystem,
    })}`;

    const cached = getCached<EligibleSyllabusFacetsResult>(cacheKey);
    if (cached) {
      return cached;
    }

    const baseConditions: string[] = [ELIGIBLE_STUDENT_QUESTION_PREDICATE];
    const baseValues: any[] = [];
    let pIdx = 1;

    const groupValues = normalizeCanonicalGroupValues(rawGroup);
    if (groupValues) {
      baseConditions.push(
        `(LOWER(COALESCE(category, '')) = ANY($${pIdx}::text[]) OR LOWER(COALESCE(exam_group_id, '')) = ANY($${pIdx}::text[]))`
      );
      baseValues.push(groupValues);
      pIdx++;
    }

    if (targetSystem === 'study_materials') {
      baseConditions.push(`target_system = 'study_materials'`);
    } else if (targetSystem === 'main_practice') {
      baseConditions.push(`(target_system = 'main_practice' OR target_system IS NULL)`);
    }

    if (cleanLanguage) {
      baseConditions.push(`LOWER(COALESCE(language, 'english')) = $${pIdx++}`);
      baseValues.push(cleanLanguage);
    }

    if (cleanTerm) {
      const termNumMatch = cleanTerm.match(/\d+/);
      if (termNumMatch) {
        baseConditions.push(
          `(LOWER(TRIM(COALESCE(term, ''))) = LOWER(TRIM($${pIdx})) OR LOWER(TRIM(COALESCE(term, ''))) = LOWER(TRIM($${pIdx + 1})))`
        );
        baseValues.push(cleanTerm, `Term ${termNumMatch[0]}`);
        pIdx += 2;
      } else {
        baseConditions.push(`LOWER(TRIM(COALESCE(term, ''))) = LOWER(TRIM($${pIdx++}))`);
        baseValues.push(cleanTerm);
      }
    }

    const baseWhere = `WHERE ${baseConditions.join(' AND ')}`;

    const facetsRes = await pool.query(
      `SELECT
         COALESCE(NULLIF(TRIM(subject_id), ''), LOWER(TRIM(COALESCE(NULLIF(TRIM(subject), ''), 'General Studies')))) AS subject_id,
         COALESCE(NULLIF(TRIM(subject), ''), 'General Studies') AS subject,
         COALESCE(standard_id, class_id) AS class_id,
         unit_id,
         lesson_id,
         COALESCE(NULLIF(TRIM(lesson_title), ''), 'General Practice') AS lesson_title,
         COALESCE(NULLIF(TRIM(topic), ''), '') AS topic,
         COUNT(DISTINCT id)::int AS question_count
       FROM questions
       ${baseWhere}
       GROUP BY 1, 2, 3, 4, 5, 6, 7
       ORDER BY 2 ASC, 3 ASC NULLS LAST, 4 ASC NULLS LAST, 6 ASC`,
      baseValues
    );

    const rows = facetsRes.rows;

    // 1. Aggregate subjects across the selected group/medium/term
    const subjectMap = new Map<string, { id: string; name: string; questionCount: number }>();
    for (const r of rows) {
      const sid = normalizeCanonicalSubjectId(r.subject_id, r.subject);
      const existing = subjectMap.get(sid);
      if (existing) {
        existing.questionCount += Number(r.question_count || 0);
      } else {
        subjectMap.set(sid, {
          id: sid,
          name: r.subject,
          questionCount: Number(r.question_count || 0),
        });
      }
    }

    // 2. Downstream progressive filter: Subject
    const subjNorm =
      rawSubject && String(rawSubject).trim() !== '' && String(rawSubject).toLowerCase() !== 'all'
        ? normalizeCanonicalSubjectId(rawSubject, rawSubject)
        : null;
    const rawSubjLower =
      rawSubject && String(rawSubject).trim() !== '' && String(rawSubject).toLowerCase() !== 'all'
        ? String(rawSubject).trim().toLowerCase()
        : null;

    const afterSubj = subjNorm
      ? rows.filter(
          (r) =>
            normalizeCanonicalSubjectId(r.subject_id, r.subject) === subjNorm ||
            String(r.subject || '').toLowerCase() === rawSubjLower
        )
      : rows;

    // Aggregate Standards
    const standardMap = new Map<number, number>();
    for (const r of afterSubj) {
      if (r.class_id != null) {
        const cls = Number(r.class_id);
        standardMap.set(cls, (standardMap.get(cls) || 0) + Number(r.question_count || 0));
      }
    }

    // 3. Downstream progressive filter: Standard
    const parsedClass =
      rawClassId !== undefined && rawClassId !== null && String(rawClassId).trim() !== '' && !isNaN(Number(rawClassId))
        ? Number(rawClassId)
        : null;
    const afterClass =
      parsedClass != null ? afterSubj.filter((r) => Number(r.class_id) === parsedClass) : afterSubj;

    // Aggregate Units
    const unitMap = new Map<number, number>();
    for (const r of afterClass) {
      if (r.unit_id != null) {
        const u = Number(r.unit_id);
        unitMap.set(u, (unitMap.get(u) || 0) + Number(r.question_count || 0));
      }
    }

    // 4. Downstream progressive filter: Unit
    const parsedUnit =
      rawUnitId !== undefined && rawUnitId !== null && String(rawUnitId).trim() !== '' && !isNaN(Number(rawUnitId))
        ? Number(rawUnitId)
        : null;
    const afterUnit =
      parsedUnit != null ? afterClass.filter((r) => Number(r.unit_id) === parsedUnit) : afterClass;

    // Aggregate Lessons
    const lessonMap = new Map<
      string,
      {
        lessonId: string | null;
        lessonTitle: string;
        subject: string;
        classId: number | null;
        unitId: number | null;
        questionCount: number;
      }
    >();
    for (const r of afterUnit) {
      const key = `${r.lesson_id || String(r.lesson_title || '').toLowerCase()}::${r.unit_id ?? ''}::${r.class_id ?? ''}`;
      const existing = lessonMap.get(key);
      if (existing) {
        existing.questionCount += Number(r.question_count || 0);
      } else {
        lessonMap.set(key, {
          lessonId: r.lesson_id || null,
          lessonTitle: r.lesson_title,
          subject: r.subject,
          classId: r.class_id != null ? Number(r.class_id) : null,
          unitId: r.unit_id != null ? Number(r.unit_id) : null,
          questionCount: Number(r.question_count || 0),
        });
      }
    }

    // 5. Downstream progressive filter: Lesson & Topic
    let afterLesson = afterUnit;
    if (rawLessonId) {
      afterLesson = afterLesson.filter((r) => String(r.lesson_id || '').trim() === rawLessonId);
    } else if (rawLesson) {
      const lowerLesson = rawLesson.toLowerCase();
      afterLesson = afterLesson.filter(
        (r) => String(r.lesson_title || '').trim().toLowerCase() === lowerLesson
      );
    }

    const topicMap = new Map<
      string,
      {
        topic: string;
        lessonId: string | null;
        lessonTitle: string;
        unitId: number | null;
        classId: number | null;
        questionCount: number;
      }
    >();
    for (const r of afterLesson) {
      const tName = String(r.topic || '').trim();
      if (!tName) continue;
      const key = `${tName.toLowerCase()}::${r.lesson_id || String(r.lesson_title || '').toLowerCase()}`;
      const existing = topicMap.get(key);
      if (existing) {
        existing.questionCount += Number(r.question_count || 0);
      } else {
        topicMap.set(key, {
          topic: tName,
          lessonId: r.lesson_id || null,
          lessonTitle: r.lesson_title,
          unitId: r.unit_id != null ? Number(r.unit_id) : null,
          classId: r.class_id != null ? Number(r.class_id) : null,
          questionCount: Number(r.question_count || 0),
        });
      }
    }

    const afterTopic = rawTopic
      ? afterLesson.filter((r) => String(r.topic || '').trim().toLowerCase() === rawTopic.toLowerCase())
      : afterLesson;

    const totalQuestions = afterTopic.reduce((acc, r) => acc + Number(r.question_count || 0), 0);

    const result: EligibleSyllabusFacetsResult = {
      totalQuestions,
      subjects: Array.from(subjectMap.values()),
      standards: Array.from(standardMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([classId, questionCount]) => ({ classId, questionCount })),
      units: Array.from(unitMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([unitId, questionCount]) => ({ unitId, questionCount })),
      lessons: Array.from(lessonMap.values()),
      topics: Array.from(topicMap.values()),
    };

    setCached(cacheKey, result, 15_000);
    return result;
  }

  /**
   * Authoritative global student-available question count and published topic count.
   * Excludes all soft-deleted, staging, draft, archived, and rejected questions.
   */
  static async getPlatformQuestionCounts(): Promise<PlatformQuestionCounts> {
    await ensureQuestionProtectionSchema();
    const res = await pool.query(`
      SELECT
        (SELECT COUNT(DISTINCT id)::int
         FROM questions
         WHERE ${ELIGIBLE_STUDENT_QUESTION_PREDICATE}) AS total_published_questions,
        (SELECT COUNT(*)::int FROM (
          SELECT DISTINCT LOWER(TRIM(lesson_title)) AS lesson_key
          FROM study_notes
          WHERE status = 'published' AND lesson_title IS NOT NULL AND TRIM(lesson_title) <> ''
          UNION
          SELECT DISTINCT LOWER(TRIM(lesson_title)) AS lesson_key
          FROM questions
          WHERE ${ELIGIBLE_STUDENT_QUESTION_PREDICATE}
            AND lesson_title IS NOT NULL
            AND TRIM(lesson_title) <> ''
        ) published_lessons) AS total_published_topics
    `);

    const row = res.rows[0] || {};
    return {
      totalPublishedQuestions: Number(row.total_published_questions || 0),
      totalPublishedTopics: Number(row.total_published_topics || 0),
    };
  }

  /**
   * Authoritative available question totals for Progress Tracker (both overall & per-lesson).
   * Uses ONLY active published non-rejected questions — NEVER inflated by attempts or deleted rows.
   */
  static async getStudentAvailableQuestionSummary(): Promise<{
    totalAvailable: number;
    lessons: StudentLessonAvailableTotal[];
  }> {
    await ensureQuestionProtectionSchema();
    const [totalRes, lessonRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(DISTINCT id)::int AS total_available
         FROM questions
         WHERE ${ELIGIBLE_STUDENT_QUESTION_PREDICATE}`
      ),
      pool.query(
        `SELECT
           COALESCE(NULLIF(TRIM(lesson_title), ''), 'General Practice') AS lesson_title,
           COALESCE(NULLIF(TRIM(subject), ''), 'General Studies') AS subject,
           COALESCE(standard_id, class_id) AS class_id,
           COUNT(DISTINCT id)::int AS total_questions
         FROM questions
         WHERE ${ELIGIBLE_STUDENT_QUESTION_PREDICATE}
         GROUP BY 1, 2, 3`
      ),
    ]);

    return {
      totalAvailable: Number(totalRes.rows[0]?.total_available || 0),
      lessons: lessonRes.rows.map((r: any) => ({
        lessonTitle: String(r.lesson_title || 'General Practice'),
        subject: String(r.subject || 'General Studies'),
        classId: r.class_id != null ? Number(r.class_id) : null,
        totalQuestions: Number(r.total_questions || 0),
      })),
    };
  }

  /**
   * Authoritative Admin Question Bank metrics, separated cleanly by status & deletion state.
   */
  static async getAdminQuestionBankMetrics(targetSystem?: string): Promise<AdminQuestionMetrics> {
    await ensureQuestionProtectionSchema();

    const tsFilter =
      targetSystem === 'study_materials'
        ? "target_system = 'study_materials'"
        : targetSystem === 'main_practice'
        ? "(target_system = 'main_practice' OR target_system IS NULL)"
        : '1=1';

    const cacheKey = `metrics:questions:${targetSystem || 'all'}`;
    const cached = getCached<AdminQuestionMetrics>(cacheKey);
    if (cached) {
      return cached;
    }

    const res = await pool.query(`
      SELECT
        COUNT(DISTINCT id) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter})::int AS total_count,
        COUNT(DISTINCT id) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter} AND status = 'staging')::int AS staging_count,
        COUNT(DISTINCT id) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter} AND status = 'published')::int AS published_count,
        COUNT(DISTINCT id) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter} AND (verification_status = 'needs_review' OR verification_status IS NULL))::int AS pending_review_count,
        COUNT(DISTINCT id) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter} AND (COALESCE(verification_status, '') = 'rejected' OR status = 'archived'))::int AS rejected_count,
        COUNT(DISTINCT id) FILTER (WHERE deleted_at IS NOT NULL AND ${tsFilter})::int AS deleted_count,
        COUNT(DISTINCT unit_id) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter})::int AS units_count,
        COUNT(DISTINCT COALESCE(standard_id, class_id)) FILTER (WHERE ${ACTIVE_ADMIN_QUESTION_PREDICATE} AND ${tsFilter})::int AS classes_count
      FROM questions
    `);

    const row = res.rows[0] || {};
    const metrics: AdminQuestionMetrics = {
      totalQuestions: Number(row.total_count || 0),
      stagingCount: Number(row.staging_count || 0),
      publishedCount: Number(row.published_count || 0),
      pendingReviewCount: Number(row.pending_review_count || 0),
      rejectedCount: Number(row.rejected_count || 0),
      deletedCount: Number(row.deleted_count || 0),
      unitsCount: Number(row.units_count || 0),
      classesCount: Number(row.classes_count || 0),
    };

    setCached(cacheKey, metrics, 30_000);
    return metrics;
  }

  /**
   * Authoritative live published MCQ counts keyed by unit_number for a given Exam + optional Subject/Standard,
   * used to enrich Study Management Units so Study Materials pages show live DB counts instead of stale seeds.
   */
  static async getLivePublishedCountsByUnit(
    examId: string,
    subjectId?: string,
    standardNumber?: number
  ): Promise<{ unitCounts: Map<number, number>; subjectTotal: number }> {
    await ensureQuestionProtectionSchema();
    const conditions: string[] = [ELIGIBLE_STUDENT_QUESTION_PREDICATE];
    const params: any[] = [];
    let idx = 1;

    const groupValues = normalizeCanonicalGroupValues(examId);
    if (groupValues) {
      conditions.push(
        `(LOWER(COALESCE(category, '')) = ANY($${idx}::text[]) OR LOWER(COALESCE(exam_group_id, '')) = ANY($${idx}::text[]))`
      );
      params.push(groupValues);
      idx++;
    }

    if (subjectId && subjectId.toLowerCase() !== 'all') {
      const cleanSid = normalizeCanonicalSubjectId(subjectId, subjectId);
      if (cleanSid === 'general-tamil') {
        conditions.push(
          `(LOWER(COALESCE(subject_id, '')) = 'general-tamil' OR LOWER(COALESCE(subject, '')) LIKE '%tamil%' OR LOWER(COALESCE(subject, '')) LIKE '%தமிழ்%')`
        );
      } else if (cleanSid === 'general-english') {
        conditions.push(
          `(LOWER(COALESCE(subject_id, '')) = 'general-english' OR LOWER(COALESCE(subject, '')) LIKE '%english%')`
        );
      } else if (cleanSid === 'aptitude') {
        conditions.push(
          `(LOWER(COALESCE(subject_id, '')) = 'aptitude' OR LOWER(COALESCE(subject, '')) LIKE '%aptitude%')`
        );
      } else {
        conditions.push(
          `(LOWER(COALESCE(subject_id, '')) NOT IN ('general-tamil', 'general-english', 'aptitude') AND LOWER(COALESCE(subject, '')) NOT LIKE '%tamil%' AND LOWER(COALESCE(subject, '')) NOT LIKE '%தமிழ்%' AND LOWER(COALESCE(subject, '')) NOT LIKE '%english%' AND LOWER(COALESCE(subject, '')) NOT LIKE '%aptitude%')`
        );
      }
    }

    if (standardNumber && Number.isInteger(standardNumber) && standardNumber > 0) {
      conditions.push(`COALESCE(standard_id, class_id) = $${idx++}`);
      params.push(standardNumber);
    }

    const res = await pool.query(
      `SELECT unit_id, COUNT(DISTINCT id)::int AS question_count
       FROM questions
       WHERE ${conditions.join(' AND ')}
       GROUP BY unit_id`,
      params
    );

    const unitCounts = new Map<number, number>();
    let subjectTotal = 0;
    for (const row of res.rows) {
      const count = Number(row.question_count || 0);
      subjectTotal += count;
      if (row.unit_id != null) {
        unitCounts.set(Number(row.unit_id), (unitCounts.get(Number(row.unit_id)) || 0) + count);
      }
    }
    return { unitCounts, subjectTotal };
  }
}
