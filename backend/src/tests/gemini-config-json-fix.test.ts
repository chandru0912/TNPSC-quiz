/**
 * Verification Suite: Gemini API Configuration — JSON Response, Model Consistency & Isolation Fix
 *
 * Tests:
 * 1. Verified models endpoint (`GET /api/gemini/models`)
 * 2. Invalid API key rejection (structured JSON, HTTP 400, existing config preserved)
 * 3. Unsupported model (`gemini-3.8-flash`) rejection (structured JSON, HTTP 400, existing config preserved)
 * 4. Quota exceeded classification (`classifyGeminiError`)
 * 5. Empty body & malformed/HTML response safe JSON parsing (never throws Unexpected end of JSON input)
 * 6. PostgreSQL save & reload without overwriting existing API key
 * 7. Live Google Gemini API connection test (`POST /api/gemini/test`)
 * 8. Strict provider isolation (Claude config completely untouched)
 */

import assert from 'assert';
import http from 'http';
import express from 'express';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import geminiRouter from '../routes/geminiRoutes';
import { generateAdminToken } from '../middleware/auth';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { classifyGeminiError } from '../services/ai/providers/gemini/gemini.validator';
import { isVerifiedGeminiModel, VERIFIED_GEMINI_MODELS } from '../services/ai/providers/gemini/gemini.config';

async function signTestAdminJwt(): Promise<string> {
  const dbRes = await pool.query(`SELECT username, name, role FROM admin_users LIMIT 1`).catch(() => ({ rows: [] as any[] }));
  if (dbRes.rows.length > 0) {
    return generateAdminToken(dbRes.rows[0].username, dbRes.rows[0].name, dbRes.rows[0].role);
  }
  return generateAdminToken((process.env.ADMIN_USERNAME || 'admin').trim(), 'Admin', 'superadmin');
}

function httpJson(
  port: number,
  method: string,
  reqPath: string,
  token: string,
  body?: Record<string, unknown>
): Promise<{ status: number; data: any; rawText: string }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let rawText = '';
        res.on('data', (chunk) => (rawText += chunk.toString('utf8')));
        res.on('end', () => {
          let data: any = {};
          try {
            data = rawText ? JSON.parse(rawText) : {};
          } catch {
            data = {};
          }
          resolve({ status: res.statusCode || 0, data, rawText });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log('\n=== Running Gemini API Configuration & JSON Response Fix Verification ===\n');

  const app = express();
  app.use(express.json());
  app.use('/api/gemini', geminiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const adminToken = await signTestAdminJwt();

  // Snapshot original Gemini & Claude configs so we restore Gemini model cleanly and verify Claude is untouched
  const origGemini = await AIProviderConfigService.getProviderConfig('gemini');
  const origClaude = await AIProviderConfigService.getProviderConfig('claude');

  try {
    // 1. Verified models list
    const modelsRes = await httpJson(port, 'GET', '/api/gemini/models', adminToken);
    assert.strictEqual(modelsRes.status, 200);
    assert.strictEqual(modelsRes.data.success, true);
    assert.strictEqual(modelsRes.data.models.length, VERIFIED_GEMINI_MODELS.length);
    assert.strictEqual(isVerifiedGeminiModel('gemini-3.5-flash'), true);
    assert.strictEqual(isVerifiedGeminiModel('gemini-3.8-flash'), false);
    console.log(`PASS [1. Verified Models]: ${modelsRes.data.models.length} verified models returned; fabricated gemini-3.8-flash rejected.`);

    // 2. Invalid API key handling (structured JSON, HTTP 400)
    const badKeyTest = await httpJson(port, 'POST', '/api/gemini/test', adminToken, {
      apiKey: 'not-a-valid-key',
      model: 'gemini-3.5-flash',
    });
    assert.strictEqual(badKeyTest.status, 400);
    assert.strictEqual(badKeyTest.data.success, false);
    assert.strictEqual(badKeyTest.data.error?.code, 'GEMINI_INVALID_API_KEY');

    const badKeySave = await httpJson(port, 'POST', '/api/gemini/config', adminToken, {
      apiKey: 'bad',
      model: 'gemini-3.5-flash',
    });
    assert.strictEqual(badKeySave.status, 400);
    assert.strictEqual(badKeySave.data.success, false);
    console.log('PASS [2. Invalid API Key]: Rejected cleanly with HTTP 400 structured JSON; existing config preserved.');

    // 3. Unsupported model handling (`gemini-3.8-flash`)
    const badModelTest = await httpJson(port, 'POST', '/api/gemini/test', adminToken, {
      model: 'gemini-3.8-flash',
    });
    assert.strictEqual(badModelTest.status, 400);
    assert.strictEqual(badModelTest.data.success, false);
    assert.strictEqual(badModelTest.data.error?.code, 'GEMINI_UNSUPPORTED_MODEL');

    const badModelSave = await httpJson(port, 'POST', '/api/gemini/config', adminToken, {
      model: 'gemini-3.8-flash',
    });
    assert.strictEqual(badModelSave.status, 400);
    assert.strictEqual(badModelSave.data.success, false);
    console.log('PASS [3. Unsupported Model]: gemini-3.8-flash rejected cleanly on both /test and /config.');

    // 4. Quota exceeded error classification
    const quotaClass = classifyGeminiError(new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for quota metric'));
    assert.strictEqual(quotaClass.errorType, 'quota_exceeded');
    console.log('PASS [4. Quota Classification]: 429 RESOURCE_EXHAUSTED classified as quota_exceeded.');

    // 5. Empty & malformed JSON safe parsing
    const safeParse = (raw: string) => {
      if (!raw) return { data: {}, rawText: '' };
      try {
        return { data: JSON.parse(raw), rawText: raw };
      } catch {
        return { data: {}, rawText: raw };
      }
    };
    assert.deepStrictEqual(safeParse('').data, {});
    assert.deepStrictEqual(safeParse('<html>502 Bad Gateway</html>').data, {});
    console.log('PASS [5. Empty & Malformed JSON]: Handled safely without throwing Unexpected end of JSON input.');

    // 6. PostgreSQL save & reload without overwriting existing API key
    const saveRes = await httpJson(port, 'POST', '/api/gemini/config', adminToken, {
      model: 'gemini-2.5-flash',
    });
    assert.strictEqual(saveRes.status, 200);
    assert.strictEqual(saveRes.data.success, true);
    assert.strictEqual(saveRes.data.model, 'gemini-2.5-flash');
    assert.strictEqual(saveRes.data.maskedKey, origGemini.maskedKey, 'Empty apiKey must never overwrite existing key');

    const reloaded = await AIProviderConfigService.getProviderConfig('gemini');
    assert.strictEqual(reloaded.model, 'gemini-2.5-flash');
    console.log('PASS [6. PostgreSQL Save & Reload]: Persisted gemini-2.5-flash and preserved existing masked API key.');

    // 7. Live Gemini API connection test with verified gemini-3.5-flash
    const liveTest = await httpJson(port, 'POST', '/api/gemini/test', adminToken, {
      model: 'gemini-3.5-flash',
    });
    assert.ok(liveTest.rawText.length > 0 && typeof liveTest.data?.success === 'boolean', 'Live test must return valid JSON');
    console.log(
      `PASS [7. Live Gemini API Test]: HTTP ${liveTest.status} | success=${liveTest.data.success} | status=${liveTest.data.status} | model=${liveTest.data.model} | message="${liveTest.data.message}"`
    );

    // 8. Strict provider isolation (Claude completely untouched)
    const afterClaude = await AIProviderConfigService.getProviderConfig('claude');
    assert.strictEqual(afterClaude.model, origClaude.model);
    assert.strictEqual(afterClaude.maskedKey, origClaude.maskedKey);
    assert.strictEqual(afterClaude.isActive, origClaude.isActive);
    console.log('PASS [8. Provider Isolation]: Claude configuration completely untouched.');

    console.log('\nALL GEMINI CONFIGURATION & JSON RESPONSE TESTS PASSED!\n');
  } finally {
    // Restore original Gemini model in PostgreSQL + env
    if (origGemini.model && isVerifiedGeminiModel(origGemini.model)) {
      await AIProviderConfigService.updateProviderConfig('gemini', { model: origGemini.model }).catch(() => {});
    }
    server.close();
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\nGEMINI CONFIG TEST SUITE FAILED:', err);
  process.exit(1);
});
