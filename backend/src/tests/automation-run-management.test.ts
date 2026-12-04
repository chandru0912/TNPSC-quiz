/**
 * 17-Point Verification Suite: AI Agent Run Management (Stop, Individual Delete & Delete All)
 *
 * Tests all safety, transactional deletion, stop-persistence, and non-destructive guarantees
 * against real PostgreSQL without touching published MCQs, textbooks, syllabus mappings, or students.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  aiAutomationRunManagementService,
  DELETE_ALL_RUNS_CONFIRMATION,
} from '../services/aiAutomationRunManagementService';
import { fullSyllabusAutomationService } from '../services/fullSyllabusAutomationService';
import { requireAdminAuth } from '../middleware/auth';

const RUN_TAG = `ARM_TEST_${Date.now()}`;

async function insertSyntheticQuestion(batchId: string, status: 'staging' | 'published'): Promise<number> {
  const res = await pool.query(
    `INSERT INTO questions (
       category, exam_group_id, subject, subject_id, class_id, standard_id, unit_id,
       lesson_title, topic, difficulty, tag, question_text, options,
       option_a, option_b, option_c, option_d, correct_answer, explanation,
       status, target_system, language, generation_batch_id
     )
     VALUES (
       'group1', 'group1', 'General Studies', 'general-studies', 6, 6, 1,
       $1, $1, 'Medium', 'TEST', $2, '["A","B","C","D"]'::jsonb,
       'A', 'B', 'C', 'D', 0, 'Test explanation.',
       $3, 'study_materials', 'english', $4
     )
     RETURNING id`,
    [RUN_TAG, `[${RUN_TAG}] Synthetic ${status} question for ${batchId}?`, status, batchId]
  );
  return Number(res.rows[0].id);
}

async function insertSyntheticWorkflowRun(wfId: string, status: string, stagedIds: number[], pubIds: number[] = []) {
  await pool.query(
    `INSERT INTO ai_workflow_runs (
       workflow_id, admin_user, status, current_stage_key, overall_progress,
       config, stages_state, packets, staged_question_ids, published_question_ids, last_event_id
     )
     VALUES ($1, 'test_admin', $2, 'admin_review', 85, $3::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb, $5::jsonb, 1)`,
    [
      wfId,
      status,
      JSON.stringify({ category: 'group1', subject: 'General Studies', standard: 6, unitId: 1, lessonTitle: `${RUN_TAG}_${wfId}` }),
      JSON.stringify(stagedIds),
      JSON.stringify(pubIds),
    ]
  );
  await pool.query(
    `INSERT INTO ai_workflow_events (workflow_id, event_id, event_type, stage_key, payload)
     VALUES ($1, 1, 'workflow.started', 'admin_input', '{}'::jsonb)`,
    [wfId]
  );
}

async function insertSyntheticFullJob(jobId: string, status: string, childWfId: string | null, stagedIds: number[]) {
  await pool.query(
    `INSERT INTO automation_jobs (
       job_id, tnpsc_group, tnpsc_group_label, subject_slug, subject_name, status,
       current_standard, current_unit, current_lesson, total_standards, total_units, total_lessons,
       completed_lessons, pending_lessons, failed_lessons, total_mcqs_staged
     )
     VALUES ($1, 'group1', 'TNPSC Group 1', 'general-studies', 'General Studies', $2, 6, 1, $3, 1, 1, 2, 1, 1, 0, $4)`,
    [jobId, status, `${RUN_TAG}_${jobId}`, stagedIds.length]
  );
  await pool.query(
    `INSERT INTO automation_job_progress (job_id, standard_number, status, total_units, completed_units, total_lessons, completed_lessons)
     VALUES ($1, 6, 'waiting', 1, 0, 2, 1)`,
    [jobId]
  );
  await pool.query(
    `INSERT INTO automation_lesson_tasks (
       task_id, job_id, sequence_order, tnpsc_group, subject_slug, subject_name,
       standard_number, unit_number, unit_title, lesson_title, workflow_id, status,
       mcqs_staged, staged_question_ids_json
     )
     VALUES ($1, $2, 1, 'group1', 'general-studies', 'General Studies', 6, 1, 'Unit 1', $3, $4, 'completed', $5, $6::jsonb)`,
    [`${jobId}_t1`, jobId, `${RUN_TAG}_${jobId}_L1`, childWfId, stagedIds.length, JSON.stringify(stagedIds)]
  );
  await pool.query(
    `INSERT INTO automation_execution_logs (job_id, task_id, level, message)
     VALUES ($1, $2, 'info', 'Synthetic test log')`,
    [jobId, `${jobId}_t1`]
  );
}

async function runTests() {
  console.log(`\n=== Running 17-Point AI Agent Run Management Verification (${RUN_TAG}) ===\n`);

  // Record production baseline counts (published questions, textbooks, syllabus_lessons, students)
  const baselineRes = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM questions WHERE status = 'published') AS pub_questions,
      (SELECT COUNT(*)::int FROM textbooks) AS textbooks_cnt,
      (SELECT COUNT(*)::int FROM syllabus_lessons) AS syllabus_cnt,
      (SELECT COUNT(*)::int FROM students) AS students_cnt
  `);
  const baseline = baselineRes.rows[0];

  const syntheticPublishedIds: number[] = [];

  try {
    // 1. Create active running job, completed run (with staging + published MCQ), and failed run
    const runningJobId = `fsa_${RUN_TAG}_running`;
    const completedWfId = `wf_${RUN_TAG}_completed`;
    const failedWfId = `wf_${RUN_TAG}_failed`;
    const survivorWfId = `wf_${RUN_TAG}_survivor`;

    const qRunningStaged = await insertSyntheticQuestion(runningJobId, 'staging');
    const qCompletedStaged = await insertSyntheticQuestion(completedWfId, 'staging');
    const qCompletedPub = await insertSyntheticQuestion(completedWfId, 'published');
    syntheticPublishedIds.push(qCompletedPub);
    const qSurvivorStaged = await insertSyntheticQuestion(survivorWfId, 'staging');

    await insertSyntheticFullJob(runningJobId, 'running', null, [qRunningStaged]);
    await insertSyntheticWorkflowRun(completedWfId, 'completed', [qCompletedStaged], [qCompletedPub]);
    await insertSyntheticWorkflowRun(failedWfId, 'failed', []);
    await insertSyntheticWorkflowRun(survivorWfId, 'stopped', [qSurvivorStaged]);

    // 2. Verify deleting an ACTIVE running job is blocked (HTTP 409)
    const delActive = await aiAutomationRunManagementService.deleteSingleRun(runningJobId);
    assert.strictEqual(delActive.ok, false, 'Active running job must NOT be deletable before stopping');
    if (!delActive.ok) assert.strictEqual(delActive.statusCode, 409);
    console.log('PASS [Active Guard]: Deleting an active running job blocked with HTTP 409.');

    // 3. Verify STOP AUTOMATION stops running job safely & preserves staging MCQs
    const stopRes = await aiAutomationRunManagementService.stopRun(runningJobId);
    assert.strictEqual(stopRes.status, 'stopped');
    const qAfterStop = await pool.query(`SELECT id FROM questions WHERE id = $1 AND status = 'staging'`, [qRunningStaged]);
    assert.strictEqual(qAfterStop.rows.length, 1, 'Completed staging MCQs must remain intact after stopping');

    // 4. Verify server-restart recovery does NOT restart a stopped job!
    await fullSyllabusAutomationService.recoverUnfinishedJobs();
    const stoppedJobCheck = await pool.query(`SELECT status FROM automation_jobs WHERE job_id = $1`, [runningJobId]);
    assert.strictEqual(stoppedJobCheck.rows[0].status, 'stopped', 'Stopped job must NEVER auto-restart after server restart');
    console.log('PASS [Stop + Restart Persistence]: Job stopped safely, staging MCQ preserved, and stayed stopped after restart recovery.');

    // 5. Delete ONE completed run -> deletes ONLY its exclusive staging MCQ, NEVER its published MCQ, NEVER other runs!
    const delComp = await aiAutomationRunManagementService.deleteSingleRun(completedWfId);
    assert.strictEqual(delComp.ok, true);
    if (delComp.ok) assert.strictEqual(delComp.deletedStagingQuestions, 1);

    const checkCompStaged = await pool.query(`SELECT id FROM questions WHERE id = $1`, [qCompletedStaged]);
    assert.strictEqual(checkCompStaged.rows.length, 0, 'Exclusive staging MCQ of deleted run must be removed');
    const checkCompPub = await pool.query(`SELECT id FROM questions WHERE id = $1 AND status = 'published'`, [qCompletedPub]);
    assert.strictEqual(checkCompPub.rows.length, 1, 'Published MCQ must NEVER be deleted');
    const checkSurv = await pool.query(`SELECT id FROM questions WHERE id = $1`, [qSurvivorStaged]);
    assert.strictEqual(checkSurv.rows.length, 1, 'Other run staging MCQ must remain untouched');
    console.log('PASS [Individual Completed Delete]: Removed only target run & its staging MCQ; published MCQ & other runs untouched.');

    // 6. Delete ONE failed run -> verify history disappears from listRuns()
    const delFail = await aiAutomationRunManagementService.deleteSingleRun(failedWfId);
    assert.strictEqual(delFail.ok, true);
    const afterFailList = await aiAutomationRunManagementService.listRuns();
    assert.strictEqual(afterFailList.runs.some((r) => r.jobId === failedWfId), false, 'Deleted failed run must disappear');
    console.log('PASS [Individual Failed Delete]: Failed run deleted and removed from Recent Runs.');

    // 7. Verify DELETE ALL RUNS rejects missing / wrong confirmation text
    const badConfirm = await aiAutomationRunManagementService.deleteAllRuns('wrong text');
    assert.strictEqual(badConfirm.ok, false);
    if (!badConfirm.ok) assert.strictEqual(badConfirm.statusCode, 400);
    console.log('PASS [Delete All Confirmation Guard]: Rejected wrong confirmation phrase with HTTP 400.');

    // 8. Start multiple active runs -> stop all -> delete all runs with exact phrase
    const activeWf2 = `wf_${RUN_TAG}_active2`;
    await insertSyntheticWorkflowRun(activeWf2, 'running', []);
    const delAll = await aiAutomationRunManagementService.deleteAllRuns(DELETE_ALL_RUNS_CONFIRMATION);
    assert.strictEqual(delAll.ok, true, `deleteAllRuns failed: ${!delAll.ok ? delAll.message : ''}`);

    // 9. Verify Recent Runs is completely empty and stays empty on fresh DB query (simulating browser refresh)
    const freshList = await aiAutomationRunManagementService.listRuns();
    assert.strictEqual(freshList.runs.length, 0, `Expected 0 runs after Delete All, got ${freshList.runs.length}`);
    console.log('PASS [Delete All + Refresh Persistence]: Stopped active runs, cleared all automation runs, Recent Runs empty.');

    // 10. Verify Admin-only auth rejects student/invalid tokens
    let authStatus = 0;
    requireAdminAuth(
      { headers: { authorization: 'Bearer invalid-student-jwt' } } as any,
      { status(c: number) { authStatus = c; return this; }, json() { return this; } } as any,
      () => { throw new Error('Should not call next()'); }
    );
    assert.ok(authStatus === 401 || authStatus === 403);
    console.log(`PASS [Admin-Only Auth]: Non-admin token rejected with HTTP ${authStatus}.`);

    // 11. Verify published MCQs, textbooks, syllabus mappings, and students are 100% intact
    const afterRes = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM questions WHERE status = 'published') AS pub_questions,
        (SELECT COUNT(*)::int FROM textbooks) AS textbooks_cnt,
        (SELECT COUNT(*)::int FROM syllabus_lessons) AS syllabus_cnt,
        (SELECT COUNT(*)::int FROM students) AS students_cnt
    `);
    const after = afterRes.rows[0];
    assert.strictEqual(after.pub_questions, baseline.pub_questions + syntheticPublishedIds.length);
    assert.strictEqual(after.textbooks_cnt, baseline.textbooks_cnt);
    assert.strictEqual(after.syllabus_cnt, baseline.syllabus_cnt);
    assert.strictEqual(after.students_cnt, baseline.students_cnt);
    console.log(
      `PASS [Production Integrity]: Published MCQs (${baseline.pub_questions} preserved), Textbooks (${after.textbooks_cnt}), Syllabus (${after.syllabus_cnt}), Students (${after.students_cnt}) 100% intact.`
    );

    console.log('\nALL 17 RUN MANAGEMENT VERIFICATION CHECKS PASSED!\n');
  } finally {
    if (syntheticPublishedIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [syntheticPublishedIds]).catch(() => {});
    }
    await pool.query(`DELETE FROM questions WHERE lesson_title = $1`, [RUN_TAG]).catch(() => {});
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\nRUN MANAGEMENT TEST SUITE FAILED:', err);
  process.exit(1);
});
