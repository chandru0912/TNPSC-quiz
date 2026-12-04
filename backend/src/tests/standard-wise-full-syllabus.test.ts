/**
 * 12-Scenario Integration & Acceptance Test Suite:
 * Advanced Standard-Wise Full Syllabus Automation – TNPSC Aspirant Orbit
 *
 * Tests against real PostgreSQL, real `fullSyllabusAutomationService`,
 * real `aiWorkflowOrchestratorService`, and real `requireAdminAuth` middleware.
 * Cleans up ONLY synthetic test data in `finally` — never touches production data.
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

const RUN_TAG = `STD_FSA_${Date.now()}`;
const CREATED_JOB_IDS: string[] = [];
const CREATED_WORKFLOW_IDS: string[] = [];
const CREATED_QUESTION_IDS: number[] = [];

// Combinatorial unique vocabulary banks so 500+ synthetic MCQs in the same lesson have < 20% Jaccard overlap
const BANK_A = [
  'Pallava', 'Chola', 'Pandya', 'Chera', 'Sangam', 'Vijayanagara', 'Nayak', 'Maratha', 'Maurya', 'Gupta',
  'Harappa', 'Vedic', 'Kushan', 'Satavahana', 'Chalukya', 'Rashtrakuta', 'Hoysala', 'Kakatiya', 'Bahmani',
  'Kaveri', 'Vaigai', 'Palar', 'Tamirabarani', 'Bhavani', 'Noyyal', 'Pennaiyar', 'Vellar', 'Nilgiri', 'Anamalai',
  'Palani', 'Cardamom', 'Javadi', 'Servarayan', 'Kolli', 'Pachaimalai', 'Kalrayan', 'Mahendragiri',
]; // 37 (prime)

const BANK_B = [
  'epigraphic', 'archaeological', 'hydrological', 'administrative', 'chronicle', 'numismatic', 'geographic',
  'historical', 'constitutional', 'civic', 'ecological', 'economic', 'botanical', 'geological', 'astronomical',
  'metallurgical', 'agricultural', 'maritime', 'architectural', 'linguistic', 'diplomatic', 'fiscal', 'judicial',
  'industrial', 'climatic', 'mineralogical', 'cartographic', 'demographic', 'philosophical', 'commercial', 'sculptural',
]; // 31 (prime)

const BANK_C = [
  'charter', 'stratum', 'survey', 'edict', 'folio', 'register', 'monograph', 'gazetteer', 'digest', 'archive',
  'bulletin', 'ledger', 'treatise', 'manuscript', 'tablet', 'pillar', 'scroll', 'copperplate', 'statute', 'ordinance',
  'compendium', 'almanac', 'annals', 'codex', 'inventory', 'protocol', 'memorandum', 'chronology', 'catalogue',
]; // 29 (prime)

const BANK_D = [
  'established', 'documented', 'excavated', 'catalogued', 'inscribed', 'mapped', 'chartered', 'verified',
  'classified', 'recorded', 'surveyed', 'archived', 'measured', 'indexed', 'authenticated', 'formulated',
  'compiled', 'validated', 'drafted', 'ratified', 'prescribed', 'delineated', 'enumerated',
]; // 23 (prime)

const BANK_E = [
  'Madurai', 'Thanjavur', 'Kanchipuram', 'Puhar', 'Uraiyur', 'Korkai', 'Musiri', 'Vanchi', 'Karur', 'Gangaikonda',
  'Mamallapuram', 'Tiruchirappalli', 'Coimbatore', 'Salem', 'Erode', 'Vellore', 'Tirunelveli', 'Thoothukudi', 'Nagercoil',
]; // 19 (prime)

let globalMcqSeq = 0;

function makeUniqueMcq(cfg: WorkflowStartConfig): GeneratedMcqItem {
  const idx = globalMcqSeq++;
  const a = BANK_A[idx % BANK_A.length];
  const b = BANK_B[idx % BANK_B.length];
  const c = BANK_C[idx % BANK_C.length];
  const d = BANK_D[idx % BANK_D.length];
  const e = BANK_E[idx % BANK_E.length];
  const code = `Q${idx + 1}S${cfg.standard}U${cfg.unitId}`;
  const serial = 10000 + idx * 17;
  const alt1 = `${BANK_A[(idx + 5) % BANK_A.length]} ${BANK_B[(idx + 3) % BANK_B.length]} (X${serial})`;
  const alt2 = `${BANK_A[(idx + 11) % BANK_A.length]} ${BANK_C[(idx + 5) % BANK_C.length]} (Y${serial})`;
  const alt3 = `${BANK_A[(idx + 17) % BANK_A.length]} ${BANK_E[(idx + 7) % BANK_E.length]} (Z${serial})`;
  const answerEntity = `${a}-${e}-${b}-${serial}`;
  const options = [
    `${answerEntity} (${code})`,
    alt1,
    alt2,
    alt3,
  ];

  // Unique question sentence + unique answer concept per index so 500+ MCQs have zero concept collision
  const qText = `Under ${e} ${b} ${c} #${serial}, which ${BANK_B[(idx + 13) % BANK_B.length]} ${BANK_C[(idx + 7) % BANK_C.length]} ${d} identifier ${code}?`;

  return {
    category: cfg.category,
    standard: cfg.standard,
    subject: cfg.subject,
    unitId: cfg.unitId,
    lessonTitle: cfg.lessonTitle,
    topic: cfg.topic || cfg.lessonTitle,
    difficulty: 'Moderate',
    question: qText,
    options,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    correctAnswer: 0,
    correctAnswerText: options[0],
    explanation: `${answerEntity} ${d} identifier ${code} in ${e} ${b} ${c} #${serial} per Samacheer Kalvi Std ${cfg.standard}.`,
    language: cfg.language,
    status: 'staging',
    targetSystem: 'study_materials',
    sourcePage: 1,
    questionType: 'Conceptual',
  };
}

function makeFakeTextbookReader() {
  return async (cfg: WorkflowStartConfig) => ({
    textbookId: null,
    bookName: `Samacheer Kalvi Std ${cfg.standard} ${cfg.subject}`,
    content: `[PDF Page 1] ${BANK_A.join(' ')} ${BANK_B.join(' ')} ${BANK_C.join(' ')} ${BANK_D.join(' ')} ${BANK_E.join(' ')} Samacheer Kalvi Std ${cfg.standard} Unit ${cfg.unitId} ${cfg.lessonTitle}.`,
    pages: [1],
  });
}

function makeFakeMcqGenerator(opts?: { failOnCall?: number; onCall?: (callNum: number, count: number) => void }) {
  let calls = 0;
  return async (args: { config: WorkflowStartConfig; requestedCount?: number }) => {
    const count = args.requestedCount ?? args.config.questionCount;
    calls += 1;
    opts?.onCall?.(calls, count);
    if (opts?.failOnCall && calls === opts.failOnCall) {
      throw new Error(`Simulated deterministic failure on batch call #${calls}`);
    }
    const out: GeneratedMcqItem[] = [];
    for (let i = 0; i < count; i++) {
      out.push(makeUniqueMcq(args.config));
    }
    return out;
  };
}

async function waitForJobTerminal(jobId: string, timeoutMs = 600_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await fullSyllabusAutomationService.getJobSnapshot(jobId);
    if (snap && ['completed', 'completed_with_errors', 'paused', 'stopped', 'failed'].includes(snap.status)) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

function trackJobArtifacts(snap: any) {
  if (!snap) return;
  for (const t of snap.tasks || []) {
    if (t.workflowId) CREATED_WORKFLOW_IDS.push(t.workflowId);
    for (const cp of t.batchCheckpoints || []) {
      if (cp.workflowId) CREATED_WORKFLOW_IDS.push(cp.workflowId);
      for (const qid of cp.stagedQuestionIds || []) CREATED_QUESTION_IDS.push(Number(qid));
    }
    for (const qid of t.stagedQuestionIds || []) CREATED_QUESTION_IDS.push(Number(qid));
  }
}

async function runTests() {
  console.log(`\n=== Running 12-Scenario Standard-Wise Full Syllabus Automation Suite (${RUN_TAG}) ===\n`);

  const prodBeforeRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`,
    [`${RUN_TAG}%`]
  );
  const prodBefore = Number(prodBeforeRes.rows[0].cnt);

  try {
    // -------------------------------------------------------------------------
    // TEST 1 & TEST 4 & TEST 8 & TEST 9 & TEST 10:
    // Group 1 + General Studies + 6th Standard + 50 Questions (2 batches x 25)
    // Multi-unit sequential order (Unit 1 L1 -> L2 -> Unit 2 L1), 7th Std NOT started
    // -------------------------------------------------------------------------
    const std6Lessons: ResolvedSyllabusLessonItem[] = [
      {
        standardNumber: 6,
        unitNumber: 1,
        unitTitle: 'Unit 1: History Foundations',
        lessonId: null,
        lessonNumber: '1.1',
        lessonTitle: `${RUN_TAG}_S6_U1_L1`,
        topics: ['Topic A'],
        textbookId: 999901,
      },
      {
        standardNumber: 6,
        unitNumber: 2,
        unitTitle: 'Unit 2: Geography Basics',
        lessonId: null,
        lessonNumber: '2.1',
        lessonTitle: `${RUN_TAG}_S6_U2_L1`,
        topics: ['Topic C'],
        textbookId: 999901,
      },
      // Include a 7th Std lesson in resolver output to verify Standard-wise isolation excludes it!
      {
        standardNumber: 7,
        unitNumber: 1,
        unitTitle: 'Unit 1: Std 7 Should Not Run',
        lessonId: null,
        lessonNumber: '1.1',
        lessonTitle: `${RUN_TAG}_S7_EXCLUDED`,
        topics: ['Topic X'],
        textbookId: 999901,
      },
    ];

    const executionOrder: string[] = [];
    const batchCounts50: number[] = [];

    const job50Start = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        standardNumber: 6,
        questionsPerLesson: 50,
        strictStandardMode: true,
      },
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        syllabusResolver: async () => std6Lessons,
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: async (args) => {
            const count = args.requestedCount ?? args.config.questionCount;
            executionOrder.push(args.config.lessonTitle);
            batchCounts50.push(count);
            return Array.from({ length: count }, () => makeUniqueMcq(args.config));
          },
        },
      }
    );
    CREATED_JOB_IDS.push(job50Start.jobId);

    const job50 = await waitForJobTerminal(job50Start.jobId);
    trackJobArtifacts(job50);

    assert.strictEqual(
      job50.status,
      'completed',
      `TEST 1 failed: expected completed, got ${job50.status} — errors: ${JSON.stringify(job50.tasks.map((t) => t.errorDetails))}`
    );
    assert.strictEqual(job50.selectedStandard, 6, 'TEST 1: selectedStandard must be 6');
    assert.strictEqual(job50.questionsPerLesson, 50, 'TEST 1: questionsPerLesson must be 50');
    assert.strictEqual(job50.totalLessons, 2, 'TEST 4: must include ONLY 2 lessons from 6th Std (7th Std excluded)');
    assert.strictEqual(job50.totalUnits, 2, 'TEST 4: must discover all 2 units dynamically');
    assert.strictEqual(job50.totalQuestionsTargeted, 100, 'TEST 1: totalQuestionsTargeted must be 2 * 50 = 100');
    assert.strictEqual(job50.totalMcqsStaged, 100, 'TEST 1: totalMcqsStaged must be 100 (50 per lesson)');
    assert.deepStrictEqual(
      batchCounts50,
      [25, 25, 25, 25],
      'TEST 1: 50 Q/lesson must execute in 2 batches x 25 per lesson'
    );
    assert.deepStrictEqual(
      executionOrder,
      [
        `${RUN_TAG}_S6_U1_L1`, `${RUN_TAG}_S6_U1_L1`,
        `${RUN_TAG}_S6_U2_L1`, `${RUN_TAG}_S6_U2_L1`,
      ],
      'TEST 4: lessons must execute sequentially Unit 1 L1 -> Unit 2 L1'
    );
    for (const t of job50.tasks) {
      assert.strictEqual(t.mcqsStaged, 50, `TEST 1: lesson ${t.lessonTitle} must have 50 staged MCQs`);
      assert.strictEqual(t.completedBatches, 2, `TEST 1: lesson ${t.lessonTitle} must have 2 completed batches`);
      assert.strictEqual(new Set(t.stagedQuestionIds).size, 50, 'TEST 9: all 50 staged IDs must be unique across batches');
    }

    // TEST 8 & TEST 10: Verify actual PostgreSQL rows are all 'staging' and 0 'published'
    const synced50 = await fullSyllabusAutomationService.syncDatabaseCounts(job50.jobId);
    assert.strictEqual(synced50.totalMcqsStaged, 100, 'TEST 8: synced DB staging count must equal 100');
    const dbCheck50 = await pool.query(
      `SELECT status, COUNT(*)::int AS cnt FROM questions WHERE lesson_title LIKE $1 GROUP BY status`,
      [`${RUN_TAG}_S6_%`]
    );
    const stagedDb50 = Number(dbCheck50.rows.find((r) => r.status === 'staging')?.cnt || 0);
    const pubDb50 = Number(dbCheck50.rows.find((r) => r.status === 'published')?.cnt || 0);
    assert.strictEqual(stagedDb50, 100, 'TEST 8: PostgreSQL must contain 100 staging rows');
    assert.strictEqual(pubDb50, 0, 'TEST 10: 0 questions may be auto-published');
    console.log('✅ TEST 1, 4, 8, 9, 10 PASSED (50 Q/lesson, 2×25 batches, sequential Unit 1→2, DB staging=100, published=0)');

    // -------------------------------------------------------------------------
    // TEST 2: Group 1 + General Studies + 6th Standard + 100 Questions (4 × 25)
    // -------------------------------------------------------------------------
    const batchCounts100: number[] = [];
    const job100Start = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        standardNumber: 6,
        questionsPerLesson: 100,
        strictStandardMode: true,
      },
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        syllabusResolver: async () => [
          {
            standardNumber: 6,
            unitNumber: 1,
            unitTitle: 'Unit 1: 100Q Check',
            lessonId: null,
            lessonNumber: '1.1',
            lessonTitle: `${RUN_TAG}_100Q_L1`,
            topics: ['100Q Topic'],
            textbookId: 999901,
          },
        ],
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: makeFakeMcqGenerator({ onCall: (_c, cnt) => batchCounts100.push(cnt) }),
        },
      }
    );
    CREATED_JOB_IDS.push(job100Start.jobId);
    const job100 = await waitForJobTerminal(job100Start.jobId);
    trackJobArtifacts(job100);
    assert.strictEqual(job100.status, 'completed', 'TEST 2: 100Q job must complete');
    assert.strictEqual(job100.totalMcqsStaged, 100, 'TEST 2: must stage exactly 100 unique MCQs');
    assert.deepStrictEqual(batchCounts100, [25, 25, 25, 25], 'TEST 2: 100Q must run 4 batches × 25');
    console.log('✅ TEST 2 PASSED (100 Q/lesson across 4 × 25 batches)');

    // -------------------------------------------------------------------------
    // TEST 3: Group 1 + General Studies + 6th Standard + 200 Questions (8 × 25)
    // -------------------------------------------------------------------------
    const batchCounts200: number[] = [];
    const job200Start = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        standardNumber: 6,
        questionsPerLesson: 200,
        strictStandardMode: true,
      },
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        syllabusResolver: async () => [
          {
            standardNumber: 6,
            unitNumber: 1,
            unitTitle: 'Unit 1: 200Q Check',
            lessonId: null,
            lessonNumber: '1.1',
            lessonTitle: `${RUN_TAG}_200Q_L1`,
            topics: ['200Q Topic'],
            textbookId: 999901,
          },
        ],
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: makeFakeMcqGenerator({ onCall: (_c, cnt) => batchCounts200.push(cnt) }),
        },
      }
    );
    CREATED_JOB_IDS.push(job200Start.jobId);
    const job200 = await waitForJobTerminal(job200Start.jobId);
    trackJobArtifacts(job200);
    assert.strictEqual(job200.status, 'completed', 'TEST 3: 200Q job must complete');
    assert.strictEqual(job200.totalMcqsStaged, 200, 'TEST 3: must stage exactly 200 unique MCQs');
    assert.deepStrictEqual(
      batchCounts200,
      [25, 25, 25, 25, 25, 25, 25, 25],
      'TEST 3: 200Q must run 8 batches × 25'
    );
    console.log('✅ TEST 3 PASSED (200 Q/lesson across 8 × 25 batches)');

    // -------------------------------------------------------------------------
    // TEST 5: Failed batch can be retried independently WITHOUT regenerating completed batch
    // -------------------------------------------------------------------------
    const jobRetryStart = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        standardNumber: 6,
        questionsPerLesson: 50,
        strictStandardMode: true,
      },
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        syllabusResolver: async () => [
          {
            standardNumber: 6,
            unitNumber: 1,
            unitTitle: 'Unit 1: Batch Retry Check',
            lessonId: null,
            lessonNumber: '1.1',
            lessonTitle: `${RUN_TAG}_RETRY_L1`,
            topics: ['Retry Topic'],
            textbookId: 999901,
          },
        ],
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          // Fail specifically on batch #2 (batch #1 succeeds and stages 25 MCQs)
          mcqGenerator: makeFakeMcqGenerator({ failOnCall: 2 }),
        },
      }
    );
    CREATED_JOB_IDS.push(jobRetryStart.jobId);
    const jobAfterFail = await waitForJobTerminal(jobRetryStart.jobId);
    trackJobArtifacts(jobAfterFail);
    assert.strictEqual(jobAfterFail.status, 'completed_with_errors', 'TEST 5: job should finish with failed batch');
    assert.strictEqual(jobAfterFail.tasks[0].completedBatches, 1, 'TEST 5: Batch 1 must be preserved as completed');
    assert.strictEqual(jobAfterFail.tasks[0].mcqsStaged, 25, 'TEST 5: 25 staged MCQs from Batch 1 must be preserved');
    assert.strictEqual(jobAfterFail.tasks[0].batchCheckpoints[1].status, 'failed', 'TEST 5: Batch 2 must be failed');

    let retryGeneratorCalls = 0;
    await fullSyllabusAutomationService.retryFailedBatch(
      jobAfterFail.jobId,
      jobAfterFail.tasks[0].taskId,
      2,
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: makeFakeMcqGenerator({ onCall: () => { retryGeneratorCalls += 1; } }),
        },
      }
    );
    const jobAfterRetry = await waitForJobTerminal(jobAfterFail.jobId);
    trackJobArtifacts(jobAfterRetry);
    assert.strictEqual(jobAfterRetry.status, 'completed', 'TEST 5: job must complete after retrying Batch 2');
    assert.strictEqual(retryGeneratorCalls, 1, 'TEST 5: ONLY Batch 2 should run (Batch 1 NOT regenerated)');
    assert.strictEqual(jobAfterRetry.totalMcqsStaged, 50, 'TEST 5: total staged must reach 50 after Batch 2 retry');
    console.log('✅ TEST 5 PASSED (Failed Batch #2 retried independently; Batch #1 preserved without regeneration)');

    // -------------------------------------------------------------------------
    // TEST 6 & TEST 7: Pause, Resume, Stop & Server Restart Checkpoint Recovery
    // -------------------------------------------------------------------------
    let pauseJobId = '';
    const jobPauseStart = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        standardNumber: 6,
        questionsPerLesson: 50,
        strictStandardMode: true,
      },
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        syllabusResolver: async () => [
          {
            standardNumber: 6,
            unitNumber: 1,
            unitTitle: 'Unit 1: Pause/Resume',
            lessonId: null,
            lessonNumber: '1.1',
            lessonTitle: `${RUN_TAG}_PAUSE_L1`,
            topics: ['Pause Topic'],
            textbookId: 999901,
          },
        ],
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: makeFakeMcqGenerator({
            onCall: (callNum) => {
              if (callNum === 1 && pauseJobId) {
                void fullSyllabusAutomationService.pauseJob(pauseJobId);
              }
            },
          }),
        },
      }
    );
    pauseJobId = jobPauseStart.jobId;
    CREATED_JOB_IDS.push(pauseJobId);
    const jobPaused = await waitForJobTerminal(pauseJobId);
    trackJobArtifacts(jobPaused);
    assert.strictEqual(jobPaused.status, 'paused', 'TEST 6: job must pause safely after Batch 1');
    assert.strictEqual(jobPaused.tasks[0].completedBatches, 1, 'TEST 6: Batch 1 checkpoint must be saved');

    // Resume and finish Batch 2
    let resumeCalls = 0;
    await fullSyllabusAutomationService.resumeJob(pauseJobId, 'test_admin', {
      interLessonDelayMs: 0,
      interBatchDelayMs: 0,
      workflowHooks: {
        textbookReader: makeFakeTextbookReader(),
        mcqGenerator: makeFakeMcqGenerator({ onCall: () => { resumeCalls += 1; } }),
      },
    });
    const jobResumed = await waitForJobTerminal(pauseJobId);
    trackJobArtifacts(jobResumed);
    assert.strictEqual(jobResumed.status, 'completed', 'TEST 6: resumed job must complete');
    assert.strictEqual(resumeCalls, 1, 'TEST 6: Resume must execute ONLY remaining Batch 2');
    assert.strictEqual(jobResumed.totalMcqsStaged, 50, 'TEST 6: resumed job must have 50 staged MCQs');

    // TEST 7: Simulate server restart while a job is 'running' and another is 'stopped'
    await pool.query(`UPDATE automation_jobs SET status = 'running' WHERE job_id = $1`, [jobResumed.jobId]);
    await pool.query(
      `UPDATE automation_lesson_tasks SET status = 'processing' WHERE job_id = $1`,
      [jobResumed.jobId]
    );
    const recoveredCount = await fullSyllabusAutomationService.recoverUnfinishedJobs();
    assert.ok(recoveredCount >= 1, 'TEST 7: recoverUnfinishedJobs must recover interrupted running job');
    const afterRecovery = await fullSyllabusAutomationService.getJobSnapshot(jobResumed.jobId);
    assert.strictEqual(afterRecovery?.status, 'paused', 'TEST 7: interrupted running job must become paused');
    assert.strictEqual(afterRecovery?.tasks[0].status, 'pending', 'TEST 7: interrupted task must reset to pending');
    assert.strictEqual(
      afterRecovery?.tasks[0].completedBatches,
      2,
      'TEST 7: completed batch checkpoints must survive server restart'
    );

    // Stopped jobs must NOT restart on recovery
    await fullSyllabusAutomationService.stopJob(jobResumed.jobId);
    await fullSyllabusAutomationService.recoverUnfinishedJobs();
    const afterStopRecovery = await fullSyllabusAutomationService.getJobSnapshot(jobResumed.jobId);
    assert.strictEqual(afterStopRecovery?.status, 'stopped', 'TEST 7: stopped job must stay stopped after restart');
    console.log('✅ TEST 6 & 7 PASSED (Pause/Resume checkpoint continuation + Restart recovery + Stopped job stays stopped)');

    // -------------------------------------------------------------------------
    // TEST 11: 7th Standard can be started as a separate independent automation job
    // -------------------------------------------------------------------------
    const jobStd7Start = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
        standardNumber: 7,
        questionsPerLesson: 50,
        strictStandardMode: true,
      },
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        syllabusResolver: async () => [
          {
            standardNumber: 7,
            unitNumber: 1,
            unitTitle: 'Unit 1: Std 7 Independent',
            lessonId: null,
            lessonNumber: '1.1',
            lessonTitle: `${RUN_TAG}_S7_U1_L1`,
            topics: ['Std 7 Topic'],
            textbookId: 999901,
          },
        ],
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: makeFakeMcqGenerator(),
        },
      }
    );
    CREATED_JOB_IDS.push(jobStd7Start.jobId);
    const jobStd7 = await waitForJobTerminal(jobStd7Start.jobId);
    trackJobArtifacts(jobStd7);
    assert.strictEqual(jobStd7.status, 'completed', 'TEST 11: 7th Standard independent job must complete');
    assert.strictEqual(jobStd7.selectedStandard, 7, 'TEST 11: selectedStandard must be 7');
    assert.notStrictEqual(jobStd7.jobId, job50.jobId, 'TEST 11: 7th Standard job must have independent Job ID');
    console.log('✅ TEST 11 PASSED (7th Standard executed as an independent automation job)');

    // -------------------------------------------------------------------------
    // TEST 12: Admin-only security & strict backend validation
    // -------------------------------------------------------------------------
    let authStatus = 0;
    const mockRes: any = {
      status(code: number) {
        authStatus = code;
        return this;
      },
      json() {
        return this;
      },
    };
    let nextCalled = false;
    requireAdminAuth({ headers: {}, query: {}, cookies: {} } as any, mockRes, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, false, 'TEST 12: unauthenticated/student request must NOT pass requireAdminAuth');
    assert.strictEqual(authStatus, 401, 'TEST 12: unauthenticated request must receive HTTP 401');

    // Invalid Group + Subject combination (Group 1 does not have General Tamil)
    let rejectedInvalidSubj = false;
    try {
      await fullSyllabusAutomationService.startAutomationJob(
        {
          tnpscGroup: 'group1',
          subjectSlug: 'general-tamil',
          standardNumber: 6,
          questionsPerLesson: 50,
          strictStandardMode: true,
        },
        'test_admin'
      );
    } catch {
      rejectedInvalidSubj = true;
    }
    assert.strictEqual(rejectedInvalidSubj, true, 'TEST 12: invalid Group 1 + General Tamil must be rejected');

    // Invalid Questions Count (e.g. 75 not in [50, 100, 200])
    let rejectedInvalidQ = false;
    try {
      await fullSyllabusAutomationService.startAutomationJob(
        {
          tnpscGroup: 'group1',
          subjectSlug: 'general-studies',
          standardNumber: 6,
          questionsPerLesson: 75,
          strictStandardMode: true,
        },
        'test_admin'
      );
    } catch {
      rejectedInvalidQ = true;
    }
    assert.strictEqual(rejectedInvalidQ, true, 'TEST 12: non-50/100/200 question count must be rejected');
    console.log('✅ TEST 12 PASSED (Admin-only auth + strict Group/Subject/Standard/QuestionCount validation)');

    console.log('\n🎉 ALL 12 STANDARD-WISE FULL SYLLABUS AUTOMATION TESTS PASSED!\n');
  } finally {
    await fullSyllabusAutomationService.stopAllActiveJobs().catch(() => {});
    // Cleanup ONLY synthetic test records
    const uniqueQIds = Array.from(new Set(CREATED_QUESTION_IDS)).filter(Number.isFinite);
    if (uniqueQIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [uniqueQIds]).catch(() => {});
    }
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE $1`, [`${RUN_TAG}%`]).catch(() => {});
    const uniqueWfIds = Array.from(new Set(CREATED_WORKFLOW_IDS)).filter(Boolean);
    if (uniqueWfIds.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [uniqueWfIds]).catch(() => {});
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [uniqueWfIds]).catch(() => {});
    }
    const uniqueJobIds = Array.from(new Set(CREATED_JOB_IDS)).filter(Boolean);
    if (uniqueJobIds.length > 0) {
      await pool.query(`DELETE FROM automation_jobs WHERE job_id = ANY($1::text[])`, [uniqueJobIds]).catch(() => {});
    }

    const prodAfterRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`,
      [`${RUN_TAG}%`]
    );
    const prodAfter = Number(prodAfterRes.rows[0].cnt);
    assert.strictEqual(prodAfter, prodBefore, 'Production question count must remain completely untouched!');
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Standard-Wise Full Syllabus Automation Test Failed:', err);
  process.exit(1);
});
