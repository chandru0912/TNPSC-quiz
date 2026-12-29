import assert from 'assert';
import pool from '../db';
import { getStudentMarkList, getStudentScorecardDetail } from '../services/markListService';
import { getStudentPerformanceAnalytics } from '../services/performanceAnalyticsService';
import { computeGroupedAttemptAverages, buildFiveSourceComparison } from '../services/unifiedAnalyticsModel';

async function runMarkListUnifiedTests() {
  const originalQuery = (pool as any).query.bind(pool);

  // Scenario toggle so we can test both standard entitlements and Test Batch subscription bundle
  let mockEntitlements: Array<{ module_key: string; plan_id: string; status: string; activated_at: Date; expires_at: null }> = [];

  (pool as any).query = async (sqlInput: any, params?: any[]) => {
    const sql = typeof sqlInput === 'string' ? sqlInput : String(sqlInput?.text || '');

    // Schema / DDL checks
    if (/ALTER TABLE|CREATE INDEX|CREATE TABLE/i.test(sql)) {
      return { rows: [], rowCount: 0 };
    }

    // Award settings
    if (/FROM\s+award_settings/i.test(sql)) {
      return {
        rows: [
          {
            gold_min_percentage: 90,
            platinum_min_percentage: 80,
            silver_min_percentage: 70,
          },
        ],
        rowCount: 1,
      };
    }

    // Migrated mock test keys in test_batch_tests
    if (/FROM\s+test_batch_tests/i.test(sql) && /legacy_mock_test_id/i.test(sql)) {
      return { rows: [{ id_str: 'migrated-mock-1', slug: 'migrated-unit-slug' }], rowCount: 1 };
    }

    // Subscriptions & entitlements
    if (/FROM\s+student_module_entitlements/i.test(sql)) {
      return { rows: mockEntitlements, rowCount: mockEntitlements.length };
    }
    if (/FROM\s+subscription_transactions/i.test(sql)) {
      return { rows: [], rowCount: 0 };
    }

    // Rank calculation
    if (/WITH\s+student_best\s+AS/i.test(sql)) {
      return { rows: [], rowCount: 0 };
    }

    // Unmirrored Current Affairs attempts (read from current_affairs_attempts joined with current_affairs_days)
    if (/FROM\s+current_affairs_attempts\s+ca/i.test(sql)) {
      return {
        rows: [
          {
            ca_attempt_id: 501,
            score: 2,
            total_questions: 3,
            answers: { '10': 1, '11': 0 }, // 10=correct(1), 11=wrong(expected 2), 12=unanswered
            completed_at: '2026-12-28T10:30:00.000Z',
            day_id: 77,
            affairs_date: '2026-12-28',
            day_title: 'TNPSC Daily CA - Dec 28',
          },
        ],
        rowCount: 1,
      };
    }

    // Current Affairs items (including explanation)
    if (/FROM\s+current_affairs_items/i.test(sql)) {
      return {
        rows: [
          {
            id: 10,
            day_id: 77,
            topic_key: 'indian-polity-governance',
            topic_label: 'Indian Polity',
            question_text: 'Which Article deals with the Finance Commission?',
            options: ['Article 270', 'Article 280', 'Article 300', 'Article 324'],
            correct_answer: 1,
            explanation: 'Article 280 of the Constitution provides for a Finance Commission.',
          },
          {
            id: 11,
            day_id: 77,
            topic_key: 'tamil-nadu-government-schemes',
            topic_label: 'TN Schemes',
            question_text: 'Where is the headquarters of TIDEL Park located?',
            options: ['Madurai', 'Trichy', 'Chennai', 'Salem'],
            correct_answer: 2,
            explanation: 'TIDEL Park is headquartered in Taramani, Chennai.',
          },
          {
            id: 12,
            day_id: 77,
            topic_key: 'science-technology-space',
            topic_label: 'Science & Tech',
            question_text: 'Which ISRO centre launches PSLV rockets?',
            options: ['VSSC', 'SDSC Sriharikota', 'ISAC', 'SAC'],
            correct_answer: 1,
            explanation: 'Satish Dhawan Space Centre (SHAR), Sriharikota is ISRO’s launchport.',
          },
        ],
        rowCount: 3,
      };
    }

    // Main mock_test_attempts query (MarkList uses alias 'a', PerformanceAnalytics queries directly)
    if (/FROM\s+mock_test_attempts\b/i.test(sql)) {
      assert.equal(params?.[0], 1);
      return {
        rows: [
          {
            id: 101,
            attempt_uuid: 'uuid-101',
            test_id: 'tb-5',
            resolved_test_key: 'tb-5',
            test_title: 'Test Batch Demo 1',
            category: 'group4',
            subject: 'Pothu Tamil',
            assessment_type: 'test_batch',
            source_type: 'test_batch',
            batch_id: '1',
            pyq_year: null,
            negative_marks: 0,
            unanswered_e_count: 0,
            dropped_count: 0,
            multi_answer_count: 0,
            attempt_number: 1,
            total_questions: 10,
            attempted_questions: 10,
            correct_answers: 9,
            incorrect_answers: 1,
            unanswered_questions: 0,
            score: '13.5',
            max_score: '15',
            percentage: '90',
            time_spent_seconds: 120,
            started_at: '2026-12-29T09:00:00.000Z',
            completed_at: '2026-12-29T09:02:00.000Z',
            group_id: 'group4',
            subject_id: null,
            standard_id: null,
            unit_id: 8,
            lesson_id: null,
            lesson_title: null,
            mock_test_format: 'unit_wise',
            grade: 'A+',
            award_type: 'GOLD',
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
          },
          {
            id: 102,
            attempt_uuid: 'uuid-102',
            test_id: 'pyp-2024',
            resolved_test_key: 'pyp-2024',
            test_title: 'TNPSC Group 4 (2024)',
            category: 'group4',
            subject: 'General Studies',
            assessment_type: 'previous_paper',
            source_type: 'pyq',
            batch_id: null,
            pyq_year: 2024,
            negative_marks: 0,
            unanswered_e_count: 1,
            dropped_count: 0,
            multi_answer_count: 0,
            attempt_number: 1,
            total_questions: 10,
            attempted_questions: 9,
            correct_answers: 8,
            incorrect_answers: 1,
            unanswered_questions: 1,
            score: '12',
            max_score: '15',
            percentage: '80',
            time_spent_seconds: 240,
            started_at: '2026-12-27T08:00:00.000Z',
            completed_at: '2026-12-27T08:04:00.000Z',
            group_id: 'group4',
            subject_id: null,
            standard_id: null,
            unit_id: null,
            lesson_id: null,
            lesson_title: null,
            mock_test_format: 'mcq_practice',
            grade: 'A',
            award_type: 'PLATINUM',
            pyp_year: 2024,
            pyp_exam: 'TNPSC Group 4',
            pyp_subjects: 'General Studies',
            mt_test_category: null,
            mt_tnpsc_group: null,
            mt_subject: null,
            mt_standard: null,
            mt_unit: null,
            mt_lesson: null,
            mt_negative_marking: null,
          },
          {
            id: 103,
            attempt_uuid: 'uuid-103',
            test_id: 'mock-full-1',
            resolved_test_key: 'mock-full-1',
            test_title: 'Full Length Mock Test 1',
            category: 'group1',
            subject: 'General Studies',
            assessment_type: 'mock_test',
            source_type: null, // legacy row without explicit source_type
            batch_id: null,
            pyq_year: null,
            negative_marks: 0,
            unanswered_e_count: 0,
            dropped_count: 0,
            multi_answer_count: 0,
            attempt_number: 1,
            total_questions: 20,
            attempted_questions: 20,
            correct_answers: 15,
            incorrect_answers: 5,
            unanswered_questions: 0,
            score: '15',
            max_score: '20',
            percentage: '75',
            time_spent_seconds: 400,
            started_at: '2026-12-26T14:00:00.000Z',
            completed_at: '2026-12-26T14:06:40.000Z',
            group_id: 'group1',
            subject_id: null,
            standard_id: null,
            unit_id: null,
            lesson_id: null,
            lesson_title: null,
            mock_test_format: 'full_length',
            grade: 'B+',
            award_type: 'SILVER',
            pyp_year: null,
            pyp_exam: null,
            pyp_subjects: null,
            mt_test_category: 'full_length',
            mt_tnpsc_group: 'group1',
            mt_subject: 'General Studies',
            mt_standard: null,
            mt_unit: null,
            mt_lesson: null,
            mt_negative_marking: null,
          },
          {
            id: 104,
            attempt_uuid: 'uuid-104',
            test_id: 'lesson-6-1',
            resolved_test_key: 'lesson-6-1',
            test_title: 'Measurements & SI Units',
            category: 'group1',
            subject: 'General Science',
            assessment_type: 'lesson_quiz',
            source_type: 'samacheer',
            batch_id: null,
            pyq_year: null,
            negative_marks: 0,
            unanswered_e_count: 0,
            dropped_count: 0,
            multi_answer_count: 0,
            attempt_number: 1,
            total_questions: 5,
            attempted_questions: 5,
            correct_answers: 4,
            incorrect_answers: 1,
            unanswered_questions: 0,
            score: '4',
            max_score: '5',
            percentage: '80',
            time_spent_seconds: 60,
            started_at: '2026-12-25T11:00:00.000Z',
            completed_at: '2026-12-25T11:01:00.000Z',
            group_id: 'group1',
            subject_id: 'general-studies',
            standard_id: 6,
            unit_id: 1,
            lesson_id: '1.1',
            lesson_title: 'Measurements & SI Units',
            mock_test_format: 'mcq_practice',
            grade: 'A',
            award_type: 'PLATINUM',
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
          },
        ],
        rowCount: 4,
      };
    }

    return { rows: [], rowCount: 0 };
  };

  try {
    // 1. All Results merges all 5 sources and sorts strictly latest-first
    const allRes = await getStudentMarkList(1, {});
    assert.equal(allRes.allResults.length, 5, 'All 5 sources appear once in unified All Results');
    assert.deepEqual(
      allRes.allResults.map((r) => r.sourceLabel),
      ['Test Batch', 'Current Affairs', 'Previous Year Paper', 'Mock Test', 'MCQ Practice'],
      'Sorted latest first by completed_at DESC with accurate source labels'
    );

    // Confirm latest-first timestamps monotonically decrease
    for (let i = 1; i < allRes.allResults.length; i += 1) {
      const prevTs = new Date(allRes.allResults[i - 1].latestAttempt.completedAt).getTime();
      const curTs = new Date(allRes.allResults[i].latestAttempt.completedAt).getTime();
      assert.ok(prevTs >= curTs, 'All Results must be sorted latest first');
    }

    // 2. Summary totals include Current Affairs (1 attempt, 2 attempted Qs, 1 correct, 1 score, 3 max) ONCE
    // Expected sums:
    // Tests: 10 (TB) + 2 (CA) + 9 (PYQ) + 20 (Mock) + 5 (MCQ) = 46 attempted questions
    // Correct: 9 + 1 + 8 + 15 + 4 = 37
    // Marks: 13.5 + 1 + 12 + 15 + 4 = 45.5 / (15 + 3 + 15 + 20 + 5 = 58)
    assert.equal(allRes.summary.totalTestsCompleted, 5);
    assert.equal(allRes.summary.totalQuestionsAttempted, 46);
    assert.equal(allRes.summary.overallMarksObtained, 45.5);
    assert.equal(allRes.summary.overallMaxMarks, 58);

    // 3. Single-source filters work cleanly
    const caOnly = await getStudentMarkList(1, { sourceType: 'current_affairs' });
    assert.equal(caOnly.allResults.length, 1);
    assert.equal(caOnly.allResults[0].sourceLabel, 'Current Affairs');

    const mcqOnly = await getStudentMarkList(1, { sourceType: 'mcq_practice' });
    assert.equal(mcqOnly.allResults.length, 1);
    assert.equal(mcqOnly.allResults[0].testTitle, 'Measurements & SI Units');

    const pypOnly = await getStudentMarkList(1, { sourceType: 'previous_paper' });
    assert.equal(pypOnly.allResults.length, 1);
    assert.equal(pypOnly.allResults[0].testTitle, 'TNPSC Group 4 (2024)');

    const mockOnly = await getStudentMarkList(1, { sourceType: 'mock_test' });
    assert.equal(mockOnly.allResults.length, 1);
    assert.equal(mockOnly.allResults[0].testTitle, 'Full Length Mock Test 1');

    const tbOnly = await getStudentMarkList(1, { sourceType: 'test_batch' });
    assert.equal(tbOnly.allResults.length, 1);
    assert.equal(tbOnly.allResults[0].testTitle, 'Test Batch Demo 1');

    // 4. Current Affairs detailed scorecard includes question text, options, answer status, and explanation
    const caDetail = await getStudentScorecardDetail(1, -501);
    assert.ok(caDetail, 'Detailed scorecard loads for Current Affairs attempt');
    assert.equal(caDetail.questionResponses.length, 3);
    assert.equal(caDetail.questionResponses[0].status, 'correct');
    assert.equal(caDetail.questionResponses[1].status, 'incorrect');
    assert.equal(caDetail.questionResponses[2].status, 'unanswered');
    assert.ok(
      caDetail.questionResponses[0].explanation?.includes('Article 280'),
      'Current Affairs explanation from current_affairs_items is returned'
    );

    // 5. Test Batch subscription bundle labels included modules without double-counting
    mockEntitlements = [
      { module_key: 'mcq_practice', plan_id: 'test_batch', status: 'active', activated_at: new Date(), expires_at: null },
      { module_key: 'mock_test', plan_id: 'test_batch', status: 'active', activated_at: new Date(), expires_at: null },
      { module_key: 'previous_papers', plan_id: 'test_batch', status: 'active', activated_at: new Date(), expires_at: null },
    ];
    const subscribedAll = await getStudentMarkList(1, {});
    assert.equal(subscribedAll.allResults.length, 5, 'Test Batch subscription never creates duplicate rows');
    assert.equal(subscribedAll.summary.totalTestsCompleted, 5, 'Summary never double-counts attempts');

    const subscribedTbFilter = await getStudentMarkList(1, { sourceType: 'test_batch' });
    assert.equal(subscribedTbFilter.allResults.length, 4, 'Test Batch filter returns TB + bundled MCQ/PYQ/Mock once each');
    assert.ok(
      subscribedTbFilter.allResults.every((r) => r.sourceLabel === 'Test Batch'),
      'Bundled attempts under active Test Batch subscription show Test Batch label'
    );

    // 6. Verify First, Best, Last & Overall % source comparison boxes across MarkList & PerformanceAnalytics
    assert.ok(Array.isArray(allRes.sourceComparison) && allRes.sourceComparison.length === 5);
    assert.deepEqual(
      allRes.sourceComparison.map((s) => s.sourceType),
      ['samacheer', 'mock_test', 'current_affairs', 'pyq', 'test_batch']
    );
    const caBox = allRes.sourceComparison.find((s) => s.sourceType === 'current_affairs')!;
    assert.equal(caBox.overallPercentage, 33.3);
    assert.equal(caBox.firstAttemptScore, 33.3);
    assert.equal(caBox.bestAttemptScore, 33.3);
    assert.equal(caBox.lastAttemptScore, 33.3);
    assert.equal(caBox.avgMarksObtained, 1);
    assert.equal(caBox.avgMaxMarks, 3);

    // Shared multi-attempt calculator check (chronological First -> Best -> Last + Overall %)
    const multiStats = computeGroupedAttemptAverages([
      { id: 1, testKey: 't1', sourceType: 'mock_test', percentage: 60, score: 6, maxScore: 10, attemptedQuestions: 10, correctAnswers: 6, completedAt: '2026-12-20T10:00:00Z' },
      { id: 2, testKey: 't1', sourceType: 'mock_test', percentage: 90, score: 9, maxScore: 10, attemptedQuestions: 10, correctAnswers: 9, completedAt: '2026-12-21T10:00:00Z' },
      { id: 3, testKey: 't2', sourceType: 'mock_test', percentage: 75, score: 15, maxScore: 20, attemptedQuestions: 20, correctAnswers: 15, completedAt: '2026-12-22T10:00:00Z' },
    ]);
    assert.equal(multiStats.firstAttemptScore, 60);
    assert.equal(multiStats.bestAttemptScore, 90);
    assert.equal(multiStats.lastAttemptScore, 75);
    assert.equal(multiStats.overallPercentage, 75);
    assert.equal(multiStats.avgMarksObtained, 10);

    // Empty category explicit 0/0% default check (no null/NaN)
    const emptyBoxes = buildFiveSourceComparison([]);
    assert.equal(emptyBoxes.length, 5);
    assert.equal(emptyBoxes[0].totalAttempts, 0);
    assert.equal(emptyBoxes[0].overallPercentage, 0);
    assert.equal(emptyBoxes[0].firstAttemptScore, 0);
    assert.equal(emptyBoxes[0].bestAttemptScore, 0);
    assert.equal(emptyBoxes[0].lastAttemptScore, 0);
    assert.equal(emptyBoxes[0].avgMarksObtained, 0);
    assert.equal(emptyBoxes[0].avgMaxMarks, 0);

    // Coerce NaN/undefined inputs to numeric 0
    const nanCoerced = computeGroupedAttemptAverages([
      { id: 9, testKey: 't-nan', sourceType: 'pyq', percentage: Number.NaN, attemptedQuestions: 0, correctAnswers: 0, completedAt: '2026-12-20T10:00:00Z' },
    ]);
    assert.equal(nanCoerced.overallPercentage, 0);
    assert.equal(nanCoerced.firstAttemptScore, 0);
    assert.equal(nanCoerced.bestAttemptScore, 0);
    assert.equal(nanCoerced.lastAttemptScore, 0);

    // PerformanceAnalytics returns matching 5-source comparison boxes & deduplicated Test Batch
    mockEntitlements = [];
    const pa = await getStudentPerformanceAnalytics(1, { range: 'all', source: 'all' });
    assert.ok(Array.isArray(pa.sourceComparison) && pa.sourceComparison.length === 5);
    assert.deepEqual(
      pa.sourceComparison.map((s) => s.sourceType),
      ['samacheer', 'mock_test', 'current_affairs', 'pyq', 'test_batch']
    );

    console.log('MARK_LIST_UNIFIED_TESTS_PASSED=true (MarkList + PerformanceAnalytics 5-source boxes verified)');
  } finally {
    (pool as any).query = originalQuery;
  }
}

runMarkListUnifiedTests().catch((err) => {
  console.error('MARK_LIST_UNIFIED_TESTS_FAILED:', err);
  process.exit(1);
});
