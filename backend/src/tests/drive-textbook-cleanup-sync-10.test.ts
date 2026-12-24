import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import pool from '../db';
import {
  applyDriveTextbookWorkflowAction,
  classifyDriveApiErrorForHttp,
  encryptTokenValue,
  ensureDriveOAuthSchema,
  getConnectedDriveAccountIdentity,
  getDriveConnectionSummary,
  listDriveTextbooksForAdmin,
  syncDriveTextbooksMetadata,
  withDriveApiRetry,
  type DiscoveredDrivePdf,
} from '../services/driveOAuthService';
import { getDriveTextbookCounts, queryDriveTextbooksPaginated } from '../services/driveBulkTextbookService';
import textbooksRouter from '../routes/textbooks';

const TEST_PREFIX = '__test_gd_sync_10_';
const ACCOUNT_A = 'test-account-a@example.com';
const ACCOUNT_B = 'test-account-b@example.com';

async function insertMockConnection(params: {
  email: string;
  accountId: string;
  status?: string;
  livePdfCount?: number;
  folderAccessible?: boolean;
}) {
  const encRefresh = encryptTokenValue('dummy-refresh-token');
  const encAccess = encryptTokenValue('dummy-access-token');
  await pool.query('DELETE FROM google_drive_connections WHERE LOWER(account_email) LIKE $1', ['test-account-%@example.com']);
  await pool.query(
    `INSERT INTO google_drive_connections (
       admin_id, admin_username, account_email, account_id, account_name,
       encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
       encrypted_access_token, access_token_iv, access_token_auth_tag,
       token_expiry, scope, folder_id, folder_name, connection_status,
       drive_api_accessible, folder_accessible, live_drive_pdf_count,
       live_drive_storage_bytes, live_drive_scanned_at, connected_at, updated_at
     ) VALUES (
       1, 'test_admin', $1, $2, 'Test Drive Account',
       $3, $4, $5, $6, $7, $8,
       $9, 'https://www.googleapis.com/auth/drive.readonly', 'test_folder_1', 'Test Drive Folder', $10,
       $11, $12, $13, 1048576, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
     )`,
    [
      params.email,
      params.accountId,
      encRefresh.ciphertext,
      encRefresh.iv,
      encRefresh.authTag,
      encAccess.ciphertext,
      encAccess.iv,
      encAccess.authTag,
      Date.now() + 3600_000,
      params.status || 'VERIFIED',
      ['CONNECTED', 'VERIFIED'].includes(params.status || 'VERIFIED'),
      params.folderAccessible ?? true,
      params.livePdfCount ?? 0,
    ]
  );
}

async function cleanupTestFixtures() {
  await pool.query(`DELETE FROM textbooks WHERE google_drive_file_id LIKE $1`, [`${TEST_PREFIX}%`]);
  await pool.query(`DELETE FROM google_drive_textbook_sync_logs WHERE account_email IN ($1, $2)`, [ACCOUNT_A, ACCOUNT_B]);
  await pool.query(`DELETE FROM google_drive_connections WHERE account_email IN ($1, $2)`, [ACCOUNT_A, ACCOUNT_B]);
}

async function main() {
  await ensureDriveOAuthSchema();

  // Save pre-existing connections state so tests never affect real admin connection row if one exists
  const origConnections = (await pool.query(`SELECT * FROM google_drive_connections`)).rows;
  await pool.query(`DELETE FROM google_drive_connections`);
  await cleanupTestFixtures();

  const app = express();
  app.use(express.json());
  app.use('/api/textbooks', textbooksRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Google Drive disconnected -> live Drive counts zeroed / hidden
    // -------------------------------------------------------------------------
    {
      const summary = await getDriveConnectionSummary();
      assert.equal(summary.connected, false, 'Disconnected summary should report connected=false');
      assert.equal(summary.driveConnected, false);
      assert.equal(summary.verifiedCounts.actualDrivePdfCount, 0);
      assert.equal(summary.verifiedCounts.validMetadataCount, 0);
      assert.equal(summary.verifiedCounts.publishedCount, 0);
      assert.match(String(summary.disconnectedMessage || ''), /Google Drive Not Connected/i);

      const adminList = await listDriveTextbooksForAdmin();
      assert.equal(adminList.length, 0, 'Disconnected listDriveTextbooksForAdmin must return []');

      const paged = await queryDriveTextbooksPaginated({ page: 1, pageSize: 25 });
      assert.equal(paged.driveConnected, false);
      assert.equal(paged.items.length, 0);

      const metricsRes = await fetch(`${baseUrl}/api/textbooks/metrics`);
      const metricsJson = (await metricsRes.json()) as any;
      assert.equal(metricsJson.driveConnected, false);
      assert.equal(metricsJson.metrics.publishedCount, 0, 'Must never treat 120 UNAVAILABLE rows as Published when disconnected');
      console.log('PASS [1/10]: Google Drive disconnected hides/zeros live Drive counts & blocks stale cached display');
    }

    // -------------------------------------------------------------------------
    // TEST 2: Google Drive connected -> displays actual verified PDF count
    // -------------------------------------------------------------------------
    const samplePdfsA: DiscoveredDrivePdf[] = [
      {
        id: `${TEST_PREFIX}a1`,
        name: 'Class_6_Science_Term1_EM.pdf',
        mimeType: 'application/pdf',
        size: 120000,
        modifiedTime: '2026-12-01T10:00:00.000Z',
        parentFolderId: 'folder_6',
        folderSegments: ['Test Drive Folder', '6th Standard', 'English Medium'],
      },
      {
        id: `${TEST_PREFIX}a2`,
        name: 'Class_7_Social_Science_Term1_TM.pdf',
        mimeType: 'application/pdf',
        size: 150000,
        modifiedTime: '2026-12-01T10:00:00.000Z',
        parentFolderId: 'folder_7',
        folderSegments: ['Test Drive Folder', '7th Standard', 'Tamil Medium'],
      },
    ];
    {
      await insertMockConnection({ email: ACCOUNT_A, accountId: 'acct-a-id', livePdfCount: 2 });
      const sync1 = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'test_admin',
        accountEmailOverride: ACCOUNT_A,
        accountIdOverride: 'acct-a-id',
        discoveredPdfsOverride: samplePdfsA,
        reconcileMissingPrefix: `${TEST_PREFIX}a`,
      });
      assert.equal(sync1.discoveredCount, 2);
      assert.equal(sync1.insertedCount, 2);

      const summary = await getDriveConnectionSummary();
      assert.equal(summary.connected, true);
      assert.equal(summary.accountEmail, ACCOUNT_A);
      assert.equal(summary.verifiedCounts.actualDrivePdfCount, 2);
      assert.equal(summary.verifiedCounts.validMetadataCount, 2);
      assert.equal(summary.verifiedCounts.pendingReviewCount, 2);
      assert.equal(summary.verifiedCounts.publishedCount, 0);
      assert.equal(summary.verifiedCounts.standardsCoveredCount, 2);
      console.log('PASS [2/10]: Connected Google Drive reports accurate verified live & metadata counts');
    }

    // -------------------------------------------------------------------------
    // TEST 3: Repeated sync -> zero duplicate records created
    // -------------------------------------------------------------------------
    {
      const sync2 = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'test_admin',
        accountEmailOverride: ACCOUNT_A,
        accountIdOverride: 'acct-a-id',
        discoveredPdfsOverride: samplePdfsA,
        reconcileMissingPrefix: `${TEST_PREFIX}a`,
      });
      assert.equal(sync2.insertedCount, 0, 'Repeated sync must insert 0 duplicates');
      assert.equal(sync2.unchangedCount, 2, 'Repeated sync should mark identical rows unchanged');

      const dbCount = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM textbooks WHERE google_drive_file_id LIKE $1 AND deleted_at IS NULL`,
        [`${TEST_PREFIX}a%`]
      );
      assert.equal(dbCount.rows[0].cnt, 2);
      console.log('PASS [3/10]: Repeated Drive sync is idempotent with zero duplicate records');
    }

    // -------------------------------------------------------------------------
    // TEST 4: Deleted Drive PDF -> detected & removed from active valid counts
    // -------------------------------------------------------------------------
    {
      const syncMissing = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'test_admin',
        accountEmailOverride: ACCOUNT_A,
        accountIdOverride: 'acct-a-id',
        discoveredPdfsOverride: [samplePdfsA[0]], // a2 removed from Drive
        reconcileMissingPrefix: `${TEST_PREFIX}a`,
      });
      assert.equal(syncMissing.missingCount, 1, 'Deleted PDF in Drive must be counted in missingCount');

      const summary = await getDriveConnectionSummary();
      assert.equal(summary.verifiedCounts.validMetadataCount, 1);
      assert.equal(summary.verifiedCounts.missingDriveFilesCount, 1);

      // Restore a2 so subsequent tests have clean 2 books for Account A
      await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'test_admin',
        accountEmailOverride: ACCOUNT_A,
        accountIdOverride: 'acct-a-id',
        discoveredPdfsOverride: samplePdfsA,
        reconcileMissingPrefix: `${TEST_PREFIX}a`,
      });
      console.log('PASS [4/10]: Deleted Drive PDF detected and excluded from valid active metadata count');
    }

    // -------------------------------------------------------------------------
    // TEST 5: Duplicate Drive File IDs & Invalid non-PDF files detected safely
    // -------------------------------------------------------------------------
    {
      const noisyFeed: DiscoveredDrivePdf[] = [
        ...samplePdfsA,
        { ...samplePdfsA[0] }, // duplicate Drive File ID shortcut
        {
          id: `${TEST_PREFIX}bad_doc`,
          name: 'Syllabus_Notes.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 50000,
          modifiedTime: null,
          parentFolderId: 'folder_6',
          folderSegments: ['Test Drive Folder'],
        },
      ];
      const noisySync = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'test_admin',
        accountEmailOverride: ACCOUNT_A,
        accountIdOverride: 'acct-a-id',
        discoveredPdfsOverride: noisyFeed,
        reconcileMissingPrefix: `${TEST_PREFIX}a`,
      });
      assert.equal(noisySync.duplicateCount, 1, 'Must detect 1 duplicate Drive File ID');
      assert.equal(noisySync.invalidPdfCount, 1, 'Must detect 1 invalid non-PDF file');

      const invalidInDb = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM textbooks WHERE google_drive_file_id = $1`,
        [`${TEST_PREFIX}bad_doc`]
      );
      assert.equal(invalidInDb.rows[0].cnt, 0, 'Invalid non-PDF must never be inserted into textbooks');
      console.log('PASS [5/10]: Duplicate Drive File IDs and invalid non-PDFs detected and excluded');
    }

    // -------------------------------------------------------------------------
    // TEST 6: Google Account Isolation (Account A vs Account B)
    // -------------------------------------------------------------------------
    {
      await insertMockConnection({ email: ACCOUNT_B, accountId: 'acct-b-id', livePdfCount: 1 });
      const sampleB: DiscoveredDrivePdf[] = [
        {
          id: `${TEST_PREFIX}b1`,
          name: 'Class_10_Mathematics_EM.pdf',
          mimeType: 'application/pdf',
          size: 210000,
          modifiedTime: '2026-12-02T10:00:00.000Z',
          parentFolderId: 'folder_10',
          folderSegments: ['Test Drive Folder', '10th Standard', 'English Medium'],
        },
      ];
      await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'test_admin',
        accountEmailOverride: ACCOUNT_B,
        accountIdOverride: 'acct-b-id',
        discoveredPdfsOverride: sampleB,
        reconcileMissingPrefix: `${TEST_PREFIX}b`,
      });

      const listB = await listDriveTextbooksForAdmin();
      assert.equal(listB.length, 1, 'Account B must see ONLY Account B textbooks');
      assert.equal(listB[0].googleDriveFileId, `${TEST_PREFIX}b1`);

      const summaryB = await getDriveConnectionSummary();
      assert.equal(summaryB.accountEmail, ACCOUNT_B);
      assert.equal(summaryB.verifiedCounts.validMetadataCount, 1);

      // Switch back to Account A and confirm Account A's 2 books were untouched!
      await insertMockConnection({ email: ACCOUNT_A, accountId: 'acct-a-id', livePdfCount: 2 });
      const listA = await listDriveTextbooksForAdmin();
      assert.equal(listA.length, 2, 'Account A books must remain strictly isolated and intact');
      console.log('PASS [6/10]: Strict Google Account isolation verified across Account A and Account B');
    }

    // -------------------------------------------------------------------------
    // TEST 7: API quota exceeded (429/503 + Retry-After) -> backoff + preserves availability
    // -------------------------------------------------------------------------
    {
      let calls = 0;
      const delays: number[] = [];
      const result = await withDriveApiRetry(
        async () => {
          calls += 1;
          if (calls === 1) {
            const e: any = new Error('User rate limit exceeded');
            e.response = { status: 429, headers: { 'retry-after': '1' } };
            throw e;
          }
          if (calls === 2) {
            const e: any = new Error('Backend service unavailable');
            e.response = { status: 503 };
            throw e;
          }
          return 'ok_after_retry';
        },
        {
          maxAttempts: 4,
          baseDelayMs: 20,
          maxDelayMs: 1200,
          sleepFn: async (ms) => {
            delays.push(ms);
          },
        }
      );
      assert.equal(result, 'ok_after_retry');
      assert.equal(calls, 3);
      assert.equal(delays.length, 2);
      assert.equal(delays[0], 1000, 'Retry-After header (1s) must be respected');

      const quotaClass = classifyDriveApiErrorForHttp({ response: { status: 403, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }], message: 'User Rate Limit Exceeded' } } } });
      assert.equal(quotaClass.uiStatus, 'QUOTA_EXCEEDED');
      assert.equal(quotaClass.transient, true);
      console.log('PASS [7/10]: Drive API 429/503 exponential backoff, Retry-After, and transient quota classification verified');
    }

    // -------------------------------------------------------------------------
    // TEST 8: OAuth token expired -> TOKEN_EXPIRED / REAUTHORIZATION_REQUIRED without retry storm
    // -------------------------------------------------------------------------
    {
      let authRetryCalls = 0;
      await assert.rejects(async () => {
        await withDriveApiRetry(
          async () => {
            authRetryCalls += 1;
            const e: any = new Error('invalid_grant: Token has been expired or revoked.');
            e.response = { status: 401 };
            throw e;
          },
          { maxAttempts: 4, baseDelayMs: 10, sleepFn: async () => {} }
        );
      });
      assert.equal(authRetryCalls, 1, '401 invalid_grant must NOT retry repeatedly');

      await insertMockConnection({ email: ACCOUNT_A, accountId: 'acct-a-id', status: 'TOKEN_EXPIRED', livePdfCount: 2 });
      const expiredIdent = await getConnectedDriveAccountIdentity();
      assert.equal(expiredIdent.connected, false);
      assert.equal(expiredIdent.connectionStatus, 'TOKEN_EXPIRED');

      const expiredSummary = await getDriveConnectionSummary();
      assert.equal(expiredSummary.status, 'TOKEN_EXPIRED');
      assert.equal(expiredSummary.verifiedCounts.actualDrivePdfCount, 0);
      console.log('PASS [8/10]: Expired OAuth token stops retries immediately and reports TOKEN_EXPIRED');
    }

    // -------------------------------------------------------------------------
    // TEST 9: Pending Review textbooks preserved accurately
    // -------------------------------------------------------------------------
    {
      await insertMockConnection({ email: ACCOUNT_A, accountId: 'acct-a-id', status: 'VERIFIED', livePdfCount: 2 });
      const counts = await getDriveTextbookCounts();
      assert.equal(counts.totalTextbooks, 2);
      assert.equal(counts.pendingReview, 2);
      assert.equal(counts.publishedTextbooks, 0);
      console.log('PASS [9/10]: Pending Review textbooks preserved and counted accurately');
    }

    // -------------------------------------------------------------------------
    // TEST 10: Published textbooks count ONLY valid, available Drive PDFs
    // -------------------------------------------------------------------------
    {
      const rowsA = await pool.query(
        `SELECT id, google_drive_file_id FROM textbooks WHERE google_drive_file_id IN ($1, $2) AND deleted_at IS NULL ORDER BY id`,
        [`${TEST_PREFIX}a1`, `${TEST_PREFIX}a2`]
      );
      const id1 = Number(rowsA.rows[0].id);
      const id2 = Number(rowsA.rows[1].id);

      await applyDriveTextbookWorkflowAction({ ids: [id1], action: 'approve', adminUsername: 'test_admin' });
      await applyDriveTextbookWorkflowAction({ ids: [id1, id2], action: 'publish', adminUsername: 'test_admin', skipDriveCheck: true });

      // Now simulate id2 becoming missing/unavailable in Drive: it must NO LONGER count as Published!
      await pool.query(
        `UPDATE textbooks SET drive_available = false, publication_status = 'UNAVAILABLE' WHERE id = $1`,
        [id2]
      );

      const summary = await getDriveConnectionSummary();
      assert.equal(summary.verifiedCounts.publishedCount, 1, 'Only valid drive_available=true PDF counts as Published');
      assert.equal(summary.verifiedCounts.missingDriveFilesCount, 1, 'Missing PDF counts under missingDriveFilesCount');

      const apiRes = await fetch(`${baseUrl}/api/textbooks/metrics`);
      const apiJson = (await apiRes.json()) as any;
      assert.equal(apiJson.metrics.publishedCount, 1, '/api/textbooks/metrics must report exact publishedCount=1');
      console.log('PASS [10/10]: Only valid, available Drive PDFs count as Published (unavailable excluded)');
    }

    console.log('ALL_10_DRIVE_TEXTBOOK_TESTS_PASSED');
  } finally {
    await cleanupTestFixtures();
    // Restore original google_drive_connections state cleanly
    await pool.query('DELETE FROM google_drive_connections');
    for (const r of origConnections) {
      await pool.query(
        `INSERT INTO google_drive_connections (
           admin_id, admin_username, account_email, account_id, account_name,
           encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
           encrypted_access_token, access_token_iv, access_token_auth_tag,
           token_expiry, scope, folder_id, folder_name, connection_status,
           drive_api_accessible, folder_accessible, last_verified_at, last_pdf_test_at,
           accessible_pdfs_count, inaccessible_pdfs_count, last_audit_summary,
           live_drive_pdf_count, live_drive_storage_bytes, live_drive_scanned_at,
           last_error, connected_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29
         )`,
        [
          r.admin_id, r.admin_username, r.account_email, r.account_id, r.account_name,
          r.encrypted_refresh_token, r.refresh_token_iv, r.refresh_token_auth_tag,
          r.encrypted_access_token, r.access_token_iv, r.access_token_auth_tag,
          r.token_expiry, r.scope, r.folder_id, r.folder_name, r.connection_status,
          r.drive_api_accessible, r.folder_accessible, r.last_verified_at, r.last_pdf_test_at,
          r.accessible_pdfs_count, r.inaccessible_pdfs_count, r.last_audit_summary,
          r.live_drive_pdf_count, r.live_drive_storage_bytes, r.live_drive_scanned_at,
          r.last_error, r.connected_at, r.updated_at,
        ]
      );
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error('TEST_SUITE_FAILED:', err);
  process.exit(1);
});
