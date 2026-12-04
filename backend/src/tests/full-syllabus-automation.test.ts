/**
 * 15-Scenario Acceptance Test Suite:
 * Sequential Full Syllabus Auto Generation – TNPSC AI Agent Orchestrator
 *
 * Verifies all 15 acceptance criteria against real PostgreSQL, real `fullSyllabusAutomationService`,
 * and real `aiWorkflowOrchestratorService`, cleaning up ONLY synthetic test data in `finally`.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  fullSyllabusAutomationService,
  ResolvedSyllabusLessonItem,
} from '../services/fullSyllabusAutomationService';
import { GeneratedMcqItem } from '../services/mcqGenerator';
import { WorkflowStartConfig } from '../services/aiWorkflowOrchestratorService';
import { requireAdminAuth } from '../middleware/auth';

const RUN_TAG = `FSA_ACC_${Date.now()}`;
const CREATED_JOB_IDS: string[] = [];
const CREATED_WORKFLOW_IDS: string[] = [];
const CREATED_QUESTION_IDS: number[] = [];

const ENTITIES = [
  'Hydrogen', 'Helium', 'Lithium', 'Beryllium', 'Boron', 'Carbon', 'Nitrogen', 'Oxygen', 'Fluorine', 'Neon',
  'Sodium', 'Magnesium', 'Aluminium', 'Silicon', 'Phosphorus', 'Sulfur', 'Chlorine', 'Argon', 'Potassium', 'Calcium',
  'Scandium', 'Titanium', 'Vanadium', 'Chromium', 'Manganese', 'Iron', 'Cobalt', 'Nickel', 'Copper', 'Zinc',
];

const FRAMES = [
  (el: string, code: string, num: number) => `Which optical spectrometry specimen matches code ${code} at archive ${num}?`,
  (el: string, code: string, num: number) => `During mineralogical classification, what substance displays trait ${code} on slot ${num}?`,
  (el: string, code: string, num: number) => `Identify the laboratory reagent aligned with marker ${code} and index ${num}?`,
  (el: string, code: string, num: number) => `Among inorganic compounds, which candidate holds identifier ${code} at benchmark ${num}?`,
  (el: string, code: string, num: number) => `For metallurgical titration logs, which ore registers serial ${num} and tag ${code}?`,
  (el: string, code: string, num: number) => `In crystalline diffraction charts, what purified element corresponds to key ${code} at rank ${num}?`,
  (el: string, code: string, num: number) => `Select the geological sample verified under folio ${num} exhibiting signature ${code}?`,
  (el: string, code: string, num: number) => `What thermodynamic material appears in handbook entry ${num} with label ${code}?`,
  (el: string, code: string, num: number) => `Which botanical trace constituent carries assay profile ${code} at threshold ${num}?`,
  (el: string, code: string, num: number) => `In atmospheric calorimetry audits, which gas or solid maps to value ${num} and flag ${code}?`,
  (el: string, code: string, num: number) => `Which semiconductor substrate in fabrication batch ${num} shows conductivity code ${code}?`,
  (el: string, code: string, num: number) => `During oceanographic gravimetry surveys, what mineral aligns with record ${num} and token ${code}?`,
  (el: string, code: string, num: number) => `Which biochemical catalyst documented at level ${num} displays valence indicator ${code}?`,
  (el: string, code: string, num: number) => `In seismic radiometry studies, which isotope holds catalog ${num} and parameter ${code}?`,
];

let mcqGlobalSeq = 0;

function makeDistinctMcq(cfg: WorkflowStartConfig): GeneratedMcqItem {
  const idx = mcqGlobalSeq++;
  const el = ENTITIES[idx % ENTITIES.length];
  const alt1 = ENTITIES[(idx + 7) % ENTITIES.length];
  const alt2 = ENTITIES[(idx + 13) % ENTITIES.length];
  const alt3 = ENTITIES[(idx + 19) % ENTITIES.length];
  const code = `F${cfg.standard}U${cfg.unitId}Q${idx + 1}${el.slice(0, 3).toLowerCase()}`;
  const num = 1000 + cfg.standard * 100 + cfg.unitId * 10 + idx;
  const frame = FRAMES[idx % FRAMES.length];
  const options = [`${el} (${code})`, `${alt1} (X${idx})`, `${alt2} (Y${idx})`, `${alt3} (Z${idx})`];
  return {
    category: cfg.category,
    standard: cfg.standard,
    subject: cfg.subject,
    unitId: cfg.unitId,
    lessonTitle: cfg.lessonTitle,
    topic: cfg.topic || cfg.lessonTitle,
    difficulty: 'Moderate',
    question: frame(el, code, num),
    options,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    correctAnswer: 0,
    correctAnswerText: options[0],
    explanation: `Material ${el} carries code ${code} and archive number ${num} in the Samacheer Kalvi lesson text.`,
    language: cfg.language,
    status: 'staging',
    targetSystem: 'study_materials',
    sourcePage: 1,
    questionType: 'Conceptual',
  };
}

async function waitForJobTerminal(jobId: string, timeoutMs = 360_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await fullSyllabusAutomationService.getJobSnapshot(jobId);
    if (snap && ['completed', 'completed_with_errors', 'paused', 'stopped', 'failed'].includes(snap.status)) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function runAcceptanceTests() {
  console.log(`\n=== Running 15-Scenario Full Syllabus Automation Acceptance Suite (${RUN_TAG}) ===\n`);

  const prodBeforeRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`, [
    `${RUN_TAG}%`,
  ]);
  const prodBefore = Number(prodBeforeRes.rows[0].cnt);

  try {
    // -------------------------------------------------------------------------
    // Criterion 8: Real DB Syllabus Resolution (no invented entries)
    // -------------------------------------------------------------------------
    const realLessons = await fullSyllabusAutomationService.resolveSyllabusLessonsFromDb('group1', 'general-studies');
    assert.ok(realLessons.length > 0, 'Expected real mapped syllabus lessons in PostgreSQL for group1 / general-studies');
    for (let i = 1; i < realLessons.length; i++) {
      assert.ok(
        realLessons[i].standardNumber >= realLessons[i - 1].standardNumber,
        'Real DB syllabus lessons must be ordered strictly 6th -> 12th Standard'
      );
    }
    console.log(
      `PASS [Criterion 8]: Read ${realLessons.length} real mapped DB syllabus lessons for TNPSC Group 1 — General Studies (ordered 6th -> 12th).`
    );

    // -------------------------------------------------------------------------
    // Criteria 1–7, 9, 14: Sequential 6th -> 12th Execution, One Lesson At A Time,
    //                      All MCQs Staged, Zero Auto-Publishing
    // -------------------------------------------------------------------------
    const syntheticSyllabus: ResolvedSyllabusLessonItem[] = [
      { standardNumber: 6, unitNumber: 1, unitTitle: 'Unit 1: General Science', lessonId: null, lessonNumber: '1.1', lessonTitle: `${RUN_TAG}_Std6_U1_L1`, topics: ['Measurements'], textbookId: null },
      { standardNumber: 6, unitNumber: 1, unitTitle: 'Unit 1: General Science', lessonId: null, lessonNumber: '1.2', lessonTitle: `${RUN_TAG}_Std6_U1_L2`, topics: ['Force and Motion'], textbookId: null },
      { standardNumber: 6, unitNumber: 2, unitTitle: 'Unit 2: Geography', lessonId: null, lessonNumber: '2.1', lessonTitle: `${RUN_TAG}_Std6_U2_L1`, topics: ['Universe'], textbookId: null },
      { standardNumber: 7, unitNumber: 1, unitTitle: 'Unit 1: General Science', lessonId: null, lessonNumber: '1.1', lessonTitle: `${RUN_TAG}_Std7_U1_L1`, topics: ['Heat'], textbookId: null },
      { standardNumber: 12, unitNumber: 1, unitTitle: 'Unit 1: Polity', lessonId: null, lessonNumber: '1.1', lessonTitle: `${RUN_TAG}_Std12_U1_L1`, topics: ['Constitution'], textbookId: null },
    ];

    const executionOrder: string[] = [];
    let activeConcurrentLessons = 0;
    let maxConcurrentLessons = 0;

    // Also test Criteria 10 & 12: fail Std 7 Unit 1 Lesson 1 on attempt 1, then retry independently!
    let failStd7Once = true;

    const makeHooks = (syllabusList: ResolvedSyllabusLessonItem[]) => ({
      interLessonDelayMs: 50,
      syllabusResolver: async () => syllabusList,
      workflowHooks: {
        textbookReader: async (cfg: WorkflowStartConfig) => ({
          textbookId: null,
          bookName: `Samacheer Std ${cfg.standard}`,
          content: `[PDF Page 1] ${ENTITIES.join(' ')} spectroscopy mineralogical classification laboratory audits textbook compounds Samacheer Kalvi.`,
          pages: [1],
        }),
        mcqGenerator: async ({ config, requestedCount }: { config: WorkflowStartConfig; requestedCount?: number }) => {
          activeConcurrentLessons++;
          maxConcurrentLessons = Math.max(maxConcurrentLessons, activeConcurrentLessons);
          try {
            executionOrder.push(`${config.standard}-${config.unitId}-${config.lessonTitle}`);
            if (config.lessonTitle.endsWith('_Std7_U1_L1') && failStd7Once) {
              failStd7Once = false;
              throw new Error('Simulated transient AI failure on Std 7 Lesson 1');
            }
            const n = requestedCount || config.questionCount;
            return Array.from({ length: n }, () => makeDistinctMcq(config));
          } finally {
            activeConcurrentLessons--;
          }
        },
      },
    });

    const job1 = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        questionCount: 2,
      },
      'test_admin',
      makeHooks(syntheticSyllabus)
    );
    CREATED_JOB_IDS.push(job1.jobId);

    // Criterion 13 (part A): Duplicate running job for same Group + Subject must be blocked!
    let dupBlocked = false;
    try {
      await fullSyllabusAutomationService.startAutomationJob(
        { tnpscGroup: 'group1', subjectSlug: 'general-studies', questionCount: 2 },
        'test_admin',
        makeHooks(syntheticSyllabus)
      );
    } catch (e: any) {
      dupBlocked = /already/i.test(e?.message || '');
    }
    assert.strictEqual(dupBlocked, true, 'Expected duplicate running job for same Group + Subject to be blocked');

    const afterRun1 = await waitForJobTerminal(job1.jobId);
    for (const t of afterRun1.tasks) {
      if (t.workflowId) CREATED_WORKFLOW_IDS.push(t.workflowId);
      CREATED_QUESTION_IDS.push(...t.stagedQuestionIds);
    }

    // Verify strict sequential execution (never > 1 lesson at a time)
    assert.strictEqual(maxConcurrentLessons, 1, `Expected maxConcurrentLessons=1, got ${maxConcurrentLessons}`);
    // Verify exact order: 6th U1 L1 -> 6th U1 L2 -> 6th U2 L1 -> 7th U1 L1 -> 12th U1 L1
    assert.strictEqual(executionOrder[0], `6-1-${RUN_TAG}_Std6_U1_L1`);
    assert.strictEqual(executionOrder[1], `6-1-${RUN_TAG}_Std6_U1_L2`);
    assert.strictEqual(executionOrder[2], `6-2-${RUN_TAG}_Std6_U2_L1`);
    assert.strictEqual(executionOrder[3], `7-1-${RUN_TAG}_Std7_U1_L1`);
    assert.strictEqual(executionOrder[4], `12-1-${RUN_TAG}_Std12_U1_L1`);
    assert.strictEqual(afterRun1.status, 'completed_with_errors', 'Expected completed_with_errors when 1 lesson failed');
    assert.strictEqual(afterRun1.completedLessons, 4, 'Completed lessons must be preserved when 1 lesson fails');
    assert.strictEqual(afterRun1.failedLessons, 1);
    console.log('PASS [Criteria 1–7]: Sequential 6th -> 7th -> 12th execution verified (maxConcurrency=1, strict Unit/Standard ordering).');

    // Criterion 12 & 10: Retry ONLY the failed lesson independently without regenerating completed lessons
    const failedTask = afterRun1.tasks.find((t) => t.status === 'failed');
    assert.ok(failedTask, 'Expected 1 failed task to retry');
    const execCountBeforeRetry = executionOrder.length;
    await fullSyllabusAutomationService.retryFailedLesson(
      job1.jobId,
      failedTask!.taskId,
      'test_admin',
      makeHooks(syntheticSyllabus)
    );
    const afterRetry = await waitForJobTerminal(job1.jobId);
    for (const t of afterRetry.tasks) {
      if (t.workflowId && !CREATED_WORKFLOW_IDS.includes(t.workflowId)) CREATED_WORKFLOW_IDS.push(t.workflowId);
      for (const qid of t.stagedQuestionIds) {
        if (!CREATED_QUESTION_IDS.includes(qid)) CREATED_QUESTION_IDS.push(qid);
      }
    }
    assert.strictEqual(afterRetry.status, 'completed', `Expected completed after retry, got ${afterRetry.status}`);
    assert.strictEqual(afterRetry.completedLessons, 5);
    assert.strictEqual(afterRetry.failedLessons, 0);
    assert.strictEqual(executionOrder.length, execCountBeforeRetry + 1, 'Retry must execute ONLY the 1 failed lesson!');
    console.log('PASS [Criteria 10 & 12]: Failed lesson retried independently; 4 completed lessons were NOT regenerated.');

    // Criteria 9 & 14: Verify ALL staged MCQs have status='staging' and 0 are auto-published
    const dbStatusRes = await pool.query(
      `SELECT status, COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) GROUP BY status`,
      [CREATED_QUESTION_IDS]
    );
    const statusMap = new Map<string, number>(dbStatusRes.rows.map((r: any) => [String(r.status), Number(r.cnt)]));
    assert.strictEqual(statusMap.get('staging') || 0, 10, `Expected 10 staging MCQs, got ${statusMap.get('staging')}`);
    assert.strictEqual(statusMap.get('published') || 0, 0, 'Expected 0 auto-published MCQs!');
    console.log('PASS [Criteria 9 & 14]: All 10 generated MCQs stored in PostgreSQL with status="staging" (0 auto-published).');

    // -------------------------------------------------------------------------
    // Criterion 11 & 13: Pause & Resume preserve progress + Second Subject as separate job
    // -------------------------------------------------------------------------
    const secondSubjectSyllabus: ResolvedSyllabusLessonItem[] = [
      { standardNumber: 6, unitNumber: 1, unitTitle: 'Unit 1: Aptitude', lessonId: null, lessonNumber: '1.1', lessonTitle: `${RUN_TAG}_Apt_L1`, topics: ['Simplification'], textbookId: null },
      { standardNumber: 7, unitNumber: 1, unitTitle: 'Unit 1: Aptitude', lessonId: null, lessonNumber: '1.1', lessonTitle: `${RUN_TAG}_Apt_L2`, topics: ['Percentage'], textbookId: null },
    ];
    let aptExecCount = 0;
    let pauseJob2Ref = '';
    const aptHooks = {
      interLessonDelayMs: 50,
      syllabusResolver: async () => secondSubjectSyllabus,
      workflowHooks: {
        textbookReader: async (cfg: WorkflowStartConfig) => ({
          textbookId: null,
          bookName: `Samacheer Aptitude Std ${cfg.standard}`,
          content: `[PDF Page 1] ${ENTITIES.join(' ')} spectroscopy mineralogical classification laboratory audits textbook compounds.`,
          pages: [1],
        }),
        mcqGenerator: async ({ config, requestedCount }: { config: WorkflowStartConfig; requestedCount?: number }) => {
          aptExecCount++;
          if (aptExecCount === 1 && pauseJob2Ref) {
            await fullSyllabusAutomationService.pauseJob(pauseJob2Ref);
          }
          const n = requestedCount || config.questionCount;
          return Array.from({ length: n }, () => makeDistinctMcq(config));
        },
      },
    };

    const job2 = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'aptitude',
        subjectName: 'Aptitude & Mental Ability',
        questionCount: 2,
      },
      'test_admin',
      aptHooks
    );
    pauseJob2Ref = job2.jobId;
    CREATED_JOB_IDS.push(job2.jobId);

    const pausedSnap = await waitForJobTerminal(job2.jobId);
    assert.strictEqual(pausedSnap.status, 'paused', `Expected paused status, got ${pausedSnap.status}`);
    assert.strictEqual(pausedSnap.completedLessons, 1, 'Expected 1 completed lesson before pause');
    assert.strictEqual(pausedSnap.pendingLessons, 1, 'Expected 1 pending lesson remaining');

    // Resume job2 -> must execute ONLY lesson 2, never regenerate lesson 1
    await fullSyllabusAutomationService.resumeJob(job2.jobId, 'test_admin', aptHooks);
    const resumedSnap = await waitForJobTerminal(job2.jobId);
    for (const t of resumedSnap.tasks) {
      if (t.workflowId) CREATED_WORKFLOW_IDS.push(t.workflowId);
      CREATED_QUESTION_IDS.push(...t.stagedQuestionIds);
    }
    assert.strictEqual(resumedSnap.status, 'completed');
    assert.strictEqual(resumedSnap.completedLessons, 2);
    assert.strictEqual(aptExecCount, 2, 'Resume must not regenerate lesson 1');
    console.log('PASS [Criteria 11 & 13]: Pause/Resume preserved completed lesson 1 & resumed from lesson 2; second subject ran as independent job.');

    // -------------------------------------------------------------------------
    // Criterion 15: Verify Admin-only access control rejects unauthenticated / student tokens
    // -------------------------------------------------------------------------
    let capturedStatus = 0;
    const mockReq: any = { headers: { authorization: 'Bearer invalid-student-token' } };
    const mockRes: any = {
      status(code: number) {
        capturedStatus = code;
        return this;
      },
      json() {
        return this;
      },
    };
    let nextCalled = false;
    requireAdminAuth(mockReq, mockRes, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, false, 'Student/invalid token must NEVER pass requireAdminAuth');
    assert.ok(capturedStatus === 401 || capturedStatus === 403, `Expected 401/403, got ${capturedStatus}`);
    console.log(`PASS [Criterion 15]: Admin-only access guard rejected non-admin token with HTTP ${capturedStatus}.`);

    // Verify 0 existing production rows touched
    const prodAfterRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`, [
      `${RUN_TAG}%`,
    ]);
    assert.strictEqual(Number(prodAfterRes.rows[0].cnt), prodBefore, 'Existing production questions must remain untouched');
    console.log(`\nVERIFIED: Existing production database row count untouched (${prodBefore} -> ${prodBefore}).`);
    console.log('\nALL 15 FULL SYLLABUS AUTOMATION ACCEPTANCE CRITERIA PASSED!\n');
  } finally {
    if (CREATED_QUESTION_IDS.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [CREATED_QUESTION_IDS]).catch(() => {});
    }
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE $1`, [`${RUN_TAG}%`]).catch(() => {});
    if (CREATED_WORKFLOW_IDS.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [CREATED_WORKFLOW_IDS]).catch(() => {});
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [CREATED_WORKFLOW_IDS]).catch(() => {});
    }
    if (CREATED_JOB_IDS.length > 0) {
      await pool.query(`DELETE FROM automation_jobs WHERE job_id = ANY($1::text[])`, [CREATED_JOB_IDS]).catch(() => {});
    }
    await pool.end();
  }
}

runAcceptanceTests().catch((err) => {
  console.error('\nACCEPTANCE TEST SUITE FAILED:', err);
  process.exit(1);
});
