import pool from '../db';
import { calculateSafePercentage } from './studentDashboardService';
import { inferCanonicalSubject, normalizeTestKey } from './markListService';
import { getStudentSubscriptionStatus } from './subscriptionPlansService';
import {
  AssessmentSourceType,
  buildFiveSourceComparison,
  ensureUnifiedAnalyticsSchema,
  fetchUnmirroredCurrentAffairsAttempts,
  formatSourceBadge,
  normalizeAssessmentSourceType,
} from './unifiedAnalyticsModel';

export interface PerformanceAnalyticsFilters {
  group?: string;
  unit?: string;
  subject?: string;
  source?: string; // 'all' | 'samacheer' | 'current_affairs' | 'test_batch' | 'pyq'
  range?: string; // '7d' | '30d' | '90d' | 'all'
  from?: string;
  to?: string;
  testKey?: string;
}

export interface AttemptPoint {
  id: number;
  testKey: string;
  testTitle: string;
  subject: string;
  category: string;
  unitId: number | null;
  sourceType: AssessmentSourceType;
  sourceLabel: string;
  sourceShortLabel: string;
  isTestBatch?: boolean;
  batchId: string | null;
  pyqYear: number | null;
  attemptNumber: number;
  totalQuestions: number;
  attemptedQuestions: number;
  correctAnswers: number;
  wrongAnswers: number;
  unansweredQuestions: number;
  unansweredECount: number;
  droppedCount: number;
  multiAnswerCount: number;
  negativeMarks: number;
  score: number;
  maxScore: number;
  percentage: number;
  timeTakenSeconds: number;
  completedAt: string;
}

export interface ComputedTestSummary {
  testKey: string;
  testTitle: string;
  subject: string;
  category: string;
  sourceType: AssessmentSourceType;
  sourceLabel: string;
  sourceShortLabel: string;
  firstAttempt: number;
  bestAttempt: number;
  latestAttempt: number;
  totalAttempts: number;
  improvement: number;
  attempts: AttemptPoint[];
}

export function computeTestAttemptMetrics(attemptsAsc: AttemptPoint[]): ComputedTestSummary | null {
  if (!attemptsAsc || attemptsAsc.length === 0) return null;
  const sorted = [...attemptsAsc].sort(
    (a, b) => a.attemptNumber - b.attemptNumber || new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime()
  );
  const first = sorted[0];
  const latest = sorted[sorted.length - 1];
  const best = sorted.reduce((max, item) => (item.percentage > max ? item.percentage : max), sorted[0].percentage);
  const improvement = Math.round((latest.percentage - first.percentage) * 10) / 10;

  return {
    testKey: first.testKey,
    testTitle: latest.testTitle,
    subject: latest.subject,
    category: latest.category,
    sourceType: latest.sourceType,
    sourceLabel: latest.sourceLabel,
    sourceShortLabel: latest.sourceShortLabel,
    firstAttempt: Math.round(first.percentage * 10) / 10,
    bestAttempt: Math.round(best * 10) / 10,
    latestAttempt: Math.round(latest.percentage * 10) / 10,
    totalAttempts: sorted.length,
    improvement,
    attempts: sorted,
  };
}

function normalizeSyllabusSubjectLabel(rawSubject?: string, testTitle?: string, sourceType?: AssessmentSourceType): string {
  const combined = `${rawSubject || ''} ${testTitle || ''}`.toLowerCase();
  if (sourceType === 'current_affairs' || combined.includes('current affairs') || combined.includes('current events')) {
    return 'Current Affairs';
  }
  if (combined.includes('aptitude') || combined.includes('mental ability') || combined.includes('reasoning') || combined.includes('maths')) {
    return 'Aptitude & Mental Ability';
  }
  if (combined.includes('general english') || /\benglish\b/.test(combined)) {
    return 'General English';
  }
  if (combined.includes('tamil') || combined.includes('pothu tamil') || combined.includes('thirukkural')) {
    return 'General Tamil';
  }
  if (combined.includes('general studies')) {
    return 'General Studies';
  }
  return inferCanonicalSubject(rawSubject, testTitle);
}

function buildDateRangeFilter(range?: string, from?: string, to?: string): { startIso: string | null; endIso: string | null } {
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
    const end = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : null;
    return { startIso: `${from}T00:00:00.000Z`, endIso: end };
  }
  const clean = String(range || '30d').toLowerCase();
  if (clean === 'all') return { startIso: null, endIso: null };
  const days = clean === '7d' ? 7 : clean === '90d' ? 90 : 30;
  const d = new Date(Date.now() - days * 86400 * 1000);
  return { startIso: d.toISOString(), endIso: null };
}

export async function getStudentPerformanceAnalytics(studentId: number, filters: PerformanceAnalyticsFilters = {}) {
  await ensureUnifiedAnalyticsSchema();
  const { startIso, endIso } = buildDateRangeFilter(filters.range, filters.from, filters.to);
  const groupFilter = String(filters.group || 'all').trim().toLowerCase();
  const unitFilterRaw = filters.unit !== undefined && filters.unit !== null ? String(filters.unit).trim() : 'all';
  const unitFilterNum =
    unitFilterRaw && unitFilterRaw !== 'all' && /^\d+$/.test(unitFilterRaw) ? Number(unitFilterRaw) : null;
  const subjectFilter = String(filters.subject || 'all').trim();
  const rawSourceFilter = String(filters.source || 'all').trim().toLowerCase();
  const sourceFilter =
    rawSourceFilter === 'mcq_practice' || rawSourceFilter === 'samacheer'
      ? 'samacheer'
      : rawSourceFilter === 'mock_tests' || rawSourceFilter === 'mock_test'
        ? 'mock_test'
        : rawSourceFilter === 'previous_year_paper' ||
            rawSourceFilter === 'previous_paper' ||
            rawSourceFilter === 'previous_papers' ||
            rawSourceFilter === 'pyq'
          ? 'pyq'
          : rawSourceFilter === 'current_affairs'
            ? 'current_affairs'
            : rawSourceFilter === 'test_batch'
              ? 'test_batch'
              : 'all';

  const resolveGroupAliases = (g: string): string[] | null => {
    const clean = g.toLowerCase().trim();
    if (!clean || clean === 'all') return null;
    if (clean === 'group_1' || clean === 'group1' || clean === 'group 1') return ['group1', 'group_1', 'group 1'];
    if (clean === 'group_2_2a' || clean === 'group2_2a' || clean === 'group2' || clean === 'group2a' || clean === 'group 2') {
      return ['group2_2a', 'group_2_2a', 'group2', 'group2a', 'group 2', 'group 2 & 2a'];
    }
    if (clean === 'group_4' || clean === 'group4' || clean === 'group4_vao' || clean === 'group 4') {
      return ['group4', 'group_4', 'group4_vao', 'group 4'];
    }
    return [clean];
  };
  const groupAliases = resolveGroupAliases(groupFilter);

  const attemptWhere: string[] = [
    'student_id = $1',
    "COALESCE(status, 'completed') = 'completed'",
    '(attempted_questions > 0 OR COALESCE(dropped_count, 0) > 0 OR COALESCE(unanswered_e_count, 0) > 0)',
  ];
  const attemptParams: any[] = [studentId];

  if (groupAliases) {
    attemptParams.push(groupAliases);
    attemptWhere.push(`LOWER(COALESCE(category, '')) = ANY($${attemptParams.length}::text[])`);
  }
  if (startIso) {
    attemptParams.push(startIso);
    attemptWhere.push(`completed_at >= $${attemptParams.length}::timestamptz`);
  }
  if (endIso) {
    attemptParams.push(endIso);
    attemptWhere.push(`completed_at <= $${attemptParams.length}::timestamptz`);
  }

  const qaWhere: string[] = [
    'student_id = $1',
    "source_system <> 'mock_test'",
    'selected_option IS NOT NULL',
    'selected_option >= 0',
  ];
  const qaParams: any[] = [studentId];
  if (groupAliases) {
    qaParams.push(groupAliases);
    qaWhere.push(`LOWER(COALESCE(category, '')) = ANY($${qaParams.length}::text[])`);
  }
  if (startIso) {
    qaParams.push(startIso);
    qaWhere.push(`attempted_at >= $${qaParams.length}::timestamptz`);
  }
  if (endIso) {
    qaParams.push(endIso);
    qaWhere.push(`attempted_at <= $${qaParams.length}::timestamptz`);
  }

  const [attemptsRes, qaRes, legacyCaRows, migratedMockKeysRes, subscriptionStatus] = await Promise.all([
    pool.query(
      `SELECT
         id, test_id, test_key, test_title, category, subject, unit_id,
         assessment_type, source_type, batch_id, pyq_year, mock_test_format,
         attempt_number, total_questions, attempted_questions,
         correct_answers, incorrect_answers, unanswered_questions,
         COALESCE(negative_marks, 0)::numeric(8,2) AS negative_marks,
         COALESCE(unanswered_e_count, 0)::int AS unanswered_e_count,
         COALESCE(dropped_count, 0)::int AS dropped_count,
         COALESCE(multi_answer_count, 0)::int AS multi_answer_count,
         score, max_score, percentage, time_spent_seconds,
         subject_breakdown, topic_breakdown, completed_at
       FROM mock_test_attempts
       WHERE ${attemptWhere.join(' AND ')}
       ORDER BY completed_at ASC, id ASC`,
      attemptParams
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total_attempted,
         COUNT(CASE WHEN is_correct THEN 1 END)::int AS total_correct
       FROM question_attempts
       WHERE ${qaWhere.join(' AND ')}`,
      qaParams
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

  const legacyFiltered = legacyCaRows.filter((ca) => {
    if (groupAliases && !groupAliases.includes(String(ca.category || '').toLowerCase())) {
      // Allow current affairs when group is 'all'; skip only if explicit exam group differs
      return false;
    }
    const ts = new Date(ca.completedAt).getTime();
    if (startIso && ts < new Date(startIso).getTime()) return false;
    if (endIso && ts > new Date(endIso).getTime()) return false;
    return true;
  });

  const combinedRows = [
    ...attemptsRes.rows,
    ...legacyFiltered.map((ca) => ({
      id: ca.id,
      test_id: ca.testId,
      test_key: ca.testKey,
      test_title: ca.testTitle,
      category: ca.category,
      subject: ca.subject,
      unit_id: null,
      assessment_type: ca.assessmentType,
      source_type: ca.sourceType,
      batch_id: null,
      pyq_year: null,
      mock_test_format: 'mcq_practice',
      attempt_number: 1,
      total_questions: ca.totalQuestions,
      attempted_questions: ca.attemptedQuestions,
      correct_answers: ca.correctAnswers,
      incorrect_answers: ca.incorrectAnswers,
      unanswered_questions: ca.unansweredQuestions,
      negative_marks: 0,
      unanswered_e_count: 0,
      dropped_count: 0,
      multi_answer_count: 0,
      score: ca.score,
      max_score: ca.maxScore,
      percentage: ca.percentage,
      time_spent_seconds: ca.timeSpentSeconds,
      subject_breakdown: ca.subjectBreakdown,
      topic_breakdown: ca.topicBreakdown,
      completed_at: ca.completedAt,
    })),
  ].sort(
    (a, b) =>
      new Date(a.completed_at || 0).getTime() - new Date(b.completed_at || 0).getTime() ||
      Number(a.id) - Number(b.id)
  );

  // Normalize rows before applying source & subject filters so sourceComparison remains informative
  const normalizedPointsAll: (AttemptPoint & { subjectBreakdown: any[]; topicBreakdown: any[] })[] = combinedRows.map(
    (r) => {
      const normalizedTestId = String(r.test_id || '').trim().toLowerCase();
      const isMigratedBatchTest = Boolean(normalizedTestId && migratedMockKeySet.has(normalizedTestId));
      const sourceType = normalizeAssessmentSourceType({
        sourceType: r.source_type,
        assessmentType: r.assessment_type,
        testId: r.test_id,
        batchId: r.batch_id,
        pyqYear: r.pyq_year,
        category: r.category,
        testTitle: r.test_title,
        mockTestFormat: r.mock_test_format,
        isMigratedBatchTest,
      });
      const isTestBatch =
        sourceType === 'test_batch' ||
        (sourceType !== 'current_affairs' &&
          ((sourceType === 'samacheer' && testBatchModules.samacheer) ||
            (sourceType === 'mock_test' && testBatchModules.mock_test) ||
            (sourceType === 'pyq' && testBatchModules.pyq)));
      const sourceBadge = formatSourceBadge(sourceType);
      const tKey = r.test_key || normalizeTestKey(r.test_id, r.test_title);
      const rawSubj = r.subject || (Array.isArray(r.subject_breakdown) ? r.subject_breakdown[0]?.name : undefined);
      const subj = normalizeSyllabusSubjectLabel(rawSubj, r.test_title, sourceType);
      const totalQ = Number(r.total_questions || 0);
      const attemptedQ = Number(r.attempted_questions || 0);
      const correctA = Number(r.correct_answers || 0);
      const wrongA = Number(r.incorrect_answers ?? Math.max(0, attemptedQ - correctA));
      const unansweredQ = Number(r.unanswered_questions ?? Math.max(0, totalQ - attemptedQ));
      return {
        id: Number(r.id),
        testKey: tKey,
        testTitle: r.test_title,
        subject: subj,
        category: r.category || 'group1',
        unitId: r.unit_id != null && !Number.isNaN(Number(r.unit_id)) ? Number(r.unit_id) : null,
        sourceType,
        sourceLabel: sourceBadge.label,
        sourceShortLabel: sourceBadge.shortLabel,
        isTestBatch,
        batchId: r.batch_id || null,
        pyqYear: r.pyq_year != null ? Number(r.pyq_year) : null,
        attemptNumber: Number(r.attempt_number || 1),
        totalQuestions: totalQ,
        attemptedQuestions: attemptedQ,
        correctAnswers: correctA,
        wrongAnswers: wrongA,
        unansweredQuestions: unansweredQ,
        unansweredECount: Number(r.unanswered_e_count || 0),
        droppedCount: Number(r.dropped_count || 0),
        multiAnswerCount: Number(r.multi_answer_count || 0),
        negativeMarks: parseFloat(r.negative_marks ?? 0),
        score: parseFloat(r.score ?? 0),
        maxScore: parseFloat(r.max_score ?? totalQ),
        percentage: Math.round(parseFloat(r.percentage ?? 0) * 10) / 10,
        timeTakenSeconds: Number(r.time_spent_seconds || 0),
        completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : new Date().toISOString(),
        subjectBreakdown: Array.isArray(r.subject_breakdown) ? r.subject_breakdown : [],
        topicBreakdown: Array.isArray(r.topic_breakdown) ? r.topic_breakdown : [],
      };
    }
  );

  // Explicit 5-source comparison table: MCQ Practice, Mock Test, Current Affairs Test, Previous Year Papers, Test Batch
  // (Overall totals below operate strictly on deduplicated allPoints — zero double-counting.)
  const sourceComparison = buildFiveSourceComparison(normalizedPointsAll);

  const allPoints = normalizedPointsAll.filter((pt) => {
    if (sourceFilter && sourceFilter !== 'all') {
      if (sourceFilter === 'test_batch') {
        if (!pt.isTestBatch) return false;
      } else if (pt.sourceType !== sourceFilter) {
        return false;
      }
    }
    if (subjectFilter !== 'all' && pt.subject.toLowerCase() !== subjectFilter.toLowerCase()) return false;
    if (unitFilterNum !== null && pt.unitId !== unitFilterNum) return false;
    return true;
  });

  // Group attempts by distinct (sourceType, testKey)
  const byTestMap = new Map<string, typeof allPoints>();
  for (const pt of allPoints) {
    const groupKey = `${pt.sourceType}::${pt.testKey}`;
    const arr = byTestMap.get(groupKey) || [];
    // Ensure sequential attemptNumber even for legacy rows created before attempt_number column
    arr.push({ ...pt, attemptNumber: arr.length + 1 });
    byTestMap.set(groupKey, arr);
  }

  const testSummaries: ComputedTestSummary[] = [];
  for (const arr of byTestMap.values()) {
    const summary = computeTestAttemptMetrics(arr);
    if (summary) testSummaries.push(summary);
  }

  // Sort tests by latest attempt timestamp descending
  testSummaries.sort(
    (a, b) =>
      new Date(b.attempts[b.attempts.length - 1].completedAt).getTime() -
      new Date(a.attempts[a.attempts.length - 1].completedAt).getTime()
  );

  // 1. Five Summary Cards (computed across distinct tests — never counting repeated attempts as separate tests)
  const distinctCount = testSummaries.length;
  const firstAttemptAverage =
    distinctCount > 0
      ? Math.round((testSummaries.reduce((sum, t) => sum + t.firstAttempt, 0) / distinctCount) * 10) / 10
      : 0;
  const bestAttemptAverage =
    distinctCount > 0
      ? Math.round((testSummaries.reduce((sum, t) => sum + t.bestAttempt, 0) / distinctCount) * 10) / 10
      : 0;
  const latestAttemptAverage =
    distinctCount > 0
      ? Math.round((testSummaries.reduce((sum, t) => sum + t.latestAttempt, 0) / distinctCount) * 10) / 10
      : 0;
  const totalAttempts = allPoints.length;
  const overallImprovement = Math.round((latestAttemptAverage - firstAttemptAverage) * 10) / 10;

  // 2. Selected Test & Trend Graph
  const requestedTestKey = filters.testKey ? String(filters.testKey).trim().toLowerCase() : '';
  const selectedTest =
    (requestedTestKey ? testSummaries.find((t) => t.testKey === requestedTestKey) : undefined) ||
    testSummaries.slice().sort((a, b) => b.totalAttempts - a.totalAttempts)[0] ||
    null;

  let runningBest = 0;
  const trendSeries = selectedTest
    ? selectedTest.attempts.map((a) => {
        runningBest = Math.max(runningBest, a.percentage);
        return {
          id: a.id,
          attemptNumber: a.attemptNumber,
          label: `Attempt ${a.attemptNumber}`,
          percentage: a.percentage,
          bestSoFar: Math.round(runningBest * 10) / 10,
          correctAnswers: a.correctAnswers,
          totalQuestions: a.totalQuestions,
          completedAt: a.completedAt,
        };
      })
    : [];

  // 3. Overall Accuracy Section (question-level accuracy separate from test-average)
  const testAttemptedSum = allPoints.reduce((s, p) => s + p.attemptedQuestions, 0);
  const testCorrectSum = allPoints.reduce((s, p) => s + p.correctAnswers, 0);
  const testWrongSum = allPoints.reduce((s, p) => s + p.wrongAnswers, 0);
  const testUnansweredSum = allPoints.reduce((s, p) => s + p.unansweredQuestions, 0);

  const qaAttempted = subjectFilter === 'all' && (sourceFilter === 'all' || sourceFilter === 'samacheer') ? Number(qaRes.rows[0]?.total_attempted || 0) : 0;
  const qaCorrect = subjectFilter === 'all' && (sourceFilter === 'all' || sourceFilter === 'samacheer') ? Number(qaRes.rows[0]?.total_correct || 0) : 0;
  const qaWrong = Math.max(0, qaAttempted - qaCorrect);

  const totalQuestionsAttempted = testAttemptedSum + qaAttempted;
  const totalCorrectAnswers = testCorrectSum + qaCorrect;
  const totalWrongAnswers = testWrongSum + qaWrong;
  const overallAccuracy = calculateSafePercentage(totalCorrectAnswers, totalQuestionsAttempted);

  // 4. Subject-Wise Performance Table
  const subjectMap = new Map<string, ComputedTestSummary[]>();
  for (const t of testSummaries) {
    const arr = subjectMap.get(t.subject) || [];
    arr.push(t);
    subjectMap.set(t.subject, arr);
  }

  const subjectPerformance = Array.from(subjectMap.entries())
    .map(([subject, tests]) => {
      const n = tests.length;
      const firstAvg = Math.round((tests.reduce((s, t) => s + t.firstAttempt, 0) / n) * 10) / 10;
      const bestAvg = Math.round((tests.reduce((s, t) => s + t.bestAttempt, 0) / n) * 10) / 10;
      const latestAvg = Math.round((tests.reduce((s, t) => s + t.latestAttempt, 0) / n) * 10) / 10;
      const attemptsSum = tests.reduce((s, t) => s + t.totalAttempts, 0);
      const imp = Math.round((latestAvg - firstAvg) * 10) / 10;
      return {
        subject,
        firstAttempt: firstAvg,
        bestAttempt: bestAvg,
        latestAttempt: latestAvg,
        totalAttempts: attemptsSum,
        improvement: imp,
        testKeys: tests.map((t) => t.testKey),
      };
    })
    .sort((a, b) => b.totalAttempts - a.totalAttempts);

  // 5. Individual Test Attempt History (sorted latest date first) + Analysis + Weak Topics
  const selectedAttemptHistory = selectedTest
    ? selectedTest.attempts
        .slice()
        .sort(
          (a, b) =>
            new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime() ||
            b.attemptNumber - a.attemptNumber
        )
        .map((a) => ({
          ...a,
          isBest: a.percentage === selectedTest.bestAttempt && selectedTest.bestAttempt > 0,
        }))
    : [];

  const topicAgg = new Map<string, { topic: string; total: number; correct: number }>();
  const topicSourcePoints =
    selectedTest && selectedTest.attempts.some((a) => {
      const fp = allPoints.find((p) => p.id === a.id);
      return fp && Array.isArray(fp.topicBreakdown) && fp.topicBreakdown.length > 0;
    })
      ? allPoints.filter((p) => selectedTest.attempts.some((a) => a.id === p.id))
      : allPoints;

  for (const fullPoint of topicSourcePoints) {
    const topics = fullPoint.topicBreakdown || [];
    for (const tb of topics) {
      const name = String(tb.name || '').trim();
      if (!name) continue;
      const cur = topicAgg.get(name) || { topic: name, total: 0, correct: 0 };
      cur.total += Number(tb.total || 0);
      cur.correct += Number(tb.correct || 0);
      topicAgg.set(name, cur);
    }
  }
  const weakTopics = Array.from(topicAgg.values())
    .map((t) => ({
      topic: t.topic,
      total: t.total,
      correct: t.correct,
      accuracy: calculateSafePercentage(t.correct, t.total),
    }))
    .filter((t) => t.accuracy < 75)
    .sort((a, b) => a.accuracy - b.accuracy);

  const midpointAll = Math.floor(allPoints.length / 2);
  const histAll = midpointAll > 0 ? allPoints.slice(0, midpointAll) : allPoints;
  const recAll = midpointAll > 0 ? allPoints.slice(midpointAll) : allPoints;
  const historicalAverageAll =
    histAll.length > 0
      ? Math.round((histAll.reduce((s, p) => s + p.percentage, 0) / histAll.length) * 10) / 10
      : 0;
  const recentAverageAll =
    recAll.length > 0
      ? Math.round((recAll.reduce((s, p) => s + p.percentage, 0) / recAll.length) * 10) / 10
      : 0;
  const recentDeltaVal = allPoints.length > 1 ? Math.round((recentAverageAll - historicalAverageAll) * 10) / 10 : 0;

  const availableSubjects = Array.from(new Set(normalizedPointsAll.map((t) => t.subject))).sort();
  const availableUnits = Array.from(
    new Set(normalizedPointsAll.map((t) => t.unitId).filter((u): u is number => u !== null && u > 0))
  ).sort((a, b) => a - b);

  return {
    summary: {
      firstAttemptAverage,
      bestAttemptAverage,
      latestAttemptAverage,
      totalAttempts,
      overallImprovement,
      distinctTestsCount: distinctCount,
      recentAverage: recentAverageAll,
      historicalAverage: historicalAverageAll,
      recentDelta: recentDeltaVal,
    },
    overallAccuracy: {
      percentage: overallAccuracy,
      correctAnswers: totalCorrectAnswers,
      wrongAnswers: totalWrongAnswers,
      questionsAttempted: totalQuestionsAttempted,
      unansweredQuestions: testUnansweredSum,
    },
    sourceComparison,
    recentVsHistoricalDelta: {
      recentAverage: recentAverageAll,
      historicalAverage: historicalAverageAll,
      delta: recentDeltaVal,
      direction: recentDeltaVal > 0.5 ? 'up' : recentDeltaVal < -0.5 ? 'down' : 'flat',
    },
    selectedTest: selectedTest
      ? {
          testKey: selectedTest.testKey,
          testTitle: selectedTest.testTitle,
          subject: selectedTest.subject,
          sourceType: selectedTest.sourceType,
          sourceLabel: selectedTest.sourceLabel,
          sourceShortLabel: selectedTest.sourceShortLabel,
          firstAttempt: selectedTest.firstAttempt,
          bestAttempt: selectedTest.bestAttempt,
          latestAttempt: selectedTest.latestAttempt,
          totalAttempts: selectedTest.totalAttempts,
          improvement: selectedTest.improvement,
        }
      : null,
    trendSeries,
    subjectPerformance,
    attemptHistory: selectedAttemptHistory,
    weakTopics,
    testsList: testSummaries.map((t) => ({
      testKey: t.testKey,
      testTitle: t.testTitle,
      subject: t.subject,
      sourceType: t.sourceType,
      sourceLabel: t.sourceLabel,
      sourceShortLabel: t.sourceShortLabel,
      totalAttempts: t.totalAttempts,
      latestAttempt: t.latestAttempt,
      bestAttempt: t.bestAttempt,
    })),
    availableSubjects,
    availableUnits,
  };
}
