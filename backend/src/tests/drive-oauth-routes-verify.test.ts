/**
 * End-to-End Verification: Google Drive OAuth Route Registration, Auth URL, Callback, Status, Materials & Extraction
 */
import assert from 'assert';
import http from 'http';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import express from 'express';
import pool from '../db';
import driveRouter from '../routes/drive';
import { generateAdminToken } from '../middleware/auth';
import { verifySignedOAuthState } from '../services/driveOAuthService';

async function run() {
  const app = express();
  app.use(express.json());
  app.use('/api/drive', driveRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  const adminRes = await pool.query(`SELECT username, name, role FROM admin_users LIMIT 1`).catch(() => ({ rows: [] as any[] }));
  const adminToken =
    adminRes.rows.length > 0
      ? generateAdminToken(adminRes.rows[0].username, adminRes.rows[0].name, adminRes.rows[0].role)
      : generateAdminToken((process.env.ADMIN_USERNAME || 'admin').trim(), 'Admin', 'super_admin');

  try {
    // 1. Unauthorized check -> HTTP 401
    {
      const res = await fetch(`${baseUrl}/api/drive/auth/url?origin=http://localhost:5173`);
      assert.strictEqual(res.status, 401, `Expected 401 without token, got ${res.status}`);
      console.log('PASS [1/8]: Unauthenticated GET /api/drive/auth/url rejected with HTTP 401');
    }

    // 2. GET /api/drive/auth/url?origin=http://localhost:5173 -> HTTP 200 with valid Google OAuth URL & signed state
    {
      const res = await fetch(`${baseUrl}/api/drive/auth/url?origin=${encodeURIComponent('http://localhost:5173')}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const json = await res.json();
      assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(json)}`);
      assert.strictEqual(json.status, 'success');
      const authUrl = String(json.data?.authUrl || '');
      assert.ok(authUrl.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'), `Unexpected authUrl: ${authUrl}`);
      const parsed = new URL(authUrl);
      assert.strictEqual(parsed.searchParams.get('redirect_uri'), 'http://localhost:5000/api/drive/oauth/callback');
      const stateParam = parsed.searchParams.get('state') || '';
      const verifiedState = verifySignedOAuthState(stateParam);
      assert.strictEqual(verifiedState.valid, true, 'OAuth state signature must verify cleanly');
      assert.strictEqual(verifiedState.payload?.frontendOrigin, 'http://localhost:5173');
      console.log('PASS [2/8]: GET /api/drive/auth/url returns HTTP 200 with valid Google OAuth URL, canonical redirect_uri, and verified HMAC state');
    }

    // 3. GET /api/drive/oauth/start -> HTTP 200 (backwards-compatible primary alias)
    {
      const res = await fetch(`${baseUrl}/api/drive/oauth/start?origin=${encodeURIComponent('http://localhost:5173')}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const json = await res.json();
      assert.strictEqual(res.status, 200);
      assert.ok(String(json.data?.authUrl || '').startsWith('https://accounts.google.com/'));
      console.log('PASS [3/8]: GET /api/drive/oauth/start returns HTTP 200');
    }

    // 4. GET /api/drive/oauth/callback error handling (missing code/state -> safe redirect with diagnostic error)
    {
      const res = await fetch(`${baseUrl}/api/drive/oauth/callback?error=access_denied`, { redirect: 'manual' });
      assert.strictEqual(res.status, 302);
      const loc = res.headers.get('location') || '';
      assert.ok(loc.includes('/admin/textbook-management?drive_status=error&drive_error='), `Unexpected callback redirect: ${loc}`);
      console.log('PASS [4/8]: GET /api/drive/oauth/callback handles OAuth errors with safe frontend redirect & diagnostics');
    }

    // 5. GET /api/drive/status -> HTTP 200, honest connected state, pdfCount & storageUsedBytes
    {
      const res = await fetch(`${baseUrl}/api/drive/status`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const json = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.status, 'success');
      assert.strictEqual(typeof json.data?.connected, 'boolean');
      assert.ok(json.data?.connectionState, 'connectionState must be present');
      assert.strictEqual(typeof json.data?.pdfCount, 'number');
      assert.strictEqual(typeof json.data?.storageUsedBytes, 'number');
      assert.ok(json.data?.folderName, 'folderName must be present');
      console.log(`PASS [5/8]: GET /api/drive/status returns HTTP 200 (connected=${json.data.connected}, state=${json.data.connectionState}, pdfCount=${json.data.pdfCount}, storageBytes=${json.data.storageUsedBytes})`);
    }

    // 6. GET /api/drive/materials -> HTTP 200 returning existing persisted textbooks with filters
    {
      const res = await fetch(`${baseUrl}/api/drive/materials?limit=20`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const json = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.status, 'success');
      assert.ok(Array.isArray(json.data));
      assert.ok(json.data.length > 0, 'Existing textbooks must be returned by GET /api/drive/materials');
      console.log(`PASS [6/8]: GET /api/drive/materials returns HTTP 200 with ${json.data.length} textbook records`);
    }

    // 7. GET /api/drive/extraction-overview -> HTTP 200 returning real extraction metrics
    {
      const res = await fetch(`${baseUrl}/api/drive/extraction-overview`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const json = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.status, 'success');
      assert.strictEqual(typeof json.data?.totalFiles, 'number');
      console.log(`PASS [7/8]: GET /api/drive/extraction-overview returns HTTP 200 (totalFiles=${json.data.totalFiles})`);
    }

    // 8. POST /api/drive/disconnect -> HTTP 200
    {
      const res = await fetch(`${baseUrl}/api/drive/disconnect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const json = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.status, 'success');
      console.log('PASS [8/8]: POST /api/drive/disconnect returns HTTP 200');
    }

    console.log('\nALL 8 GOOGLE DRIVE OAUTH & ROUTE VERIFICATION TESTS PASSED!\n');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  pool.end().catch(() => {});
  process.exit(1);
});
