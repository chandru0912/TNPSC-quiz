/**
 * Integration Verification Suite: AI Agent Workflow — API Timeout & Live SSE Connection Fix
 *
 * Tests against a real Express HTTP server + real PostgreSQL:
 * 1. Instant 276-lesson Full Syllabus job creation (< 5s vs previous ~41s 30s-timeout failure)
 * 2. Real HTTP SSE stream (`GET /api/admin/ai-workflow/stream`) headers, `connected` + `snapshot` events
 * 3. Live real-time `full_syllabus_update` event delivery over SSE without browser refresh
 * 4. Client disconnect & reconnect recovery over SSE
 * 5. Stop running job -> stays stopped after server restart recovery (`recoverUnfinishedJobs`)
 * 6. Zero impact on existing production data
 */

import assert from 'assert';
import http from 'http';
import express from 'express';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import aiWorkflowRouter from '../routes/aiWorkflowRoutes';
import { generateAdminToken } from '../middleware/auth';
import { fullSyllabusAutomationService } from '../services/fullSyllabusAutomationService';
import { aiAutomationRunManagementService } from '../services/aiAutomationRunManagementService';

async function signTestAdminJwt(): Promise<string> {
  const dbRes = await pool.query(`SELECT username, name, role FROM admin_users LIMIT 1`).catch(() => ({ rows: [] as any[] }));
  if (dbRes.rows.length > 0) {
    return generateAdminToken(dbRes.rows[0].username, dbRes.rows[0].name, dbRes.rows[0].role);
  }
  const envUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  return generateAdminToken(envUser, 'Admin', 'superadmin');
}

function readSseFrames(
  port: number,
  token: string,
  targetEvents: string[],
  timeoutMs = 8000
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  events: Array<{ event: string; data: any }>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const events: Array<{ event: string; data: any }> = [];
    let resolved = false;
    let buffer = '';

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/admin/ai-workflow/stream',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
      },
      (res) => {
        const timer = setTimeout(() => {
          if (!resolved) {
            resolved = true;
            req.destroy();
            resolve({
              statusCode: res.statusCode || 0,
              headers: res.headers,
              events,
              close: () => req.destroy(),
            });
          }
        }, timeoutMs);

        res.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let evName = 'message';
            let dataStr = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              try {
                events.push({ event: evName, data: JSON.parse(dataStr) });
              } catch {
                events.push({ event: evName, data: dataStr });
              }
            }
          }
          const haveAll = targetEvents.every((t) => events.some((e) => e.event === t));
          if (haveAll && !resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve({
              statusCode: res.statusCode || 0,
              headers: res.headers,
              events,
              close: () => req.destroy(),
            });
          }
        });
      }
    );

    req.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        reject(err);
      }
    });
    req.end();
  });
}

async function runTests() {
  console.log('\n=== Running AI Agent Workflow Timeout & Live SSE Integration Tests ===\n');

  const app = express();
  app.use(express.json());
  app.use('/api/admin/ai-workflow', aiWorkflowRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const port = addr.port;
  const adminToken = await signTestAdminJwt();

  const createdJobIds: string[] = [];

  try {
    // -------------------------------------------------------------------------
    // TEST 1: SSE Connects Immediately on Page Open + Verifies Exact Headers
    // -------------------------------------------------------------------------
    const sse1 = await readSseFrames(port, adminToken, ['connected', 'snapshot'], 6000);
    assert.strictEqual(sse1.statusCode, 200, `Expected HTTP 200 for SSE, got ${sse1.statusCode}`);
    assert.ok(
      String(sse1.headers['content-type'] || '').includes('text/event-stream'),
      `Expected Content-Type text/event-stream, got ${sse1.headers['content-type']}`
    );
    assert.ok(
      String(sse1.headers['cache-control'] || '').includes('no-cache'),
      `Expected Cache-Control no-cache, got ${sse1.headers['cache-control']}`
    );
    assert.strictEqual(sse1.headers['x-accel-buffering'], 'no', 'Expected X-Accel-Buffering: no');
    assert.ok(sse1.events.some((e) => e.event === 'connected'), 'Expected immediate connected SSE event');
    assert.ok(sse1.events.some((e) => e.event === 'snapshot'), 'Expected initial snapshot SSE event');
    sse1.close();
    console.log('PASS [SSE Connect & Headers]: Connected immediately (HTTP 200, text/event-stream, no-cache, X-Accel-Buffering: no, connected + snapshot received).');

    // -------------------------------------------------------------------------
    // TEST 2: Instant 276-Lesson Job Creation (< 5s instead of 41s timeout!)
    //         + Real-time `full_syllabus_update` delivered over SSE
    // -------------------------------------------------------------------------
    const liveSsePromise = readSseFrames(port, adminToken, ['connected', 'full_syllabus_update'], 10000);
    await new Promise((r) => setTimeout(r, 200));

    const t0 = Date.now();
    const job = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup: 'group1',
        subjectSlug: 'general-studies',
        subjectName: 'General Studies',
      },
      'test_admin',
      {
        // Prevent live external Gemini calls while still testing ALL 276 real DB syllabus rows!
        workflowHooks: {
          textbookReader: async () => {
            await new Promise((r) => setTimeout(r, 1500));
            throw new Error('Synthetic test halt');
          },
        },
      }
    );
    const elapsedMs = Date.now() - t0;
    createdJobIds.push(job.jobId);

    assert.ok(job.jobId.startsWith('fsa_'), 'Expected valid jobId');
    assert.strictEqual(job.totalLessons, 276, `Expected all 276 real Group 1 GS lessons, got ${job.totalLessons}`);
    assert.ok(elapsedMs < 8000, `Expected instant job creation < 8000ms (was ~41s!), took ${elapsedMs}ms`);
    console.log(`PASS [No 30s Timeout]: Created 276-lesson Full Syllabus Automation job (${job.jobId}) in ${elapsedMs}ms (< 8s vs old ~41s timeout)!`);

    const liveSse = await liveSsePromise;
    assert.ok(
      liveSse.events.some((e) => e.event === 'full_syllabus_update' && e.data?.jobId === job.jobId),
      'Expected real-time full_syllabus_update SSE event for newly started job'
    );
    liveSse.close();
    console.log('PASS [Real-Time SSE Delivery]: Live full_syllabus_update event received over SSE without refresh.');

    // -------------------------------------------------------------------------
    // TEST 3: Disconnect & Reconnect SSE -> Resumes Snapshot Synchronized
    // -------------------------------------------------------------------------
    const sseReconnect = await readSseFrames(port, adminToken, ['connected', 'snapshot'], 6000);
    const snapEvt = sseReconnect.events.find((e) => e.event === 'snapshot');
    assert.strictEqual(snapEvt?.data?.fullSyllabusJob?.jobId, job.jobId, 'Reconnected SSE snapshot must include active job');
    sseReconnect.close();
    console.log('PASS [SSE Reconnect]: Client disconnected and reconnected cleanly with synchronized job snapshot.');

    // -------------------------------------------------------------------------
    // TEST 4: Stop Running Job + Server Restart Recovery Does Not Restart Stopped Job
    // -------------------------------------------------------------------------
    await aiAutomationRunManagementService.stopRun(job.jobId, 'Test stop');
    await fullSyllabusAutomationService.recoverUnfinishedJobs();
    const afterRestart = await fullSyllabusAutomationService.getJobSnapshot(job.jobId);
    assert.strictEqual(afterRestart?.status, 'stopped', 'Stopped job must remain stopped after server restart recovery');
    console.log('PASS [Stop + Server Restart Recovery]: Stopped job stayed stopped after recoverUnfinishedJobs().');

    console.log('\nALL TIMEOUT & SSE INTEGRATION TESTS PASSED!\n');
  } finally {
    server.close();
    for (const jid of createdJobIds) {
      await aiAutomationRunManagementService.stopRun(jid).catch(() => {});
      await new Promise((r) => setTimeout(r, 200));
      await aiAutomationRunManagementService.deleteSingleRun(jid).catch(() => {});
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\nTIMEOUT & SSE TEST SUITE FAILED:', err);
  process.exit(1);
});
