/**
 * 8-Scenario Integration Test Suite:
 * Task 2 — One-Click Admin Approval & Automatic Student Dashboard Publishing (Stages 12–14)
 *
 * Tests against real PostgreSQL, real `aiWorkflowOrchestratorService`, and real `requireAdminAuth`.
 * Cleans up ONLY synthetic test data in `finally`.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  aiWorkflowOrchestratorService,
  WorkflowStartConfig,
} from '../services/aiWorkflowOrchestratorService';
import { GeneratedMcqItem } from '../services/mcqGenerator';
import { requireAdminAuth } from '../middleware/auth';

const RUN_TAG = `S12_APP_${Date.now()}`;
const CREATED_WF_IDS: string[] = [];
const CREATED_Q_IDS: number[] = [];

const BANK_A = [
  'Pallava', 'Chola', 'Pandya', 'Chera', 'Sangam', 'Vijayanagara', 'Nayak', 'Maratha',
  'Maurya', 'Gupta', 'Harappa', 'Vedic', 'Kushan', 'Satavahana', 'Chalukya', 'Rashtrakuta',
  'Hoysala', 'Kakatiya', 'Bahmani', 'Kaveri', 'Vaigai', 'Palar', 'Tamirabarani',
];
const BANK_B = [
  'epigraphic', 'archaeological', 'hydrological', 'administrative', 'chronicle', 'numismatic',
  'geographic', 'historical', 'constitutional', 'civic', 'ecological', 'economic', 'botanical',
  'geological', 'astronomical', 'metallurgical', 'agricultural', 'maritime', 'architectural',
];
const BANK_C = [
  'charter', 'stratum', 'survey', 'edict', 'folio', 'register', 'monograph', 'gazetteer',
  'digest', 'archive', 'bulletin', 'ledger', 'treatise', 'manuscript', 'tablet', 'pillar', 'scroll',
];

let seq = 0;
function makeMcq(cfg: WorkflowStartConfig): GeneratedMcqItem {
  const idx = seq++;
  const a = BANK_A[idx % BANK_A.length];
  const b = BANK_B[idx % BANK_B.length];
  const c = BANK_C[idx % BANK_C.length];
  const serial = 30000 + idx * 13;
  const code = `AP${idx + 1}S${cfg.standard}U${cfg.unitId}`;
  const ans = `${a}-${b}-${serial} (${code})`;
  const options = [
    ans,
    `${BANK_A[(idx + 5) % BANK_A.length]} ${c} (X${serial})`,
    `${BANK_A[(idx + 11) % BANK_A.length]} ${b} (Y${serial})`,
    `${BANK_A[(idx + 17) % BANK_A.length]} ${c} (Z${serial})`,
  ];
  return {
    category: cfg.category,
    standard: cfg.standard,
    subject: cfg.subject,
    unitId: cfg.unitId,
    lessonTitle: cfg.lessonTitle,
    topic: cfg.topic || cfg.lessonTitle,
    difficulty: 'Moderate',
    question: `In ${b} ${c} #${serial}, which ${a.toLowerCase()} record corresponds to token ${code}?`,
    options,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    correctAnswer: 0,
    correctAnswerText: options[0],
    explanation: `${ans} is the correct answer because this ${b} ${c} (#${serial}) directly establishes ${a} under the verified Samacheer Kalvi Std ${cfg.standard} syllabus topic, whereas the other distractors belong to unrelated records.`,
    language: cfg.language,
    status: 'staging',
    targetSystem: 'study_materials',
    sourcePage: 1,
    questionType: 'Conceptual',
  };
}

async function waitUntilStage12(workflowId: string, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (snap && ['awaiting_approval', 'failed', 'stopped', 'completed'].includes(snap.status)) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for workflow ${workflowId} to reach Stage 12`);
}

async function runTests() {
  console.log(`\n=== Running 8-Scenario Stage 12–14 One-Click Approval & Auto-Publishing Suite (${RUN_TAG}) ===\n`);

  const prodBeforeRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`,
    [`${RUN_TAG}%`]
  );
  const prodBefore = Number(prodBeforeRes.rows[0].cnt);

  try {
    const lesson1 = `${RUN_TAG}_Batch1_Lesson`;
    const lesson2 = `${RUN_TAG}_Unrelated_Batch2_Lesson`;

    const makeHooks = () => ({
      textbookReader: async (cfg: WorkflowStartConfig) => ({
        textbookId: null,
        bookName: `Samacheer Std ${cfg.standard}`,
        content: `[PDF Page 1] ${BANK_A.join(' ')} ${BANK_B.join(' ')} ${BANK_C.join(' ')} ${cfg.lessonTitle}.`,
        pages: [1],
      }),
      mcqGenerator: async ({ config, requestedCount }: { config: WorkflowStartConfig; requestedCount?: number }) => {
        const count = requestedCount ?? config.questionCount;
        return Array.from({ length: count }, () => makeMcq(config));
      },
    });

    // -------------------------------------------------------------------------
    // TEST 1 & TEST 2: Generate 15 valid questions with 15 explanations -> Stage 12
    // -------------------------------------------------------------------------
    const wf1Start = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 6,
        standardId: 6,
        unitId: 1,
        unitTitle: 'Unit 1: Approval Test',
        lessonTitle: lesson1,
        language: 'english',
        questionCount: 15,
        difficulty: 'Mixed',
        provider: 'gemini',
        targetSystem: 'study_materials',
      },
      'test_admin',
      makeHooks()
    );
    CREATED_WF_IDS.push(wf1Start.workflowId);

    // Also create an unrelated second batch (3 questions) to prove strict batch isolation!
    const wf2Start = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 6,
        standardId: 6,
        unitId: 1,
        unitTitle: 'Unit 1: Unrelated Batch',
        lessonTitle: lesson2,
        language: 'english',
        questionCount: 3,
        difficulty: 'Mixed',
        provider: 'gemini',
        targetSystem: 'study_materials',
      },
      'test_admin',
      makeHooks()
    );
    CREATED_WF_IDS.push(wf2Start.workflowId);

    const wf1AtStage12 = await waitUntilStage12(wf1Start.workflowId);
    const wf2AtStage12 = await waitUntilStage12(wf2Start.workflowId);
    CREATED_Q_IDS.push(...wf1AtStage12.stagedQuestionIds, ...wf2AtStage12.stagedQuestionIds);

    const wf1Failed = wf1AtStage12.stages.find((s) => s.status === 'FAILED');
    assert.strictEqual(
      wf1AtStage12.status,
      'awaiting_approval',
      `TEST 1/2: Batch 1 must stop at Stage 12 awaiting_approval (got ${wf1AtStage12.status}: ${wf1Failed?.key} -> ${wf1Failed?.errorMessage})`
    );
    assert.strictEqual(wf1AtStage12.stagedQuestionIds.length, 15, 'TEST 1/2: 15 verified unique questions must reach Stage 12');
    assert.strictEqual(wf1AtStage12.approvalSummary?.publishingStatus, 'WAITING_FOR_APPROVAL');
    assert.ok(wf1AtStage12.batchId?.startsWith('BATCH-'), 'Batch ID must be generated');

    // Verify all 15 questions have non-empty explanations via getBatchQuestionsForReview
    const reviewData = await aiWorkflowOrchestratorService.getBatchQuestionsForReview(wf1Start.workflowId);
    assert.strictEqual(reviewData.questions.length, 15, 'TEST 1: Review API must return all 15 batch questions');
    assert.ok(
      reviewData.questions.every((q) => q.eligibleForApproval && q.explanation.length >= 10),
      'TEST 1: All 15 questions must have valid answers and mandatory explanations'
    );
    console.log(`✅ TEST 1 & 2 PASSED (15 verified unique MCQs with explanations reached Stage 12, Batch ID=${wf1AtStage12.batchId})`);

    // -------------------------------------------------------------------------
    // TEST 7: Unapproved questions MUST NOT appear to students + Admin auth enforced
    // -------------------------------------------------------------------------
    const studentBeforeRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions
       WHERE target_system = 'study_materials' AND status = 'published' AND lesson_title = $1`,
      [lesson1]
    );
    assert.strictEqual(Number(studentBeforeRes.rows[0].cnt), 0, 'TEST 7: 0 unapproved questions may be visible to students');

    let authCode = 0;
    let nextCalled = false;
    requireAdminAuth(
      { headers: {}, query: {}, cookies: {} } as any,
      { status(c: number) { authCode = c; return this; }, json() { return this; } } as any,
      () => { nextCalled = true; }
    );
    assert.strictEqual(nextCalled, false, 'TEST 7: unauthenticated/student cannot access Admin approval routes');
    assert.strictEqual(authCode, 401);
    console.log('✅ TEST 7 PASSED (0 unapproved questions visible to students; Admin JWT enforced)');

    // -------------------------------------------------------------------------
    // TEST 8: Simulated publishing failure -> PUBLISH_FAILED -> Idempotent retry -> ZERO duplicates
    // -------------------------------------------------------------------------
    let simFailed = false;
    try {
      await aiWorkflowOrchestratorService.approveAndPublish(wf1Start.workflowId, 'test_admin', {
        autoPublish: true,
        simulatePublishFailure: true,
      });
    } catch {
      simFailed = true;
    }
    assert.strictEqual(simFailed, true, 'TEST 8: simulated publishing failure must throw');
    const afterFail = await aiWorkflowOrchestratorService.getWorkflow(wf1Start.workflowId);
    assert.strictEqual(afterFail?.approvalSummary?.publishingStatus, 'PUBLISH_FAILED', 'TEST 8: status must become PUBLISH_FAILED');
    assert.strictEqual(afterFail?.publishedQuestionIds.length, 0, 'TEST 8: 0 published on rolled-back failure');

    // -------------------------------------------------------------------------
    // TEST 3, 4, 5, 6: Retry / Approve All Verified Questions -> Automatic Stage 13 -> Stage 14 Live!
    // -------------------------------------------------------------------------
    const publishedSnap = await aiWorkflowOrchestratorService.approveAndPublish(wf1Start.workflowId, 'test_admin', {
      autoPublish: true,
      retryPublishOnly: true,
    });
    assert.strictEqual(publishedSnap.status, 'completed', 'TEST 3/4/5: workflow must complete after approval + auto-publish');
    assert.strictEqual(publishedSnap.approvalSummary?.publishingStatus, 'PUBLISHED', 'TEST 4/5: Stage 13 status must be PUBLISHED');
    assert.strictEqual(publishedSnap.approvalSummary?.adminApproved, 15, 'TEST 3: all 15 verified questions approved');
    assert.strictEqual(publishedSnap.approvalSummary?.successfullyPublished, 15, 'TEST 5: all 15 questions published');
    assert.strictEqual(publishedSnap.approvalSummary?.failedPublishing, 0);

    // Call approveAndPublish AGAIN (idempotency check — MUST NOT create duplicate questions!)
    const idempotentSnap = await aiWorkflowOrchestratorService.approveAndPublish(wf1Start.workflowId, 'test_admin', {
      autoPublish: true,
      retryPublishOnly: true,
    });
    assert.strictEqual(idempotentSnap.publishedQuestionIds.length, 15, 'TEST 8: idempotent retry must still have exactly 15 IDs');

    // TEST 6: Verify Student-facing MCQ Practice query sees all 15 published questions in exact syllabus mapping
    const studentAfterRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions
       WHERE target_system = 'study_materials'
         AND status = 'published'
         AND LOWER(category) = 'group1'
         AND standard_id = 6
         AND unit_id = 1
         AND lesson_title = $1`,
      [lesson1]
    );
    assert.strictEqual(Number(studentAfterRes.rows[0].cnt), 15, 'TEST 6: Student Dashboard must see all 15 published questions (0 duplicates)');

    // Batch Isolation Check: Unrelated Batch 2 must STILL be in staging (0 published)!
    const unrelatedRes = await pool.query(
      `SELECT status, COUNT(*)::int AS cnt FROM questions WHERE lesson_title = $1 GROUP BY status`,
      [lesson2]
    );
    const unrelatedPublished = Number(unrelatedRes.rows.find((r) => r.status === 'published')?.cnt || 0);
    const unrelatedStaged = Number(unrelatedRes.rows.find((r) => r.status === 'staging')?.cnt || 0);
    assert.strictEqual(unrelatedPublished, 0, 'Batch isolation: unrelated Batch 2 must NOT be published');
    assert.strictEqual(unrelatedStaged, 3, 'Batch isolation: unrelated Batch 2 must remain in staging');

    console.log('✅ TEST 3, 4, 5, 6, 8 PASSED (One-click approval -> auto Stage 13 Publishing -> Stage 14 Live = 15/15; idempotent retry = 0 duplicates; unrelated Batch 2 untouched)');
    console.log('\n🎉 ALL 8 STAGE 12–14 APPROVAL & PUBLISHING TESTS PASSED!\n');
  } finally {
    const qIds = Array.from(new Set(CREATED_Q_IDS)).filter(Number.isFinite);
    if (qIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [qIds]).catch(() => {});
    }
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE $1`, [`${RUN_TAG}%`]).catch(() => {});
    if (CREATED_WF_IDS.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [CREATED_WF_IDS]).catch(() => {});
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [CREATED_WF_IDS]).catch(() => {});
    }
    const prodAfterRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`,
      [`${RUN_TAG}%`]
    );
    assert.strictEqual(Number(prodAfterRes.rows[0].cnt), prodBefore, 'Production questions must remain untouched');
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Stage 12–14 Approval & Publishing Test Failed:', err);
  process.exit(1);
});
