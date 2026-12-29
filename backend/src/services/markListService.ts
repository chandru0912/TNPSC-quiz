import { randomUUID } from 'crypto';
import pool from '../db';
import { broadcastAnalyticsEvent } from './analyticsEventBus';
import { calculateSafePercentage, notifyStudentDashboardUpdate } from './studentDashboardService';
import { calculateGrade } from './gradeService';
import { calculateAttemptAward, getAwardSettings, resolveAwardForPercentage, AwardType } from './awardService';
import { getStudentSubscriptionStatus } from './subscriptionPlansService';
import {
  AssessmentSourceType,
  QuestionKeyStatus,
  buildFiveSourceComparison,
  computeGroupedAttemptAverages,
  ensureUnifiedAnalyticsSchema,
  evaluateTnpscQuestionResponses,
  fetchUnmirroredCurrentAffairsAttempts,
  formatSourceBadge,
  normalizeAssessmentSourceType,
} from './unifiedAnalyticsModel';

export type AssessmentType =
  | 'mock_test'
  | 'lesson_quiz'
  | 'subject_drill'
  | 'study_material_quiz'
  | 'previous_paper'
  | 'current_affairs'
  | 'test_batch';

export type MarkListCategory = 'mock_test' | 'lesson_quiz' | 'subject_practice';

export interface QuestionResponseInput {
  questionId?: number | string | null;
  questionText?: string;
  options?: string[];
  subject?: string;
  topic?: string;
  selectedOption: number | string | null;
  correctAnswer: number | null;
  acceptedAnswers?: number[];
  keyStatus?: QuestionKeyStatus;
  isOptionE?: boolean;
  isCorrect: boolean;
}

export interface SubmitAssessmentInput {
  testId?: string | null;
  testTitle: string;
  category?: string;
  subject?: string;
  assessmentType?: string;
  sourceType?: AssessmentSourceType | string;
  batchId?: string | number | null;
  pyqYear?: number | null;
  negativeMarks?: number;
  unansweredECount?: number;
  droppedCount?: number;
  multiAnswerCount?: number;
  submissionToken?: string;
  totalQuestions: number;
  attemptedQuestions: number;
  correctAnswers: number;
  incorrectAnswers?: number;
  unansweredQuestions?: number;
  score?: number;
  maxScore?: number;
  timeSpentSeconds?: number;
  startedAt?: string;
  responses?: QuestionResponseInput[];
  groupId?: string;
  subjectId?: string;
  standardId?: number | null;
  unitId?: number | null;
  lessonId?: string | null;
  lessonTitle?: string | null;
  mockTestFormat?: 'mcq_practice' | 'lesson_wise' | 'unit_wise' | 'full_length';
}

export function normalizeTestKey(testId?: string | null, testTitle?: string): string {
  const cleanId = String(testId || '').trim().toLowerCase();
  if (cleanId) return cleanId.slice(0, 255);
  return String(testTitle || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 255) || 'assessment';
}

export function inferCanonicalSubject(rawSubject?: string, testTitle?: string): string {
  const combined = `${rawSubject || ''} ${testTitle || ''}`.toLowerCase();
  if (combined.includes('science') || combined.includes('physics') || combined.includes('chemistry') || combined.includes('biology')) {
    return 'General Science';
  }
  if (combined.includes('history') || combined.includes('heritage') || combined.includes('culture') || combined.includes('national movement')) {
    return 'History';
  }
  if (combined.includes('geography')) {
    return 'Geography';
  }
  if (combined.includes('polity') || combined.includes('constitution') || combined.includes('governance')) {
    return 'Polity';
  }
  if (combined.includes('aptitude') || combined.includes('mental ability') || combined.includes('math') || combined.includes('reasoning')) {
    return 'Aptitude & Mental Ability';
  }
  if (combined.includes('economy') || combined.includes('economic')) {
    return 'Economy';
  }
  if (combined.includes('tamil')) {
    return 'General Tamil';
  }
  const trimmed = String(rawSubject || '').trim();
  return trimmed || 'General Studies';
}

export function normalizeAssessmentType(rawType?: string, testTitle?: string): AssessmentType {
  const clean = String(rawType || '').trim().toLowerCase();
  if (clean === 'mock_test' || clean === 'mock') return 'mock_test';
  if (clean === 'lesson_quiz' || clean === 'lesson') return 'lesson_quiz';
  if (clean === 'subject_drill' || clean === 'subject_practice' || clean === 'drill') return 'subject_drill';
  if (clean === 'study_material_quiz' || clean === 'study_materials') return 'study_material_quiz';
  if (clean === 'previous_paper' || clean === 'previous_papers' || clean === 'pyq') return 'previous_paper';
  if (clean === 'current_affairs' || clean === 'ca') return 'current_affairs';
  if (clean === 'test_batch' || clean === 'batch') return 'test_batch';

  const titleLower = String(testTitle || '').toLowerCase();
  if (titleLower.includes('current affairs')) return 'current_affairs';
  if (titleLower.includes('test batch')) return 'test_batch';
  if (titleLower.includes('mock')) return 'mock_test';
  if (titleLower.includes('previous') || titleLower.includes('pyq')) return 'previous_paper';
  if (titleLower.includes('lesson')) return 'lesson_quiz';
  return 'mock_test';
}

export function mapAssessmentTypeToCategory(assessmentType: string): MarkListCategory {
  switch (assessmentType) {
    case 'lesson_quiz':
    case 'study_material_quiz':
      return 'lesson_quiz';
    case 'subject_drill':
    case 'previous_paper':
    case 'current_affairs':
      return 'subject_practice';
    default:
      return 'mock_test';
  }
}

function buildPerformanceBreakdown(
  responses: QuestionResponseInput[],
  keyField: 'subject' | 'topic',
  fallbackLabel: string
) {
  const map = new Map<string, { name: string; total: number; correct: number; incorrect: number }>();

  for (const r of responses) {
    if (r.selectedOption === null || r.selectedOption === undefined || Number(r.selectedOption) < 0 || Number(r.selectedOption) === 4 || r.isOptionE) {
      continue;
    }
    const label = String(r[keyField] || '').trim() || fallbackLabel;
    const entry = map.get(label) || { name: label, total: 0, correct: 0, incorrect: 0 };
    entry.total += 1;
    if (r.isCorrect) {
      entry.correct += 1;
    } else {
      entry.incorrect += 1;
    }
    map.set(label, entry);
  }

  return Array.from(map.values()).map((entry) => ({
    ...entry,
    accuracy: calculateSafePercentage(entry.correct, entry.total),
  }));
}

function formatScorecardRow(row: any) {
  const totalQ = Number(row.total_questions || 0);
  const attemptedQ = Number(row.attempted_questions || 0);
  const correctA = Number(row.correct_answers || 0);
  const incorrectA = Number(row.incorrect_answers || 0);
  const unansweredQ =
    row.unanswered_questions !== undefined && row.unanswered_questions !== null
      ? Number(row.unanswered_questions)
      : Math.max(0, totalQ - attemptedQ);
  const marksObtained = parseFloat(row.score ?? 0);
  const maxMarks = parseFloat(row.max_score ?? totalQ);
  const percentage = Math.round(parseFloat(row.percentage ?? 0) * 10) / 10;
  const assessmentType = row.assessment_type || 'mock_test';
  const category = mapAssessmentTypeToCategory(assessmentType);
  const status: 'excellent' | 'passed' | 'needs_practice' =
    percentage >= 80 ? 'excellent' : percentage >= 50 ? 'passed' : 'needs_practice';

  const groupTag = String(row.category || 'TNPSC').toUpperCase().replace(/_/g, ' ');
  const completedAt = row.completed_at ? new Date(row.completed_at).toISOString() : new Date().toISOString();
  const dateFormatted = new Date(completedAt).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  return {
    id: row.id,
    testId: row.test_id || null,
    testName: row.test_title,
    assessmentType,
    category,
    groupTag,
    totalQuestions: totalQ,
    attemptedQuestions: attemptedQ,
    correctAnswers: correctA,
    incorrectAnswers: incorrectA,
    unansweredQuestions: unansweredQ,
    marksObtained,
    maxMarks,
    percentage,
    timeSpentSeconds: Number(row.time_spent_seconds || 0),
    date: dateFormatted,
    completedAt,
    status,
  };
}

export async function submitAssessmentAttempt(studentId: number, input: SubmitAssessmentInput) {
  await ensureUnifiedAnalyticsSchema();
  const cleanTitle = String(input.testTitle || '').trim();
  if (!cleanTitle) {
    throw new Error('Test title is required.');
  }

  const tTotal = Math.max(1, Number(input.totalQuestions) || 1);
  const responses = Array.isArray(input.responses) ? input.responses.slice(0, 300) : [];
  const evaluated = responses.length > 0 ? evaluateTnpscQuestionResponses(responses) : null;
  const tAttempted = Math.max(0, Number(input.attemptedQuestions) || 0);
  if (tAttempted <= 0 && (evaluated?.optionECount ?? 0) <= 0 && (evaluated?.droppedCount ?? 0) <= 0) {
    return {
      ignored: true,
      attemptId: 0,
      percentage: 0,
      message: 'Abandoned assessment with zero answered questions was not recorded.',
    };
  }

  const tCorrect = Math.max(0, Math.min(tTotal, Number(input.correctAnswers) || 0));
  const tIncorrect =
    input.incorrectAnswers !== undefined
      ? Math.max(0, Number(input.incorrectAnswers))
      : Math.max(0, tAttempted - tCorrect);
  const tUnanswered =
    input.unansweredQuestions !== undefined
      ? Math.max(0, Number(input.unansweredQuestions))
      : Math.max(0, tTotal - tAttempted);
  const tScore = input.score !== undefined ? Number(input.score) : tCorrect;
  const tMaxScore = input.maxScore !== undefined && Number(input.maxScore) > 0 ? Number(input.maxScore) : tTotal;
  const percentage = tMaxScore > 0 ? Math.round((tScore / tMaxScore) * 1000) / 10 : 0;
  const tTime = Math.max(0, Math.floor(Number(input.timeSpentSeconds) || 0));
  const assessmentType = normalizeAssessmentType(input.assessmentType, cleanTitle);
  const cleanSubmissionToken =
    input.submissionToken && typeof input.submissionToken === 'string' && input.submissionToken.trim()
      ? input.submissionToken.trim().slice(0, 120)
      : null;

  const sourceType = normalizeAssessmentSourceType({
    sourceType: input.sourceType,
    assessmentType,
    testId: input.testId,
    batchId: input.batchId != null ? String(input.batchId) : null,
    pyqYear: input.pyqYear,
    category: input.category,
    testTitle: cleanTitle,
    mockTestFormat: input.mockTestFormat,
  });
  const normBatchId = input.batchId != null && String(input.batchId).trim() ? String(input.batchId).trim() : null;
  const normPyqYear = input.pyqYear != null && Number(input.pyqYear) > 1900 ? Number(input.pyqYear) : null;
  const normNegMarks = Math.max(0, Math.round(Number(input.negativeMarks ?? evaluated?.negativeMarks ?? 0) * 100) / 100);
  const normUnansweredE = Math.max(0, Math.trunc(Number(input.unansweredECount ?? evaluated?.optionECount ?? 0)));
  const normDropped = Math.max(0, Math.trunc(Number(input.droppedCount ?? evaluated?.droppedCount ?? 0)));
  const normMultiAnswer = Math.max(0, Math.trunc(Number(input.multiAnswerCount ?? evaluated?.multiAnswerCount ?? 0)));

  const subjectBreakdown = buildPerformanceBreakdown(responses, 'subject', 'General Studies');
  const topicBreakdown = buildPerformanceBreakdown(responses, 'topic', cleanTitle);
  const testKey = normalizeTestKey(input.testId, cleanTitle);
  const resolvedSubject = inferCanonicalSubject(input.subject || subjectBreakdown[0]?.name, cleanTitle);
  const startedAtDate = input.startedAt ? new Date(input.startedAt) : new Date(Date.now() - tTime * 1000);
  const cleanStartedAt = Number.isNaN(startedAtDate.getTime()) ? new Date() : startedAtDate;
  const gradeResult = await calculateGrade(percentage);
  const awardResult = await calculateAttemptAward(percentage);
  const attemptUuid = randomUUID();

  const rawGroup = String(input.groupId || input.category || 'group1').toLowerCase().trim();
  const normGroupId =
    rawGroup.includes('group2') || rawGroup === '2'
      ? 'group2'
      : rawGroup.includes('group4') || rawGroup.includes('vao') || rawGroup === '4'
        ? 'group4'
        : 'group1';
  const normSubjectId = input.subjectId ? String(input.subjectId).trim().toLowerCase() : null;
  const normStandardId = input.standardId != null && !Number.isNaN(Number(input.standardId)) ? Number(input.standardId) : null;
  const normUnitId = input.unitId != null && !Number.isNaN(Number(input.unitId)) ? Number(input.unitId) : null;
  const normLessonId = input.lessonId ? String(input.lessonId).trim() : null;
  const normLessonTitle = input.lessonTitle ? String(input.lessonTitle).trim() : null;
  const normFormat = input.mockTestFormat || (assessmentType === 'mock_test' ? 'full_length' : 'mcq_practice');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (cleanSubmissionToken) {
      const existing = await client.query(
        `SELECT id, percentage, attempt_number, award_type FROM mock_test_attempts WHERE student_id = $1 AND submission_token = $2`,
        [studentId, cleanSubmissionToken]
      );
      if (existing.rows.length > 0) {
        await client.query('COMMIT');
        return {
          duplicate: true,
          attemptId: existing.rows[0].id,
          attemptNumber: existing.rows[0].attempt_number || 1,
          percentage: parseFloat(existing.rows[0].percentage || '0'),
          awardType: existing.rows[0].award_type || awardResult.awardType,
          message: 'Assessment submission already recorded.',
        };
      }
    }

    const attemptSeqRes = await client.query(
      `SELECT COALESCE(MAX(attempt_number), 0)::int + 1 AS next_attempt
       FROM mock_test_attempts
       WHERE student_id = $1
         AND COALESCE(NULLIF(TRIM(test_key), ''), COALESCE(NULLIF(TRIM(test_id), ''), LOWER(TRIM(test_title)))) = $2
         AND COALESCE(status, 'completed') = 'completed'`,
      [studentId, testKey]
    );
    const attemptNumber = Number(attemptSeqRes.rows[0]?.next_attempt || 1);

    const insertRes = await client.query(
      `INSERT INTO mock_test_attempts (
         student_id, test_id, test_key, test_title, category, subject, assessment_type, submission_token,
         attempt_number, total_questions, attempted_questions, correct_answers, incorrect_answers, unanswered_questions,
         score, max_score, percentage, time_spent_seconds, status,
         subject_breakdown, topic_breakdown, question_responses, started_at, completed_at,
         group_id, subject_id, standard_id, unit_id, lesson_id, lesson_title, mock_test_format, grade, attempt_uuid,
         award_type, award_threshold_snapshot,
         source_type, batch_id, pyq_year, negative_marks, unanswered_e_count, dropped_count, multi_answer_count
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'completed',
         $19::jsonb, $20::jsonb, $21::jsonb, $22, CURRENT_TIMESTAMP,
         $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33::jsonb,
         $34, $35, $36, $37, $38, $39, $40
       )
       RETURNING id`,
      [
        studentId,
        input.testId ? String(input.testId) : null,
        testKey,
        cleanTitle,
        input.category || 'group1',
        resolvedSubject,
        assessmentType,
        cleanSubmissionToken,
        attemptNumber,
        tTotal,
        tAttempted,
        tCorrect,
        tIncorrect,
        tUnanswered,
        tScore,
        tMaxScore,
        percentage,
        tTime,
        JSON.stringify(subjectBreakdown),
        JSON.stringify(topicBreakdown),
        JSON.stringify(responses),
        cleanStartedAt,
        normGroupId,
        normSubjectId,
        normStandardId,
        normUnitId,
        normLessonId,
        normLessonTitle,
        normFormat,
        gradeResult.grade,
        attemptUuid,
        awardResult.awardType,
        JSON.stringify(awardResult.snapshot),
        sourceType,
        normBatchId,
        normPyqYear,
        normNegMarks,
        normUnansweredE,
        normDropped,
        normMultiAnswer,
      ]
    );

    await client.query(
      `INSERT INTO daily_streaks (student_id, activity_date, mock_tests_count)
       VALUES ($1, timezone('Asia/Kolkata', CURRENT_TIMESTAMP)::date, 1)
       ON CONFLICT (student_id, activity_date)
       DO UPDATE SET mock_tests_count = daily_streaks.mock_tests_count + 1`,
      [studentId]
    );

    await client.query(
      `INSERT INTO student_activity (student_id, activity_type, reference_id, reference_title, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [
        studentId,
        assessmentType === 'mock_test' ? 'mock_test' : 'assessment',
        String(insertRes.rows[0].id),
        cleanTitle,
        JSON.stringify({
          category: input.category || 'group1',
          assessmentType,
          totalQuestions: tTotal,
          score: tScore,
          maxScore: tMaxScore,
          percentage,
        }),
      ]
    );

    await client.query('COMMIT');
    notifyStudentDashboardUpdate(studentId);
    broadcastAnalyticsEvent('assessment_submitted', { assessmentType });

    return {
      duplicate: false,
      attemptId: insertRes.rows[0].id,
      attemptNumber,
      attemptUuid,
      percentage,
      grade: gradeResult.grade,
      gradeColor: gradeResult.colorHex,
      awardType: awardResult.awardType,
      message: 'Assessment submission recorded successfully.',
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export interface MarkListFilters {
  type?: string;
  category?: string;
  sourceType?: string;
  testCategory?: string;
  group?: string;
  subject?: string;
  standard?: number | string;
  unit?: number | string;
  lesson?: string;
  year?: number | string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

type MarkListResultCategory = 'mcq_practice' | 'previous_paper' | 'mock_test';
type MockTestSubCategory = 'lesson_wise' | 'unit_wise' | 'full_length';

function resolveMarkListResultCategory(row: {
  assessment_type?: string | null;
  mock_test_format?: string | null;
  source_type?: string | null;
}): MarkListResultCategory {
  const srcType = String(row.source_type || '').toLowerCase().trim();
  const aType = String(row.assessment_type || '').toLowerCase().trim();
  const fmt = String(row.mock_test_format || '').toLowerCase().trim();
  if (aType === 'previous_paper' || srcType === 'pyq') return 'previous_paper';
  if (aType === 'test_batch' || srcType === 'test_batch') return 'mock_test';
  if (
    aType === 'mock_test' ||
    fmt === 'lesson_wise' ||
    fmt === 'unit_wise' ||
    fmt === 'full_length'
  ) {
    return 'mock_test';
  }
  return 'mcq_practice';
}

function resolveMockTestSubCategory(row: {
  mock_test_format?: string | null;
  mt_test_category?: string | null;
}): MockTestSubCategory {
  const raw = String(row.mock_test_format || row.mt_test_category || '').toLowerCase().trim();
  if (raw === 'lesson_wise' || raw === 'lesson-wise') return 'lesson_wise';
  if (raw === 'unit_wise' || raw === 'unit-wise') return 'unit_wise';
  return 'full_length';
}

function formatMockTestSubCategoryLabel(sub: MockTestSubCategory): string {
  if (sub === 'lesson_wise') return 'Lesson-wise Test';
  if (sub === 'unit_wise') return 'Unit-wise Test';
  return 'Full-length Mock Test';
}

function parseLeadingInt(val?: string | number | null): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val);
  const m = String(val).match(/\d+/);
  return m ? Number(m[0]) : null;
}

function formatGroupLabel(rawGroup?: string | null, rawCategory?: string | null): { id: string; label: string } {
  const combined = `${rawGroup || ''} ${rawCategory || ''}`.toLowerCase();
  if (combined.includes('group2') || combined.includes('2a') || combined.includes('group 2')) {
    return { id: 'group2', label: 'TNPSC Group 2 & 2A' };
  }
  if (combined.includes('group4') || combined.includes('vao') || combined.includes('group 4')) {
    return { id: 'group4', label: 'TNPSC Group 4' };
  }
  return { id: 'group1', label: 'TNPSC Group 1' };
}

function formatSubjectLabel(rawSubjectId?: string | null, rawSubject?: string | null): string {
  const slug = String(rawSubjectId || '').toLowerCase().trim();
  if (slug === 'general-studies') return 'General Studies';
  if (slug === 'aptitude') return 'Aptitude & Mental Ability';
  if (slug === 'general-tamil') return 'General Tamil';
  if (slug === 'general-english') return 'General English';
  const s = String(rawSubject || '').trim();
  return s || 'General Studies';
}

function extractExamYear(title?: string | null, joinedYear?: number | string | null): number | null {
  if (joinedYear != null && !Number.isNaN(Number(joinedYear)) && Number(joinedYear) > 1900) {
    return Number(joinedYear);
  }
  const m = String(title || '').match(/\b(19|20)\d{2}\b/);
  return m ? Number(m[0]) : null;
}

async function computeRankMapForTestKeys(
  studentId: number,
  testKeys: string[]
): Promise<Map<string, { rank: number; totalParticipants: number; percentile: number }>> {
  const rankMap = new Map<string, { rank: number; totalParticipants: number; percentile: number }>();
  const uniqueKeys = Array.from(new Set(testKeys.filter(Boolean)));
  if (uniqueKeys.length === 0) return rankMap;

  try {
    const res = await pool.query(
      `WITH student_best AS (
         SELECT
           COALESCE(NULLIF(TRIM(test_key), ''), COALESCE(NULLIF(TRIM(test_id), ''), LOWER(TRIM(test_title)))) AS resolved_key,
           student_id,
           MAX(percentage) AS best_pct,
           MAX(score) AS best_score,
           MIN(time_spent_seconds) AS best_time
         FROM mock_test_attempts
         WHERE COALESCE(status, 'completed') = 'completed'
           AND attempted_questions > 0
           AND COALESCE(NULLIF(TRIM(test_key), ''), COALESCE(NULLIF(TRIM(test_id), ''), LOWER(TRIM(test_title)))) = ANY($1::text[])
         GROUP BY 1, 2
       ),
       ranked AS (
         SELECT
           resolved_key,
           student_id,
           DENSE_RANK() OVER (
             PARTITION BY resolved_key
             ORDER BY best_pct DESC, best_score DESC, best_time ASC
           )::int AS rank_pos,
           COUNT(*) OVER (PARTITION BY resolved_key)::int AS total_participants
         FROM student_best
       )
       SELECT resolved_key, rank_pos, total_participants
       FROM ranked
       WHERE student_id = $2`,
      [uniqueKeys, studentId]
    );

    for (const r of res.rows) {
      const total = Number(r.total_participants || 0);
      const pos = Number(r.rank_pos || 0);
      if (total > 0 && pos > 0) {
        const percentile =
          total === 1
            ? 100
            : Math.max(0, Math.min(100, Math.round(((total - pos) / (total - 1)) * 1000) / 10));
        rankMap.set(String(r.resolved_key), {
          rank: pos,
          totalParticipants: total,
          percentile,
        });
      }
    }
  } catch (err) {
    console.error('[MarkList Rank Calculation Notice]:', err);
  }

  return rankMap;
}

export async function getStudentMarkList(studentId: number, filters: MarkListFilters = {}) {
  await ensureUnifiedAnalyticsSchema();
  const filterCategory = String(filters.category || filters.type || 'all').trim().toLowerCase();
  const filterSourceType = String(filters.sourceType || 'all').trim().toLowerCase();
  const filterTestCategory = String(filters.testCategory || 'all').trim().toLowerCase();
  const filterGroup = String(filters.group || 'all').trim().toLowerCase();
  const filterSubject = String(filters.subject || 'all').trim().toLowerCase();
  const filterStandard =
    filters.standard !== undefined && filters.standard !== '' && filters.standard !== 'all'
      ? Number(filters.standard)
      : null;
  const filterUnit =
    filters.unit !== undefined && filters.unit !== '' && filters.unit !== 'all'
      ? Number(filters.unit)
      : null;
  const filterLesson = String(filters.lesson || '').trim().toLowerCase();
  const filterYear =
    filters.year !== undefined && filters.year !== '' && filters.year !== 'all'
      ? Number(filters.year)
      : null;

  const awardSettings = await getAwardSettings();

  const [rowsRes, legacyCaRows, migratedMockKeysRes, subscriptionStatus] = await Promise.all([
    pool.query(
      `SELECT
         a.id,
         a.attempt_uuid,
         a.test_id,
         COALESCE(NULLIF(TRIM(a.test_key), ''), COALESCE(NULLIF(TRIM(a.test_id), ''), LOWER(TRIM(a.test_title)))) AS resolved_test_key,
         a.test_title,
         a.category,
         a.subject,
         a.assessment_type,
         a.source_type,
         a.batch_id,
         a.pyq_year,
         a.negative_marks,
         a.unanswered_e_count,
         a.dropped_count,
         a.multi_answer_count,
         a.attempt_number,
         a.total_questions,
         a.attempted_questions,
         a.correct_answers,
         a.incorrect_answers,
         a.unanswered_questions,
         a.score,
         a.max_score,
         a.percentage,
         a.time_spent_seconds,
         a.started_at,
         a.completed_at,
         a.group_id,
         a.subject_id,
         a.standard_id,
         a.unit_id,
         a.lesson_id,
         a.lesson_title,
         a.mock_test_format,
         a.grade,
         a.award_type,
         p.year AS pyp_year,
         p.exam AS pyp_exam,
         p.subjects AS pyp_subjects,
         mt.test_category AS mt_test_category,
         mt.tnpsc_group AS mt_tnpsc_group,
         mt.subject AS mt_subject,
         mt.standard AS mt_standard,
         mt.unit AS mt_unit,
         mt.lesson AS mt_lesson,
         mt.negative_marking AS mt_negative_marking
       FROM mock_test_attempts a
       LEFT JOIN previous_year_papers p
         ON a.test_id = ('pyp-' || p.id::text)
       LEFT JOIN mock_tests mt
         ON a.test_id IS NOT NULL AND (mt.id::text = a.test_id OR mt.slug = a.test_id)
       WHERE a.student_id = $1
         AND COALESCE(a.status, 'completed') = 'completed'
         AND (a.attempted_questions > 0 OR COALESCE(a.dropped_count, 0) > 0 OR COALESCE(a.unanswered_e_count, 0) > 0)
         AND (
           a.assessment_type IN ('lesson_quiz', 'study_material_quiz', 'subject_drill', 'previous_paper', 'mock_test', 'current_affairs', 'test_batch')
           OR COALESCE(a.source_type, '') IN ('samacheer', 'current_affairs', 'test_batch', 'mock_test', 'pyq')
           OR COALESCE(a.mock_test_format, '') IN ('mcq_practice', 'lesson_wise', 'unit_wise', 'full_length')
         )
       ORDER BY a.completed_at DESC, a.id DESC`,
      [studentId]
    ),
    fetchUnmirroredCurrentAffairsAttempts(studentId),
    pool
      .query(
        `SELECT legacy_mock_test_id::text AS id_str, legacy_mock_test_slug AS slug
         FROM test_batch_tests
         WHERE legacy_mock_test_id IS NOT NULL OR legacy_mock_test_slug IS NOT NULL`
      )
      .catch(() => ({ rows: [] as Array<{ id_str: string | null; slug: string | null }> })),
    getStudentSubscriptionStatus(studentId).catch(() => null),
  ]);

  const migratedMockKeySet = new Set<string>();
  for (const mk of migratedMockKeysRes.rows) {
    if (mk.id_str) migratedMockKeySet.add(String(mk.id_str).trim().toLowerCase());
    if (mk.slug) migratedMockKeySet.add(String(mk.slug).trim().toLowerCase());
  }

  const hasTestBatchPlan = Boolean(subscriptionStatus?.activePlanIds?.includes('test_batch'));
  const entSources = subscriptionStatus?.entitlementSources || {};
  const testBatchModules = {
    samacheer: entSources.mcq_practice?.planId === 'test_batch' || hasTestBatchPlan,
    mock_test: entSources.mock_test?.planId === 'test_batch' || hasTestBatchPlan,
    pyq: entSources.previous_papers?.planId === 'test_batch' || hasTestBatchPlan,
  };

  const combinedRows = [
    ...rowsRes.rows,
    ...legacyCaRows.map((ca) => ({
      id: ca.id,
      attempt_uuid: null,
      test_id: ca.testId,
      resolved_test_key: ca.testKey,
      test_title: ca.testTitle,
      category: ca.category,
      subject: ca.subject,
      assessment_type: ca.assessmentType,
      source_type: ca.sourceType,
      batch_id: null,
      pyq_year: null,
      negative_marks: 0,
      unanswered_e_count: 0,
      dropped_count: 0,
      multi_answer_count: 0,
      attempt_number: 1,
      total_questions: ca.totalQuestions,
      attempted_questions: ca.attemptedQuestions,
      correct_answers: ca.correctAnswers,
      incorrect_answers: ca.incorrectAnswers,
      unanswered_questions: ca.unansweredQuestions,
      score: ca.score,
      max_score: ca.maxScore,
      percentage: ca.percentage,
      time_spent_seconds: ca.timeSpentSeconds,
      started_at: ca.completedAt,
      completed_at: ca.completedAt,
      group_id: 'group1',
      subject_id: null,
      standard_id: null,
      unit_id: null,
      lesson_id: null,
      lesson_title: ca.testTitle,
      mock_test_format: 'mcq_practice',
      grade: null,
      award_type: null,
      pyp_year: null,
      pyp_exam: null,
      pyp_subjects: null,
      mt_test_category: null,
      mt_tnpsc_group: null,
      mt_subject: null,
      mt_standard: null,
      mt_unit: null,
      mt_lesson: null,
      mt_negative_marking: null,
    })),
  ].sort(
    (a, b) =>
      new Date(b.completed_at || 0).getTime() - new Date(a.completed_at || 0).getTime() ||
      Number(b.id) - Number(a.id)
  );

  const allTestKeys = combinedRows.map((r) => String(r.resolved_test_key || ''));
  const rankMap = await computeRankMapForTestKeys(studentId, allTestKeys);

  const normalizedAttempts = combinedRows.map((row) => {
    const normalizedTestId = String(row.test_id || '').trim().toLowerCase();
    const isMigratedBatchTest = Boolean(normalizedTestId && migratedMockKeySet.has(normalizedTestId));
    const sourceType = normalizeAssessmentSourceType({
      sourceType: row.source_type,
      assessmentType: row.assessment_type,
      testId: row.test_id,
      batchId: row.batch_id,
      pyqYear: row.pyq_year ?? row.pyp_year,
      category: row.category,
      testTitle: row.test_title,
      mockTestFormat: row.mock_test_format,
      isMigratedBatchTest,
    });
    const moduleSourceLabel =
      sourceType === 'current_affairs'
        ? 'Current Affairs'
        : sourceType === 'pyq'
          ? 'Previous Year Paper'
          : sourceType === 'mock_test'
            ? 'Mock Test'
            : sourceType === 'test_batch'
              ? 'Test Batch'
              : 'MCQ Practice';
    const isTestBatchModule = sourceType === 'test_batch';
    const isTestBatchSubscription =
      !isTestBatchModule &&
      sourceType !== 'current_affairs' &&
      ((sourceType === 'samacheer' && testBatchModules.samacheer) ||
        (sourceType === 'mock_test' && testBatchModules.mock_test) ||
        (sourceType === 'pyq' && testBatchModules.pyq));
    const isTestBatch = isTestBatchModule || isTestBatchSubscription;
    const testBatchOrigin: 'module' | 'subscription' | null = isTestBatchModule
      ? 'module'
      : isTestBatchSubscription
        ? 'subscription'
        : null;
    const primarySourceLabel = isTestBatch ? 'Test Batch' : moduleSourceLabel;
    const subSourceLabel = isTestBatchSubscription ? moduleSourceLabel : null;

    const currentAffairsDate =
      sourceType === 'current_affairs' && String(row.test_id || '').startsWith('ca-')
        ? String(row.test_id).slice(3, 13)
        : null;

    const resultCategory = resolveMarkListResultCategory({
      assessment_type: row.assessment_type,
      mock_test_format: row.mock_test_format,
      source_type: sourceType,
    });
    const isPreviousPaper = sourceType === 'pyq' || resultCategory === 'previous_paper';
    const isMockTest = resultCategory === 'mock_test' && sourceType !== 'test_batch';
    const testCategory: MockTestSubCategory | null = isMockTest ? resolveMockTestSubCategory(row) : null;
    const testCategoryLabel: string | null =
      isTestBatchModule
        ? 'Test Batch Exam'
        : isTestBatchSubscription
          ? moduleSourceLabel
          : sourceType === 'current_affairs'
            ? 'Daily Current Affairs Quiz'
            : testCategory
              ? formatMockTestSubCategoryLabel(testCategory)
              : null;

    const groupInfo = formatGroupLabel(row.group_id || row.mt_tnpsc_group, row.category);
    const subjectLabel = isPreviousPaper
      ? String(row.pyp_subjects || row.subject || 'Previous Year Paper').trim()
      : sourceType === 'current_affairs'
        ? 'Current Affairs'
        : formatSubjectLabel(row.subject_id, row.subject || row.mt_subject);
    const totalQ = Number(row.total_questions || 0);
    const attemptedQ = Number(row.attempted_questions || 0);
    const correctA = Number(row.correct_answers || 0);
    const incorrectA = Number(row.incorrect_answers || 0);
    const unansweredQ =
      row.unanswered_questions !== undefined && row.unanswered_questions !== null
        ? Number(row.unanswered_questions)
        : Math.max(0, totalQ - attemptedQ);
    const unansweredECount = Number(row.unanswered_e_count || 0);
    const droppedCount = Number(row.dropped_count || 0);
    const multiAnswerCount = Number(row.multi_answer_count || 0);
    const marksObtained = Math.round(parseFloat(row.score ?? 0) * 100) / 100;
    const maxMarks = Math.round(parseFloat(row.max_score ?? totalQ) * 100) / 100;
    const percentage =
      maxMarks > 0 ? Math.round((marksObtained / maxMarks) * 1000) / 10 : Math.round(parseFloat(row.percentage ?? 0) * 10) / 10;
    const accuracy = calculateSafePercentage(correctA, attemptedQ);
    const configuredNegPerWrong = isMockTest && row.mt_negative_marking != null ? Number(row.mt_negative_marking) : 0;
    const storedNegMarks = row.negative_marks != null ? Number(row.negative_marks) : 0;
    const expectedPositiveMarks = maxMarks > 0 && totalQ > 0 ? (correctA * maxMarks) / totalQ : correctA;
    const negativeMarks =
      storedNegMarks > 0
        ? Math.round(storedNegMarks * 100) / 100
        : configuredNegPerWrong > 0 && incorrectA > 0
          ? Math.round(incorrectA * configuredNegPerWrong * 100) / 100
          : expectedPositiveMarks > marksObtained
            ? Math.round((expectedPositiveMarks - marksObtained) * 100) / 100
            : 0;

    const storedAward = String(row.award_type || '').toUpperCase().trim();
    const awardType: AwardType =
      storedAward === 'GOLD' || storedAward === 'PLATINUM' || storedAward === 'SILVER' || storedAward === 'NONE'
        ? (storedAward as AwardType)
        : resolveAwardForPercentage(percentage, awardSettings);

    const completedAt = row.completed_at ? new Date(row.completed_at).toISOString() : new Date().toISOString();
    const dateFormatted = new Date(completedAt).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    const dateIsoIst = new Date(completedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

    const testKey = String(row.resolved_test_key || '');
    const rankInfo = rankMap.get(testKey) || null;
    const examYear = isPreviousPaper ? extractExamYear(row.test_title, row.pyq_year ?? row.pyp_year) : null;
    const resolvedStandardId =
      row.standard_id != null ? Number(row.standard_id) : parseLeadingInt(row.mt_standard);
    const resolvedUnitId =
      row.unit_id != null ? Number(row.unit_id) : parseLeadingInt(row.mt_unit);
    const resolvedLessonTitle = isPreviousPaper
      ? null
      : isMockTest
        ? row.lesson_title || row.mt_lesson || null
        : row.lesson_title || String(row.test_title || '');

    return {
      id: Number(row.id),
      attemptUuid: row.attempt_uuid || null,
      testId: row.test_id || null,
      testKey,
      testTitle: String(row.test_title || row.lesson_title || 'Assessment'),
      resultCategory,
      sourceType,
      sourceLabel: primarySourceLabel,
      sourceShortLabel: primarySourceLabel,
      moduleSourceLabel,
      subSourceLabel,
      isTestBatch,
      testBatchOrigin,
      currentAffairsDate,
      batchId: row.batch_id || null,
      testCategory,
      testCategoryLabel,
      assessmentType: String(row.assessment_type || (isMockTest ? 'mock_test' : 'lesson_quiz')),
      groupId: groupInfo.id,
      groupLabel: groupInfo.label,
      subjectId: row.subject_id || null,
      subjectLabel,
      standardId: resolvedStandardId,
      unitId: resolvedUnitId,
      lessonId: row.lesson_id || null,
      lessonTitle: resolvedLessonTitle,
      examName: isPreviousPaper ? String(row.pyp_exam || groupInfo.label) : null,
      examYear,
      attemptNumber: Number(row.attempt_number || 1),
      totalQuestions: totalQ,
      attemptedQuestions: attemptedQ,
      correctAnswers: correctA,
      incorrectAnswers: incorrectA,
      unansweredQuestions: unansweredQ,
      unansweredECount,
      droppedCount,
      multiAnswerCount,
      marksObtained,
      maxMarks,
      negativeMarks,
      percentage,
      accuracy,
      awardType,
      grade: row.grade || null,
      rank: rankInfo?.rank ?? null,
      totalParticipants: rankInfo?.totalParticipants ?? null,
      percentile: rankInfo?.percentile ?? null,
      timeSpentSeconds: Number(row.time_spent_seconds || 0),
      date: dateFormatted,
      dateIsoIst,
      startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
      completedAt,
    };
  });

  // Collect available filter options from all student attempts (never hardcoded)
  const availableGroups = Array.from(new Map(normalizedAttempts.map((a) => [a.groupId, a.groupLabel])).entries()).map(
    ([id, label]) => ({ id, label })
  );
  const availableSubjects = Array.from(
    new Set(
      normalizedAttempts
        .filter((a) => a.resultCategory === 'mcq_practice' || a.resultCategory === 'mock_test')
        .map((a) => a.subjectLabel)
    )
  ).sort();
  const availableStandards = Array.from(
    new Set(normalizedAttempts.map((a) => a.standardId).filter((s): s is number => s !== null))
  ).sort((a, b) => a - b);
  const availableUnits = Array.from(
    new Set(normalizedAttempts.map((a) => a.unitId).filter((u): u is number => u !== null))
  ).sort((a, b) => a - b);
  const availableLessons = Array.from(
    new Set(normalizedAttempts.map((a) => a.lessonTitle).filter((l): l is string => Boolean(l)))
  ).sort();
  const availableYears = Array.from(
    new Set(normalizedAttempts.map((a) => a.examYear).filter((y): y is number => y !== null))
  ).sort((a, b) => b - a);
  const availableTestCategories = Array.from(
    new Map(
      normalizedAttempts
        .filter((a) => a.resultCategory === 'mock_test' && a.testCategory && a.testCategoryLabel)
        .map((a) => [a.testCategory as string, a.testCategoryLabel as string])
    ).entries()
  ).map(([id, label]) => ({ id, label }));

  // Normalize filter key across UI chips & legacy params
  const resolvedSourceFilter =
    filterSourceType === 'previous_year_paper' ||
    filterSourceType === 'previous_paper' ||
    filterSourceType === 'previous_papers' ||
    filterSourceType === 'pyq'
      ? 'pyq'
      : filterSourceType === 'mcq_practice' || filterSourceType === 'samacheer'
        ? 'samacheer'
        : filterSourceType === 'mock_tests' || filterSourceType === 'mock_test'
          ? 'mock_test'
          : filterSourceType === 'current_affairs'
            ? 'current_affairs'
            : filterSourceType === 'test_batch' || filterSourceType === 'test_batches'
              ? 'test_batch'
              : 'all';

  // Apply active filters (each attempt matches once; zero double-counting)
  const filteredAttempts = normalizedAttempts.filter((item) => {
    if (resolvedSourceFilter !== 'all') {
      if (resolvedSourceFilter === 'test_batch') {
        if (!item.isTestBatch) return false;
      } else if (item.sourceType !== resolvedSourceFilter) {
        return false;
      }
    }
    if (filterCategory === 'mcq_practice' && item.sourceType !== 'samacheer') return false;
    if (filterCategory === 'previous_paper' && item.sourceType !== 'pyq') return false;
    if (filterCategory === 'mock_test' && item.sourceType !== 'mock_test') return false;
    if (filterCategory === 'current_affairs' && item.sourceType !== 'current_affairs') return false;
    if (filterCategory === 'test_batch' && !item.isTestBatch) return false;
    if (filterTestCategory !== 'all') {
      if (item.resultCategory !== 'mock_test' || item.testCategory !== filterTestCategory) return false;
    }
    if (filterGroup !== 'all' && item.groupId !== filterGroup) return false;
    if (filterSubject !== 'all' && item.subjectLabel.toLowerCase() !== filterSubject && String(item.subjectId || '').toLowerCase() !== filterSubject) {
      return false;
    }
    if (filterStandard !== null && !Number.isNaN(filterStandard) && item.standardId !== filterStandard) return false;
    if (filterUnit !== null && !Number.isNaN(filterUnit) && item.unitId !== filterUnit) return false;
    if (filterLesson && !String(item.lessonTitle || item.testTitle).toLowerCase().includes(filterLesson)) return false;
    if (filterYear !== null && !Number.isNaN(filterYear) && item.examYear !== filterYear) return false;
    if (filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)) {
      const matchesFrom =
        item.dateIsoIst >= filters.from ||
        Boolean(item.currentAffairsDate && item.currentAffairsDate >= filters.from);
      if (!matchesFrom) return false;
    }
    if (filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to)) {
      const matchesTo =
        item.dateIsoIst <= filters.to ||
        Boolean(item.currentAffairsDate && item.currentAffairsDate <= filters.to);
      if (!matchesTo) return false;
    }
    return true;
  });

  // Group attempts by (sourceType, testKey) sorted strictly latest-first by completedAt
  const groupByTest = (items: typeof filteredAttempts) => {
    const map = new Map<string, typeof filteredAttempts>();
    const sortedDesc = [...items].sort(
      (a, b) =>
        new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime() || b.id - a.id
    );
    for (const it of sortedDesc) {
      const key = `${it.sourceType}::${it.testKey}`;
      const list = map.get(key) || [];
      list.push(it);
      map.set(key, list);
    }

    return Array.from(map.values())
      .map((rawAttempts) => {
        // Normalize sequential attempt numbers chronologically (1..N) so repeated attempts
        // including Current Affairs on the same date/set display accurate Attempt #1, #2, ...
        const asc = [...rawAttempts].sort(
          (a, b) =>
            new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime() || a.id - b.id
        );
        const numberedAsc = asc.map((att, idx) => ({
          ...att,
          attemptNumber: idx + 1,
        }));
        const attempts = numberedAsc.slice().reverse();
        const latestAttempt = attempts[0];
        const firstAttempt = numberedAsc[0];
        let bestAttempt = attempts[0];
        for (const a of attempts) {
          if (
            a.percentage > bestAttempt.percentage ||
            (a.percentage === bestAttempt.percentage && a.marksObtained > bestAttempt.marksObtained)
          ) {
            bestAttempt = a;
          }
        }
        return {
          testKey: latestAttempt.testKey,
          testId: latestAttempt.testId,
          testTitle: latestAttempt.testTitle,
          resultCategory: latestAttempt.resultCategory,
          sourceType: latestAttempt.sourceType,
          sourceLabel: latestAttempt.sourceLabel,
          sourceShortLabel: latestAttempt.sourceShortLabel,
          moduleSourceLabel: latestAttempt.moduleSourceLabel,
          subSourceLabel: latestAttempt.subSourceLabel,
          isTestBatch: latestAttempt.isTestBatch,
          testBatchOrigin: latestAttempt.testBatchOrigin,
          currentAffairsDate: latestAttempt.currentAffairsDate,
          batchId: latestAttempt.batchId,
          testCategory: latestAttempt.testCategory,
          testCategoryLabel: latestAttempt.testCategoryLabel,
          groupId: latestAttempt.groupId,
          groupLabel: latestAttempt.groupLabel,
          subjectId: latestAttempt.subjectId,
          subjectLabel: latestAttempt.subjectLabel,
          standardId: latestAttempt.standardId,
          unitId: latestAttempt.unitId,
          lessonId: latestAttempt.lessonId,
          lessonTitle: latestAttempt.lessonTitle,
          examName: latestAttempt.examName,
          examYear: latestAttempt.examYear,
          totalAttempts: attempts.length,
          firstAttemptDate: firstAttempt.date,
          latestAttempt,
          bestAttempt,
          rank: latestAttempt.rank,
          totalParticipants: latestAttempt.totalParticipants,
          percentile: latestAttempt.percentile,
          attempts,
        };
      })
      .sort(
        (a, b) =>
          new Date(b.latestAttempt.completedAt).getTime() - new Date(a.latestAttempt.completedAt).getTime() ||
          b.latestAttempt.id - a.latestAttempt.id
      );
  };

  const mcqAttempts = filteredAttempts.filter((a) => a.sourceType === 'samacheer');
  const previousPaperAttempts = filteredAttempts.filter((a) => a.sourceType === 'pyq');
  const mockTestAttempts = filteredAttempts.filter((a) => a.sourceType === 'mock_test');
  const currentAffairsAttempts = filteredAttempts.filter((a) => a.sourceType === 'current_affairs');
  const testBatchAttempts = filteredAttempts.filter((a) => a.isTestBatch);

  const allResults = groupByTest(filteredAttempts);
  const mcqPracticeResults = groupByTest(mcqAttempts);
  const previousPaperResults = groupByTest(previousPaperAttempts);
  const mockTestResults = groupByTest(mockTestAttempts);
  const currentAffairsResults = groupByTest(currentAffairsAttempts);
  const testBatchResults = groupByTest(testBatchAttempts);

  // Summary statistics across the student's filtered completed results
  let totalQuestionsAttempted = 0;
  let totalCorrect = 0;
  let overallMarksObtained = 0;
  let overallMaxMarks = 0;
  let goldCount = 0;
  let platinumCount = 0;
  let silverCount = 0;

  for (const a of filteredAttempts) {
    totalQuestionsAttempted += a.attemptedQuestions;
    totalCorrect += a.correctAnswers;
    overallMarksObtained += a.marksObtained;
    overallMaxMarks += a.maxMarks;
    if (a.awardType === 'GOLD') goldCount += 1;
    else if (a.awardType === 'PLATINUM') platinumCount += 1;
    else if (a.awardType === 'SILVER') silverCount += 1;
  }

  const overallAccuracy = calculateSafePercentage(totalCorrect, totalQuestionsAttempted);
  const totalAwardsEarned = goldCount + platinumCount + silverCount;

  // Overall First/Best/Latest averages across all 5 sources (each attempt counted strictly once)
  const overallAvgStats = computeGroupedAttemptAverages(
    filteredAttempts.map((a) => ({
      id: a.id,
      testKey: a.testKey,
      sourceType: a.sourceType,
      percentage: a.percentage,
      score: a.marksObtained,
      maxScore: a.maxMarks,
      attemptedQuestions: a.attemptedQuestions,
      correctAnswers: a.correctAnswers,
      completedAt: a.completedAt,
      isTestBatch: a.isTestBatch,
    }))
  );

  // Explicit 5-source comparison boxes built across all normalized attempts (no double-counting in Overall)
  const sourceComparison = buildFiveSourceComparison(
    normalizedAttempts.map((a) => ({
      id: a.id,
      testKey: a.testKey,
      sourceType: a.sourceType,
      percentage: a.percentage,
      score: a.marksObtained,
      maxScore: a.maxMarks,
      attemptedQuestions: a.attemptedQuestions,
      correctAnswers: a.correctAnswers,
      completedAt: a.completedAt,
      isTestBatch: a.isTestBatch,
      awardType: a.awardType,
    }))
  );

  return {
    summary: {
      totalTestsCompleted: filteredAttempts.length,
      uniqueTestsCompleted: allResults.length,
      totalQuestionsAttempted,
      overallMarksObtained: Math.round(overallMarksObtained * 100) / 100,
      overallMaxMarks: Math.round(overallMaxMarks * 100) / 100,
      overallAccuracy,
      firstAttemptAverage: overallAvgStats.firstAttemptAverage,
      bestAttemptAverage: overallAvgStats.bestAttemptAverage,
      latestAttemptAverage: overallAvgStats.latestAttemptAverage,
      overallImprovement: overallAvgStats.improvement,
      totalAwardsEarned,
      goldCount,
      platinumCount,
      silverCount,
      mcqPracticeCount: mcqPracticeResults.length,
      previousPapersCount: previousPaperResults.length,
      mockTestsCount: mockTestResults.length,
      currentAffairsCount: currentAffairsResults.length,
      testBatchCount: testBatchResults.length,
      samacheerCount: normalizedAttempts.filter((a) => a.sourceType === 'samacheer').length,
      pyqCount: normalizedAttempts.filter((a) => a.sourceType === 'pyq').length,
    },
    counts: {
      all: normalizedAttempts.length,
      mcq_practice: normalizedAttempts.filter((a) => a.sourceType === 'samacheer').length,
      current_affairs: normalizedAttempts.filter((a) => a.sourceType === 'current_affairs').length,
      previous_paper: normalizedAttempts.filter((a) => a.sourceType === 'pyq').length,
      mock_test: normalizedAttempts.filter((a) => a.sourceType === 'mock_test').length,
      test_batch: normalizedAttempts.filter((a) => a.isTestBatch).length,
    },
    sourceCounts: {
      all: normalizedAttempts.length,
      samacheer: normalizedAttempts.filter((a) => a.sourceType === 'samacheer').length,
      current_affairs: normalizedAttempts.filter((a) => a.sourceType === 'current_affairs').length,
      test_batch: normalizedAttempts.filter((a) => a.isTestBatch).length,
      mock_test: normalizedAttempts.filter((a) => a.sourceType === 'mock_test').length,
      pyq: normalizedAttempts.filter((a) => a.sourceType === 'pyq').length,
    },
    availableFilters: {
      groups: availableGroups,
      subjects: availableSubjects,
      standards: availableStandards,
      units: availableUnits,
      lessons: availableLessons,
      years: availableYears,
      testCategories: availableTestCategories,
    },
    sourceComparison,
    allResults,
    mcqPracticeResults,
    previousPaperResults,
    mockTestResults,
    currentAffairsResults,
    testBatchResults,
    // Backward-compatible scorecards array
    scorecards: filteredAttempts.slice(0, 100),
  };
}

export async function getStudentScorecardDetail(studentId: number, attemptId: number) {
  await ensureUnifiedAnalyticsSchema();
  const awardSettings = await getAwardSettings();

  // Support historical Current Affairs attempts keyed by negative id (-current_affairs_attempts.id)
  if (attemptId < 0) {
    const caRows = await fetchUnmirroredCurrentAffairsAttempts(studentId);
    const match = caRows.find((r) => r.id === attemptId);
    if (!match) return null;
    const evaluated = evaluateTnpscQuestionResponses(match.questionResponses, { marksPerQuestion: 1, negativePerWrong: 0 });
    const awardType = resolveAwardForPercentage(match.percentage, awardSettings);
    const completedAt = match.completedAt;
    const dateFormatted = new Date(completedAt).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    return {
      id: match.id,
      testId: match.testId,
      testName: match.testTitle,
      assessmentType: 'current_affairs',
      sourceType: 'current_affairs' as AssessmentSourceType,
      sourceLabel: 'Current Affairs',
      category: 'subject_practice' as MarkListCategory,
      groupTag: 'CURRENT AFFAIRS',
      totalQuestions: match.totalQuestions,
      attemptedQuestions: match.attemptedQuestions,
      correctAnswers: match.correctAnswers,
      incorrectAnswers: match.incorrectAnswers,
      unansweredQuestions: match.unansweredQuestions,
      marksObtained: match.score,
      maxMarks: match.maxScore,
      percentage: match.percentage,
      timeSpentSeconds: match.timeSpentSeconds,
      date: dateFormatted,
      completedAt,
      status: (match.percentage >= 80 ? 'excellent' : match.percentage >= 50 ? 'passed' : 'needs_practice') as
        | 'excellent'
        | 'passed'
        | 'needs_practice',
      attemptNumber: 1,
      resultCategory: 'mcq_practice' as MarkListResultCategory,
      testCategory: null,
      testCategoryLabel: 'Daily Current Affairs Quiz',
      negativeMarks: 0,
      groupId: 'group1',
      groupLabel: 'TNPSC Group 1',
      subjectLabel: 'Current Affairs',
      standardId: null,
      unitId: null,
      lessonTitle: match.testTitle,
      examYear: null,
      batchId: null,
      awardType,
      grade: null,
      rank: null,
      totalParticipants: null,
      percentile: null,
      accuracyPercentage: calculateSafePercentage(match.correctAnswers, match.attemptedQuestions),
      breakdown: {
        totalQuestions: match.totalQuestions,
        correct: match.correctAnswers,
        wrong: match.incorrectAnswers,
        skippedBlank: match.unansweredQuestions,
        optionE: evaluated.optionECount,
        skippedOrE: match.unansweredQuestions + evaluated.optionECount,
        dropped: evaluated.droppedCount,
        multiAnswer: evaluated.multiAnswerCount,
        negativeMarks: 0,
      },
      subjectPerformance: match.subjectBreakdown,
      topicPerformance: match.topicBreakdown,
      questionResponses: evaluated.responses,
    };
  }

  const res = await pool.query(
    `SELECT
       a.id, a.test_id,
       COALESCE(NULLIF(TRIM(a.test_key), ''), COALESCE(NULLIF(TRIM(a.test_id), ''), LOWER(TRIM(a.test_title)))) AS resolved_test_key,
       a.test_title, a.category, a.subject, a.assessment_type, a.source_type, a.batch_id, a.pyq_year,
       a.negative_marks, a.unanswered_e_count, a.dropped_count, a.multi_answer_count,
       a.mock_test_format, a.attempt_number,
       a.total_questions, a.attempted_questions, a.correct_answers, a.incorrect_answers, a.unanswered_questions,
       a.score, a.max_score, a.percentage, a.time_spent_seconds,
       a.group_id, a.subject_id, a.standard_id, a.unit_id, a.lesson_id, a.lesson_title, a.grade, a.award_type,
       a.subject_breakdown, a.topic_breakdown, a.question_responses, a.completed_at,
       p.year AS pyp_year, p.exam AS pyp_exam, p.subjects AS pyp_subjects,
       mt.test_category AS mt_test_category, mt.tnpsc_group AS mt_tnpsc_group,
       mt.subject AS mt_subject, mt.standard AS mt_standard, mt.unit AS mt_unit,
       mt.lesson AS mt_lesson, mt.negative_marking AS mt_negative_marking
     FROM mock_test_attempts a
     LEFT JOIN previous_year_papers p
       ON a.test_id = ('pyp-' || p.id::text)
     LEFT JOIN mock_tests mt
       ON a.test_id IS NOT NULL AND (mt.id::text = a.test_id OR mt.slug = a.test_id)
     WHERE a.id = $1 AND a.student_id = $2
       AND COALESCE(a.status, 'completed') = 'completed'`,
    [attemptId, studentId]
  );

  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  const base = formatScorecardRow(row);
  const storedAward = String(row.award_type || '').toUpperCase().trim();
  const awardType: AwardType =
    storedAward === 'GOLD' || storedAward === 'PLATINUM' || storedAward === 'SILVER' || storedAward === 'NONE'
      ? (storedAward as AwardType)
      : resolveAwardForPercentage(base.percentage, awardSettings);

  const testKey = String(row.resolved_test_key || '');
  const rankMap = await computeRankMapForTestKeys(studentId, [testKey]);
  const rankInfo = rankMap.get(testKey) || null;
  const sourceType = normalizeAssessmentSourceType({
    sourceType: row.source_type,
    assessmentType: row.assessment_type,
    testId: row.test_id,
    batchId: row.batch_id,
    pyqYear: row.pyq_year ?? row.pyp_year,
    category: row.category,
    testTitle: row.test_title,
    mockTestFormat: row.mock_test_format,
  });
  const sourceBadge = formatSourceBadge(sourceType);
  const resultCategory = resolveMarkListResultCategory({
    assessment_type: row.assessment_type,
    mock_test_format: row.mock_test_format,
    source_type: sourceType,
  });
  const isPreviousPaper = sourceType === 'pyq' || resultCategory === 'previous_paper';
  const isMockTest = resultCategory === 'mock_test';
  const testCategory = isMockTest ? resolveMockTestSubCategory(row) : null;
  const testCategoryLabel =
    sourceType === 'test_batch'
      ? 'Test Batch Exam'
      : sourceType === 'current_affairs'
        ? 'Daily Current Affairs Quiz'
        : testCategory
          ? formatMockTestSubCategoryLabel(testCategory)
          : null;
  const groupInfo = formatGroupLabel(row.group_id || row.mt_tnpsc_group, row.category);
  const marksPerQ = base.totalQuestions > 0 ? Math.round((base.maxMarks / base.totalQuestions) * 100) / 100 : 1;
  const configuredNegPerWrong = isMockTest && row.mt_negative_marking != null ? Number(row.mt_negative_marking) : 0;
  const storedNegMarks = row.negative_marks != null ? Number(row.negative_marks) : 0;
  const expectedPositiveMarks =
    base.maxMarks > 0 && base.totalQuestions > 0 ? (base.correctAnswers * base.maxMarks) / base.totalQuestions : base.correctAnswers;
  const negativeMarks =
    storedNegMarks > 0
      ? Math.round(storedNegMarks * 100) / 100
      : configuredNegPerWrong > 0 && base.incorrectAnswers > 0
        ? Math.round(base.incorrectAnswers * configuredNegPerWrong * 100) / 100
        : expectedPositiveMarks > base.marksObtained
          ? Math.round((expectedPositiveMarks - base.marksObtained) * 100) / 100
          : 0;

  const rawResponses = Array.isArray(row.question_responses) ? row.question_responses : [];
  let enrichedRawResponses = rawResponses;

  // Backfill Current Affairs explanations / options from current_affairs_items when stored JSON lacks them
  if (sourceType === 'current_affairs' && rawResponses.length > 0) {
    const missingExplanationIds = rawResponses
      .map((q: any) => Number(q?.questionId ?? q?.id))
      .filter((id: number, idx: number) => Number.isInteger(id) && id > 0 && !rawResponses[idx]?.explanation);
    if (missingExplanationIds.length > 0) {
      try {
        const caItemsRes = await pool.query(
          `SELECT id, question_text, options, explanation
           FROM current_affairs_items
           WHERE id = ANY($1::int[])`,
          [missingExplanationIds]
        );
        const byId = new Map<number, any>(caItemsRes.rows.map((r) => [Number(r.id), r]));
        enrichedRawResponses = rawResponses.map((q: any) => {
          const item = byId.get(Number(q?.questionId ?? q?.id));
          if (!item) return q;
          return {
            ...q,
            questionText: q?.questionText || item.question_text,
            options: Array.isArray(q?.options) && q.options.length > 0 ? q.options : item.options,
            explanation: q?.explanation || item.explanation || null,
          };
        });
      } catch {
        // Safe fallback if current_affairs_items is unavailable
      }
    }
  }

  const evaluated = evaluateTnpscQuestionResponses(enrichedRawResponses, {
    marksPerQuestion: marksPerQ,
    negativePerWrong:
      configuredNegPerWrong > 0
        ? configuredNegPerWrong
        : base.incorrectAnswers > 0 && negativeMarks > 0
          ? negativeMarks / base.incorrectAnswers
          : 0,
  });
  const optionECount = Math.max(Number(row.unanswered_e_count || 0), evaluated.optionECount);
  const droppedCount = Math.max(Number(row.dropped_count || 0), evaluated.droppedCount);
  const multiAnswerCount = Math.max(Number(row.multi_answer_count || 0), evaluated.multiAnswerCount);
  const skippedBlank =
    rawResponses.length > 0 ? evaluated.skippedBlankCount : Math.max(0, base.unansweredQuestions - optionECount);

  return {
    ...base,
    sourceType,
    sourceLabel: sourceBadge.label,
    batchId: row.batch_id || null,
    attemptNumber: Number(row.attempt_number || 1),
    resultCategory,
    testCategory,
    testCategoryLabel,
    negativeMarks,
    groupId: groupInfo.id,
    groupLabel: groupInfo.label,
    subjectLabel: isPreviousPaper
      ? String(row.pyp_subjects || row.subject || 'Previous Year Paper').trim()
      : sourceType === 'current_affairs'
        ? 'Current Affairs'
        : formatSubjectLabel(row.subject_id, row.subject || row.mt_subject),
    standardId: row.standard_id != null ? Number(row.standard_id) : parseLeadingInt(row.mt_standard),
    unitId: row.unit_id != null ? Number(row.unit_id) : parseLeadingInt(row.mt_unit),
    lessonTitle: row.lesson_title || row.mt_lesson || null,
    examYear: isPreviousPaper ? extractExamYear(row.test_title, row.pyq_year ?? row.pyp_year) : null,
    awardType,
    grade: row.grade || null,
    rank: rankInfo?.rank ?? null,
    totalParticipants: rankInfo?.totalParticipants ?? null,
    percentile: rankInfo?.percentile ?? null,
    accuracyPercentage: calculateSafePercentage(base.correctAnswers, base.attemptedQuestions),
    breakdown: {
      totalQuestions: base.totalQuestions,
      correct: base.correctAnswers,
      wrong: base.incorrectAnswers,
      skippedBlank,
      optionE: optionECount,
      skippedOrE: skippedBlank + optionECount,
      dropped: droppedCount,
      multiAnswer: multiAnswerCount,
      negativeMarks,
    },
    subjectPerformance: Array.isArray(row.subject_breakdown) ? row.subject_breakdown : [],
    topicPerformance: Array.isArray(row.topic_breakdown) ? row.topic_breakdown : [],
    questionResponses: evaluated.responses,
  };
}

export async function getAdminAssessmentAnalytics() {
  const [summaryRes, byTypeRes, publishedRes] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total_submissions,
        COUNT(DISTINCT student_id)::int AS active_students,
        COALESCE(AVG(percentage), 0)::numeric(5,1) AS avg_percentage,
        COALESCE(MAX(percentage), 0)::numeric(5,1) AS highest_percentage
      FROM mock_test_attempts
      WHERE COALESCE(status, 'completed') = 'completed'
        AND attempted_questions > 0
    `),
    pool.query(`
      SELECT
        COALESCE(assessment_type, 'mock_test') AS assessment_type,
        COUNT(*)::int AS submissions,
        COALESCE(AVG(percentage), 0)::numeric(5,1) AS avg_percentage
      FROM mock_test_attempts
      WHERE COALESCE(status, 'completed') = 'completed'
        AND attempted_questions > 0
      GROUP BY COALESCE(assessment_type, 'mock_test')
      ORDER BY submissions DESC
    `),
    pool.query(`SELECT COUNT(*)::int AS published_mock_tests FROM mock_tests WHERE status = 'published'`),
  ]);

  const s = summaryRes.rows[0] || {};
  return {
    totalSubmissions: Number(s.total_submissions || 0),
    activeStudents: Number(s.active_students || 0),
    avgPercentage: parseFloat(s.avg_percentage || '0'),
    highestPercentage: parseFloat(s.highest_percentage || '0'),
    publishedMockTests: Number(publishedRes.rows[0]?.published_mock_tests || 0),
    byType: byTypeRes.rows.map((r) => ({
      assessmentType: r.assessment_type,
      submissions: Number(r.submissions || 0),
      avgPercentage: parseFloat(r.avg_percentage || '0'),
    })),
  };
}
