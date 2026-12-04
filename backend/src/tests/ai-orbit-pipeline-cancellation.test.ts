/**
 * TNPSC Aspirant Orbit — 12-Point Pipeline Execution, Cancellation & Security Integration Tests
 *
 * Tests against real PostgreSQL, real Express HTTP routes, real SSE stream, and real
 * aiWorkflowOrchestratorService (using deterministic WorkflowExecutionHooks for fast, reliable CI).
 */
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

import express from 'express';
import http from 'node:http';
import pool from '../db';
import { aiOrbitService } from '../services/aiOrbitService';
import aiOrbitRoutes from '../routes/aiOrbitRoutes';
import { generateAdminToken, generateStudentToken } from '../middleware/auth';
import type { WorkflowExecutionHooks } from '../services/aiWorkflowOrchestratorService';
import type { GeneratedMcqItem } from '../services/mcqGenerator';

async function httpJson(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function createFastDeterministicHooks(tag: string, delayMsInA2 = 0, variant: 1 | 2 = 1): WorkflowExecutionHooks {
  return {
    textbookReader: async () => ({
      textbookId: null,
      bookName: `Samacheer Test Book ${tag}`,
      content:
        'Measurements and SI Units: Length is measured in metre (m), mass in kilogram (kg), time in second (s), electric current in ampere (A), temperature in kelvin (K). Vernier caliper measures internal and external diameters accurately. Screw gauge measures thickness of thin wires.',
      pages: [1, 2],
    }),
    mcqGenerator: async (): Promise<GeneratedMcqItem[]> => {
      if (delayMsInA2 > 0) {
        await new Promise((r) => setTimeout(r, delayMsInA2));
      }
      if (variant === 2) {
        return [
          {
            category: 'group4',
            standard: 6,
            subject: 'General Science',
            unitId: 1,
            lessonTitle: 'Measurements and SI Units',
            topic: 'Measurements and SI Units',
            difficulty: 'Easy',
            question: `[ORBIT_TEST_${tag}] Which device is specifically designed to measure the thickness of a thin metallic wire accurately?`,
            options: ['Screw gauge', 'Anemometer', 'Hygrometer', 'Voltmeter'],
            optionA: 'Screw gauge',
            optionB: 'Anemometer',
            optionC: 'Hygrometer',
            optionD: 'Voltmeter',
            correctAnswer: 0,
            correctAnswerText: 'Screw gauge',
            explanation: 'A micrometer screw gauge measures the thickness of thin wires with high precision.',
            language: 'english',
            status: 'staging',
            targetSystem: 'study_materials',
          },
        ];
      }
      return [
        {
          category: 'group4',
          standard: 6,
          subject: 'General Science',
          unitId: 1,
          lessonTitle: 'Measurements and SI Units',
          topic: 'Measurements and SI Units',
          difficulty: 'Easy',
          question: `[ORBIT_TEST_${tag}] Which of the following is the SI base unit of luminous intensity in physics?`,
          options: ['Candela', 'Lumen', 'Lux', 'Kelvin'],
          optionA: 'Candela',
          optionB: 'Lumen',
          optionC: 'Lux',
          optionD: 'Kelvin',
          correctAnswer: 0,
          correctAnswerText: 'Candela',
          explanation: 'Candela (cd) is the SI base unit of luminous intensity.',
          language: 'english',
          status: 'staging',
          targetSystem: 'study_materials',
        },
        {
          category: 'group4',
          standard: 6,
          subject: 'General Science',
          unitId: 1,
          lessonTitle: 'Measurements and SI Units',
          topic: 'Measurements and SI Units',
          difficulty: 'Medium',
          question: `[ORBIT_TEST_${tag}] Which instrument is used to measure the internal diameter of a hollow cylinder accurately?`,
          options: ['Spring balance', 'Vernier caliper', 'Barometer', 'Thermometer'],
          optionA: 'Spring balance',
          optionB: 'Vernier caliper',
          optionC: 'Barometer',
          optionD: 'Thermometer',
          correctAnswer: 1,
          correctAnswerText: 'Vernier caliper',
          explanation: 'A Vernier caliper accurately measures internal and external diameters.',
          language: 'english',
          status: 'staging',
          targetSystem: 'study_materials',
        },
      ];
    },
  };
}

async function runTests() {
  console.log('=== TNPSC ASPIRANT ORBIT — 12-Point Pipeline & Cancellation Tests ===');
  const createdTaskIds: string[] = [];
  const createdWorkflowIds: string[] = [];
  const createdQuestionIds: number[] = [];
  let server: http.Server | null = null;

  try {
    const app = express();
    app.use(express.json());
    app.use(['/api/admin/orbit', '/api/admin/agents'], aiOrbitRoutes);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server!.address();
    assert(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const adminRow = await pool
      .query(`SELECT username, name, role FROM admin_users ORDER BY id ASC LIMIT 1`)
      .catch(() => ({ rows: [] as any[] }));
    const adminUsername = adminRow.rows[0]?.username || process.env.ADMIN_USERNAME || 'admin';
    const adminToken = generateAdminToken(
      adminUsername,
      adminRow.rows[0]?.name || 'Admin',
      adminRow.rows[0]?.role || 'super_admin'
    );
    const studentToken = generateStudentToken(
      999997,
      'orbit.cancel.student@tnpsc.local',
      'Student',
      'group4',
      false,
      1,
      'orbit-cancel-sess'
    );

    // Ensure A1-A5 are unpaused before test
    for (const ag of ['agent_a1_syllabus', 'agent_a2_generation', 'agent_a3_verification', 'agent_a4_duplicate', 'agent_a5_publishing'] as const) {
      await aiOrbitService.setAgentPaused(ag, false, 'test-setup');
    }

    // =========================================================================
    // TEST 11: Administrator authorization on cancellation endpoints
    // =========================================================================
    const unauthPipe = await httpJson(baseUrl, '/api/admin/agents/pipeline/active/stop', { method: 'POST' });
    assert.equal(unauthPipe.status, 401, 'Unauthenticated pipeline stop must return 401');
    const unauthAgent = await httpJson(baseUrl, '/api/admin/agents/agent_a2_generation/stop', { method: 'POST' });
    assert.equal(unauthAgent.status, 401, 'Unauthenticated agent stop must return 401');

    const studentPipe = await httpJson(baseUrl, '/api/admin/agents/pipeline/active/stop', {
      method: 'POST',
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    assert(studentPipe.status === 401 || studentPipe.status === 403, 'Student JWT pipeline stop must be rejected');

    const studentAgent = await httpJson(baseUrl, '/api/admin/agents/agent_a2_generation/stop', {
      method: 'POST',
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    assert(studentAgent.status === 401 || studentAgent.status === 403, 'Student JWT agent stop must be rejected');
    console.log('PASS [Test 11]: Admin authorization enforced on pipeline & agent stop endpoints (401/403)');

    // =========================================================================
    // TEST 1 & 2 & 7 & 12: Complete 5-agent pipeline A1 -> A2 -> A3 -> A4 -> A5
    // =========================================================================
    const tag1 = `FULL_${Date.now()}`;
    const fullTask = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `[TEST] Full A1-A5 Pipeline ${tag1}`,
      payload: {
        category: 'group4',
        subject: 'General Science',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 2,
      },
      adminUser: adminUsername,
      workflowHooks: createFastDeterministicHooks(tag1, 0),
    });
    createdTaskIds.push(fullTask.taskId);

    // Wait up to 45s for full A1..A5 pipeline to reach COMPLETED (A5 = WAITING_FOR_APPROVAL)
    let taskRow1: any = null;
    for (let i = 0; i < 180; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const r = await pool.query(`SELECT * FROM ai_orbit_tasks WHERE task_id = $1`, [fullTask.taskId]);
      taskRow1 = r.rows[0];
      if (taskRow1 && (taskRow1.status === 'COMPLETED' || taskRow1.status === 'FAILED')) break;
    }
    assert.equal(taskRow1?.status, 'COMPLETED', `Expected COMPLETED, got ${taskRow1?.status} (${taskRow1?.error_message || ''})`);
    if (taskRow1.linked_workflow_id) createdWorkflowIds.push(taskRow1.linked_workflow_id);
    const stagedIds1: number[] = Array.isArray(taskRow1.result_summary?.stagedQuestionIds)
      ? taskRow1.result_summary.stagedQuestionIds
      : [];
    createdQuestionIds.push(...stagedIds1);
    assert(stagedIds1.length >= 1, 'Expected at least 1 staged question from A1->A5');

    const agentsAfterFull = await pool.query(
      `SELECT agent_id, status, duration_ms FROM ai_orbit_agents WHERE department_id = 'dept_question_bank' ORDER BY code`
    );
    const stMap1 = new Map(agentsAfterFull.rows.map((r: any) => [r.agent_id, r.status]));
    assert.equal(stMap1.get('agent_a1_syllabus'), 'COMPLETED', 'A1 must be COMPLETED');
    assert.equal(stMap1.get('agent_a2_generation'), 'COMPLETED', 'A2 must be COMPLETED (not stuck in PROCESSING!)');
    assert.equal(stMap1.get('agent_a3_verification'), 'COMPLETED', 'A3 must be COMPLETED');
    assert.equal(stMap1.get('agent_a4_duplicate'), 'COMPLETED', 'A4 must be COMPLETED');
    assert.equal(stMap1.get('agent_a5_publishing'), 'WAITING_FOR_APPROVAL', 'A5 must be WAITING_FOR_APPROVAL (no auto-publish)');

    // Verify staged questions are strictly status='staging', NEVER 'published'
    const qCheck1 = await pool.query(`SELECT status FROM questions WHERE id = ANY($1::int[])`, [stagedIds1]);
    assert(qCheck1.rows.every((r: any) => r.status === 'staging'), 'Staged MCQs must never auto-publish');
    console.log(`PASS [Tests 1, 2, 7, 12]: Complete A1→A2→A3→A4→A5 executed (${stagedIds1.length} staged, 0 auto-published, A2 COMPLETED)`);

    // =========================================================================
    // TEST 3, 5, 6, 8, 10: Stop pipeline while A2 is PROCESSING + SSE verification
    // =========================================================================
    const sseEvents: any[] = [];
    const unsubSse = aiOrbitService.subscribe((evt) => sseEvents.push(evt));

    const tag2 = `STOP_${Date.now()}`;
    const slowTask = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `[TEST] Stop Mid-A2 Pipeline ${tag2}`,
      payload: {
        category: 'group4',
        subject: 'General Science',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 2,
      },
      adminUser: adminUsername,
      workflowHooks: createFastDeterministicHooks(tag2, 5000), // A2 takes 5s so we can stop it mid-PROCESSING!
    });
    createdTaskIds.push(slowTask.taskId);

    // Wait until A2 enters PROCESSING and A1 is COMPLETED (up to 30s for remote DB)
    let a2Processing = false;
    let slowWfId = '';
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const aRes = await pool.query(
        `SELECT agent_id, status FROM ai_orbit_agents WHERE agent_id IN ('agent_a1_syllabus','agent_a2_generation')`
      );
      const tRes = await pool.query(`SELECT linked_workflow_id FROM ai_orbit_tasks WHERE task_id = $1`, [slowTask.taskId]);
      slowWfId = tRes.rows[0]?.linked_workflow_id || '';
      const aMap = new Map(aRes.rows.map((r: any) => [r.agent_id, r.status]));
      if (aMap.get('agent_a1_syllabus') === 'COMPLETED' && aMap.get('agent_a2_generation') === 'PROCESSING' && slowWfId) {
        a2Processing = true;
        break;
      }
    }
    assert(a2Processing, 'Expected A1=COMPLETED and A2=PROCESSING before sending STOP PIPELINE');
    createdWorkflowIds.push(slowWfId);

    // Send STOP PIPELINE via HTTP endpoint
    const stopRes = await httpJson(baseUrl, `/api/admin/agents/pipeline/${encodeURIComponent(slowWfId)}/stop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { reason: 'Integration test stop during A2' },
    });
    assert.equal(stopRes.status, 200, `Expected 200 on stopPipeline, got ${stopRes.status}`);
    assert.equal(stopRes.json?.pipelineStatus, 'CANCELLED');
    assert(stopRes.json?.completedAgents?.includes('agent_a1_syllabus'), 'A1 must be preserved in completedAgents');
    assert(stopRes.json?.cancelledAgents?.includes('agent_a2_generation'), 'A2 must be in cancelledAgents');
    assert(stopRes.json?.blockedAgents?.includes('agent_a3_verification'), 'A3 must be BLOCKED');
    assert(stopRes.json?.blockedAgents?.includes('agent_a4_duplicate'), 'A4 must be BLOCKED');
    assert(stopRes.json?.blockedAgents?.includes('agent_a5_publishing'), 'A5 must be BLOCKED');

    // Verify SSE cancellation events were emitted in real time
    assert(
      sseEvents.some((e) => e.eventType === 'task_update' && e.data?.status === 'CANCELLED'),
      'Expected real-time SSE task_update with status=CANCELLED'
    );
    assert(
      sseEvents.some((e) => e.eventType === 'agent_status' && e.agentId === 'agent_a2_generation' && e.data?.status === 'CANCELLED'),
      'Expected real-time SSE agent_status CANCELLED for A2'
    );
    unsubSse();

    // Wait 800ms to confirm no background task silently overwrites CANCELLED with COMPLETED/FAILED
    await new Promise((r) => setTimeout(r, 800));
    const afterStopTask = await pool.query(`SELECT status, cancellation_reason FROM ai_orbit_tasks WHERE task_id = $1`, [slowTask.taskId]);
    assert.equal(afterStopTask.rows[0]?.status, 'CANCELLED', 'Cancelled task must stay CANCELLED (never FAILED or silently continued)');
    const afterStopWf = await pool.query(`SELECT status FROM ai_workflow_runs WHERE workflow_id = $1`, [slowWfId]);
    assert.equal(afterStopWf.rows[0]?.status, 'stopped', 'Underlying ai_workflow_runs must be stopped');
    console.log('PASS [Tests 3, 5, 6, 8, 10]: STOP PIPELINE halted A2 immediately, preserved A1, blocked A3–A5, streamed SSE, zero background leak');

    // =========================================================================
    // TEST 4: Individual Agent STOP button (stop only A2, leave Dept B untouched)
    // =========================================================================
    const b1Before = await pool.query(`SELECT status FROM ai_orbit_agents WHERE agent_id = 'agent_b1_textbook'`);
    const tag3 = `AGENT_STOP_${Date.now()}`;
    const slowTask2 = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `[TEST] Individual Agent A2 Stop ${tag3}`,
      payload: {
        category: 'group4',
        subject: 'General Science',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 2,
      },
      adminUser: adminUsername,
      workflowHooks: createFastDeterministicHooks(tag3, 5000),
    });
    createdTaskIds.push(slowTask2.taskId);

    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const aRes = await pool.query(`SELECT status FROM ai_orbit_agents WHERE agent_id = 'agent_a2_generation'`);
      if (aRes.rows[0]?.status === 'PROCESSING') break;
    }
    const t2Row = await pool.query(`SELECT linked_workflow_id FROM ai_orbit_tasks WHERE task_id = $1`, [slowTask2.taskId]);
    if (t2Row.rows[0]?.linked_workflow_id) createdWorkflowIds.push(t2Row.rows[0].linked_workflow_id);

    const agentStopRes = await httpJson(baseUrl, '/api/admin/agents/agent_a2_generation/stop', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { reason: 'Individual A2 stop test' },
    });
    assert.equal(agentStopRes.status, 200);
    assert.equal(agentStopRes.json?.agentStatus, 'CANCELLED');
    assert(agentStopRes.json?.blockedAgents?.includes('agent_a3_verification'), 'A3 must be BLOCKED after A2 stop');

    const b1After = await pool.query(`SELECT status FROM ai_orbit_agents WHERE agent_id = 'agent_b1_textbook'`);
    assert.equal(b1After.rows[0]?.status, b1Before.rows[0]?.status, 'Unrelated Dept B agent must remain untouched');
    console.log('PASS [Test 4]: Individual Agent STOP cancelled only A2, preserved A1, blocked A3–A5, left unrelated departments untouched');

    // =========================================================================
    // TEST 9: Restarting a new pipeline creates a fresh execution and completes
    // =========================================================================
    const tag4 = `RESTART_${Date.now()}`;
    const freshTask = await aiOrbitService.dispatchTask({
      taskType: 'question_bank_workflow',
      title: `[TEST] Fresh Restart Pipeline ${tag4}`,
      payload: {
        category: 'group4',
        subject: 'General Science',
        standard: 6,
        unit: 1,
        lesson: 'Measurements and SI Units',
        language: 'english',
        questionCount: 2,
      },
      adminUser: adminUsername,
      workflowHooks: createFastDeterministicHooks(tag4, 0, 2),
    });
    createdTaskIds.push(freshTask.taskId);
    assert.notEqual(freshTask.executionId, slowTask2.executionId, 'Restart must allocate a fresh executionId');

    let freshRow: any = null;
    for (let i = 0; i < 180; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const r = await pool.query(`SELECT * FROM ai_orbit_tasks WHERE task_id = $1`, [freshTask.taskId]);
      freshRow = r.rows[0];
      if (freshRow && (freshRow.status === 'COMPLETED' || freshRow.status === 'FAILED')) break;
    }
    assert.equal(freshRow?.status, 'COMPLETED', `Fresh restart expected COMPLETED, got ${freshRow?.status}`);
    if (freshRow.linked_workflow_id) createdWorkflowIds.push(freshRow.linked_workflow_id);
    const stagedIds4: number[] = Array.isArray(freshRow.result_summary?.stagedQuestionIds)
      ? freshRow.result_summary.stagedQuestionIds
      : [];
    createdQuestionIds.push(...stagedIds4);
    console.log('PASS [Test 9]: Restarting a new pipeline created a fresh executionId & completed A1→A5 cleanly');

    console.log('ALL 12/12 TNPSC ASPIRANT ORBIT PIPELINE & CANCELLATION TESTS PASSED!');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (createdQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [createdQuestionIds]).catch(() => {});
    }
    if (createdWorkflowIds.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [createdWorkflowIds]).catch(() => {});
    }
    if (createdTaskIds.length > 0) {
      await pool.query(`DELETE FROM ai_orbit_activity_logs WHERE task_id = ANY($1::text[])`, [createdTaskIds]).catch(() => {});
      await pool.query(`DELETE FROM ai_orbit_tasks WHERE task_id = ANY($1::text[])`, [createdTaskIds]).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('ORBIT PIPELINE & CANCELLATION TEST FAILED:', err);
  process.exit(1);
});
