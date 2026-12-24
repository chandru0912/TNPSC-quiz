/**
 * Phase 8 & 9 Automated Verification Suite:
 * Google Drive OAuth Refresh, Permission Audit, Preview/Download Streaming & Regression Tests
 *
 * Non-destructive: preserves all existing Google Drive files and textbook records.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  auditAllDriveTextbooksAccess,
  classifyDriveApiErrorForHttp,
  executeWithDriveAuthRetry,
  getAuthenticatedDriveClient,
  getDriveConnectionSummary,
  openDriveTextbookPdfStream,
  streamDriveFileById,
} from '../services/driveOAuthService.js';
import { getConnectionStatus } from '../services/googleDriveService';
import {
  getAdminDriveTextbooksOverview,
  getDriveStreamForTextbook,
} from '../services/googleDriveTextbookLibraryService';
import { requireAdminAuth, requireStudentAuth } from '../middleware/auth';

async function readStreamFirstBytes(stream: NodeJS.ReadableStream, maxBytes = 16384): Promise<{ firstChunk: Buffer; totalRead: number }> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ firstChunk: Buffer.concat(chunks), totalRead: total });
    };
    stream.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      total += buf.length;
      if (total >= maxBytes) {
        if (typeof (stream as any).destroy === 'function') (stream as any).destroy();
        finish();
      }
    });
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function run() {
  console.log('\n=== PHASE 8 & 9: GOOGLE DRIVE PDF ACCESS & OAUTH REGRESSION VERIFICATION ===\n');

  // 1. Unified OAuth & Admin Status Verification (must NOT show phantom TOKEN_EXPIRED!)
  const summary = await getDriveConnectionSummary();
  const legacyStatus = await getConnectionStatus(false);
  const overview = await getAdminDriveTextbooksOverview();

  console.log('1. Connection Statuses:', {
    driveOAuthStatus: summary.status,
    driveOAuthConnected: summary.connected,
    accountEmail: summary.accountEmail,
    legacyConnectionState: legacyStatus.connectionState,
    legacyConnected: legacyStatus.connected,
    overviewConnectionState: overview.driveStatus.connectionState,
    overviewConnected: overview.driveStatus.connected,
  });

  if (summary.connected) {
    assert.equal(legacyStatus.connected, true, 'Unified googleDriveService must report connected=true');
    assert.equal(legacyStatus.connectionState, 'CONNECTED', 'Legacy overview must NOT show TOKEN_EXPIRED when Drive OAuth is active');
    assert.equal(overview.driveStatus.connected, true, 'Admin Drive overview must report connected=true');
    console.log('✅ PASS 1: Unified Admin Drive status reports CONNECTED cleanly (0 false TOKEN_EXPIRED warnings).');

  // 2. Automated Lightweight Audit across ALL textbook records in PostgreSQL (read-only metadata + permission check)
  const fullAudit = await auditAllDriveTextbooksAccess({ onlyAvailable: false });
  const availableAuditItems = fullAudit.items.filter((i) => i.accessible);
  const inaccessibleAuditItems = fullAudit.items.filter((i) => !i.accessible);

  console.log('\n2. Full PostgreSQL Textbook Drive Audit Summary:');
  console.log(JSON.stringify({
    testedAt: fullAudit.testedAt,
    accountEmail: fullAudit.accountEmail,
    totalChecked: fullAudit.totalChecked,
    accessibleCount: fullAudit.accessibleCount,
    inaccessibleCount: fullAudit.inaccessibleCount,
    failureBreakdown: fullAudit.failureBreakdown,
  }, null, 2));

  assert.ok(fullAudit.accessibleCount >= 120, `Expected >= 120 accessible PDFs in Drive, got ${fullAudit.accessibleCount}`);
  console.log(`✅ PASS 2: Verified ${fullAudit.accessibleCount}/${fullAudit.totalChecked} Drive PDFs accessible (${inaccessibleAuditItems.length} inaccessible categorized).`);

  // 3. Representative Preview + Range Request + Download tests across Stds 6..12, Tamil & English Medium, Terms 1..3
  const candidatesRes = await pool.query(
    `SELECT id, standard, medium, subject, term, volume, book_name, google_drive_file_id, file_size, publication_status
     FROM textbooks
     WHERE google_drive_file_id IS NOT NULL
       AND deleted_at IS NULL
       AND drive_available = true
     ORDER BY standard ASC, medium ASC, subject ASC, id ASC`
  );
  const allAvail = candidatesRes.rows;

  const picked: any[] = [];
  const pickOne = (pred: (r: any) => boolean) => {
    const found = allAvail.find((r) => !picked.some((p) => p.id === r.id) && pred(r));
    if (found) picked.push(found);
  };

  for (const std of [6, 7, 8, 9, 10, 11, 12]) {
    pickOne((r) => Number(r.standard) === std && /tamil/i.test(r.medium) && !/^english$/i.test(r.subject));
    pickOne((r) => Number(r.standard) === std && /english/i.test(r.medium));
  }
  for (const termNum of ['Term 1', 'Term 2', 'Term 3']) {
    pickOne((r) => String(r.term || '').toLowerCase().includes(termNum.toLowerCase()));
  }

  console.log(`\n3. Running Preview, HTTP Range (206), and Download Stream checks on ${picked.length} representative textbooks (Std 6–12, Tamil/English, Term 1–3):`);
  let previewPassed = 0;
  let rangePassed = 0;
  for (const row of picked) {
    // Preview full stream start (%PDF header)
    const streamRes = await openDriveTextbookPdfStream({ textbookId: Number(row.id), isAdmin: true });
    const { firstChunk } = await readStreamFirstBytes(streamRes.stream, 4096);
    assert.equal(streamRes.mimeType, 'application/pdf');
    assert.ok(firstChunk.subarray(0, 4).toString('utf8') === '%PDF', `Textbook #${row.id} (${row.book_name}) stream must start with %PDF`);
    previewPassed += 1;

    // Range request check (bytes=0-1023 -> 206 Partial Content) on first 5 samples
    if (rangePassed < 5) {
      const rangeRes = await openDriveTextbookPdfStream({
        textbookId: Number(row.id),
        isAdmin: true,
        rangeHeader: 'bytes=0-1023',
      });
      const rangeRead = await readStreamFirstBytes(rangeRes.stream, 2048);
      assert.equal(rangeRes.statusCode, 206, `Expected HTTP 206 for Range request on #${row.id}`);
      assert.ok(rangeRes.contentRange?.startsWith('bytes 0-1023/'), `Invalid Content-Range: ${rangeRes.contentRange}`);
      assert.equal(rangeRead.firstChunk.length, 1024);
      assert.equal(rangeRead.firstChunk.subarray(0, 4).toString('utf8'), '%PDF');
      rangePassed += 1;
    }

    console.log(`   ✓ Std ${row.standard} | ${row.medium} | ${row.term || row.volume || 'Full'} | ${row.subject} -> ${row.book_name} (${streamRes.fileSize} bytes)`);
  }
    console.log(`✅ PASS 3: ${previewPassed}/${picked.length} PDF Preview/Download streams + ${rangePassed} HTTP Range (206) streams verified with valid %PDF binary headers.`);

    // 4a. Concurrent getAuthenticatedDriveClient calls coalesce & succeed
    const concurrentAuth = await Promise.all([
      getAuthenticatedDriveClient({ forceRefresh: true }),
      getAuthenticatedDriveClient({ forceRefresh: true }),
      getAuthenticatedDriveClient({ forceRefresh: true }),
    ]);
    assert.ok(concurrentAuth.every((c) => Boolean(c.accessToken)));
    console.log('   ✓ Concurrent OAuth token refresh coalescing passed.');

    // 4e. Single 401 retry after forced token refresh (and no infinite retry loop if 401 persists)
    let callCount = 0;
    const retryRes = await executeWithDriveAuthRetry(async () => {
      callCount += 1;
      if (callCount === 1) {
        const e: any = new Error('Simulated expired access token');
        e.statusCode = 401;
        throw e;
      }
      return 'RETRY_OK';
    });
    assert.equal(callCount, 2, 'Should retry exactly once on 401 after refreshing token');
    assert.equal(retryRes, 'RETRY_OK');

    let loopCount = 0;
    let loopStopped = false;
    try {
      await executeWithDriveAuthRetry(async () => {
        loopCount += 1;
        const e: any = new Error('Persistent 401');
        e.statusCode = 401;
        throw e;
      });
    } catch {
      loopStopped = true;
    }
    assert.equal(loopStopped, true);
    assert.equal(loopCount, 2, 'Must prevent infinite retry loops (max 2 calls)');
    console.log('   ✓ Single 401 retry after forced refresh + infinite-loop prevention verified.');

    // 4c. Deleted / invalid File ID -> 404 MISSING_FILE
    let missing404 = false;
    try {
      await streamDriveFileById({ fileId: 'non_existent_drive_id_999999999' });
    } catch (e: any) {
      missing404 = e.statusCode === 404;
    }
    assert.equal(missing404, true, 'Invalid/deleted Drive file ID must classify as 404');
    console.log('   ✓ Invalid / missing Google Drive File ID classified as HTTP 404.');
  } else {
    assert.equal(legacyStatus.connected, false, 'Unified googleDriveService must agree when Drive is disconnected');
    assert.equal(overview.driveStatus.connected, false, 'Admin Drive overview must agree when Drive is disconnected');
    console.log('ℹ️ PASS 1 (Disconnected session): All 3 Drive status services consistently report disconnected; live OAuth audit & Drive streaming skipped.');
  }

  // 4. Offline & Security Regression Tests
  console.log('\n4. Running Phase 9 Regression Tests...');

  // 4b. Verify legacy getDriveStreamForTextbook rejects unauthorized student on unpublished
  const unpubRes = await pool.query(
    `SELECT id FROM textbooks WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND UPPER(COALESCE(publication_status, '')) <> 'PUBLISHED' LIMIT 1`
  );
  const unpubRow = unpubRes.rows[0];
  if (unpubRow) {
    let blocked403 = false;
    try {
      await getDriveStreamForTextbook(Number(unpubRow.id), false);
    } catch (e: any) {
      blocked403 = e.statusCode === 403;
    }
    assert.equal(blocked403, true, 'Student must get 403 on unpublished textbook');
    console.log(`   ✓ Student blocked with 403 on unpublished textbook #${unpubRow.id}.`);
  }

  // 4d. Error classification checks (revoked refresh token, 403 permission, 503 network timeout)
  const cRevoked = classifyDriveApiErrorForHttp({ response: { status: 401, data: { error: 'invalid_grant' } } });
  assert.equal(cRevoked.uiStatus, 'REAUTHORIZATION_REQUIRED');
  const cPerm = classifyDriveApiErrorForHttp({ response: { status: 403, data: { error: { message: 'insufficientPermissions' } } } });
  assert.equal(cPerm.uiStatus, 'DRIVE_PERMISSION_ERROR');
  const cNet = classifyDriveApiErrorForHttp({ message: 'ETIMEDOUT' });
  assert.equal(cNet.uiStatus, 'DRIVE_API_UNAVAILABLE');
  console.log('   ✓ OAuth revoked, 403 permission error, and timeout classifications verified.');

  // 4e. Auth middleware checks (unauthenticated -> 401)
  let adminUnauth = 0;
  await requireAdminAuth(
    { headers: {}, query: {} } as any,
    { status(c: number) { adminUnauth = c; return this; }, json() { return this; } } as any,
    () => {}
  );
  assert.equal(adminUnauth, 401);

  let stuUnauth = 0;
  await requireStudentAuth(
    { headers: {}, query: {} } as any,
    { status(c: number) { stuUnauth = c; return this; }, json() { return this; } } as any,
    () => {}
  );
  assert.equal(stuUnauth, 401);
  console.log('   ✓ Admin & Student authentication guards enforced (401 when unauthenticated).');

  console.log('\n🎉 ALL PHASE 8 & 9 GOOGLE DRIVE PDF VERIFICATION & REGRESSION TESTS PASSED!');
  await pool.end();
}

run().catch((err) => {
  console.error('❌ DRIVE PDF VERIFICATION FAILED:', err);
  process.exit(1);
});
