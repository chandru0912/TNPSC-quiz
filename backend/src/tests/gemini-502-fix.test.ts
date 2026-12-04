import assert from 'assert';
import http from 'http';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import express from 'express';
import pool from '../db';
import geminiRouter from '../routes/geminiRoutes';
import { generateAdminToken } from '../middleware/auth';
import {
  AIProviderConfigService,
  decryptProviderApiKey,
  encryptProviderApiKey,
} from '../services/ai/ai-provider-config.service';

async function runTests() {
  const app = express();
  app.use(express.json());
  app.use('/api/gemini', geminiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const adminRes = await pool.query(`SELECT username, name, role FROM admin_users LIMIT 1`).catch(() => ({ rows: [] as any[] }));
  const adminToken =
    adminRes.rows.length > 0
      ? generateAdminToken(adminRes.rows[0].username, adminRes.rows[0].name, adminRes.rows[0].role)
      : generateAdminToken((process.env.ADMIN_USERNAME || 'admin').trim(), 'Admin', 'superadmin');

  const originalEnvKey = (process.env.GEMINI_API_KEY || '').trim();
  const originalEnvModel = (process.env.GEMINI_MODEL || '').trim();
  assert.ok(originalEnvKey.length >= 20, 'Precondition: GEMINI_API_KEY must be configured in backend/.env');

  // Snapshot Claude row BEFORE any Gemini operations (for isolation test #8)
  const claudeBeforeRes = await pool.query(
    'SELECT provider, model, temperature, max_tokens, is_active, api_key, status FROM ai_provider_configs WHERE provider = $1',
    ['claude']
  );
  const claudeBefore = claudeBeforeRes.rows[0] || null;

  // Snapshot Gemini row BEFORE test so we can cleanly restore original state
  const geminiBeforeRes = await pool.query(
    'SELECT model, api_key, status, status_message FROM ai_provider_configs WHERE provider = $1',
    ['gemini']
  );
  const geminiBefore = geminiBeforeRes.rows[0] || null;

  try {
    // 1. Save valid Gemini API key + verified model -> HTTP 200 JSON + encrypted DB persistence
    {
      const res = await fetch(`${baseUrl}/api/gemini/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          apiKey: originalEnvKey,
          model: 'gemini-3.5-flash',
        }),
      });
      const text = await res.text();
      assert.ok(text.length > 0, 'Response body must not be empty');
      const data = JSON.parse(text);
      assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${text}`);
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.model, 'gemini-3.5-flash');
      assert.strictEqual(data.configured, true);
      assert.ok(data.maskedKey && !data.maskedKey.includes(originalEnvKey), 'Full API key must never be exposed');

      // Verify encrypted persistence in PostgreSQL
      const dbRow = await pool.query('SELECT model, api_key FROM ai_provider_configs WHERE provider = $1', ['gemini']);
      assert.strictEqual(dbRow.rows[0]?.model, 'gemini-3.5-flash');
      const storedApiKey = String(dbRow.rows[0]?.api_key || '');
      assert.ok(storedApiKey.startsWith('enc:v1:'), 'Stored DB api_key must be AES-256-GCM encrypted (enc:v1:...)');
      assert.ok(!storedApiKey.includes(originalEnvKey), 'Plaintext API key must not be stored in DB');
      assert.strictEqual(decryptProviderApiKey(storedApiKey), originalEnvKey, 'Decrypted DB api_key must match saved key');
      console.log('PASS [1/8]: Valid Gemini API key & model saved (HTTP 200, AES-256-GCM encrypted in PostgreSQL, masked response)');
    }

    // 2. Save invalid API key -> HTTP 400 JSON with errorCode
    {
      const res = await fetch(`${baseUrl}/api/gemini/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          apiKey: 'short bad key',
          model: 'gemini-3.5-flash',
        }),
      });
      const data = await res.json();
      assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.errorCode, 'GEMINI_INVALID_API_KEY');
      assert.ok(data.message && data.message.length > 0);
      console.log('PASS [2/8]: Invalid API key rejected cleanly with HTTP 400 & errorCode=GEMINI_INVALID_API_KEY');
    }

    // 3. Save unsupported model -> HTTP 400 JSON with errorCode
    {
      const res = await fetch(`${baseUrl}/api/gemini/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          model: 'gemini-3.8-flash',
        }),
      });
      const data = await res.json();
      assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.errorCode, 'GEMINI_UNSUPPORTED_MODEL');
      console.log('PASS [3/8]: Unsupported model gemini-3.8-flash rejected cleanly with HTTP 400 & errorCode=GEMINI_UNSUPPORTED_MODEL');
    }

    // 4. Database unavailable scenario -> HTTP 503 JSON with errorCode=DATABASE_UNAVAILABLE
    {
      const origQuery = pool.query.bind(pool);
      (pool as any).query = async () => {
        const err: any = new Error('connect ECONNREFUSED 127.0.0.1:5432');
        err.code = 'ECONNREFUSED';
        throw err;
      };
      try {
        const res = await fetch(`${baseUrl}/api/gemini/config`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            model: 'gemini-3.5-flash',
          }),
        });
        const data = await res.json();
        assert.strictEqual(res.status, 503, `Expected 503, got ${res.status}`);
        assert.strictEqual(data.success, false);
        assert.strictEqual(data.errorCode, 'DATABASE_UNAVAILABLE');
        console.log('PASS [4/8]: Database unavailable returns HTTP 503 JSON with errorCode=DATABASE_UNAVAILABLE');
      } finally {
        (pool as any).query = origQuery;
      }
    }

    // 5. Encryption roundtrip & empty payload guard (400 JSON, never 502/empty body)
    {
      const sample = 'AIzaSyTestRoundTripKey1234567890';
      const enc = encryptProviderApiKey(sample);
      assert.ok(enc.startsWith('enc:v1:'));
      assert.strictEqual(decryptProviderApiKey(enc), sample);

      const res = await fetch(`${baseUrl}/api/gemini/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      assert.strictEqual(res.status, 400);
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.errorCode, 'GEMINI_EMPTY_CONFIG');
      console.log('PASS [5/8]: Empty payload returns HTTP 400 JSON (errorCode=GEMINI_EMPTY_CONFIG) & AES-256-GCM roundtrip verified');
    }

    // 6. Reload persisted configuration even when process.env.GEMINI_API_KEY is cleared (serverless cold-start simulation)
    {
      const savedEnv = process.env.GEMINI_API_KEY;
      delete process.env.GEMINI_API_KEY;
      try {
        const reloadedCfg = await AIProviderConfigService.getProviderConfig('gemini');
        assert.strictEqual(reloadedCfg.isConfigured, true, 'Persisted DB key must survive missing process.env');
        assert.strictEqual(reloadedCfg.model, 'gemini-3.5-flash');
        assert.strictEqual(reloadedCfg.configuredVia, 'database');
        assert.ok(reloadedCfg.maskedKey.length > 0 && !reloadedCfg.maskedKey.includes(originalEnvKey));

        const statusRes = await fetch(`${baseUrl}/api/gemini/status`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const statusData = await statusRes.json();
        assert.strictEqual(statusRes.status, 200);
        assert.strictEqual(statusData.success, true);
        assert.strictEqual(statusData.configured, true);
        assert.strictEqual(statusData.model, 'gemini-3.5-flash');
        console.log('PASS [6/8]: Reloaded persisted Gemini config from PostgreSQL with process.env cleared (cold-start safe)');
      } finally {
        process.env.GEMINI_API_KEY = savedEnv;
      }
    }

    // 7. Live Gemini connection test via POST /api/gemini/test
    {
      const modelsToTry = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
      let connectedData: any = null;
      let lastResStatus = 0;
      let lastData: any = null;
      for (const candidateModel of modelsToTry) {
        const res = await fetch(`${baseUrl}/api/gemini/test`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ model: candidateModel }),
        });
        lastResStatus = res.status;
        lastData = await res.json();
        if (res.status === 200 && lastData.success && lastData.status === 'CONNECTED') {
          connectedData = lastData;
          break;
        }
        // Only retry alternate model if Google returned transient 503 high-demand
        if (lastData?.error?.code !== 'GEMINI_NETWORK_ERROR') {
          break;
        }
      }
      assert.ok(
        connectedData,
        `Expected 200 CONNECTED from live Gemini test, got ${lastResStatus}: ${JSON.stringify(lastData)}`
      );
      console.log(`PASS [7/8]: Live Gemini connection test succeeded (${connectedData.model}, ${connectedData.latencyMs}ms)`);
    }

    // 8. Verify Claude integration row is 100% untouched
    {
      const claudeAfterRes = await pool.query(
        'SELECT provider, model, temperature, max_tokens, is_active, api_key, status FROM ai_provider_configs WHERE provider = $1',
        ['claude']
      );
      const claudeAfter = claudeAfterRes.rows[0] || null;
      assert.deepStrictEqual(claudeAfter, claudeBefore, 'Claude configuration must remain completely untouched');
      console.log('PASS [8/8]: Claude AI configuration row verified 100% unchanged');
    }

    console.log('\nALL 8 GEMINI 502 FIX VERIFICATION TESTS PASSED!');
  } finally {
    // Restore original env values (keep the valid encrypted DB key if DB originally had none or restore exact row)
    process.env.GEMINI_API_KEY = originalEnvKey;
    if (originalEnvModel) process.env.GEMINI_MODEL = originalEnvModel;
    if (geminiBefore) {
      await pool
        .query(
          `UPDATE ai_provider_configs
           SET model = $1, status = $2, status_message = $3, updated_at = CURRENT_TIMESTAMP
           WHERE provider = 'gemini'`,
          [geminiBefore.model, geminiBefore.status, geminiBefore.status_message]
        )
        .catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
