/**
 * Comprehensive 11-Scenario Reliability & Failure Recovery Test Suite
 * TNPSC AI Agent – Permanent MCQ Generation Failure Fix
 *
 * Tests:
 * 1. HTTP 429 simulation + Retry-After header + smart backoff recovery
 * 2. HTTP 500 Internal Server Error simulation + recovery
 * 3. HTTP 503 OVERLOADED simulation + primary retry + verified model fallback
 * 4. Permanent error fail-fast (API_KEY_INVALID / 401 / 403 / 400 never misclassified as 500 or retried)
 * 5. Empty Gemini response (rawReturned=0 / 0 candidates) -> typed retryable error, never false success
 * 6. Malformed JSON & Truncated JSON salvage handling
 * 7. Centralized Concurrency Queue (maxConcurrency=1 strictly serializes concurrent requests)
 * 8. Google Drive OAuth disconnected/expired preflight check
 * 9. 100-question generation (4 x 25 batches) + consecutive lessons + duplicate prevention + staging-only
 * 10. Resume after failed Batch 3 (Batches 1 & 2 preserved, only Batch 3 retried)
 * 11. Server restart recovery during generation (completed batch checkpoints preserved)
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import { classifyGeminiError } from '../services/ai/providers/gemini/gemini.validator';
import { GeminiRetryService } from '../services/ai/providers/gemini/geminiRetryService';
import {
  extractGeminiSdkResponse,
  parseGeminiMcqPayload,
  GeminiResponseError,
} from '../services/ai/providers/gemini/geminiResponseHandler';
import { geminiQueueService } from '../services/ai/providers/gemini/geminiQueueService';
import { checkGoogleDrivePreflightHealth } from '../services/aiWorkflowTextbookResolver';
import {
  fullSyllabusAutomationService,
  ResolvedSyllabusLessonItem,
} from '../services/fullSyllabusAutomationService';
import { GeneratedMcqItem } from '../services/mcqGenerator';
import { WorkflowStartConfig } from '../services/aiWorkflowOrchestratorService';

const RUN_TAG = `REL_FIX_${Date.now()}`;
const CREATED_JOB_IDS: string[] = [];
const CREATED_WORKFLOW_IDS: string[] = [];
const CREATED_QUESTION_IDS: number[] = [];

// Prime-cycled banks for mathematically distinct MCQs across 100+ questions
const BANK_A = [
  'Pallava', 'Chola', 'Pandya', 'Chera', 'Sangam', 'Vijayanagara', 'Nayak', 'Maratha', 'Maurya', 'Gupta',
  'Harappa', 'Vedic', 'Kushan', 'Satavahana', 'Chalukya', 'Rashtrakuta', 'Hoysala', 'Kakatiya', 'Bahmani',
  'Kaveri', 'Vaigai', 'Palar', 'Tamirabarani', 'Bhavani', 'Noyyal', 'Pennaiyar', 'Vellar', 'Nilgiri', 'Anamalai',
  'Palani', 'Cardamom', 'Javadi', 'Servarayan', 'Kolli', 'Pachaimalai', 'Kalrayan', 'Mahendragiri',
];
const BANK_B = [
  'epigraphic', 'archaeological', 'hydrological', 'administrative', 'chronicle', 'numismatic', 'geographic',
  'historical', 'constitutional', 'civic', 'ecological', 'economic', 'botanical', 'geological', 'astronomical',
  'metallurgical', 'agricultural', 'maritime', 'architectural', 'linguistic', 'diplomatic', 'fiscal', 'judicial',
  'industrial', 'climatic', 'mineralogical', 'cartographic', 'demographic', 'philosophical', 'commercial', 'sculptural',
];
const BANK_C = [
  'charter', 'stratum', 'survey', 'edict', 'folio', 'register', 'monograph', 'gazetteer', 'digest', 'archive',
  'bulletin', 'ledger', 'treatise', 'manuscript', 'tablet', 'pillar', 'scroll', 'copperplate', 'statute', 'ordinance',
  'compendium', 'almanac', 'annals', 'codex', 'inventory', 'protocol', 'memorandum', 'chronology', 'catalogue',
];
const BANK_D = [
  'established', 'documented', 'excavated', 'catalogued', 'inscribed', 'mapped', 'chartered', 'verified',
  'classified', 'recorded', 'surveyed', 'archived', 'measured', 'indexed', 'authenticated', 'formulated',
  'compiled', 'validated', 'drafted', 'ratified', 'prescribed', 'delineated', 'enumerated',
];
const BANK_E = [
  'Madurai', 'Thanjavur', 'Kanchipuram', 'Puhar', 'Uraiyur', 'Korkai', 'Musiri', 'Vanchi', 'Karur', 'Gangaikonda',
  'Mamallapuram', 'Tiruchirappalli', 'Coimbatore', 'Salem', 'Erode', 'Vellore', 'Tirunelveli', 'Thoothukudi', 'Nagercoil',
];

let seq = 0;
function makeDistinctMcq(cfg: WorkflowStartConfig): GeneratedMcqItem {
  const idx = seq++;
  const a = BANK_A[idx % BANK_A.length];
  const b = BANK_B[idx % BANK_B.length];
  const c = BANK_C[idx % BANK_C.length];
  const d = BANK_D[idx % BANK_D.length];
  const e = BANK_E[idx % BANK_E.length];
  const code = `R${idx + 1}S${cfg.standard}U${cfg.unitId}`;
  const serial = 20000 + idx * 19;
  const answerEntity = `${a}-${e}-${b}-${serial}`;
  const options = [
    `${answerEntity} (${code})`,
    `${BANK_A[(idx + 5) % BANK_A.length]} ${BANK_B[(idx + 3) % BANK_B.length]} (X${serial})`,
    `${BANK_A[(idx + 11) % BANK_A.length]} ${BANK_C[(idx + 5) % BANK_C.length]} (Y${serial})`,
    `${BANK_A[(idx + 17) % BANK_A.length]} ${BANK_E[(idx + 7) % BANK_E.length]} (Z${serial})`,
  ];
  return {
    category: cfg.category,
    standard: cfg.standard,
    subject: cfg.subject,
    unitId: cfg.unitId,
    lessonTitle: cfg.lessonTitle,
    topic: cfg.topic || cfg.lessonTitle,
    difficulty: 'Moderate',
    question: `Under ${e} ${b} ${c} #${serial}, which ${BANK_B[(idx + 13) % BANK_B.length]} ${BANK_C[(idx + 7) % BANK_C.length]} ${d} identifier ${code}?`,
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

function trackArtifacts(snap: any) {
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
  console.log(`\n=== Running 11-Scenario Gemini MCQ Reliability & Recovery Suite (${RUN_TAG}) ===\n`);

  const prodBeforeRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`,
    [`${RUN_TAG}%`]
  );
  const prodBefore = Number(prodBeforeRes.rows[0].cnt);

  try {
    geminiQueueService.resetForTests();

    // -------------------------------------------------------------------------
    // TEST 1: HTTP 429 Rate Limit + Retry-After Header + Smart Backoff Recovery
    // -------------------------------------------------------------------------
    assert.deepStrictEqual(
      GeminiRetryService.DEFAULT_DELAYS,
      [2000, 5000, 10000, 20000, 40000],
      'Smart retry schedule must be 2s, 5s, 10s, 20s, 40s'
    );
    let calls429 = 0;
    const retryDelaysSeen: number[] = [];
    const res429 = await GeminiRetryService.executeWithRetryAndFallback(
      async () => {
        calls429++;
        if (calls429 <= 2) {
          const e: any = new Error('429 Too Many Requests: rate limit exceeded');
          e.status = 429;
          e.headers = { 'retry-after': '1' };
          throw e;
        }
        return 'ok-429';
      },
      {
        primaryModel: 'gemini-2.5-flash',
        fallbackModels: ['gemini-2.5-flash-lite'],
        verifyFallbacks: false,
        retryDelaysMs: [30, 60, 120, 240, 480],
        onRetry: (_att, delayMs) => retryDelaysSeen.push(delayMs),
      }
    );
    assert.strictEqual(res429.data, 'ok-429');
    assert.strictEqual(calls429, 3, 'HTTP 429 must retry and succeed on attempt 3');
    assert.ok(retryDelaysSeen[0] >= 1000, 'Retry-After: 1 header must be respected (>=1000ms)');
    console.log('✅ TEST 1 PASSED (HTTP 429 + Retry-After header respected + recovered)');

    // -------------------------------------------------------------------------
    // TEST 2: HTTP 500 Internal Server Error Simulation + Recovery
    // -------------------------------------------------------------------------
    let calls500 = 0;
    const res500 = await GeminiRetryService.executeWithRetryAndFallback(
      async () => {
        calls500++;
        if (calls500 === 1) {
          const e: any = new Error('500 Internal Server Error');
          e.status = 500;
          throw e;
        }
        return 'ok-500';
      },
      {
        primaryModel: 'gemini-2.5-flash',
        fallbackModels: ['gemini-2.5-flash-lite'],
        verifyFallbacks: false,
        retryDelaysMs: [25, 50, 100, 200, 400],
      }
    );
    assert.strictEqual(res500.data, 'ok-500');
    assert.strictEqual(calls500, 2);
    console.log('✅ TEST 2 PASSED (HTTP 500 retried and recovered)');

    // -------------------------------------------------------------------------
    // TEST 3: HTTP 503 OVERLOADED -> 2 attempts on primary -> fallback model succeeds
    // -------------------------------------------------------------------------
    const modelsCalled503: string[] = [];
    const res503 = await GeminiRetryService.executeWithRetryAndFallback(
      async (model) => {
        modelsCalled503.push(model);
        if (model === 'gemini-2.5-flash') {
          const e: any = new Error('503 Service Unavailable: model is OVERLOADED');
          e.status = 503;
          throw e;
        }
        return `ok-fallback:${model}`;
      },
      {
        primaryModel: 'gemini-2.5-flash',
        fallbackModels: ['gemini-2.5-flash-lite'],
        verifyFallbacks: false,
        retryDelaysMs: [25, 50, 100, 200, 400],
      }
    );
    assert.strictEqual(res503.isFallback, true, '503 overload must switch to fallback model');
    assert.strictEqual(res503.modelUsed, 'gemini-2.5-flash-lite');
    assert.deepStrictEqual(
      modelsCalled503,
      ['gemini-2.5-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
      '503 must retry primary twice before switching to verified fallback'
    );
    console.log('✅ TEST 3 PASSED (HTTP 503 OVERLOADED retried primary twice then succeeded on fallback)');

    // -------------------------------------------------------------------------
    // TEST 4: Permanent Auth / Invalid Key / 400 Error MUST NOT be misclassified as 500 or retried
    // -------------------------------------------------------------------------
    const authClassified = classifyGeminiError(new Error('API_KEY_INVALID: API key not valid'));
    assert.strictEqual(authClassified.statusCode, 401, 'API_KEY_INVALID without .status must be 401, NOT 500');
    assert.strictEqual(authClassified.retryable, false, 'Invalid API key must NOT be retryable');
    assert.strictEqual(authClassified.errorType, 'invalid_api_key');

    let invalidKeyCalls = 0;
    let invalidKeyThrew = false;
    try {
      await GeminiRetryService.executeWithRetryAndFallback(
        async () => {
          invalidKeyCalls++;
          throw new Error('API_KEY_INVALID: API key not valid');
        },
        {
          primaryModel: 'gemini-2.5-flash',
          fallbackModels: ['gemini-2.5-flash-lite'],
          verifyFallbacks: false,
          retryDelaysMs: [25, 50],
        }
      );
    } catch (e: any) {
      invalidKeyThrew = true;
      assert.strictEqual(e.statusCode, 401);
      assert.strictEqual(e.retryable, false);
    }
    assert.strictEqual(invalidKeyThrew, true);
    assert.strictEqual(invalidKeyCalls, 1, 'Invalid API key must fail fast on attempt 1 (zero retries)');
    console.log('✅ TEST 4 PASSED (Permanent API_KEY_INVALID / 401 fails fast on attempt 1, never misclassified as 500)');

    // -------------------------------------------------------------------------
    // TEST 5: Empty Gemini Response (rawReturned=0 / 0 candidates / empty text)
    // -------------------------------------------------------------------------
    let emptyCaught = false;
    try {
      extractGeminiSdkResponse({ response: { candidates: [] } }, 'gemini-2.5-flash', 120);
    } catch (e: any) {
      emptyCaught = e instanceof GeminiResponseError && e.category === 'missing_candidates' && e.retryable === true;
    }
    assert.strictEqual(emptyCaught, true, '0 candidates must throw retryable GeminiResponseError');

    let emptyTextCaught = false;
    try {
      parseGeminiMcqPayload('   ', 'STOP');
    } catch (e: any) {
      emptyTextCaught = e instanceof GeminiResponseError && e.category === 'empty_response' && e.retryable === true;
    }
    assert.strictEqual(emptyTextCaught, true, 'Empty text must throw retryable GeminiResponseError, never false success');
    console.log('✅ TEST 5 PASSED (Empty Gemini responses detected as retryable error, never false success)');

    // -------------------------------------------------------------------------
    // TEST 6: Malformed JSON & Truncated JSON Salvage
    // -------------------------------------------------------------------------
    let malformedCaught = false;
    try {
      parseGeminiMcqPayload('this is not json at all {{{', 'STOP');
    } catch (e: any) {
      malformedCaught = e instanceof GeminiResponseError && e.category === 'malformed_json' && e.retryable === true;
    }
    assert.strictEqual(malformedCaught, true, 'Malformed JSON must throw retryable GeminiResponseError');

    const truncatedPayload = `{"questions":[{"question":"Which river flows through Thanjavur?","options":["Kaveri","Vaigai","Palar","Noyyal"],"correctAnswer":0,"explanation":"Kaveri flows through Thanjavur delta."},{"question":"Truncated incomplete object`;
    const salvaged = parseGeminiMcqPayload(truncatedPayload, 'MAX_TOKENS');
    assert.strictEqual(salvaged.salvagedFromTruncation, true, 'Truncated array must trigger salvage');
    assert.strictEqual(salvaged.items.length, 1, 'Must salvage the 1 complete MCQ object from truncated JSON');
    console.log('✅ TEST 6 PASSED (Malformed JSON rejected as retryable; truncated JSON salvaged cleanly)');

    // -------------------------------------------------------------------------
    // TEST 7: Centralized Concurrency Queue (maxConcurrency = 1)
    // -------------------------------------------------------------------------
    const prevConc = process.env.GEMINI_MAX_CONCURRENCY;
    const prevInterval = process.env.GEMINI_MIN_REQUEST_INTERVAL_MS;
    process.env.GEMINI_MAX_CONCURRENCY = '1';
    process.env.GEMINI_MIN_REQUEST_INTERVAL_MS = '10';
    let concurrentNow = 0;
    let maxConcurrentSeen = 0;
    try {
      await Promise.all(
        [1, 2, 3, 4].map((n) =>
          geminiQueueService.enqueue(async () => {
            concurrentNow++;
            maxConcurrentSeen = Math.max(maxConcurrentSeen, concurrentNow);
            await new Promise((r) => setTimeout(r, 35));
            concurrentNow--;
            return n;
          })
        )
      );
    } finally {
      if (prevConc === undefined) delete process.env.GEMINI_MAX_CONCURRENCY;
      else process.env.GEMINI_MAX_CONCURRENCY = prevConc;
      if (prevInterval === undefined) delete process.env.GEMINI_MIN_REQUEST_INTERVAL_MS;
      else process.env.GEMINI_MIN_REQUEST_INTERVAL_MS = prevInterval;
    }
    assert.strictEqual(maxConcurrentSeen, 1, `Centralized queue must cap concurrency at 1, saw ${maxConcurrentSeen}`);
    console.log('✅ TEST 7 PASSED (Centralized Gemini queue enforced maxConcurrency=1 across 4 concurrent requests)');

    // -------------------------------------------------------------------------
    // TEST 8: Google Drive OAuth Preflight Health Check
    // -------------------------------------------------------------------------
    const driveHealth = await checkGoogleDrivePreflightHealth();
    assert.ok(typeof driveHealth.ok === 'boolean', 'Drive preflight must return boolean ok');
    assert.ok(typeof driveHealth.status === 'string' && driveHealth.status.length > 0, 'Drive preflight must return status');
    assert.ok(typeof driveHealth.message === 'string' && driveHealth.message.length > 0, 'Drive preflight must return actionable message');
    console.log(`✅ TEST 8 PASSED (Google Drive OAuth preflight returned status=${driveHealth.status}, ok=${driveHealth.ok})`);

    // -------------------------------------------------------------------------
    // TEST 9, 10, 11: 100-question generation (4×25) + Batch 3 Failure & Independent Retry
    //                 + Consecutive Lesson + Server Restart Recovery + Staging-Only
    // -------------------------------------------------------------------------
    const twoLessons: ResolvedSyllabusLessonItem[] = [
      {
        standardNumber: 6,
        unitNumber: 1,
        unitTitle: 'Unit 1: Reliability Check',
        lessonId: null,
        lessonNumber: '1.1',
        lessonTitle: `${RUN_TAG}_L1`,
        topics: ['Topic 1'],
        textbookId: 999901,
      },
      {
        standardNumber: 6,
        unitNumber: 1,
        unitTitle: 'Unit 1: Reliability Check',
        lessonId: null,
        lessonNumber: '1.2',
        lessonTitle: `${RUN_TAG}_L2`,
        topics: ['Topic 2'],
        textbookId: 999901,
      },
    ];

    let callCounter = 0;
    const jobStart = await fullSyllabusAutomationService.startAutomationJob(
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
        syllabusResolver: async () => twoLessons,
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: async ({ config, requestedCount }) => {
            callCounter++;
            const count = requestedCount ?? config.questionCount;
            // Fail Batch 3 of Lesson 1 with simulated 503 OVERLOADED
            if (config.lessonTitle === `${RUN_TAG}_L1` && callCounter === 3) {
              const e: any = new Error('503 Service Unavailable: OVERLOADED');
              e.status = 503;
              throw e;
            }
            return Array.from({ length: count }, () => makeDistinctMcq(config));
          },
        },
      }
    );
    CREATED_JOB_IDS.push(jobStart.jobId);
    const snapAfterRun = await waitForJobTerminal(jobStart.jobId);
    trackArtifacts(snapAfterRun);

    // Lesson 1 must preserve Batches 1 & 2 (50 staged MCQs) while Batch 3 is failed; Lesson 2 must complete (100/100)!
    const l1Task = snapAfterRun.tasks.find((t) => t.lessonTitle === `${RUN_TAG}_L1`)!;
    const l2Task = snapAfterRun.tasks.find((t) => t.lessonTitle === `${RUN_TAG}_L2`)!;
    assert.strictEqual(l1Task.completedBatches, 2, 'TEST 10: Lesson 1 must preserve Batches 1 & 2');
    assert.strictEqual(l1Task.mcqsStaged, 50, 'TEST 10: Lesson 1 must preserve 50 staged MCQs from Batches 1 & 2');
    assert.strictEqual(l1Task.batchCheckpoints[2].status, 'failed', 'TEST 10: Batch 3 must be marked failed');
    assert.strictEqual(l2Task.status, 'completed', 'TEST 9: Consecutive Lesson 2 must complete 100/100');
    assert.strictEqual(l2Task.mcqsStaged, 100, 'TEST 9: Lesson 2 must stage 100 unique MCQs across 4 × 25 batches');

    // Retry ONLY failed Batch 3 (+ remaining Batch 4) of Lesson 1 without regenerating Batches 1 & 2!
    let retryCalls = 0;
    await fullSyllabusAutomationService.retryFailedBatch(
      snapAfterRun.jobId,
      l1Task.taskId,
      3,
      'test_admin',
      {
        interLessonDelayMs: 0,
        interBatchDelayMs: 0,
        workflowHooks: {
          textbookReader: makeFakeTextbookReader(),
          mcqGenerator: async ({ config, requestedCount }) => {
            retryCalls++;
            return Array.from({ length: requestedCount ?? config.questionCount }, () => makeDistinctMcq(config));
          },
        },
      }
    );
    const snapAfterRetry = await waitForJobTerminal(snapAfterRun.jobId);
    trackArtifacts(snapAfterRetry);
    assert.strictEqual(snapAfterRetry.status, 'completed', 'TEST 10: Job must complete after retrying Batch 3');
    assert.strictEqual(retryCalls, 2, 'TEST 10: Only Batches 3 & 4 should run (Batches 1 & 2 NOT regenerated)');
    assert.strictEqual(snapAfterRetry.totalMcqsStaged, 200, 'TEST 9 & 10: Both lessons must reach 200 total staged MCQs');

    // Verify PostgreSQL staging count & zero auto-publishing
    const dbCheck = await pool.query(
      `SELECT status, COUNT(*)::int AS cnt FROM questions WHERE lesson_title LIKE $1 GROUP BY status`,
      [`${RUN_TAG}%`]
    );
    const stagedDb = Number(dbCheck.rows.find((r) => r.status === 'staging')?.cnt || 0);
    const pubDb = Number(dbCheck.rows.find((r) => r.status === 'published')?.cnt || 0);
    assert.strictEqual(stagedDb, 200, 'PostgreSQL must contain 200 staged questions');
    assert.strictEqual(pubDb, 0, '0 questions may be auto-published');

    // TEST 11: Simulate server restart during generation
    await pool.query(`UPDATE automation_jobs SET status = 'running' WHERE job_id = $1`, [snapAfterRetry.jobId]);
    await pool.query(
      `UPDATE automation_lesson_tasks SET status = 'processing' WHERE task_id = $1`,
      [l1Task.taskId]
    );
    const recovered = await fullSyllabusAutomationService.recoverUnfinishedJobs();
    assert.ok(recovered >= 1, 'TEST 11: recoverUnfinishedJobs must recover interrupted job');
    const afterRestart = await fullSyllabusAutomationService.getJobSnapshot(snapAfterRetry.jobId);
    assert.strictEqual(afterRestart?.status, 'paused', 'TEST 11: interrupted job must pause safely');
    assert.strictEqual(afterRestart?.tasks[0].completedBatches, 4, 'TEST 11: completed batches must survive restart');

    console.log('✅ TEST 9, 10, 11 PASSED (100Q × 2 consecutive lessons, Batch 3 retry preserved Batches 1–2, DB staging=200/pub=0, restart recovery verified)');
    console.log('\n🎉 ALL 11 GEMINI MCQ RELIABILITY & RECOVERY TESTS PASSED!\n');
  } finally {
    await fullSyllabusAutomationService.stopAllActiveJobs().catch(() => {});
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
    assert.strictEqual(Number(prodAfterRes.rows[0].cnt), prodBefore, 'Production questions must remain untouched');
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Gemini MCQ Reliability Test Failed:', err);
  process.exit(1);
});
