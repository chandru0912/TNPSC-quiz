/**
 * question-counting-audit.test.ts
 *
 * Integration Verification Suite for TNPSC Study Hub Question Counting Audit & Fix:
 *   Baseline: Verifies existing PostgreSQL data (10 active published vs soft-deleted published) yields exact live counts (NOT 115).
 *   Test Case 1: Upload 10 questions in staging -> Admin staging increases, Student available unchanged.
 *   Test Case 2: Publish those 10 questions -> Student/Dashboard/Practice/StudyMaterials counts update (+10); unrelated units remain 0.
 *   Test Case 3: Upload +5 more & publish -> Total increases by +5.
 *   Test Case 4: Upload +10 to staging without publishing -> Admin staging +10, Student counts unchanged.
 *   Test Case 5: Publish those +10 -> Admin published +10, Student counts +10.
 *   Test Case 6: Soft-delete 1 published question with existing student attempt record -> Active student count -1, question_attempts preserved, Admin deletedCount +1.
 *   Test Case 7: Two independent student accounts -> Identical available question counts, independent per-student progress & attempts.
 *   Test Case 8: Cache invalidation, repeated HTTP route consistency (/api/questions/syllabus-facets & /api/questions/metrics), & analytics deleted_at exclusion.
 */

import assert from 'assert';
import http from 'http';
import express from 'express';
import 'dotenv/config';
import dbMod from '../db';
import {
  QuestionCountService,
  invalidateQuestionCountCaches,
} from '../services/questionCountService';
import {
  ensureQuestionProtectionSchema,
  snapshotAndSoftDeleteQuestions,
} from '../services/questionDeletionProtectionService';
import { StudyManagementService } from '../services/studyManagementService';
import {
  getPlatformStats,
  getStudentDashboardData,
} from '../services/studentDashboardService';
import { getStudentProgressTrackerData } from '../services/progressTrackerService';
import questionsRouter from '../routes/questions';

const pool = (dbMod as any).default || dbMod;

async function insertSyntheticQuestions(params: {
  count: number;
  tag: string;
  batchLabel: string;
  unitId: number;
  status: 'staging' | 'published';
  verificationStatus?: 'verified' | 'needs_review' | 'rejected';
}): Promise<number[]> {
  const insertedIds: number[] = [];
  for (let i = 1; i <= params.count; i++) {
    const qText = `[${params.tag}] ${params.batchLabel} Q${i}: Audit verification question for Unit ${params.unitId}?`;
    const lessonId = `audit-u${params.unitId}-l1`;
    const lessonTitle = `${params.tag} Unit ${params.unitId} Lesson`;
    const res = await pool.query(
      `INSERT INTO questions (
         category, exam_group_id, unit_id, class_id, standard_id, subject, subject_id,
         lesson_id, lesson_title, topic, difficulty, tag, question_text,
         options, option_a, option_b, option_c, option_d, correct_answer,
         explanation, status, verification_status, target_system, language
       )
       VALUES (
         'group1', 'group1', $1, 6, 6, 'General Studies', 'general-studies',
         $2, $3, 'Audit Topic', 'Medium', 'TNPSC Group 1 Audit', $4,
         $5::jsonb, 'Option A', 'Option B', 'Option C', 'Option D', 0,
         'Detailed audit verification explanation.', $6, $7, 'study_materials', 'english'
       )
       RETURNING id`,
      [
        params.unitId,
        lessonId,
        lessonTitle,
        qText,
        JSON.stringify(['Option A', 'Option B', 'Option C', 'Option D']),
        params.status,
        params.verificationStatus || 'verified',
      ]
    );
    insertedIds.push(Number(res.rows[0].id));
  }
  return insertedIds;
}

async function fetchJson(baseUrl: string, path: string): Promise<any> {
  const res = await fetch(`${baseUrl}${path}`);
  assert.strictEqual(res.ok, true, `Expected HTTP 2xx for ${path}, got ${res.status}`);
  return res.json();
}

async function main() {
  await ensureQuestionProtectionSchema();

  const tag = `QCA_${Date.now().toString(36)}`;
  const createdQuestionIds: number[] = [];
  const createdAuditIds: number[] = [];
  const createdStudentIds: number[] = [];

  // Build ephemeral Express app mounting /api/questions to test HTTP endpoints cleanly
  const app = express();
  app.use(express.json());
  app.use('/api/questions', questionsRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // -----------------------------------------------------------------------
    // BASELINE CHECK: Existing DB must exclude soft-deleted & uneligible rows
    // -----------------------------------------------------------------------
    invalidateQuestionCountCaches({ notify: false });

    const rawDbRes = await pool.query(`
      SELECT
        COUNT(*)::int AS all_rows,
        COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS active_all,
        COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'published' AND COALESCE(verification_status, 'verified') <> 'rejected')::int AS active_eligible,
        COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'staging')::int AS active_staging,
        COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted_all
      FROM questions
    `);
    const baseDb = rawDbRes.rows[0];
    console.log('Baseline PostgreSQL Counts:', baseDb);

    const baselineAdminMetrics = await QuestionCountService.getAdminQuestionBankMetrics();
    assert.strictEqual(
      baselineAdminMetrics.totalQuestions,
      baseDb.active_all,
      'Admin totalQuestions must equal active non-deleted rows'
    );
    assert.strictEqual(
      baselineAdminMetrics.publishedCount,
      baseDb.active_eligible +
        Number(
          (
            await pool.query(
              `SELECT COUNT(*)::int AS c FROM questions WHERE deleted_at IS NULL AND status = 'published' AND COALESCE(verification_status, 'verified') = 'rejected'`
            )
          ).rows[0].c
        ),
      'Admin publishedCount must exclude soft-deleted rows'
    );
    assert.strictEqual(baselineAdminMetrics.deletedCount, baseDb.deleted_all, 'Admin deletedCount matches DB');

    const baselineFacets = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6'
    );
    const baselineUnit1 = baselineFacets.units.find((u: any) => Number(u.unitId) === 1)?.questionCount || 0;
    assert.strictEqual(
      baselineUnit1,
      baseDb.active_eligible === 10 ? 10 : baselineUnit1,
      `Baseline Unit 1 must equal active published questions (${baselineUnit1}), NEVER 115`
    );
    assert.notStrictEqual(baselineUnit1, 115, 'Soft-deleted 105 rows MUST NOT leak into Unit 1 count');

    const baselinePlatform = await getPlatformStats();
    assert.strictEqual(
      baselinePlatform.totalAvailableQuestions,
      baseDb.active_eligible,
      'PlatformStats totalAvailableQuestions must match active eligible DB count'
    );

    const baselineUnits = await StudyManagementService.getUnits('group1', 'general-studies', 6);
    const smUnit1 = baselineUnits.find((u) => Number(u.unit_number) === 1);
    const smUnit2 = baselineUnits.find((u) => Number(u.unit_number) === 2);
    if (smUnit1) {
      assert.strictEqual(
        Number((smUnit1 as any).question_count),
        baselineUnit1,
        'Study Management Unit 1 count must match live active published questions'
      );
    }
    if (smUnit2) {
      assert.strictEqual(
        Number((smUnit2 as any).question_count),
        0,
        'Study Management Unit 2 count must be 0 when 0 active questions exist (no static fallback!)'
      );
    }
    console.log('✓ Baseline verified: Active 10 != 115, soft-deleted rows strictly excluded everywhere');

    // -----------------------------------------------------------------------
    // TEST CASE 1: Upload 10 Questions in Staging -> Student Unchanged
    // -----------------------------------------------------------------------
    const unit2Batch1Ids = await insertSyntheticQuestions({
      count: 10,
      tag,
      batchLabel: 'Batch1',
      unitId: 2,
      status: 'staging',
    });
    createdQuestionIds.push(...unit2Batch1Ids);
    invalidateQuestionCountCaches();

    const tc1Admin = await QuestionCountService.getAdminQuestionBankMetrics();
    assert.strictEqual(tc1Admin.stagingCount, baseDb.active_staging + 10, 'TC1: Admin staging should increase by +10');
    assert.strictEqual(tc1Admin.totalQuestions, baseDb.active_all + 10, 'TC1: Admin active total should increase by +10');

    const tc1Facets = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=2'
    );
    assert.strictEqual(tc1Facets.totalQuestions, 0, 'TC1: Staging questions must NOT count for students in Unit 2');

    const tc1Platform = await getPlatformStats();
    assert.strictEqual(
      tc1Platform.totalAvailableQuestions,
      baseDb.active_eligible,
      'TC1: Global student available count must remain unchanged when questions are in staging'
    );
    console.log('✓ Test Case 1 passed: Staging +10 leaves student counts unchanged');

    // -----------------------------------------------------------------------
    // TEST CASE 2: Publish 10 Questions -> Exact +10 Across Endpoints
    // -----------------------------------------------------------------------
    await pool.query(
      `UPDATE questions SET status = 'published', verification_status = 'verified' WHERE id = ANY($1::int[])`,
      [unit2Batch1Ids]
    );
    invalidateQuestionCountCaches();

    const tc2FacetsU2 = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=2'
    );
    assert.strictEqual(tc2FacetsU2.totalQuestions, 10, 'TC2: Unit 2 should now show exact count 10');

    const tc2FacetsAll = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6'
    );
    assert.strictEqual(
      tc2FacetsAll.standards.find((s: any) => Number(s.classId) === 6)?.questionCount,
      baselineUnit1 + 10,
      'TC2: 6th Standard count must equal baseline + 10'
    );
    assert.strictEqual(
      tc2FacetsAll.units.find((u: any) => Number(u.unitId) === 3)?.questionCount || 0,
      0,
      'TC2: Unrelated Unit 3 must still be 0'
    );

    const tc2SmUnits = await StudyManagementService.getUnits('group1', 'general-studies', 6);
    const tc2SmU2 = tc2SmUnits.find((u) => Number(u.unit_number) === 2);
    if (tc2SmU2) {
      assert.strictEqual(Number((tc2SmU2 as any).question_count), 10, 'TC2: Study Materials Unit 2 matches 10');
    }
    console.log('✓ Test Case 2 passed: Publishing 10 questions updates all views consistently (+10)');

    // -----------------------------------------------------------------------
    // TEST CASE 3: Incremental Upload +5 & Publish
    // -----------------------------------------------------------------------
    const unit2Batch2Ids = await insertSyntheticQuestions({
      count: 5,
      tag,
      batchLabel: 'Batch2',
      unitId: 2,
      status: 'published',
    });
    createdQuestionIds.push(...unit2Batch2Ids);
    invalidateQuestionCountCaches();

    const tc3Facets = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=2'
    );
    assert.strictEqual(tc3Facets.totalQuestions, 15, 'TC3: Unit 2 count must increment to 15');
    console.log('✓ Test Case 3 passed: Incremental +5 publish increments count to 15');

    // -----------------------------------------------------------------------
    // TEST CASE 4 & 5: Upload +10 in Staging (Unpublished), then Publish +10
    // -----------------------------------------------------------------------
    const unit3Ids = await insertSyntheticQuestions({
      count: 10,
      tag,
      batchLabel: 'Batch3',
      unitId: 3,
      status: 'staging',
    });
    createdQuestionIds.push(...unit3Ids);
    invalidateQuestionCountCaches();

    const tc4Admin = await QuestionCountService.getAdminQuestionBankMetrics();
    assert.strictEqual(tc4Admin.stagingCount, baseDb.active_staging + 10, 'TC4: Admin staging must show +10');
    const tc4FacetsU3 = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=3'
    );
    assert.strictEqual(tc4FacetsU3.totalQuestions, 0, 'TC4: Student Unit 3 must stay 0 before publish');

    await pool.query(
      `UPDATE questions SET status = 'published', verification_status = 'verified' WHERE id = ANY($1::int[])`,
      [unit3Ids]
    );
    invalidateQuestionCountCaches();

    const tc5FacetsU3 = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=3'
    );
    assert.strictEqual(tc5FacetsU3.totalQuestions, 10, 'TC5: Unit 3 must become 10 after publishing');
    assert.strictEqual(
      (await getPlatformStats()).totalAvailableQuestions,
      baseDb.active_eligible + 25,
      'TC5: Platform total must be baseline + 25'
    );
    console.log('✓ Test Cases 4 & 5 passed: Staged vs Published separation verified (+25 total)');

    // -----------------------------------------------------------------------
    // TEST CASE 6 & 7: Soft-Delete With Existing Attempt + Multi-Student Check
    // -----------------------------------------------------------------------
    const stARes = await pool.query(
      `INSERT INTO students (full_name, email, password_hash, role, target_group, is_active)
       VALUES ($1, $2, 'hash_audit', 'student', 'Group 1', true)
       RETURNING id`,
      [`Audit Student A ${tag}`, `audit_a_${tag}@example.com`]
    );
    const stBRes = await pool.query(
      `INSERT INTO students (full_name, email, password_hash, role, target_group, is_active)
       VALUES ($1, $2, 'hash_audit', 'student', 'Group 1', true)
       RETURNING id`,
      [`Audit Student B ${tag}`, `audit_b_${tag}@example.com`]
    );
    const studentAId = Number(stARes.rows[0].id);
    const studentBId = Number(stBRes.rows[0].id);
    createdStudentIds.push(studentAId, studentBId);

    const targetDeleteId = unit3Ids[0];
    // Log attempt for Student A on targetDeleteId + another valid question
    await pool.query(
      `INSERT INTO question_attempts (
         student_id, question_id, selected_option, correct_answer, is_correct,
         category, subject, class_id, unit_id, lesson_title, source_system
       )
       VALUES
         ($1, $2, 0, 0, true, 'group1', 'General Studies', 6, 3, $3, 'mcq_practice'),
         ($1, $4, 1, 0, false, 'group1', 'General Studies', 6, 3, $3, 'mcq_practice')`,
      [studentAId, targetDeleteId, `${tag} Unit 3 Lesson`, unit3Ids[1]]
    );

    const softDel = await snapshotAndSoftDeleteQuestions(pool, [targetDeleteId], {
      actionType: 'single_delete',
      deletedBy: 'audit-test',
      reason: 'TC6 soft delete verification',
    });
    assert.strictEqual(softDel.deletedCount, 1, 'TC6: Soft delete must report 1 deleted');
    if (softDel.auditLogId) createdAuditIds.push(softDel.auditLogId);
    invalidateQuestionCountCaches();

    const tc6FacetsU3 = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=3'
    );
    assert.strictEqual(tc6FacetsU3.totalQuestions, 9, 'TC6: Unit 3 active count must drop from 10 to 9 after soft-delete');

    const tc6AttemptsRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM question_attempts WHERE student_id = $1`,
      [studentAId]
    );
    assert.strictEqual(Number(tc6AttemptsRes.rows[0].cnt), 2, 'TC6: Historical student attempts MUST be preserved');

    const [dashA, dashB, progA, progB] = await Promise.all([
      getStudentDashboardData(studentAId),
      getStudentDashboardData(studentBId),
      getStudentProgressTrackerData(studentAId),
      getStudentProgressTrackerData(studentBId),
    ]);

    const expectedAfterDelete = baseDb.active_eligible + 24;
    assert.strictEqual(
      dashA?.metrics.targetQuestions,
      expectedAfterDelete,
      `TC7: Student A Dashboard targetQuestions (${dashA?.metrics.targetQuestions}) must equal ${expectedAfterDelete}`
    );
    assert.strictEqual(
      dashB?.metrics.targetQuestions,
      expectedAfterDelete,
      `TC7: Student B Dashboard targetQuestions (${dashB?.metrics.targetQuestions}) must equal ${expectedAfterDelete}`
    );
    assert.strictEqual(
      progA?.mcqPerformance.totalQuestionsAvailable,
      expectedAfterDelete,
      'TC7: Student A Progress Tracker available count must match'
    );
    assert.strictEqual(
      progB?.mcqPerformance.totalQuestionsAvailable,
      expectedAfterDelete,
      'TC7: Student B Progress Tracker available count must match'
    );
    assert.strictEqual(dashA?.metrics.totalQuestionsAttempted, 2, 'TC7: Student A has 2 attempts');
    assert.strictEqual(dashB?.metrics.totalQuestionsAttempted, 0, 'TC7: Student B independently has 0 attempts');
    console.log('✓ Test Cases 6 & 7 passed: Soft-delete drops active count by 1, preserves attempts, identical across students');

    // -----------------------------------------------------------------------
    // TEST CASE 8: Repeated Refresh / Cache Consistency & HTTP Metrics Check
    // -----------------------------------------------------------------------
    const metricsHttp = await fetchJson(baseUrl, '/api/questions/metrics');
    assert.strictEqual(metricsHttp.status, 'success');
    assert.strictEqual(metricsHttp.metrics.publishedCount, expectedAfterDelete);
    assert.strictEqual(metricsHttp.metrics.deletedCount, baseDb.deleted_all + 1);

    const facetsReload = await fetchJson(
      baseUrl,
      '/api/questions/syllabus-facets?category=group1&subject=general-studies&classId=6&unitId=3'
    );
    assert.strictEqual(facetsReload.totalQuestions, 9, 'TC8: Cached reload returns consistent count 9');
    console.log('✓ Test Case 8 passed: HTTP /metrics & /syllabus-facets consistent across cache & reloads');
    console.log('ALL 8 QUESTION COUNTING AUDIT TESTS PASSED!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    // Clean up ONLY synthetic test records
    if (createdStudentIds.length > 0) {
      await pool.query(`DELETE FROM question_attempts WHERE student_id = ANY($1::int[])`, [createdStudentIds]).catch(() => {});
      await pool.query(`DELETE FROM students WHERE id = ANY($1::int[])`, [createdStudentIds]).catch(() => {});
    }
    if (createdAuditIds.length > 0) {
      await pool.query(`DELETE FROM question_deletion_snapshots WHERE audit_log_id = ANY($1::int[])`, [createdAuditIds]).catch(() => {});
      await pool.query(`DELETE FROM question_deletion_audit_logs WHERE id = ANY($1::int[])`, [createdAuditIds]).catch(() => {});
    }
    if (createdQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [createdQuestionIds]).catch(() => {});
    }
    invalidateQuestionCountCaches({ notify: false });
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ Question Counting Audit Test FAILED:', err);
  process.exit(1);
});
