import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import pool from '../db';
import { aiOrbitService } from '../services/aiOrbitService';
import aiOrbitRoutes from '../routes/aiOrbitRoutes';
import { generateAdminToken, generateStudentToken } from '../middleware/auth';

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

async function runTests() {
  console.log('=== TNPSC ASPIRANT ORBIT — Integration, Security & SSE Tests ===');
  const createdTaskIds: string[] = [];
  let server: http.Server | null = null;

  try {
    const app = express();
    app.use(express.json());
    app.use('/api/admin/orbit', aiOrbitRoutes);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server!.address();
    assert(address && typeof address === 'object', 'Ephemeral server did not bind');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Unauthenticated access blocked (401)
    const unauthRes = await httpJson(baseUrl, '/api/admin/orbit/overview');
    assert.equal(unauthRes.status, 401);
    console.log('PASS [1/8]: Unauthenticated Orbit request rejected with 401');

    // 2. Student JWT blocked (403)
    const studentToken = generateStudentToken(
      999998,
      'orbit.student.test@tnpsc.local',
      'Orbit Isolation Student',
      'group4',
      false,
      1,
      'orbit-test-session'
    );
    const studentRes = await httpJson(baseUrl, '/api/admin/orbit/overview', {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    assert(studentRes.status === 401 || studentRes.status === 403);
    console.log(`PASS [2/8]: Student JWT rejected with ${studentRes.status}`);

    // 3. Admin JWT returns 5 departments (1 Central + 4 Islands) & 21 real agents
    const adminRow = await pool
      .query(`SELECT username, name, role FROM admin_users ORDER BY id ASC LIMIT 1`)
      .catch(() => ({ rows: [] as any[] }));
    const adminUsername = adminRow.rows[0]?.username || process.env.ADMIN_USERNAME || 'admin';
    const adminToken = generateAdminToken(
      adminUsername,
      adminRow.rows[0]?.name || 'Admin',
      adminRow.rows[0]?.role || 'super_admin'
    );

    const overviewRes = await httpJson(baseUrl, '/api/admin/orbit/overview', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.json?.status, 'success');
    assert.equal(overviewRes.json?.departments?.length, 5, 'Expected 1 central + 4 departmental islands');
    assert.equal(overviewRes.json?.agents?.length, 21, 'Expected 21 seeded Orbit agents');
    assert.equal(overviewRes.json?.metrics?.totalAgents, 21);
    console.log('PASS [3/8]: Admin JWT authenticated; 5 islands & 21 persistent agents verified');

    // 4. Real tasks across ALL 4 departments (A, B, C, D)
    const deptTasks = [
      { taskType: 'question_bank_audit', title: '[TEST] Dept A Audit', payload: { limit: 10 } },
      { taskType: 'study_notes_audit', title: '[TEST] Dept B Audit', payload: {} },
      { taskType: 'mock_test_audit', title: '[TEST] Dept C Audit', payload: {} },
      { taskType: 'previous_papers_audit', title: '[TEST] Dept D Audit', payload: {} },
    ];
    for (const dt of deptTasks) {
      const res = await httpJson(baseUrl, '/api/admin/orbit/tasks/dispatch', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: dt,
      });
      assert.equal(res.status, 201, `Expected 201 for ${dt.taskType}, got ${res.status}`);
      assert(res.json?.task?.taskId);
      createdTaskIds.push(res.json.task.taskId);
    }

    // Poll up to 12s for all 4 async PostgreSQL tasks to reach terminal COMPLETED state
    let taskRows = { rows: [] as any[] };
    for (let attempt = 0; attempt < 24; attempt++) {
      await new Promise((r) => setTimeout(r, 500));
      taskRows = await pool.query(
        `SELECT task_id, department_id, status, error_message FROM ai_orbit_tasks WHERE task_id = ANY($1::text[])`,
        [createdTaskIds]
      );
      if (
        taskRows.rows.length === 4 &&
        taskRows.rows.every((r) => r.status === 'COMPLETED' || r.status === 'FAILED')
      ) {
        break;
      }
    }
    assert.equal(taskRows.rows.length, 4, 'Expected all 4 department tasks persisted');
    for (const row of taskRows.rows) {
      assert.equal(
        row.status,
        'COMPLETED',
        `Expected COMPLETED for ${row.department_id}, got ${row.status} (${row.error_message || 'no error'})`
      );
    }
    console.log('PASS [4/8]: All 4 departments (Question Bank, Study Notes, Mock Tests, Previous Papers) executed real PostgreSQL tasks');

    // 5. Strict Publishing Guardrail (must reject empty/unapproved IDs)
    const a5Orig = overviewRes.json.agents.find((a: any) => a.agentId === 'agent_a5_publishing');
    const wasA5Paused = a5Orig?.status === 'PAUSED';
    if (wasA5Paused) {
      await httpJson(baseUrl, '/api/admin/orbit/agents/agent_a5_publishing/resume', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
    }
    const pubRes = await httpJson(baseUrl, '/api/admin/orbit/tasks/dispatch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { taskType: 'question_bank_publish', title: '[TEST] Unapproved Publish Guardrail', payload: { approvedQuestionIds: [] } },
    });
    assert.equal(
      pubRes.status,
      201,
      `Expected 201 for question_bank_publish, got ${pubRes.status}: ${JSON.stringify(pubRes.json)}`
    );
    const pubTaskId = pubRes.json?.task?.taskId as string;
    createdTaskIds.push(pubTaskId);
    let pubRow = { rows: [] as any[] };
    for (let attempt = 0; attempt < 16; attempt++) {
      await new Promise((r) => setTimeout(r, 400));
      pubRow = await pool.query(`SELECT status, error_message FROM ai_orbit_tasks WHERE task_id = $1`, [pubTaskId]);
      if (pubRow.rows[0]?.status === 'FAILED' || pubRow.rows[0]?.status === 'COMPLETED') break;
    }
    assert.equal(pubRow.rows[0]?.status, 'FAILED');
    assert(String(pubRow.rows[0]?.error_message || '').toLowerCase().includes('approval'));
    if (wasA5Paused) {
      await httpJson(baseUrl, '/api/admin/orbit/agents/agent_a5_publishing/pause', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
    }
    console.log('PASS [5/8]: Mandatory Admin approval guardrail blocked unapproved publish');

    // 6. Pause & Resume agent
    const pauseRes = await httpJson(baseUrl, '/api/admin/orbit/agents/agent_a3_verification/pause', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(pauseRes.status, 200);
    const pausedDb = await pool.query(`SELECT status FROM ai_orbit_agents WHERE agent_id = 'agent_a3_verification'`);
    assert.equal(pausedDb.rows[0]?.status, 'PAUSED');

    const resumeRes = await httpJson(baseUrl, '/api/admin/orbit/agents/agent_a3_verification/resume', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(resumeRes.status, 200);
    const resumedDb = await pool.query(`SELECT status FROM ai_orbit_agents WHERE agent_id = 'agent_a3_verification'`);
    assert.equal(resumedDb.rows[0]?.status, 'IDLE');
    console.log('PASS [6/8]: Agent Pause & Resume persisted cleanly');

    // 7. Agent Config Update & Restore
    const orig = overviewRes.json.agents.find((a: any) => a.agentId === 'agent_d3_verifier');
    const cfgRes = await httpJson(baseUrl, '/api/admin/orbit/agents/agent_d3_verifier/config', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { displayName: 'Paper Verification Agent (Test)' },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json?.agent?.displayName, 'Paper Verification Agent (Test)');
    await aiOrbitService.updateAgentConfig(
      'agent_d3_verifier',
      { displayName: orig?.displayName || 'Paper Verification Agent' },
      adminUsername
    );
    console.log('PASS [7/8]: Agent Configuration update & restore verified');

    // 8. Live SSE Stream emits initial snapshot
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/admin/orbit/stream`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    assert(String(sseRes.headers.get('content-type') || '').includes('text/event-stream'));
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value || new Uint8Array());
    assert(text.includes('event: snapshot'), 'Expected initial snapshot event on SSE stream');
    sseController.abort();
    console.log('PASS [8/8]: Live SSE stream authenticated & emitted initial snapshot');

    console.log('=== ALL 8 AI ASPIRANT ORBIT TESTS PASSED ===');
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    if (createdTaskIds.length > 0) {
      await pool.query(`DELETE FROM ai_orbit_activity_logs WHERE task_id = ANY($1::text[])`, [createdTaskIds]).catch(() => {});
      await pool.query(`DELETE FROM ai_orbit_tasks WHERE task_id = ANY($1::text[])`, [createdTaskIds]).catch(() => {});
      await pool.query(
        `UPDATE ai_orbit_agents SET status = 'IDLE', progress_percent = 0, current_task_id = NULL, current_task_summary = NULL, last_error = NULL WHERE current_task_id = ANY($1::text[])`,
        [createdTaskIds]
      ).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('AI ASPIRANT ORBIT TEST FAILED:', err);
  process.exit(1);
});
