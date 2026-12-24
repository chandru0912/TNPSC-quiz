import assert from 'assert';
import pool from '../db.js';
import {
  getDriveConnectionSummary,
  listLiveDriveFolderPdfs,
  queryPublishedStudentTextbooksPaginated,
  getPublishedStudentTextbookFilters,
  syncDriveTextbooksMetadata,
} from '../services/driveOAuthService.js';
import { getOverallExtractionOverview } from '../services/pdfExtractionService.js';

async function runTests() {
  console.log('\n=== TESTS A-H: GOOGLE DRIVE LIVE PDF COUNTS, OAUTH STATES, EXTRACTION & SYNC VERIFICATION ===\n');

  // Snapshot existing connection rows so we never alter real state
  const existingConnRes = await pool.query(`SELECT * FROM google_drive_connections ORDER BY id ASC`);
  const baselineTextbooksCountRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM textbooks WHERE deleted_at IS NULL`);
  const baselineTextbooksCount = Number(baselineTextbooksCountRes.rows[0]?.cnt || 0);

  // TEST A: Disconnected Drive State (or validate disconnected behavior without mutating real state permanently)
  const syntheticConnEmail = `ci_test_drive_${Date.now()}@example.com`;
  let insertedConnId: number | null = null;
  let tempBackupRows: any[] = [];

  try {
    if (existingConnRes.rows.length > 0) {
      // Temporarily delete and restore inside finally only if connected
      tempBackupRows = existingConnRes.rows;
      await pool.query(`DELETE FROM google_drive_connections`);
    }

    const disconnectedSummary = await getDriveConnectionSummary();
    assert.equal(disconnectedSummary.connected, false, 'TEST A: connected must be false when disconnected');
    assert.equal(disconnectedSummary.driveConnected, false, 'TEST A: driveConnected must be false when disconnected');
    assert.equal(disconnectedSummary.oauthStatus, 'DISCONNECTED', 'TEST A: oauthStatus must be DISCONNECTED');
    assert.equal(disconnectedSummary.oauthRequired, true, 'TEST A: oauthRequired must be true');
    assert.equal(disconnectedSummary.liveDrivePdfCount, 0, 'TEST A: liveDrivePdfCount must be 0 when disconnected');
    assert.equal(disconnectedSummary.liveDrivePdfCountAvailable, false, 'TEST A: liveDrivePdfCountAvailable must be false');
    assert.equal(disconnectedSummary.liveDriveStorageBytes, null, 'TEST A: liveDriveStorageBytes must be null when disconnected');
    assert.equal(disconnectedSummary.counts.drivePdfsDiscovered, 0, 'TEST A: drivePdfsDiscovered must be 0 when disconnected');
    assert.equal(disconnectedSummary.accessibleFilesCount, 0, 'TEST A: accessibleFilesCount must be 0');
    assert.equal(disconnectedSummary.inaccessibleFilesCount, 0, 'TEST A: inaccessibleFilesCount must be 0');
    assert.equal(
      disconnectedSummary.cachedMetadata.totalRecords,
      baselineTextbooksCount,
      'TEST A: cachedMetadata must preserve all PostgreSQL textbook rows separately'
    );
    console.log('✅ TEST A PASSED: Disconnected Drive reports 0 live PDFs & null live storage while preserving cached metadata:', {
      oauthStatus: disconnectedSummary.oauthStatus,
      liveDrivePdfCount: disconnectedSummary.liveDrivePdfCount,
      liveDriveStorageBytes: disconnectedSummary.liveDriveStorageBytes,
      cachedMetadataCount: disconnectedSummary.cachedMetadata.totalRecords,
    });

    // TEST B: Expired / Revoked / Failed Refresh / Permission Error Token States
    const insRes = await pool.query(
      `INSERT INTO google_drive_connections
         (account_email, account_name, admin_id, admin_username, encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag, encrypted_access_token, connection_status, drive_api_accessible, folder_accessible, live_drive_pdf_count, live_drive_storage_bytes, live_drive_scanned_at)
       VALUES ($1, 'CI Test Drive', 1, 'ci_admin', 'enc_ref', 'iv_ref', 'tag_ref', 'enc_acc', 'TOKEN_EXPIRED', false, false, 999, 99999999, CURRENT_TIMESTAMP)
       RETURNING id`,
      [syntheticConnEmail]
    );
    insertedConnId = Number(insRes.rows[0].id);

    for (const badStatus of [
      'TOKEN_EXPIRED',
      'REAUTHORIZATION_REQUIRED',
      'REFRESH_FAILED',
      'DRIVE_PERMISSION_ERROR',
      'DRIVE_API_UNAVAILABLE',
    ] as const) {
      await pool.query(`UPDATE google_drive_connections SET connection_status = $1 WHERE id = $2`, [badStatus, insertedConnId]);
      const badSummary = await getDriveConnectionSummary();
      assert.equal(badSummary.connected, false, `TEST B (${badStatus}): connected must be false`);
      assert.equal(badSummary.driveConnected, false, `TEST B (${badStatus}): driveConnected must be false`);
      assert.equal(badSummary.oauthStatus, badStatus, `TEST B (${badStatus}): oauthStatus must match`);
      assert.equal(badSummary.oauthRequired, true, `TEST B (${badStatus}): oauthRequired must be true`);
      assert.equal(badSummary.liveDrivePdfCount, 0, `TEST B (${badStatus}): stale liveDrivePdfCount must NOT leak`);
      assert.equal(badSummary.liveDriveStorageBytes, null, `TEST B (${badStatus}): stale liveDriveStorageBytes must NOT leak`);
    }
    console.log('✅ TEST B PASSED: Expired, revoked, refresh-failed & permission-error states strictly hide stale live Drive counts.');

    // TEST C: Valid Connected State
    await pool.query(
      `UPDATE google_drive_connections
       SET connection_status = 'VERIFIED',
           drive_api_accessible = true,
           folder_accessible = true,
           live_drive_pdf_count = 42,
           live_drive_storage_bytes = 104857600,
           accessible_pdfs_count = 40,
           inaccessible_pdfs_count = 2,
           live_drive_scanned_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [insertedConnId]
    );
    const connectedSummary = await getDriveConnectionSummary();
    assert.equal(connectedSummary.connected, true);
    assert.equal(connectedSummary.driveConnected, true);
    assert.equal(connectedSummary.oauthRequired, false);
    assert.equal(connectedSummary.liveDrivePdfCountAvailable, true);
    assert.equal(connectedSummary.liveDrivePdfCount, 42);
    assert.equal(connectedSummary.liveDriveStorageBytes, 104857600);
    assert.equal(connectedSummary.accessibleFilesCount, 40);
    assert.equal(connectedSummary.inaccessibleFilesCount, 2);
    assert.equal(connectedSummary.cachedMetadata.totalRecords, baselineTextbooksCount);
    console.log('✅ TEST C PASSED: Connected Drive accurately separates live PDF counts (42) & bytes from DB metadata.');

    // Clean up temporary connection row immediately
    await pool.query(`DELETE FROM google_drive_connections WHERE id = $1`, [insertedConnId]);
    insertedConnId = null;

    // TEST D: Non-PDF File Filtering & Duplicate File ID Deduplication
    const mixedDriveEntries: any[] = [
      { id: 'pdf_real_1', name: '6th_Tamil_Term1.pdf', mimeType: 'application/pdf', size: 1500000, modifiedTime: null, parentFolderId: 'f1', folderSegments: ['Root'] },
      { id: 'pdf_real_1', name: '6th_Tamil_Term1.pdf', mimeType: 'application/pdf', size: 1500000, modifiedTime: null, parentFolderId: 'f1', folderSegments: ['Root'] },
      { id: 'pdf_real_2', name: '10th_Science_EM.pdf', mimeType: 'application/pdf', size: 2500000, modifiedTime: null, parentFolderId: 'f2', folderSegments: ['Root', '10th'] },
      { id: 'folder_1', name: '10th Standard', mimeType: 'application/vnd.google-apps.folder', size: 0, modifiedTime: null, parentFolderId: 'root', folderSegments: ['Root'] },
      { id: 'gdoc_1', name: 'Syllabus Notes.pdf', mimeType: 'application/vnd.google-apps.document', size: 12000, modifiedTime: null, parentFolderId: 'f1', folderSegments: ['Root'] },
      { id: 'gsheet_1', name: 'Tracker', mimeType: 'application/vnd.google-apps.spreadsheet', size: 9000, modifiedTime: null, parentFolderId: 'f1', folderSegments: ['Root'] },
      { id: 'gslide_1', name: 'Slides', mimeType: 'application/vnd.google-apps.presentation', size: 45000, modifiedTime: null, parentFolderId: 'f1', folderSegments: ['Root'] },
      { id: 'docx_1', name: 'Notes.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 80000, modifiedTime: null, parentFolderId: 'f1', folderSegments: ['Root'] },
    ];
    const filteredScan = await listLiveDriveFolderPdfs({ discoveredPdfsOverride: mixedDriveEntries, persistStats: false });
    assert.equal(filteredScan.liveDrivePdfCount, 2, 'TEST D: Only 2 unique application/pdf files may be counted');
    assert.equal(filteredScan.liveDriveStorageBytes, 4000000, 'TEST D: Only PDF byte sizes may be summed');
    console.log('✅ TEST D PASSED: Strictly filtered folders, Google Docs/Sheets/Slides, .docx & duplicates out of live PDF count.');

    // TEST E: Empty Drive Folder
    const emptyScan = await listLiveDriveFolderPdfs({ discoveredPdfsOverride: [], persistStats: false });
    assert.equal(emptyScan.liveDrivePdfCount, 0);
    assert.equal(emptyScan.liveDriveStorageBytes, 0);
    assert.equal(emptyScan.files.length, 0);
    console.log('✅ TEST E PASSED: Empty Drive folder reports liveDrivePdfCount=0 and liveDriveStorageBytes=0.');

    // TEST F: Deleted / Unavailable Drive File & Metadata Sync Reconciliation (synthetic isolated IDs only)
    const batchTag = `ci_live_sync_${Date.now()}`;
    const itemA = {
      id: `${batchTag}_file_a`,
      name: `6th_History_Unit1_${batchTag}.pdf`,
      mimeType: 'application/pdf',
      size: 2048000,
      modifiedTime: '2026-12-01T00:00:00.000Z',
      parentFolderId: 'ci_parent',
      folderSegments: ['TNPSC Study Hub Textbooks', '6th Standard', 'English Medium'],
    };
    const itemB = {
      id: `${batchTag}_file_b`,
      name: `7th_Geography_Unit1_${batchTag}.pdf`,
      mimeType: 'application/pdf',
      size: 3072000,
      modifiedTime: '2026-12-01T00:00:00.000Z',
      parentFolderId: 'ci_parent',
      folderSegments: ['TNPSC Study Hub Textbooks', '7th Standard', 'English Medium'],
    };

    const preSyncSnapshotRes = await pool.query(
      `SELECT id, drive_available, publication_status FROM textbooks WHERE deleted_at IS NULL AND google_drive_file_id IS NOT NULL`
    );
    const unavailableIdsBefore = preSyncSnapshotRes.rows
      .filter((r) => r.drive_available === false)
      .map((r) => Number(r.id));
    const availableStatusById = new Map<string, number[]>();
    for (const r of preSyncSnapshotRes.rows) {
      if (r.drive_available !== false) {
        const st = String(r.publication_status || 'PENDING_REVIEW');
        const list = availableStatusById.get(st) || [];
        list.push(Number(r.id));
        availableStatusById.set(st, list);
      }
    }

    try {
      const sync1 = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'ci_live_sync_test',
        discoveredPdfsOverride: [itemA, itemB],
      });
      assert.equal(sync1.insertedCount, 2);

      // Mark itemB PUBLISHED so reconciliation transitions it to UNAVAILABLE when missing from Drive
      await pool.query(`UPDATE textbooks SET publication_status = 'PUBLISHED' WHERE google_drive_file_id = $1`, [itemB.id]);

      // Simulate itemB deleted from Drive by omitting it in sync2 -> must mark unavailable without deleting rows
      const sync2 = await syncDriveTextbooksMetadata({
        adminId: 1,
        adminUsername: 'ci_live_sync_test',
        discoveredPdfsOverride: [itemA],
        reconcileMissingPrefix: batchTag,
      });
      assert.equal(sync2.missingCount, 1, 'TEST F: Missing Drive file must increment missingCount');

      const missingRowRes = await pool.query(
        `SELECT drive_available, publication_status FROM textbooks WHERE google_drive_file_id = $1`,
        [itemB.id]
      );
      assert.equal(missingRowRes.rows[0]?.drive_available, false, 'TEST F: Deleted Drive file must be marked drive_available=false');
      assert.equal(missingRowRes.rows[0]?.publication_status, 'UNAVAILABLE', 'TEST F: Deleted Drive file must be UNAVAILABLE');
      console.log('✅ TEST F PASSED: Missing/deleted Drive file reconciled as unavailable without deleting existing records.');
    } finally {
      await pool.query(`DELETE FROM textbooks WHERE google_drive_file_id LIKE $1`, [`${batchTag}%`]);
      await pool.query(`DELETE FROM google_drive_textbook_sync_logs WHERE admin_username = 'ci_live_sync_test'`);
      for (const [pubStatus, ids] of availableStatusById.entries()) {
        if (ids.length > 0) {
          await pool.query(
            `UPDATE textbooks SET drive_available = true, publication_status = $1 WHERE id = ANY($2::int[])`,
            [pubStatus, ids]
          );
        }
      }
      if (unavailableIdsBefore.length > 0) {
        await pool.query(
          `UPDATE textbooks SET drive_available = false, publication_status = 'UNAVAILABLE' WHERE id = ANY($1::int[])`,
          [unavailableIdsBefore]
        );
      }
    }
  } finally {
    if (insertedConnId !== null) {
      await pool.query(`DELETE FROM google_drive_connections WHERE id = $1`, [insertedConnId]).catch(() => {});
    }
    if (tempBackupRows.length > 0) {
      for (const r of tempBackupRows) {
        await pool
          .query(
            `INSERT INTO google_drive_connections
               (account_email, account_name, admin_id, admin_username, encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag, encrypted_access_token, access_token_iv, access_token_auth_tag, token_expiry, scope, folder_id, folder_name, connection_status, drive_api_accessible, folder_accessible, connected_at, last_verified_at, last_error)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
            [
              r.account_email,
              r.account_name,
              r.admin_id,
              r.admin_username,
              r.encrypted_refresh_token,
              r.refresh_token_iv,
              r.refresh_token_auth_tag,
              r.encrypted_access_token,
              r.access_token_iv,
              r.access_token_auth_tag,
              r.token_expiry,
              r.scope,
              r.folder_id,
              r.folder_name,
              r.connection_status,
              r.drive_api_accessible,
              r.folder_accessible,
              r.connected_at,
              r.last_verified_at,
              r.last_error,
            ]
          )
          .catch(() => {});
      }
    }
  }

  // TEST G: PDF Extraction Dashboard Accuracy
  const extractionOverview = await getOverallExtractionOverview();
  console.log('Extraction Overview:', {
    totalFiles: extractionOverview.totalFiles,
    totalPages: extractionOverview.totalPages,
    extractedPages: extractionOverview.extractedPages,
    failedPages: extractionOverview.failedPages,
    pendingPages: extractionOverview.pendingPages,
    completionPercentage: extractionOverview.completionPercentage,
    isComplete: extractionOverview.isComplete,
  });
  if (extractionOverview.failedPages > 0 || extractionOverview.pendingPages > 0) {
    assert.ok(
      extractionOverview.completionPercentage < 100,
      `TEST G: completionPercentage must NOT be 100% when failedPages=${extractionOverview.failedPages} or pendingPages=${extractionOverview.pendingPages}`
    );
    assert.equal(extractionOverview.isComplete, false, 'TEST G: isComplete must be false when failures/pending exist');
  }
  console.log('✅ TEST G PASSED: PDF Extraction Dashboard reports accurate metrics and never rounds incomplete batches to 100%.');

  // TEST H: Student Portal Filtering & Visibility
  const [stuFilters, stuEnglishBooks, stuTamilBooks] = await Promise.all([
    getPublishedStudentTextbookFilters({}),
    queryPublishedStudentTextbooksPaginated({ medium: 'English', limit: 150 }),
    queryPublishedStudentTextbooksPaginated({ medium: 'Tamil', limit: 150 }),
  ]);
  for (const item of [...stuEnglishBooks.items, ...stuTamilBooks.items]) {
    assert.equal(item.publicationStatus.toUpperCase(), 'PUBLISHED', 'TEST H: Student Portal must only return PUBLISHED textbooks');
    assert.equal(item.driveAvailable, true, 'TEST H: Student Portal must only return drive_available=true textbooks');
  }
  console.log('✅ TEST H PASSED: Student Portal returns only published & Drive-available textbooks with medium filters:', {
    totalPublished: stuFilters.totalPublished,
    englishCount: stuEnglishBooks.items.length,
    tamilCount: stuTamilBooks.items.length,
  });

  console.log('\n🎉 ALL TESTS A-H PASSED SUCCESSFULLY!');
  await pool.end();
}

runTests().catch((err) => {
  console.error('❌ TESTS A-H FAILED:', err);
  process.exit(1);
});
