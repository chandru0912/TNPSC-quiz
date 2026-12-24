import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import pool from '../db.js';
import { generateAdminToken } from '../middleware/auth.js';
import textbooksRouter from '../routes/textbooks.js';
import driveRouter from '../routes/drive.js';
import {
  encryptTokenValue,
  ensureDriveOAuthSchema,
  getDriveConnectionSummary,
  syncDriveTextbooksMetadata,
  type DiscoveredDrivePdf,
} from '../services/driveOAuthService.js';

const TEST_PREFIX = '__test_hide_counts_';
const TEST_EMAIL = 'ci-hide-counts@example.com';

async function insertMockConn(opts: {
  status: string;
  driveApiAccessible: boolean;
  folderAccessible: boolean;
  livePdfCount?: number;
}) {
  const encRefresh = encryptTokenValue('dummy-refresh');
  const encAccess = encryptTokenValue('dummy-access');
  await pool.query(`DELETE FROM google_drive_connections WHERE LOWER(account_email) = LOWER($1)`, [TEST_EMAIL]);
  await pool.query(
    `INSERT INTO google_drive_connections (
       admin_id, admin_username, account_email, account_id, account_name,
       encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
       encrypted_access_token, access_token_iv, access_token_auth_tag,
       token_expiry, scope, folder_id, folder_name, connection_status,
       drive_api_accessible, folder_accessible, live_drive_pdf_count,
       live_drive_storage_bytes, live_drive_scanned_at, connected_at, updated_at
     ) VALUES (
       1, 'ci_admin', $1, 'ci-acct-1', 'CI Drive Test',
       $2, $3, $4, $5, $6, $7,
       $8, 'https://www.googleapis.com/auth/drive.readonly', 'folder_test_id', 'Test Folder', $9,
       $10, $11, $12, 2048000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
     )`,
    [
      TEST_EMAIL,
      encRefresh.ciphertext,
      encRefresh.iv,
      encRefresh.authTag,
      encAccess.ciphertext,
      encAccess.iv,
      encAccess.authTag,
      Date.now() + 3600_000,
      opts.status,
      opts.driveApiAccessible,
      opts.folderAccessible,
      opts.livePdfCount ?? 0,
    ]
  );
}

async function main() {
  await ensureDriveOAuthSchema();
  const baselineRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM textbooks WHERE deleted_at IS NULL`);
  const baselineCount = Number(baselineRes.rows[0]?.cnt || 0);
  const origConns = (await pool.query(`SELECT * FROM google_drive_connections`)).rows;

  const app = express();
  app.use(express.json());
  app.use('/api/textbooks', textbooksRouter);
  app.use('/api/drive', driveRouter);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as any;
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminRow = (await pool.query(`SELECT username, role FROM admin_users LIMIT 1`).catch(() => ({ rows: [] })))?.rows?.[0];
  const adminUsername = String(process.env.ADMIN_USERNAME || adminRow?.username || 'admin').trim();
  const adminToken = generateAdminToken(adminUsername, 'CI Admin', String(adminRow?.role || 'super_admin'));
  const headers = { Authorization: `Bearer ${adminToken}` };

  try {
    await pool.query(`DELETE FROM google_drive_connections`);
    await pool.query(`ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS account_email VARCHAR(255)`).catch(() => {});

    // TEST A: Google Drive disconnected -> all textbook & metadata counts + table listings hidden
    {
      const [statusRes, tbRes, metricsRes, ovRes, listRes] = await Promise.all([
        fetch(`${baseUrl}/api/drive/status`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/metrics`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/overview`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/list`, { headers }).then((r) => r.json()) as Promise<any>,
      ]);
      assert.equal(statusRes.data.connected, false);
      assert.equal(statusRes.data.driveApiVerified, false);
      assert.equal(statusRes.data.countsVisible, false);
      assert.equal(statusRes.data.cachedMetadataCount, 0);

      assert.equal(tbRes.driveConnected, false);
      assert.equal(tbRes.countsVisible, false);
      assert.equal(tbRes.data.length, 0);
      assert.equal(tbRes.metrics.totalTextbooks, 0);
      assert.equal(tbRes.metrics.stagingCount, 0);
      assert.equal(tbRes.metrics.publishedCount, 0);

      assert.equal(metricsRes.countsVisible, false);
      assert.equal(metricsRes.metrics.totalTextbooks, 0);
      assert.equal(metricsRes.metrics.publishedCount, 0);

      assert.equal(ovRes.data.driveConnected, false);
      assert.equal(ovRes.data.driveApiVerified, false);
      assert.equal(ovRes.data.countsVisible, false);
      assert.equal(ovRes.data.cachedMetadata, null);

      assert.equal(listRes.data.length, 0);
      assert.equal(listRes.facets.standards.length, 0);
      console.log('✅ TEST A PASSED: Disconnected state hides all textbook/metadata/staging/published counts & rows.');
    }

    // TEST B: OAuth token expired -> counts hidden & reauthorization message returned
    {
      await insertMockConn({ status: 'TOKEN_EXPIRED', driveApiAccessible: false, folderAccessible: false, livePdfCount: 99 });
      const [ovRes, metricsRes] = await Promise.all([
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/overview`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/metrics`, { headers }).then((r) => r.json()) as Promise<any>,
      ]);
      assert.equal(ovRes.data.driveConnected, false);
      assert.equal(ovRes.data.countsVisible, false);
      assert.equal(ovRes.data.driveStatus.connectionState, 'TOKEN_EXPIRED');
      assert.match(String(ovRes.data.disconnectedMessage || ''), /expired|reauthorize/i);
      assert.equal(metricsRes.countsVisible, false);
      assert.equal(metricsRes.metrics.totalTextbooks, 0);
      console.log('✅ TEST B PASSED: TOKEN_EXPIRED state hides counts and surfaces reauthorization notice.');
    }

    // TEST C: Google Drive OAuth connected (drive_api_accessible=true) but target folder inaccessible -> counts hidden + permission error
    {
      await insertMockConn({ status: 'VERIFIED', driveApiAccessible: true, folderAccessible: false, livePdfCount: 55 });
      const [statusRes, ovRes, tbRes] = await Promise.all([
        fetch(`${baseUrl}/api/drive/status`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/overview`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks`, { headers }).then((r) => r.json()) as Promise<any>,
      ]);
      assert.equal(statusRes.data.connected, false);
      assert.equal(statusRes.data.driveApiVerified, false);
      assert.equal(statusRes.data.countsVisible, false);
      assert.equal(statusRes.data.connectionState, 'DRIVE_PERMISSION_ERROR');

      assert.equal(ovRes.data.countsVisible, false);
      assert.equal(ovRes.data.cachedMetadata, null);
      assert.match(String(ovRes.data.disconnectedMessage || ''), /inaccessible|permission/i);

      assert.equal(tbRes.countsVisible, false);
      assert.equal(tbRes.data.length, 0);
      console.log('✅ TEST C PASSED: Connected Drive with inaccessible target folder hides counts & shows permission error.');
    }

    // TEST D: Google Drive connected & folder accessible with 0 PDFs -> live PDF count 0 & 0 textbook rows
    {
      await insertMockConn({ status: 'VERIFIED', driveApiAccessible: true, folderAccessible: true, livePdfCount: 0 });
      const [ovRes, listRes] = await Promise.all([
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/overview`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/list`, { headers }).then((r) => r.json()) as Promise<any>,
      ]);
      assert.equal(ovRes.data.driveConnected, true);
      assert.equal(ovRes.data.driveApiVerified, true);
      assert.equal(ovRes.data.countsVisible, true);
      assert.equal(ovRes.data.liveDrivePdfCount, 0);
      assert.equal(listRes.data.length, 0);
      console.log('✅ TEST D PASSED: Verified Drive connection with 0 PDFs displays live count 0 and 0 rows.');
    }

    // TEST E: Google Drive connected & verified with 50 PDFs -> 50 live PDFs, 0 duplicates
    {
      await insertMockConn({ status: 'VERIFIED', driveApiAccessible: true, folderAccessible: true, livePdfCount: 50 });
      const subjectsPool = ['Tamil', 'English', 'Mathematics', 'Science', 'Social Science', 'History', 'Geography', 'Physics', 'Chemistry', 'Botany'];
      const fiftyPdfs: DiscoveredDrivePdf[] = Array.from({ length: 50 }, (_, idx) => {
        const std = 6 + Math.floor(idx / 10);
        const subj = subjectsPool[idx % 10];
        const termOrVol = std <= 10 ? `Term ${(idx % 3) + 1}` : `Volume ${(idx % 2) + 1}`;
        const med = idx % 2 === 0 ? 'English Medium' : 'Tamil Medium';
        return {
          id: `${TEST_PREFIX}p_${idx + 1}`,
          name: `${std}th_${subj}_${termOrVol.replace(/\s+/g, '_')}_${idx + 1}.pdf`,
          mimeType: 'application/pdf',
          size: 512_000,
          modifiedTime: '2026-12-01T00:00:00.000Z',
          parentFolderId: 'folder_test_id',
          folderSegments: ['Test Folder', `${std}th Standard`, termOrVol, med],
        };
      });
      const sync1 = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'ci_admin',
        accountEmailOverride: TEST_EMAIL,
        accountIdOverride: 'ci-acct-1',
        discoveredPdfsOverride: fiftyPdfs,
        reconcileMissingPrefix: TEST_PREFIX,
      });
      assert.equal(sync1.insertedCount, 50);

      // Update live_drive_pdf_count as real live scan does
      await pool.query(`UPDATE google_drive_connections SET live_drive_pdf_count = 50 WHERE LOWER(account_email) = LOWER($1)`, [TEST_EMAIL]);

      const [ovRes, listRes] = await Promise.all([
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/overview`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/list`, { headers }).then((r) => r.json()) as Promise<any>,
      ]);
      assert.equal(ovRes.data.countsVisible, true);
      assert.equal(ovRes.data.verifiedCounts.actualDrivePdfCount, 50);
      assert.equal(ovRes.data.verifiedCounts.validMetadataCount, 50);
      assert.equal(listRes.data.length, 50);

      // Repeat sync must create 0 duplicates
      const syncRepeat = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'ci_admin',
        accountEmailOverride: TEST_EMAIL,
        accountIdOverride: 'ci-acct-1',
        discoveredPdfsOverride: fiftyPdfs,
        reconcileMissingPrefix: TEST_PREFIX,
      });
      assert.equal(syncRepeat.insertedCount, 0);
      console.log('✅ TEST E PASSED: Verified Drive connection with 50 PDFs displays 50 live PDFs with 0 duplicates.');
    }

    // TEST F: Disconnected after previous successful sync -> hides counts & listing while DB rows remain intact
    {
      await pool.query(`DELETE FROM google_drive_connections WHERE LOWER(account_email) = LOWER($1)`, [TEST_EMAIL]);
      const summaryAfter = await getDriveConnectionSummary();
      assert.equal(summaryAfter.connected, false);
      assert.equal(summaryAfter.countsVisible, false);

      const [ovRes, listRes, tbRes] = await Promise.all([
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/overview`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks/drive-library/admin/list`, { headers }).then((r) => r.json()) as Promise<any>,
        fetch(`${baseUrl}/api/textbooks`, { headers }).then((r) => r.json()) as Promise<any>,
      ]);
      assert.equal(ovRes.data.countsVisible, false);
      assert.equal(ovRes.data.cachedMetadata, null);
      assert.equal(listRes.data.length, 0);
      assert.equal(tbRes.countsVisible, false);
      assert.equal(tbRes.data.length, 0);

      // DB records must still be preserved (>= baselineCount)
      const afterDbCount = Number((await pool.query(`SELECT COUNT(*)::int AS cnt FROM textbooks WHERE deleted_at IS NULL`)).rows[0]?.cnt || 0);
      assert.ok(afterDbCount >= baselineCount, 'Database textbook records must remain untouched after disconnect');
      console.log('✅ TEST F PASSED: Disconnecting after sync hides all counts & rows while preserving PostgreSQL records.');
    }

    console.log('\n🎉 ALL HIDE-COUNTS-UNTIL-CONNECTED TESTS (A-F) PASSED!');
  } finally {
    await pool.query(`DELETE FROM textbooks WHERE google_drive_file_id LIKE $1`, [`${TEST_PREFIX}%`]);
    await pool.query(`DELETE FROM google_drive_textbook_sync_logs WHERE account_email = $1 OR admin_username = 'ci_admin'`, [TEST_EMAIL]);
    await pool.query(`DELETE FROM google_drive_connections WHERE LOWER(account_email) = LOWER($1)`, [TEST_EMAIL]);

    if (origConns.length > 0) {
      for (const r of origConns) {
        await pool
          .query(
            `INSERT INTO google_drive_connections (
               admin_id, admin_username, account_email, account_id, account_name,
               encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
               encrypted_access_token, access_token_iv, access_token_auth_tag,
               token_expiry, scope, folder_id, folder_name, connection_status,
               drive_api_accessible, folder_accessible, live_drive_pdf_count, live_drive_storage_bytes, live_drive_scanned_at, accessible_pdfs_count, inaccessible_pdfs_count, connected_at, last_verified_at, last_error
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
             ON CONFLICT DO NOTHING`,
            [
              r.admin_id, r.admin_username, r.account_email, r.account_id, r.account_name,
              r.encrypted_refresh_token, r.refresh_token_iv, r.refresh_token_auth_tag,
              r.encrypted_access_token, r.access_token_iv, r.access_token_auth_tag,
              r.token_expiry, r.scope, r.folder_id, r.folder_name, r.connection_status,
              r.drive_api_accessible, r.folder_accessible, r.live_drive_pdf_count, r.live_drive_storage_bytes, r.live_drive_scanned_at, r.accessible_pdfs_count, r.inaccessible_pdfs_count, r.connected_at, r.last_verified_at, r.last_error,
            ]
          )
          .catch(() => {});
      }
    }

    server.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ HIDE-COUNTS TESTS FAILED:', err);
  process.exit(1);
});
