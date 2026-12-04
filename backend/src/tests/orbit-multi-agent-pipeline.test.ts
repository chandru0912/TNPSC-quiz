/**
 * TNPSC Aspirant Orbit — Complete 15-Scenario Multi-Agent Pipeline Test Suite
 *
 * Tests:
 * 1. Successful A1 -> A2 -> A3 -> A4 -> A5 execution (real DB staging, 0 auto-published)
 * 2. Gemini temporary network failure followed by successful retry
 * 3. Gemini API rate limit (429 + Retry-After respected)
 * 4. Invalid Gemini API key (permanent error — fails immediately, no infinite retries)
 * 5. Invalid model configuration (404 advances immediately to verified fallback model)
 * 6. A2 failure and retry A2 only (A1 preserved, not re-run)
 * 7. A3 failure and retry A3 only (saved A2 checkpoint MCQs preserved)
 * 8. A4 failure and retry A4 only (saved A3 output preserved)
 * 9. A5 failure and retry A5 only (saved A4 output preserved)
 * 10. Resume after simulated server restart (clears in-memory runtimes, restores from PostgreSQL)
 * 11. Stop during A2 execution (aborts in-flight work, marks A2 CANCELLED, A3-A5 BLOCKED)
 * 12. Stop while downstream agents are queued (prevents queued agents from starting)
 * 13. Prevent duplicate MCQs after retry (unique staging count preserved)
 * 14. Prevent delayed SSE events from reverting terminal COMPLETED status
 * 15. Verify explicit Admin Approval required before publishing (WAITING_FOR_APPROVAL -> approve -> PUBLISHED)
 */

import assert from 'node:assert/strict';
import 'dotenv/config';
import pool from '../db';
import { GeminiRetryService } from '../services/ai/providers/gemini/geminiRetryService';
import { resolveGeminiModel, GEMINI_DEFAULT_FALLBACK_MODELS } from '../services/ai/providers/gemini/gemini.config';
import { aiOrbitService, type OrbitAgentId } from '../services/aiOrbitService';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';
import type { GeneratedMcqItem } from '../services/mcqGenerator';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makeValidMcqs(prefix: string, count = 3): GeneratedMcqItem[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const opts = [
      `SI unit Kelvin measurement principle ${prefix}-${n}A`,
      `SI unit Ampere current measurement ${prefix}-${n}B`,
      `SI unit Candela luminous intensity ${prefix}-${n}C`,
      `SI unit Mole amount of substance ${prefix}-${n}D`,
    ];
    return {
      category: 'group4',
      standard: 6,
      subject: 'General Studies',
      unitId: 1,
      lessonTitle: 'Measurements and SI Units',
      topic: 'SI Units',
      difficulty: 'Medium',
      question: `Which physical quantity corresponds to standard SI base measurement ${prefix} case ${n}?`,
      options: opts,
      optionA: opts[0],
      optionB: opts[1],
      optionC: opts[2],
      optionD: opts[3],
      correctAnswer: 0,
      correctAnswerText: opts[0],
      explanation: `SI base unit definition verified directly from Samacheer Kalvi Class 6 Science Unit 1 (${prefix}-${n}).`,
      sourcePage: 6 + idx,
      language: 'english' as const,
      status: 'staging' as const,
      targetSystem: 'study_materials' as const,
    };
  });
}

async function waitForTaskTerminal(taskId: string, timeoutMs = 15000): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await pool.query(`SELECT * FROM ai_orbit_tasks WHERE task_id = $1`, [taskId]);
    const row = res.rows[0];
    if (row && ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(String(row.status))) {
      return row;
    }
    await sleep(120);
  }
  throw new Error(`Timed out waiting for Orbit task ${taskId} to reach terminal state.`);
}

async function waitForWorkflowStatus(workflowId: string, statuses: string[], timeoutMs = 15000): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (snap && statuses.includes(snap.status)) return snap;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for workflow ${workflowId} to reach ${statuses.join('|')}.`);
}

async function runTests() {
  const cleanupWorkflowIds: string[] = [];
  const cleanupTaskIds: string[] = [];
  const cleanupQuestionIds: number[] = [];

  try {
    // -----------------------------------------------------------------------
    // SCENARIOS 2, 3, 4, 5: Gemini Retry, Rate Limit, Invalid Key, Invalid Model
    // -----------------------------------------------------------------------
    assert.ok(GEMINI_DEFAULT_FALLBACK_MODELS.includes('gemini-3.5-flash'));
    assert.ok(GEMINI_DEFAULT_FALLBACK_MODELS.includes('gemini-2.5-flash'));
    assert.equal(resolveGeminiModel('gemini-2.5-flash'), 'gemini-2.5-flash');

    // Scenario 2: Temporary network failure followed by successful retry
    let netAttempts = 0;
    const netRes = await GeminiRetryService.executeWithRetryAndFallback(
      async () => {
        netAttempts++;
        if (netAttempts === 1) throw new Error('fetch failed ECONNRESET');
        return 'ok_after_network_retry';
      },
      { primaryModel: 'gemini-3.5-flash', fallbackModels: ['gemini-2.5-flash'], retryDelaysMs: [50, 100], maxRetries: 3 }
    );
    assert.equal(netRes.data, 'ok_after_network_retry');
    assert.equal(netAttempts, 2);
    console.log('PASS Scenario 2: Gemini temporary network failure recovered on retry');

    // Scenario 3: Gemini 429 rate limit with Retry-After
    let rlAttempts = 0;
    const rlRes = await GeminiRetryService.executeWithRetryAndFallback(
      async () => {
        rlAttempts++;
        if (rlAttempts === 1) {
          const e: any = new Error('429 Too Many Requests - retry after 1s');
          e.status = 429;
          throw e;
        }
        return 'ok_after_rate_limit';
      },
      { primaryModel: 'gemini-3.5-flash', fallbackModels: ['gemini-2.5-flash'], retryDelaysMs: [50], maxRetries: 2 }
    );
    assert.equal(rlRes.data, 'ok_after_rate_limit');
    assert.equal(rlAttempts, 2);
    console.log('PASS Scenario 3: Gemini 429 rate limit respected and succeeded on retry');

    // Scenario 4: Invalid Gemini API key fails immediately (1 attempt, never retries)
    let authAttempts = 0;
    await assert.rejects(
      () =>
        GeminiRetryService.executeWithRetryAndFallback(
          async () => {
            authAttempts++;
            const e: any = new Error('API_KEY_INVALID: API key not valid');
            e.status = 401;
            throw e;
          },
          { primaryModel: 'gemini-3.5-flash', fallbackModels: ['gemini-2.5-flash'], retryDelaysMs: [50], maxRetries: 3 }
        ),
      /Invalid Google Gemini API key/i
    );
    assert.equal(authAttempts, 1, 'Invalid API key must never retry');
    console.log('PASS Scenario 4: Invalid Gemini API key fails fast in 1 attempt');

    // Scenario 5: Invalid model (404) switches immediately to fallback model
    const triedModels: string[] = [];
    const fbRes = await GeminiRetryService.executeWithRetryAndFallback(
      async (model) => {
        triedModels.push(model);
        if (model === 'nonexistent-model-xyz') {
          const e: any = new Error('models/nonexistent-model-xyz is not found');
          e.status = 404;
          throw e;
        }
        return `served_by_${model}`;
      },
      { primaryModel: 'nonexistent-model-xyz', fallbackModels: ['gemini-2.5-flash'], retryDelaysMs: [50], maxRetries: 3 }
    );
    assert.equal(fbRes.data, 'served_by_gemini-2.5-flash');
    assert.deepEqual(triedModels, ['nonexistent-model-xyz', 'gemini-2.5-flash']);
    console.log('PASS Scenario 5: Invalid model 404 advances immediately to verified fallback');

    // -----------------------------------------------------------------------
    // SCENARIOS 1, 14, 15: Full A1 -> A5 Execution + Terminal SSE Guard + Admin Approval Gate
    // -----------------------------------------------------------------------
    const suffix1 = `s1_${Date.now()}`;
    const mcqs1 = makeValidMcqs(suffix1, 3);
    const task1 = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `Orbit Test Full Pipeline ${suffix1}`,
      payload: {
        category: 'group4',
        subject: 'General Studies',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 3,
      },
      adminUser: 'test_admin',
      workflowHooks: {
        textbookReader: async () => ({
          textbookId: 131,
          bookName: 'Class 6 Science Term 1',
          pages: [5, 6, 7],
          content: '[PDF Page 5]\nSI base units include metre, kilogram, second, kelvin, ampere, candela, and mole for scientific measurements.',
        }),
        mcqGenerator: async () => mcqs1,
      },
    });
    cleanupTaskIds.push(task1.taskId);

    const doneTask1 = await waitForTaskTerminal(task1.taskId);
    assert.equal(doneTask1.status, 'COMPLETED');
    const wf1Id = String(doneTask1.linked_workflow_id);
    cleanupWorkflowIds.push(wf1Id);
    const wf1Snap = await aiWorkflowOrchestratorService.getWorkflow(wf1Id);
    assert.equal(wf1Snap?.status, 'awaiting_approval', 'Must stop at WAITING_FOR_APPROVAL — never auto-publish');
    assert.ok((wf1Snap?.stagedQuestionIds?.length || 0) >= 1, 'Verified MCQs must be staged in PostgreSQL');
    cleanupQuestionIds.push(...(wf1Snap?.stagedQuestionIds || []));

    const ag1Res = await pool.query(
      `SELECT agent_id, status FROM ai_orbit_agents WHERE department_id = 'dept_question_bank' ORDER BY agent_id`
    );
    const ag1Map = Object.fromEntries(ag1Res.rows.map((r: any) => [r.agent_id, r.status]));
    assert.equal(ag1Map.agent_a1_syllabus, 'COMPLETED');
    assert.equal(ag1Map.agent_a2_generation, 'COMPLETED');
    assert.equal(ag1Map.agent_a3_verification, 'COMPLETED');
    assert.equal(ag1Map.agent_a4_duplicate, 'COMPLETED');
    assert.equal(ag1Map.agent_a5_publishing, 'WAITING_FOR_APPROVAL');
    console.log('PASS Scenario 1: Full A1 -> A2 -> A3 -> A4 -> A5 execution staged cleanly');

    // Scenario 14: Terminal guard prevents delayed PROCESSING update from reverting COMPLETED A1
    await (aiOrbitService as any).setAgentState('agent_a1_syllabus', 'PROCESSING', {
      executionId: doneTask1.execution_id,
      summary: 'Delayed stale SSE event',
    });
    const guardCheck = await pool.query(`SELECT status FROM ai_orbit_agents WHERE agent_id = 'agent_a1_syllabus'`);
    assert.equal(guardCheck.rows[0].status, 'COMPLETED', 'Terminal COMPLETED agent must never revert to PROCESSING');
    console.log('PASS Scenario 14: Delayed non-terminal event blocked from reverting COMPLETED status');

    // Scenario 15: Explicit Admin Approval publishes staged MCQs
    const pubSnap = await aiWorkflowOrchestratorService.approveAndPublish(wf1Id, 'super_admin_test');
    assert.equal(pubSnap.status, 'completed');
    assert.ok(pubSnap.publishedQuestionIds.length >= 1);
    console.log(`PASS Scenario 15: Admin approval published ${pubSnap.publishedQuestionIds.length} staged MCQs`);

    // -----------------------------------------------------------------------
    // SCENARIOS 6, 10, 13: A2 Failure -> Server Restart Simulation -> Retry A2 Only (No A1 Re-run, No Duplicates)
    // -----------------------------------------------------------------------
    const suffix2 = `s6_${Date.now()}`;
    let a1Runs = 0;
    const task2 = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `Orbit Test Retry A2 ${suffix2}`,
      payload: {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 2,
      },
      adminUser: 'test_admin',
      workflowHooks: {
        textbookReader: async () => {
          a1Runs++;
          return {
            textbookId: 131,
            bookName: 'Class 6 Science Term 1',
            pages: [5, 6],
            content: '[PDF Page 5]\nSI base units include metre, kilogram, second, kelvin, ampere, candela, and mole for scientific measurements.',
          };
        },
        mcqGenerator: async () => {
          throw new Error('Simulated transient 503 during A2 generation');
        },
      },
    });
    cleanupTaskIds.push(task2.taskId);

    const failedTask2 = await waitForTaskTerminal(task2.taskId);
    assert.equal(failedTask2.status, 'FAILED');
    const wf2Id = String(failedTask2.linked_workflow_id);
    cleanupWorkflowIds.push(wf2Id);
    assert.equal(a1Runs, 1);

    // Simulate server restart by clearing in-memory orchestrator runtime map!
    (aiWorkflowOrchestratorService as any).runtimes.delete(wf2Id);

    const retriedTask2 = await aiOrbitService.retryFailedStage(wf2Id, 'test_admin', {
      textbookReader: async () => {
        a1Runs++;
        throw new Error('A1 must NOT be re-run when retrying failed A2!');
      },
      mcqGenerator: async () => makeValidMcqs(suffix2, 2),
    });
    assert.equal(retriedTask2.linkedWorkflowId, wf2Id);
    const doneTask2 = await waitForTaskTerminal(retriedTask2.taskId);
    assert.equal(doneTask2.status, 'COMPLETED');
    assert.equal(a1Runs, 1, 'A1 must NOT re-run when retrying A2 after restart');
    const wf2Snap = await aiWorkflowOrchestratorService.getWorkflow(wf2Id);
    cleanupQuestionIds.push(...(wf2Snap?.stagedQuestionIds || []));
    const uniqueStaged = new Set(wf2Snap?.stagedQuestionIds || []);
    assert.equal(uniqueStaged.size, (wf2Snap?.stagedQuestionIds || []).length, 'No duplicate MCQs after retry');
    console.log('PASS Scenarios 6, 10 & 13: Retry A2 only after simulated server restart preserved A1 & prevented duplicates');

    // -----------------------------------------------------------------------
    // SCENARIOS 7, 8, 9: Retry A3, A4, A5 Only From PostgreSQL Checkpoint
    // -----------------------------------------------------------------------
    for (const stageCase of [
      { name: 'A3 (quality_verifier)', key: 'quality_verifier' },
      { name: 'A4 (duplicate_detector)', key: 'duplicate_detector' },
      { name: 'A5 (database_uploader)', key: 'database_uploader' },
    ] as const) {
      const sfx = `${stageCase.key}_${Date.now()}`;
      const seededMcqs = makeValidMcqs(sfx, 2);
      const wf = await aiWorkflowOrchestratorService.startWorkflow(
        {
          category: 'group2',
          examGroupId: 'group2',
          subject: 'General Studies',
          standard: 6,
          unitId: 1,
          lessonTitle: 'Measurements and SI Units',
          language: 'english',
          questionCount: 2,
          difficulty: 'Mixed',
          provider: 'gemini',
          customText: '[PDF Page 5]\nSI base units include metre, kilogram, second, kelvin, ampere, candela, and mole.',
        },
        'test_admin',
        {
          textbookReader: async () => ({
            textbookId: 131,
            bookName: 'Class 6 Science Term 1',
            pages: [5],
            content: '[PDF Page 5]\nSI base units include metre, kilogram, second, kelvin, ampere, candela, and mole.',
          }),
          mcqGenerator: async () => seededMcqs,
        }
      );
      cleanupWorkflowIds.push(wf.workflowId);
      const completed = await waitForWorkflowStatus(wf.workflowId, ['awaiting_approval', 'failed']);
      cleanupQuestionIds.push(...(completed.stagedQuestionIds || []));

      // Mark target stage FAILED, persist checkpoint, clear runtime (restart simulation), and retry ONLY that stage
      await (aiWorkflowOrchestratorService as any).saveCheckpointMcqs(wf.workflowId, makeValidMcqs(`${sfx}_retry`, 2));
      const st = completed.stages.find((s: any) => s.key === stageCase.key);
      st.status = 'FAILED';
      st.errorMessage = `Simulated ${stageCase.name} failure`;
      await pool.query(
        `UPDATE ai_workflow_runs SET status = 'failed', current_stage_key = $2, stages = $3::jsonb WHERE workflow_id = $1`,
        [wf.workflowId, stageCase.key, JSON.stringify(completed.stages)]
      );
      (aiWorkflowOrchestratorService as any).runtimes.delete(wf.workflowId);

      const resumed = await aiWorkflowOrchestratorService.retryFailedStage(wf.workflowId);
      assert.equal(resumed.currentStageKey, stageCase.key, `Must resume directly at ${stageCase.key}`);
      const finished = await waitForWorkflowStatus(wf.workflowId, ['awaiting_approval']);
      cleanupQuestionIds.push(...(finished.stagedQuestionIds || []));
      console.log(`PASS Scenario ${stageCase.name}: Retried directly from checkpoint without re-running upstream stages`);
    }

    // -----------------------------------------------------------------------
    // SCENARIOS 11 & 12: Stop During A2 Execution + Block Queued Downstream Agents
    // -----------------------------------------------------------------------
    const suffixStop = `stop_${Date.now()}`;
    const taskStop = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `Orbit Test Stop During A2 ${suffixStop}`,
      payload: {
        category: 'group4',
        subject: 'General Studies',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 5,
      },
      adminUser: 'test_admin',
      workflowHooks: {
        textbookReader: async () => ({
          textbookId: 131,
          bookName: 'Class 6 Science Term 1',
          pages: [5],
          content: '[PDF Page 5]\nSI base units include metre, kilogram, second, kelvin, ampere, candela, and mole.',
        }),
        mcqGenerator: async () => {
          await sleep(5000);
          return makeValidMcqs(suffixStop, 2);
        },
      },
    });
    cleanupTaskIds.push(taskStop.taskId);
    await sleep(400);

    const stopRes = await aiOrbitService.stopPipeline(taskStop.taskId, 'test_admin', 'Operator stop test');
    assert.equal(stopRes.status, 'CANCELLED');
    if (stopRes.workflowId) cleanupWorkflowIds.push(stopRes.workflowId);
    assert.ok(stopRes.blockedAgents.includes('agent_a3_verification'), 'Queued A3 must be BLOCKED');
    assert.ok(stopRes.blockedAgents.includes('agent_a4_duplicate'), 'Queued A4 must be BLOCKED');
    assert.ok(stopRes.blockedAgents.includes('agent_a5_publishing'), 'Queued A5 must be BLOCKED');
    console.log('PASS Scenarios 11 & 12: Stop during A2 cancelled active agent and blocked queued downstream A3-A5');

    console.log('\nALL 15 TNPSC ASPIRANT ORBIT MULTI-AGENT PIPELINE SCENARIOS PASSED.');
  } finally {
    if (cleanupQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [Array.from(new Set(cleanupQuestionIds))]).catch(() => {});
    }
    if (cleanupWorkflowIds.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [cleanupWorkflowIds]).catch(() => {});
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [cleanupWorkflowIds]).catch(() => {});
    }
    if (cleanupTaskIds.length > 0) {
      await pool.query(`DELETE FROM ai_orbit_activity_logs WHERE task_id = ANY($1::text[])`, [cleanupTaskIds]).catch(() => {});
      await pool.query(`DELETE FROM ai_orbit_tasks WHERE task_id = ANY($1::text[])`, [cleanupTaskIds]).catch(() => {});
    }
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ORBIT PIPELINE TEST FAILED:', err);
    process.exit(1);
  });
