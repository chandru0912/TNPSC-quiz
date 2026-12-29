import pool from '../db';
import { calculateSafePercentage } from './studentDashboardService';

export type AssessmentSourceType = 'samacheer' | 'current_affairs' | 'test_batch' | 'mock_test' | 'pyq';
export type QuestionKeyStatus = 'valid' | 'dropped' | 'multi_answer';

export interface UnifiedQuestionResponse {
  index: number;
  questionId: number | string | null;
  questionText: string;
  options: string[];
  subject: string | null;
  topic: string | null;
  explanation?: string | null;
  selectedOption: number | null;
  selectedOptionLabel: string;
  correctAnswer: number | null;
  acceptedAnswers: number[];
  keyStatus: QuestionKeyStatus;
  isOptionE: boolean;
  isDropped: boolean;
  isMultiAnswer: boolean;
  status: 'correct' | 'incorrect' | 'unanswered' | 'option_e' | 'dropped';
  isCorrect: boolean;
  marksAwarded: number;
}

export interface EvaluatedResponsesSummary {
  correctCount: number;
  wrongCount: number;
  skippedBlankCount: number;
  optionECount: number;
  skippedOrECount: number;
  droppedCount: number;
  multiAnswerCount: number;
  negativeMarks: number;
  responses: UnifiedQuestionResponse[];
}

export interface LegacyCurrentAffairsAttemptRow {
  id: number; // Negative id (-ca.id) so it never collides with mock_test_attempts serial ids
  caAttemptId: number;
  testId: string;
  testKey: string;
  testTitle: string;
  category: string;
  subject: string;
  assessmentType: 'current_affairs';
  sourceType: 'current_affairs';
  date: string;
  totalQuestions: number;
  attemptedQuestions: number;
  correctAnswers: number;
  incorrectAnswers: number;
  unansweredQuestions: number;
  score: number;
  maxScore: number;
  percentage: number;
  timeSpentSeconds: number;
  completedAt: string;
  subjectBreakdown: Array<{ name: string; total: number; correct: number; incorrect: number; accuracy: number }>;
  topicBreakdown: Array<{ name: string; total: number; correct: number; incorrect: number; accuracy: number }>;
  questionResponses: any[];
}

let schemaReadyPromise: Promise<void> | null = null;

/**
 * Ensures backward-compatible unified analytics columns exist on mock_test_attempts.
 * Cached once per process to avoid repeated DDL checks on hot paths.
 */
export async function ensureUnifiedAnalyticsSchema(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await pool.query(`
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS source_type VARCHAR(40);
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS batch_id TEXT;
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS pyq_year INT;
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS negative_marks NUMERIC(8,2) NOT NULL DEFAULT 0;
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS unanswered_e_count INT NOT NULL DEFAULT 0;
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS dropped_count INT NOT NULL DEFAULT 0;
        ALTER TABLE mock_test_attempts ADD COLUMN IF NOT EXISTS multi_answer_count INT NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS idx_mock_attempts_source_type
          ON mock_test_attempts (student_id, source_type, completed_at DESC);
      `);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
}

export function normalizeAssessmentSourceType(input: {
  sourceType?: string | null;
  assessmentType?: string | null;
  testId?: string | null;
  batchId?: string | null;
  pyqYear?: number | string | null;
  category?: string | null;
  testTitle?: string | null;
  mockTestFormat?: string | null;
  isMigratedBatchTest?: boolean;
}): AssessmentSourceType {
  const explicit = String(input.sourceType || '').toLowerCase().trim();
  const aType = String(input.assessmentType || '').toLowerCase().trim();
  const testId = String(input.testId || '').toLowerCase().trim();
  const cat = String(input.category || '').toLowerCase().trim();
  const title = String(input.testTitle || '').toLowerCase().trim();
  const fmt = String(input.mockTestFormat || '').toLowerCase().trim();

  // Keep migrated unit-wise / batch records strictly under Test Batch to prevent double-counting.
  if (
    explicit === 'test_batch' ||
    aType === 'test_batch' ||
    Boolean(input.batchId) ||
    testId.startsWith('tb-') ||
    cat === 'test_batch' ||
    Boolean(input.isMigratedBatchTest)
  ) {
    return 'test_batch';
  }
  if (explicit === 'pyq' || aType === 'previous_paper' || aType === 'pyq' || testId.startsWith('pyp-') || (input.pyqYear != null && Number(input.pyqYear) > 1900)) {
    return 'pyq';
  }
  if (explicit === 'current_affairs' || aType === 'current_affairs' || testId.startsWith('ca-') || cat === 'current_affairs' || title.includes('current affairs')) {
    return 'current_affairs';
  }
  if (explicit === 'samacheer') {
    return 'samacheer';
  }
  if (title.includes('test batch')) {
    return 'test_batch';
  }
  if (explicit === 'mock_test' || aType === 'mock_test' || cat === 'mock_test' || fmt === 'full_length') {
    return 'mock_test';
  }
  return 'samacheer';
}

export function formatSourceBadge(sourceType: AssessmentSourceType): {
  id: AssessmentSourceType;
  label: string;
  shortLabel: string;
} {
  switch (sourceType) {
    case 'current_affairs':
      return { id: 'current_affairs', label: 'Current Affairs', shortLabel: 'Current Affairs' };
    case 'test_batch':
      return { id: 'test_batch', label: 'Test Batch', shortLabel: 'Test Batch' };
    case 'mock_test':
      return { id: 'mock_test', label: 'Mock Tests', shortLabel: 'Mock Tests' };
    case 'pyq':
      return { id: 'pyq', label: 'Previous Year (PYQ)', shortLabel: 'PYQ' };
    default:
      return { id: 'samacheer', label: 'Samacheer MCQs', shortLabel: 'Samacheer' };
  }
}

export function parseSelectedOptionIndex(raw: unknown): {
  selectedOption: number | null;
  isOptionE: boolean;
  label: string;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { selectedOption: null, isOptionE: false, label: 'Skipped' };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      return { selectedOption: null, isOptionE: false, label: 'Skipped' };
    }
    if (Math.trunc(raw) === 4) {
      return { selectedOption: 4, isOptionE: true, label: 'E (Not Known)' };
    }
    const idx = Math.trunc(raw);
    return {
      selectedOption: idx,
      isOptionE: false,
      label: idx >= 0 && idx <= 4 ? String.fromCharCode(65 + idx) : String(idx),
    };
  }
  const clean = String(raw).trim().toUpperCase();
  if (clean === 'E' || clean === 'OPTION E' || clean.includes('ANSWER NOT KNOWN')) {
    return { selectedOption: 4, isOptionE: true, label: 'E (Not Known)' };
  }
  if (/^[0-3]$/.test(clean)) {
    const idx = Number(clean);
    return { selectedOption: idx, isOptionE: false, label: String.fromCharCode(65 + idx) };
  }
  if (/^[A-D]$/.test(clean)) {
    const idx = clean.charCodeAt(0) - 65;
    return { selectedOption: idx, isOptionE: false, label: clean };
  }
  return { selectedOption: null, isOptionE: false, label: 'Skipped' };
}

export function normalizeKeyStatus(raw: unknown): QuestionKeyStatus {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'dropped' || s === 'cancelled' || s === 'invalid') return 'dropped';
  if (s === 'multi' || s === 'multi_answer' || s === 'multiple') return 'multi_answer';
  return 'valid';
}

export function evaluateTnpscQuestionResponses(
  rawResponses: any[],
  options: { marksPerQuestion?: number; negativePerWrong?: number } = {}
): EvaluatedResponsesSummary {
  const marksPerQ = options.marksPerQuestion && options.marksPerQuestion > 0 ? options.marksPerQuestion : 1;
  const negPerWrong = options.negativePerWrong && options.negativePerWrong > 0 ? options.negativePerWrong : 0;

  let correctCount = 0;
  let wrongCount = 0;
  let skippedBlankCount = 0;
  let optionECount = 0;
  let droppedCount = 0;
  let multiAnswerCount = 0;
  let negativeMarks = 0;

  const list = Array.isArray(rawResponses) ? rawResponses : [];
  const responses: UnifiedQuestionResponse[] = list.map((q: any, idx: number) => {
    const parsedSel = parseSelectedOptionIndex(q?.selectedOption ?? q?.selectedAnswer);
    const keyStatus = normalizeKeyStatus(q?.keyStatus ?? q?.key_status);
    const rawCorrect =
      q?.correctAnswer !== null && q?.correctAnswer !== undefined && !Number.isNaN(Number(q.correctAnswer))
        ? Number(q.correctAnswer)
        : null;

    const acceptedRaw: number[] = Array.isArray(q?.acceptedAnswers)
      ? q.acceptedAnswers.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n >= 0)
      : [];
    const acceptedAnswers: number[] =
      acceptedRaw.length > 0
        ? Array.from(new Set<number>(acceptedRaw))
        : rawCorrect !== null
          ? [rawCorrect]
          : [];

    const effectiveKeyStatus: QuestionKeyStatus =
      keyStatus === 'dropped'
        ? 'dropped'
        : keyStatus === 'multi_answer' || acceptedAnswers.length > 1
          ? 'multi_answer'
          : 'valid';

    const isDropped = effectiveKeyStatus === 'dropped';
    const isMultiAnswer = effectiveKeyStatus === 'multi_answer';
    if (isDropped) droppedCount += 1;
    if (isMultiAnswer) multiAnswerCount += 1;

    const isOptionE = parsedSel.isOptionE || Boolean(q?.isOptionE);
    const isBlank = parsedSel.selectedOption === null;

    let status: UnifiedQuestionResponse['status'];
    let isCorrect = false;
    let marksAwarded = 0;

    if (isDropped) {
      status = 'dropped';
      // Dropped TNPSC final-key items are not counted as wrong; award full mark when credited.
      isCorrect = true;
      marksAwarded = Math.round(marksPerQ * 100) / 100;
      correctCount += 1;
    } else if (isOptionE) {
      status = 'option_e';
      optionECount += 1;
    } else if (isBlank) {
      status = 'unanswered';
      skippedBlankCount += 1;
    } else {
      const matchesAccepted =
        acceptedAnswers.length > 0
          ? acceptedAnswers.includes(parsedSel.selectedOption as number)
          : Boolean(q?.isCorrect);
      if (matchesAccepted || Boolean(q?.isCorrect && !isMultiAnswer && rawCorrect === null)) {
        status = 'correct';
        isCorrect = true;
        marksAwarded = Math.round(marksPerQ * 100) / 100;
        correctCount += 1;
      } else {
        status = 'incorrect';
        isCorrect = false;
        marksAwarded = negPerWrong > 0 ? -Math.round(negPerWrong * 100) / 100 : 0;
        wrongCount += 1;
        negativeMarks += negPerWrong;
      }
    }

    return {
      index: idx + 1,
      questionId: q?.questionId ?? q?.id ?? null,
      questionText: q?.questionText || `Question ${idx + 1}`,
      options: Array.isArray(q?.options) ? q.options : [],
      subject: q?.subject || null,
      topic: q?.topic || null,
      explanation: typeof q?.explanation === 'string' && q.explanation.trim() ? q.explanation.trim() : null,
      selectedOption: isBlank ? null : parsedSel.selectedOption,
      selectedOptionLabel: parsedSel.label,
      correctAnswer: rawCorrect,
      acceptedAnswers,
      keyStatus: effectiveKeyStatus,
      isOptionE,
      isDropped,
      isMultiAnswer,
      status,
      isCorrect,
      marksAwarded,
    };
  });

  return {
    correctCount,
    wrongCount,
    skippedBlankCount,
    optionECount,
    skippedOrECount: skippedBlankCount + optionECount,
    droppedCount,
    multiAnswerCount,
    negativeMarks: Math.round(negativeMarks * 100) / 100,
    responses,
  };
}

/**
 * Fetches legacy Current Affairs quiz attempts stored in `current_affairs_attempts`
 * that do not yet have a corresponding row in `mock_test_attempts` (`submission_token = 'ca_' || id`).
 */
export async function fetchUnmirroredCurrentAffairsAttempts(
  studentId: number
): Promise<LegacyCurrentAffairsAttemptRow[]> {
  try {
    const res = await pool.query(
      `SELECT
         ca.id AS ca_attempt_id,
         ca.score,
         ca.total_questions,
         ca.answers,
         ca.completed_at,
         d.id AS day_id,
         d.affairs_date::text AS affairs_date,
         d.title AS day_title
       FROM current_affairs_attempts ca
       JOIN current_affairs_days d ON d.id = ca.day_id
       WHERE ca.student_id = $1
         AND NOT EXISTS (
           SELECT 1
           FROM mock_test_attempts m
           WHERE m.student_id = $1
             AND m.submission_token = ('ca_' || ca.id::text)
         )
       ORDER BY ca.completed_at DESC, ca.id DESC`,
      [studentId]
    );

    if (res.rows.length === 0) return [];

    const dayIds = Array.from(new Set(res.rows.map((r) => Number(r.day_id)).filter((n) => Number.isFinite(n))));
    const itemsRes = dayIds.length
      ? await pool.query(
          `SELECT id, day_id, topic_key, topic_label, question_text, options, correct_answer, explanation
           FROM current_affairs_items
           WHERE day_id = ANY($1::int[]) AND status = 'published'
           ORDER BY display_order ASC, id ASC`,
          [dayIds]
        )
      : { rows: [] as any[] };

    const itemsByDay = new Map<number, any[]>();
    for (const item of itemsRes.rows) {
      const list = itemsByDay.get(Number(item.day_id)) || [];
      list.push(item);
      itemsByDay.set(Number(item.day_id), list);
    }

    return res.rows.map((row) => {
      const dayItems = itemsByDay.get(Number(row.day_id)) || [];
      const rawAnswers = (row.answers && typeof row.answers === 'object' ? row.answers : {}) as Record<string, unknown>;
      const responses: any[] = [];
      const topicStats = new Map<string, { name: string; total: number; correct: number; incorrect: number }>();

      let computedAttempted = 0;
      let computedCorrect = 0;
      let computedIncorrect = 0;

      for (const item of dayItems) {
        const rawSel = rawAnswers[String(item.id)];
        const parsedSel =
          rawSel !== undefined && rawSel !== null && !Number.isNaN(Number(rawSel)) ? Number(rawSel) : null;
        const isAttempted = parsedSel !== null && parsedSel >= 0 && parsedSel <= 3;
        const isCorrect = isAttempted && parsedSel === Number(item.correct_answer);
        if (isAttempted) {
          computedAttempted += 1;
          if (isCorrect) computedCorrect += 1;
          else computedIncorrect += 1;
          const topicLabel = String(item.topic_label || item.topic_key || 'Current Affairs').trim() || 'Current Affairs';
          const cur = topicStats.get(topicLabel) || { name: topicLabel, total: 0, correct: 0, incorrect: 0 };
          cur.total += 1;
          if (isCorrect) cur.correct += 1;
          else cur.incorrect += 1;
          topicStats.set(topicLabel, cur);
        }
        responses.push({
          questionId: item.id,
          questionText: item.question_text || `Current Affairs Q${responses.length + 1}`,
          options: Array.isArray(item.options) ? item.options : [],
          subject: 'Current Affairs',
          topic: String(item.topic_label || item.topic_key || 'Current Affairs'),
          explanation: item.explanation ? String(item.explanation) : null,
          selectedOption: isAttempted ? parsedSel : null,
          correctAnswer: Number(item.correct_answer ?? 0),
          isCorrect,
        });
      }

      const totalQuestions = Math.max(Number(row.total_questions || 0), dayItems.length, 1);
      const answeredKeysCount = Object.keys(rawAnswers).length;
      const attemptedQuestions = computedAttempted > 0 ? computedAttempted : Math.min(totalQuestions, answeredKeysCount || Number(row.score || 0));
      const correctAnswers = computedAttempted > 0 ? computedCorrect : Math.min(totalQuestions, Number(row.score || 0));
      const incorrectAnswers = computedAttempted > 0 ? computedIncorrect : Math.max(0, attemptedQuestions - correctAnswers);
      const unansweredQuestions = Math.max(0, totalQuestions - attemptedQuestions);
      const maxScore = totalQuestions;
      const score = correctAnswers;
      const percentage = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0;
      const completedAt = row.completed_at ? new Date(row.completed_at).toISOString() : new Date().toISOString();
      const dateStr = String(row.affairs_date || '').slice(0, 10);

      const topicBreakdown = Array.from(topicStats.values()).map((t) => ({
        ...t,
        accuracy: calculateSafePercentage(t.correct, t.total),
      }));

      return {
        id: -Number(row.ca_attempt_id),
        caAttemptId: Number(row.ca_attempt_id),
        testId: `ca-${dateStr}`,
        testKey: `ca-${dateStr}`,
        testTitle: String(row.day_title || `Daily Current Affairs (${dateStr})`).trim(),
        category: 'current_affairs',
        subject: 'Current Affairs',
        assessmentType: 'current_affairs',
        sourceType: 'current_affairs',
        date: dateStr,
        totalQuestions,
        attemptedQuestions,
        correctAnswers,
        incorrectAnswers,
        unansweredQuestions,
        score,
        maxScore,
        percentage,
        timeSpentSeconds: Math.max(1, attemptedQuestions * 15),
        completedAt,
        subjectBreakdown:
          attemptedQuestions > 0
            ? [
                {
                  name: 'Current Affairs',
                  total: attemptedQuestions,
                  correct: correctAnswers,
                  incorrect: incorrectAnswers,
                  accuracy: calculateSafePercentage(correctAnswers, attemptedQuestions),
                },
              ]
            : [],
        topicBreakdown,
        questionResponses: responses,
      };
    });
  } catch (err) {
    console.warn('[UnifiedAnalytics] Legacy Current Affairs fallback query failed:', err);
    return [];
  }
}

export interface GroupableAttemptPoint {
  id: number | string;
  testKey: string;
  sourceType: AssessmentSourceType;
  percentage: number;
  score?: number;
  maxScore?: number;
  attemptedQuestions: number;
  correctAnswers: number;
  completedAt: string;
  isTestBatch?: boolean;
  awardType?: 'GOLD' | 'PLATINUM' | 'SILVER' | 'NONE';
}

function safeZeroNum(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 10) / 10 : 0;
}

export interface GroupedAttemptAverages {
  distinctTestsCount: number;
  totalAttempts: number;
  overallPercentage: number;
  firstAttemptScore: number;
  bestAttemptScore: number;
  lastAttemptScore: number;
  avgMarksObtained: number;
  avgMaxMarks: number;
  firstAttemptAverage: number;
  bestAttemptAverage: number;
  latestAttemptAverage: number;
  improvement: number;
  accuracy: number;
  historicalAverage: number;
  recentAverage: number;
  recentDelta: number;
}

export interface SourceComparisonRow {
  sourceType: AssessmentSourceType;
  label: string;
  shortLabel: string;
  testsCount: number;
  totalAttempts: number;
  overallPercentage: number;
  firstAttemptScore: number;
  bestAttemptScore: number;
  lastAttemptScore: number;
  avgMarksObtained: number;
  avgMaxMarks: number;
  firstAttemptAverage: number;
  bestAttemptAverage: number;
  latestAttemptAverage: number;
  averagePercentage: number;
  bestPercentage: number;
  latestPercentage: number;
  accuracy: number;
  improvement: number;
  historicalAverage: number;
  recentAverage: number;
  recentDelta: number;
  isOverlapping: boolean;
  overlapCount: number;
  goldCount: number;
  platinumCount: number;
  silverCount: number;
  totalAwards: number;
}

const FIVE_SOURCE_DEFS: Array<{ sourceType: AssessmentSourceType; label: string; shortLabel: string }> = [
  { sourceType: 'samacheer', label: 'MCQ Practice', shortLabel: 'MCQ Practice' },
  { sourceType: 'mock_test', label: 'Mock Test', shortLabel: 'Mock Test' },
  { sourceType: 'current_affairs', label: 'Current Affairs', shortLabel: 'Current Affairs' },
  { sourceType: 'pyq', label: 'Previous Year Paper', shortLabel: 'Previous Year' },
  { sourceType: 'test_batch', label: 'Test Batch', shortLabel: 'Test Batch' },
];

export function computeGroupedAttemptAverages(points: GroupableAttemptPoint[]): GroupedAttemptAverages {
  if (!points || points.length === 0) {
    return {
      distinctTestsCount: 0,
      totalAttempts: 0,
      overallPercentage: 0,
      firstAttemptScore: 0,
      bestAttemptScore: 0,
      lastAttemptScore: 0,
      avgMarksObtained: 0,
      avgMaxMarks: 0,
      firstAttemptAverage: 0,
      bestAttemptAverage: 0,
      latestAttemptAverage: 0,
      improvement: 0,
      accuracy: 0,
      historicalAverage: 0,
      recentAverage: 0,
      recentDelta: 0,
    };
  }

  const chronological = [...points].sort(
    (a, b) =>
      new Date(a.completedAt || 0).getTime() - new Date(b.completedAt || 0).getTime() ||
      Number(a.id) - Number(b.id)
  );

  // Category-level earliest, highest, latest, overall average %, and average marks
  const firstAttemptScore = safeZeroNum(chronological[0].percentage);
  const lastAttemptScore = safeZeroNum(chronological[chronological.length - 1].percentage);
  let bestAttemptScore = firstAttemptScore;
  let pctSum = 0;
  let scoreSum = 0;
  let maxScoreSum = 0;
  let marksEntries = 0;

  for (const pt of chronological) {
    const pct = safeZeroNum(pt.percentage);
    pctSum += pct;
    if (pct > bestAttemptScore) bestAttemptScore = pct;
    if (pt.score !== undefined && pt.maxScore !== undefined && Number(pt.maxScore) > 0) {
      scoreSum += safeZeroNum(pt.score);
      maxScoreSum += safeZeroNum(pt.maxScore);
      marksEntries += 1;
    }
  }

  const overallPercentage = Math.round((pctSum / chronological.length) * 10) / 10;
  const avgMarksObtained = marksEntries > 0 ? Math.round((scoreSum / marksEntries) * 10) / 10 : 0;
  const avgMaxMarks = marksEntries > 0 ? Math.round((maxScoreSum / marksEntries) * 10) / 10 : 0;

  // Group strictly by (sourceType, testKey) so repeated attempts on the same test/date
  // (including repeated Current Affairs quizzes) yield exact First/Best/Latest values.
  const byTest = new Map<string, GroupableAttemptPoint[]>();
  for (const pt of chronological) {
    const k = `${pt.sourceType}::${String(pt.testKey || '').trim().toLowerCase()}`;
    const list = byTest.get(k) || [];
    list.push(pt);
    byTest.set(k, list);
  }

  let firstSum = 0;
  let bestSum = 0;
  let latestSum = 0;
  const distinctTestsCount = byTest.size;

  for (const arr of byTest.values()) {
    const first = Number(arr[0].percentage || 0);
    const latest = Number(arr[arr.length - 1].percentage || 0);
    let best = first;
    for (const item of arr) {
      const p = Number(item.percentage || 0);
      if (p > best) best = p;
    }
    firstSum += first;
    bestSum += best;
    latestSum += latest;
  }

  const firstAttemptAverage = Math.round((firstSum / distinctTestsCount) * 10) / 10;
  const bestAttemptAverage = Math.round((bestSum / distinctTestsCount) * 10) / 10;
  const latestAttemptAverage = Math.round((latestSum / distinctTestsCount) * 10) / 10;
  const improvement = Math.round((latestAttemptAverage - firstAttemptAverage) * 10) / 10;

  const attemptedSum = chronological.reduce((s, p) => s + Number(p.attemptedQuestions || 0), 0);
  const correctSum = chronological.reduce((s, p) => s + Number(p.correctAnswers || 0), 0);
  const accuracy = calculateSafePercentage(correctSum, attemptedSum);

  const midpoint = Math.floor(chronological.length / 2);
  const historicalSlice = midpoint > 0 ? chronological.slice(0, midpoint) : chronological;
  const recentSlice = midpoint > 0 ? chronological.slice(midpoint) : chronological;
  const historicalAverage =
    Math.round(
      (historicalSlice.reduce((s, p) => s + Number(p.percentage || 0), 0) / historicalSlice.length) * 10
    ) / 10;
  const recentAverage =
    Math.round(
      (recentSlice.reduce((s, p) => s + Number(p.percentage || 0), 0) / recentSlice.length) * 10
    ) / 10;
  const recentDelta =
    chronological.length > 1 ? Math.round((recentAverage - historicalAverage) * 10) / 10 : 0;

  return {
    distinctTestsCount,
    totalAttempts: chronological.length,
    overallPercentage,
    firstAttemptScore,
    bestAttemptScore,
    lastAttemptScore,
    avgMarksObtained,
    avgMaxMarks,
    firstAttemptAverage,
    bestAttemptAverage,
    latestAttemptAverage,
    improvement,
    accuracy,
    historicalAverage,
    recentAverage,
    recentDelta,
  };
}

/**
 * Builds the explicit 5-source comparison table:
 *   1. MCQ Practice (`samacheer`)
 *   2. Mock Test (`mock_test`)
 *   3. Current Affairs Test (`current_affairs`)
 *   4. Previous Year Papers (`pyq`)
 *   5. Test Batch (`test_batch` — includes subscription-covered attempts as an overlapping view
 *      with `isOverlapping` & `overlapCount`, while Overall totals are computed separately over
 *      the deduplicated `points` array so no attempt is ever double-counted).
 */
export function buildFiveSourceComparison(points: GroupableAttemptPoint[]): SourceComparisonRow[] {
  return FIVE_SOURCE_DEFS.map((def) => {
    const isTestBatchRow = def.sourceType === 'test_batch';
    const matched = isTestBatchRow
      ? points.filter((p) => p.sourceType === 'test_batch' || Boolean(p.isTestBatch))
      : points.filter((p) => p.sourceType === def.sourceType);
    const overlapCount = isTestBatchRow
      ? matched.filter((p) => p.sourceType !== 'test_batch' && Boolean(p.isTestBatch)).length
      : 0;

    const stats = computeGroupedAttemptAverages(matched);

    let goldCount = 0;
    let platinumCount = 0;
    let silverCount = 0;
    for (const pt of matched) {
      const a = pt.awardType;
      const resolved =
        a === 'GOLD' || a === 'PLATINUM' || a === 'SILVER' || a === 'NONE'
          ? a
          : pt.percentage >= 90
            ? 'GOLD'
            : pt.percentage >= 75
              ? 'PLATINUM'
              : pt.percentage >= 60
                ? 'SILVER'
                : 'NONE';
      if (resolved === 'GOLD') goldCount += 1;
      else if (resolved === 'PLATINUM') platinumCount += 1;
      else if (resolved === 'SILVER') silverCount += 1;
    }

    return {
      sourceType: def.sourceType,
      label: def.label,
      shortLabel: def.shortLabel,
      testsCount: stats.distinctTestsCount,
      totalAttempts: stats.totalAttempts,
      overallPercentage: stats.overallPercentage,
      firstAttemptScore: stats.firstAttemptScore,
      bestAttemptScore: stats.bestAttemptScore,
      lastAttemptScore: stats.lastAttemptScore,
      avgMarksObtained: stats.avgMarksObtained,
      avgMaxMarks: stats.avgMaxMarks,
      firstAttemptAverage: stats.firstAttemptAverage,
      bestAttemptAverage: stats.bestAttemptAverage,
      latestAttemptAverage: stats.latestAttemptAverage,
      averagePercentage: stats.overallPercentage,
      bestPercentage: stats.bestAttemptScore ?? 0,
      latestPercentage: stats.lastAttemptScore ?? 0,
      accuracy: stats.accuracy,
      improvement: stats.improvement,
      historicalAverage: stats.historicalAverage,
      recentAverage: stats.recentAverage,
      recentDelta: stats.recentDelta,
      isOverlapping: overlapCount > 0,
      overlapCount,
      goldCount,
      platinumCount,
      silverCount,
      totalAwards: goldCount + platinumCount + silverCount,
    };
  });
}
