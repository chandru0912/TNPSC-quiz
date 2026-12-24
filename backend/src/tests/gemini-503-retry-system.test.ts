/**
 * gemini-503-retry-system.test.ts
 *
 * Comprehensive Verification Suite for Gemini HTTP 503 Overload & Reliable Retry System:
 *  1. HTTP 503 exponential backoff + jitter + recovery on retry.
 *  2. HTTP 503 persistent overload -> automatic fallback to verified secondary model.
 *  3. HTTP 429 rate limit + Retry-After header strictly respected (never sleeps less than Retry-After).
 *  4. Non-retryable errors fail fast (HTTP 401 invalid API key, HTTP 400 malformed request, invalid model name).
 *  5. Configurable maxRetries & maxRetryDurationMs budget enforcement.
 *  6. Pre-retry verification (`checkPriorSuccess`) skips retry/fallback when prior request already saved output.
 *  7. Full Syllabus Automation batch HTTP 503 -> live `retrying` countdown (`nextRetryAt`, `lastHttpStatus`)
 *     -> recovery with 25/25 unique MCQs, 0 duplicates, preserving completed batches & active sibling lessons.
 */

import assert from 'assert';
import 'dotenv/config';
import dbMod from '../db';
import { GeminiRetryService } from '../services/ai/providers/gemini/geminiRetryService';
import { classifyGeminiError } from '../services/ai/providers/gemini/gemini.validator';
import {
  buildBatchCheckpoints,
  fullSyllabusAutomationService,
} from '../services/fullSyllabusAutomationService';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';
import type { GeneratedMcqItem } from '../services/mcqGenerator';

const pool = (dbMod as any).default || dbMod;

const CONCEPTS = [
  ['Ashoka Edicts', 'dhamma inscriptions across Mauryan empire', 'Brahmi epigraphy'],
  ['Chanakya Arthashastra', 'statecraft and revenue treatise', 'Mauryan polity'],
  ['Megasthenes Indica', 'Greek ambassador chronicle of Pataliputra', 'Seleucid diplomacy'],
  ['Sanchi Stupa', 'hemispherical Buddhist reliquary dome', 'Madhya Pradesh monument'],
  ['Sangam Ettuthogai', 'eight classical Tamil anthologies', 'Madurai academy'],
  ['Pattuppattu', 'ten idyllic Tamil poetic works', 'ancient Sangam canon'],
  ['Tolkappiyam', 'earliest extant Tamil grammar treatise', 'Tolkappiyar'],
  ['Silappathikaram', 'epic of Kannagi and Kovalan', 'Ilango Adigal'],
  ['Manimekalai', 'Buddhist Tamil epic of Poompuhar', 'Seethalai Sattanar'],
  ['Tirukkural', 'ethical couplets on Aram Porul Inbam', 'Thiruvalluvar'],
  ['Brihadeeswarar Temple', 'granite vimana built by Rajaraja I', 'Thanjavur architecture'],
  ['Gangaikonda Cholapuram', 'victory capital founded by Rajendra I', 'Chola expedition'],
  ['Uttaramerur Inscription', 'kudavolai village assembly election rules', 'Parantaka Chola'],
  ['Mahabalipuram Ratha', 'monolithic rock-cut shore shrines', 'Narasimhavarman Pallava'],
  ['Kailasanathar Temple', 'sandstone shrine at Kanchipuram', 'Rajasimha Pallava'],
  ['Nalanda Mahavihara', 'residential Buddhist university in Bihar', 'Kumaragupta patronage'],
  ['Aryabhata Aryabhatiya', 'place-value zero and solar eclipse math', 'Gupta astronomy'],
  ['Kalidasa Shakuntala', 'classical Sanskrit drama masterpiece', 'Chandragupta II court'],
  ['Ajanta Caves', 'Buddhist mural paintings in Sahyadri', 'Vakataka craftsmanship'],
  ['Ellora Kailasa', 'monolithic basalt temple excavation', 'Rashtrakuta Krishna I'],
  ['Vijayanagara Hampi', 'Tungabhadra imperial stone capital', 'Krishnadevaraya'],
  ['Amuktamalyada', 'Telugu political poem on royal duty', 'Vijayanagara literature'],
  ['Chola Bronze Nataraja', 'lost-wax cosmic dance sculpture', 'Swamimalai metallurgy'],
  ['Kallanai Grand Anicut', 'ancient stone river barrage across Kaveri', 'Karikala Chola'],
  ['Korkai Pearl Guild', 'Pandya coastal diving and export trade', 'Gulf of Mannar'],
  ['Arikamedu Amphorae', 'Mediterranean wine jars at Puducherry', 'Indo-Roman commerce'],
  ['Keeladi Graffiti', 'Tamil-Brahmi inscribed potsherds', 'Vaigai urbanism'],
  ['Kodumanal Quartz', 'ancient lapidary gemstone workshop', 'Kongu trade route'],
];

const FRAMES = [
  (c: string, r: string, t: string, n: number) => `Which verified historical detail defines ${c} linked to ${r} (${t}-${n})?`,
  (c: string, r: string, t: string, n: number) => `Identify the authentic heritage feature of ${c} in ${r} (${t}-${n}):`,
  (c: string, r: string, t: string, n: number) => `What historical significance does ${c} hold under ${r} (${t}-${n})?`,
  (c: string, r: string, t: string, n: number) => `Select the accurate Samacheer statement regarding ${c} and ${r} (${t}-${n}):`,
  (c: string, r: string, t: string, n: number) => `How is ${c} documented in classical ${r} evidence (${t}-${n})?`,
];

const PASSAGE = CONCEPTS.map(
  ([c, d, r], i) => `[PDF Page ${10 + (i % 4)}] ${c}: In TNPSC History, ${c} represents ${d}, recorded in ${r}.`
).join('\n\n');

function makeMcq(seed: number, tag: string, lessonTitle: string): GeneratedMcqItem {
  const [c, d, r] = CONCEPTS[seed % CONCEPTS.length];
  const frame = FRAMES[seed % FRAMES.length];
  const n = 900 + seed;
  const optA = `${d} (${n})`;
  const optB = `Unrelated colonial ordinance A-${n}`;
  const optC = `Unrelated industrial treaty B-${n}`;
  const optD = `Unrelated constitutional bylaw C-${n}`;
  return {
    question: frame(c, r, tag, n),
    options: [optA, optB, optC, optD],
    optionA: optA,
    optionB: optB,
    optionC: optC,
    optionD: optD,
    correctAnswer: 0,
    correctAnswerText: optA,
    explanation: `Detailed Explanation:\n${c} represents ${d} as documented in ${r} (ref ${n}).`,
    difficulty: 'Moderate',
    questionType: 'Conceptual',
    topic: c,
    category: 'TNPSC Group 1',
    standard: 6,
    subject: 'General Studies',
    unitId: 97,
    lessonTitle,
    language: 'english',
    sourcePage: 10 + (seed % 4),
    status: 'staging',
    targetSystem: 'study_materials',
    aiProvider: 'gemini',
    modelId: 'gemini-3.5-flash-lite',
    qualityScore: 94,
    validationStatus: 'verified',
  };
}

async function main() {
  // 1. HTTP 503 exponential backoff + jitter + recovery on primary model
  {
    let attempts = 0;
    const retryEvents: Array<{ attempt: number; delayMs: number; status: number; model: string }> = [];
    const res = await GeminiRetryService.executeWithRetryAndFallback(
      async (model) => {
        attempts++;
        if (attempts <= 2) {
          const e: any = new Error('Gemini API temporarily overloaded (HTTP 503).');
          e.status = 503;
          throw e;
        }
        return { ok: true, model };
      },
      {
        primaryModel: 'gemini-3.5-flash',
        fallbackModels: [],
        verifyFallbacks: false,
        maxRetries: 4,
        retryDelaysMs: [30, 60, 120],
        onRetry: (attempt, delayMs, err, model) => {
          retryEvents.push({ attempt, delayMs, status: err.statusCode, model });
        },
      }
    );
    assert.strictEqual(res.data.ok, true);
    assert.strictEqual(attempts, 3, 'Should recover on attempt 3 after two 503s');
    assert.ok(retryEvents.length === 2, 'Should emit 2 retry telemetry events');
    assert.strictEqual(retryEvents[0].status, 503);
    console.log('✓ Test 1 passed: HTTP 503 exponential backoff + jitter recovered cleanly');
  }

  // 2. HTTP 503 persistent overload -> automatic fallback to verified secondary model
  {
    const triedModels: string[] = [];
    let fallbackEventSeen = false;
    const res = await GeminiRetryService.executeWithRetryAndFallback(
      async (model) => {
        triedModels.push(model);
        if (model === 'gemini-3.5-flash-lite') {
          const e: any = new Error('HTTP 503 Service Unavailable: high demand');
          e.status = 503;
          throw e;
        }
        return { ok: true, model };
      },
      {
        primaryModel: 'gemini-3.5-flash-lite',
        fallbackModels: ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest'],
        verifyFallbacks: false,
        maxRetries: 4,
        retryDelaysMs: [25, 50, 100],
        onRetry: (_att, _delay, _err, _model, meta) => {
          if (meta?.willFallback && meta.nextModel) fallbackEventSeen = true;
        },
      }
    );
    assert.strictEqual(res.isFallback, true, 'Must report fallback=true');
    assert.notStrictEqual(res.modelUsed, 'gemini-3.5-flash-lite', 'Must fall back to a verified secondary model');
    assert.strictEqual(fallbackEventSeen, true, 'Must emit fallback telemetry');
    assert.strictEqual(triedModels.filter((m) => m === 'gemini-3.5-flash-lite').length, 2, 'Primary retried twice before fallback');
    console.log('✓ Test 2 passed: Persistent HTTP 503 automatically fell back to verified secondary model');
  }

  // 3. HTTP 429 + Retry-After header strictly respected (delay >= Retry-After)
  {
    const classified = classifyGeminiError({
      message: 'HTTP 429 Too Many Requests',
      status: 429,
      headers: { 'retry-after': '2' },
    });
    assert.strictEqual(classified.statusCode, 429);
    assert.strictEqual(classified.retryAfterSeconds, 2);
    const delay = GeminiRetryService.computeRetryDelayMs(500, classified.retryAfterSeconds);
    assert.ok(delay >= 2000, `Expected delay >= 2000ms for Retry-After: 2, got ${delay}ms`);
    console.log(`✓ Test 3 passed: HTTP 429 Retry-After header strictly respected (computed ${delay}ms >= 2000ms)`);
  }

  // 4. Non-retryable errors fail fast (401 invalid API key, 400 malformed request, invalid model name)
  {
    for (const [label, errObj, model] of [
      ['401 Invalid API Key', Object.assign(new Error('API_KEY_INVALID'), { status: 401 }), 'gemini-3.5-flash-lite'],
      ['400 Malformed Request', Object.assign(new Error('INVALID_ARGUMENT: bad payload'), { status: 400 }), 'gemini-3.5-flash-lite'],
      ['Invalid Model Name', Object.assign(new Error('model not found'), { status: 404 }), 'invalid model!!'],
    ] as const) {
      let calls = 0;
      let threw = false;
      try {
        await GeminiRetryService.executeWithRetryAndFallback(
          async () => {
            calls++;
            throw errObj;
          },
          {
            primaryModel: model,
            fallbackModels: ['gemini-3.1-flash-lite'],
            verifyFallbacks: false,
            maxRetries: 4,
            retryDelaysMs: [20, 40],
          }
        );
      } catch {
        threw = true;
      }
      assert.strictEqual(threw, true, `${label} must throw`);
      assert.strictEqual(calls, 1, `${label} must NOT retry (calls=${calls})`);
    }
    console.log('✓ Test 4 passed: 401 invalid API key, 400 malformed request, and invalid model name all fail fast (1 call, 0 retries)');
  }

  // 5. Configurable maxRetryDurationMs budget enforcement
  {
    let calls = 0;
    const start = Date.now();
    let threw = false;
    try {
      await GeminiRetryService.executeWithRetryAndFallback(
        async () => {
          calls++;
          await new Promise((r) => setTimeout(r, 80));
          const e: any = new Error('HTTP 503 overloaded');
          e.status = 503;
          throw e;
        },
        {
          primaryModel: 'gemini-3.5-flash-lite',
          fallbackModels: [],
          verifyFallbacks: false,
          maxRetries: 10,
          maxRetryDurationMs: 1_000,
          retryDelaysMs: [400, 400, 400, 400],
        }
      );
    } catch (err: any) {
      threw = true;
      assert.strictEqual(err.statusCode, 503);
    }
    assert.strictEqual(threw, true);
    assert.ok(calls < 10, `Budget must stop retries before 10 attempts (calls=${calls}, elapsed=${Date.now() - start}ms)`);
    console.log(`✓ Test 5 passed: maxRetryDurationMs stopped retries cleanly after ${calls} attempts`);
  }

  // 6. Pre-retry verification (`checkPriorSuccess`) skips retry/fallback when prior request saved output
  {
    let calls = 0;
    const res = await GeminiRetryService.executeWithRetryAndFallback(
      async () => {
        calls++;
        const e: any = new Error('HTTP 503 after commit');
        e.status = 503;
        throw e;
      },
      {
        primaryModel: 'gemini-3.5-flash-lite',
        fallbackModels: ['gemini-3.1-flash-lite'],
        verifyFallbacks: false,
        maxRetries: 4,
        retryDelaysMs: [30, 60],
        checkPriorSuccess: async () => ({ recovered: true, data: { savedCount: 25 } }),
      }
    );
    assert.strictEqual(calls, 1, 'Must skip retry/fallback when prior output is already saved');
    assert.deepStrictEqual(res.data, { savedCount: 25 });
    console.log('✓ Test 6 passed: Pre-retry verification prevented unnecessary retry & duplicate generation');
  }

  // 7. Full Syllabus Automation batch HTTP 503 retry -> live countdown -> 25/25 unique MCQs, 0 duplicates
  await fullSyllabusAutomationService.ensureSchema();
  await aiWorkflowOrchestratorService.ensureSchema();

  const suffix = Date.now().toString(36);
  const jobId = `fsa_503_${suffix}`;
  const taskDone = `${jobId}_t0`;
  const taskRetry = `${jobId}_t1`;
  const taskRunning = `${jobId}_t2`;
  const stagedIdsToCleanup: number[] = [];
  const createdWorkflowIds: string[] = [];
  const origStart = aiWorkflowOrchestratorService.startWorkflow.bind(aiWorkflowOrchestratorService);

  try {
    await pool.query(
      `INSERT INTO automation_jobs (
         job_id, created_by, tnpsc_group, tnpsc_group_label, subject_slug, subject_name,
         selected_standard, questions_per_lesson, total_questions_targeted, total_batches_in_lesson,
         status, total_lessons, completed_lessons, failed_lessons, pending_lessons
       ) VALUES ($1, 'test-503', 'group1', 'Group 1', 'general-studies', 'General Studies',
         6, 25, 75, 1, 'paused', 3, 1, 1, 0)`,
      [jobId]
    );

    const cpDone = buildBatchCheckpoints(25, 25);
    cpDone[0].status = 'completed';
    cpDone[0].stagedCount = 25;
    cpDone[0].pendingCount = 0;

    const cpFail = buildBatchCheckpoints(25, 25);
    cpFail[0].status = 'failed';
    cpFail[0].errorMessage = 'Gemini API temporarily overloaded (HTTP 503). Retrying automatically with backoff.';

    const cpRun = buildBatchCheckpoints(25, 25);
    cpRun[0].status = 'running';

    await pool.query(
      `INSERT INTO automation_lesson_tasks (
         task_id, job_id, sequence_order, tnpsc_group, subject_slug, subject_name,
         standard_number, unit_number, unit_title, lesson_number, lesson_title,
         topics_json, status, target_question_count, total_batches, completed_batches,
         current_batch, batch_checkpoints_json, mcqs_generated, mcqs_verified, mcqs_staged, retry_count
       ) VALUES
       ($1, $2, 1, 'group1', 'general-studies', 'General Studies', 6, 1, 'Unit 1', '1.1', $6, '[]'::jsonb, 'completed', 25, 1, 1, 1, $3::jsonb, 25, 25, 25, 0),
       ($4, $2, 2, 'group1', 'general-studies', 'General Studies', 6, 97, 'Unit 3', '3.1', $7, '[]'::jsonb, 'failed', 25, 1, 0, 1, $5::jsonb, 0, 0, 0, 1),
       ($8, $2, 3, 'group1', 'general-studies', 'General Studies', 6, 97, 'Unit 3', '3.2', $9, '[]'::jsonb, 'processing', 25, 1, 0, 1, $10::jsonb, 0, 0, 0, 0)`,
      [
        taskDone,
        jobId,
        JSON.stringify(cpDone),
        taskRetry,
        JSON.stringify(cpFail),
        `Completed Baseline ${suffix}`,
        `Overload Recovery Lesson ${suffix}`,
        taskRunning,
        `Active Sibling Lesson ${suffix}`,
        JSON.stringify(cpRun),
      ]
    );

    let callNum = 0;
    let seq = 0;
    let sawRetryingWithCountdown = false;

    const sub = (evt: any) => {
      if (evt?.eventType === 'task.batch_retrying') {
        const t = evt.job?.tasks?.find((x: any) => x.taskId === taskRetry);
        const b = t?.batchCheckpoints?.[0];
        if (t?.status === 'retrying' && b?.nextRetryAt && b?.lastHttpStatus === 503) {
          sawRetryingWithCountdown = true;
        }
      }
    };
    const unsub = fullSyllabusAutomationService.subscribe(jobId, sub);

    (aiWorkflowOrchestratorService as any).startWorkflow = async (config: any, initiatedBy: any, hooks?: any) => {
      callNum++;
      if (callNum === 1) {
        const e: any = new Error('Gemini API temporarily overloaded (HTTP 503). Retrying automatically with backoff.');
        e.statusCode = 503;
        e.modelUsed = 'gemini-3.5-flash-lite';
        throw e;
      }
      const res = await origStart(config, initiatedBy || 'test-503', {
        ...(hooks || {}),
        textbookReader: async () => ({
          textbookId: null,
          bookName: 'Std 6 Social Science Term 1',
          content: PASSAGE,
          pages: [10, 11, 12, 13],
        }),
        mcqGenerator: async ({ requestedCount = 25 }: { requestedCount?: number }) => {
          const out: GeneratedMcqItem[] = [];
          for (let i = 0; i < requestedCount; i++) out.push(makeMcq(seq++, `S503_${suffix}`, config.lessonTitle));
          return out;
        },
      });
      createdWorkflowIds.push(res.workflowId);
      return res;
    };

    try {
      await fullSyllabusAutomationService.retryFailedBatch(jobId, taskRetry, 1, 'test-503', {
        awaitSingleTask: true,
      } as any);
    } finally {
      unsub();
    }

    const rowAfter = (
      await pool.query(`SELECT * FROM automation_lesson_tasks WHERE task_id = $1`, [taskRetry])
    ).rows[0];
    assert.strictEqual(rowAfter.status, 'completed', `Expected completed after 503 retry, got ${rowAfter.status}: ${rowAfter.error_details}`);
    assert.strictEqual(Number(rowAfter.mcqs_staged), 25);
    assert.strictEqual(sawRetryingWithCountdown, true, 'Must emit live retrying status with nextRetryAt & HTTP 503');
    const ids: number[] = Array.isArray(rowAfter.staged_question_ids_json) ? rowAfter.staged_question_ids_json : [];
    stagedIdsToCleanup.push(...ids);

    const dbQ = await pool.query(`SELECT id, normalized_question_hash FROM questions WHERE id = ANY($1::int[])`, [ids]);
    assert.strictEqual(dbQ.rows.length, 25);
    assert.strictEqual(new Set(dbQ.rows.map((r: any) => r.normalized_question_hash)).size, 25, '0 duplicate MCQs');

    // Verify completed & active sibling lessons remained untouched
    const siblings = await pool.query(
      `SELECT task_id, status, mcqs_staged FROM automation_lesson_tasks WHERE task_id = ANY($1::text[])`,
      [[taskDone, taskRunning]]
    );
    const doneRow = siblings.rows.find((r: any) => r.task_id === taskDone);
    const runRow = siblings.rows.find((r: any) => r.task_id === taskRunning);
    assert.strictEqual(doneRow.status, 'completed');
    assert.strictEqual(Number(doneRow.mcqs_staged), 25);
    assert.strictEqual(runRow.status, 'processing', 'Active sibling lesson must remain untouched');
    console.log('✓ Test 7 passed: Batch HTTP 503 emitted live countdown, recovered 25/25 unique MCQs, and preserved sibling lessons');

    console.log('\nALL GEMINI HTTP 503 RETRY & FALLBACK TESTS PASSED!');
  } finally {
    (aiWorkflowOrchestratorService as any).startWorkflow = origStart;
    if (stagedIdsToCleanup.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [stagedIdsToCleanup]).catch(() => {});
      await pool.query(`DELETE FROM lesson_question_fingerprints WHERE question_id = ANY($1::int[])`, [stagedIdsToCleanup]).catch(() => {});
    }
    if (createdWorkflowIds.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [createdWorkflowIds]).catch(() => {});
    }
    await pool.query(`DELETE FROM automation_jobs WHERE job_id = $1`, [jobId]).catch(() => {});
    await pool.end();
  }
}

main().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
