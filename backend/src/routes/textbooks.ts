import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { fileUploadLimiter } from '../middleware/rateLimiter';
import path from 'path';
import fs from 'fs';
import os from 'os';
import pool from '../db';
import { ensureDatabaseSchema } from '../migrate';
import { requireAdminAuth, requireStudentOrAdminAuth } from '../middleware/auth';
import { processTextbookPdf } from '../services/pdfProcessor';
import { retrieveRelevantTextbookContent } from '../services/textbookRag';
import {
  getMcqTextbookCandidates,
  getMcqLessons,
} from '../services/mcqCascadeService';
import {
  getExtractionStatus,
  getExtractedPages,
  processAutomaticPdfExtraction,
  getOverallExtractionOverview,
  getFailedExtractionPages,
  retryAllFailedPages,
  extractAllPendingMaterials,
} from '../services/pdfExtractionService';
import {
  indexTextbookPages,
  runChunkedIndexingBatch,
  getIndexingControlCenterOverview,
  verifyAllTextbooksIntegrity,
} from '../services/textbookIndexingService';
import {
  getFileStream,
  getStoredTokens,
  uploadFileToDrive,
} from '../services/googleDriveService';
import {
  bulkUpdateDriveTextbookPublication,
  getAdminDriveTextbookFacets,
  getAdminDriveTextbooksOverview,
  getDriveStreamForTextbook,
  getPublishedStudentLibraryForStandard,
  listAdminDriveTextbooks,
  syncGoogleDriveTextbooksMetadata,
  updateDriveTextbookMetadata,
  verifyDriveTextbookFile,
} from '../services/googleDriveTextbookLibraryService';
import {
  auditAllDriveTextbooksAccess,
  getConnectedDriveAccountIdentity,
  getDriveConnectionSummary,
  sendDrivePdfHttpResponse,
} from '../services/driveOAuthService';
import {
  TNPSC_GROUPS_LIST,
  STANDARDS_LIST,
  SAMACHEER_CATALOG,
  generateSamacheerBookName,
} from '../data/samacheerTextbookCatalog';

const router = Router();

// Ensure PostgreSQL schema is initialized and prevent HTTP 304 / caching on all textbook endpoints
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    delete req.headers['if-none-match'];
    delete req.headers['if-modified-since'];
    delete req.headers['if-match'];
    delete req.headers['if-unmodified-since'];

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');

    await ensureDatabaseSchema();
    next();
  } catch (err) {
    next(err);
  }
});

// Configure upload storage directory safely (supports read-only serverless filesystems like Vercel)
function resolveUploadsDir(): string {
  const preferredDir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'tnpsc-uploads', 'textbooks')
    : path.resolve(__dirname, '../../uploads/textbooks');

  try {
    if (!fs.existsSync(preferredDir)) {
      fs.mkdirSync(preferredDir, { recursive: true });
    }
    return preferredDir;
  } catch {
    const fallbackDir = path.join(os.tmpdir(), 'tnpsc-uploads', 'textbooks');
    try {
      if (!fs.existsSync(fallbackDir)) {
        fs.mkdirSync(fallbackDir, { recursive: true });
      }
    } catch {
      // Ignore directory creation errors at startup; handled on upload
    }
    return fallbackDir;
  }
}

const UPLOADS_DIR = resolveUploadsDir();

// Multer disk storage configuration
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = resolveUploadsDir();
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const timestamp = Date.now();
    const cleanOriginalName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `tb_${timestamp}_${cleanOriginalName}`);
  },
});

// File filter: strict PDF validation
const fileFilter = (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const isPdf =
    file.mimetype === 'application/pdf' ||
    path.extname(file.originalname).toLowerCase() === '.pdf';

  if (isPdf) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type: Only PDF documents (.pdf) are allowed.'));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100 MB max file size
  },
});

// Multer middleware wrapper with proper HTTP status classification (413 for size limit, 400 for validation)
function handlePdfUpload(req: Request, res: Response, next: NextFunction) {
  upload.single('pdf')(req, res, (err: any) => {
    if (!err) {
      return next();
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          status: 'error',
          message: 'Payload Too Large (413): PDF file exceeds the 100 MB application upload limit.',
        });
      }
      return res.status(400).json({
        status: 'error',
        message: `Bad Request (400): ${err.message}`,
      });
    }
    return res.status(400).json({
      status: 'error',
      message: err.message || 'Bad Request (400): Invalid PDF file upload.',
    });
  });
}

/**
 * Normalizes Group names to standard identifiers (group1, group2, group4)
 */
function normalizeGroupId(val: string): string {
  const clean = String(val || '').trim().toLowerCase();
  if (clean.includes('group 1') || clean === 'group1') return 'group1';
  if (clean.includes('group 2') || clean.includes('group2') || clean.includes('2a')) return 'group2';
  if (clean.includes('group 4') || clean === 'group4' || clean.includes('vao')) return 'group4';
  return clean || 'group1';
}

/**
 * Normalizes Standard (6 to 12)
 */
function normalizeStandard(val: any): number {
  if (typeof val === 'number') return val;
  const match = String(val || '').match(/(\d{1,2})/);
  if (match) {
    const parsed = parseInt(match[1], 10);
    if (parsed >= 6 && parsed <= 12) return parsed;
  }
  return 6;
}

/**
 * Shared handler for POST /api/textbooks/upload and PUT /api/textbooks/:id
 */
async function handleUploadOrReplaceTextbook(req: Request, res: Response) {
  let uploadedFilePath: string | null = null;
  try {
    if (!req.file) {
      return res.status(400).json({ status: 'error', message: 'No PDF file uploaded.' });
    }

    uploadedFilePath = req.file.path;

    const {
      group,
      groupId,
      standard = 6,
      subject,
      medium = 'English',
      term = 'Full Year',
      bookName,
      replace = false,
      replaceId,
      unit,
      lesson,
    } = req.body;

    if (!subject || !String(subject).trim()) {
      if (fs.existsSync(uploadedFilePath)) fs.unlinkSync(uploadedFilePath);
      return res.status(400).json({ status: 'error', message: 'Subject is required.' });
    }

    const cleanGroupId = normalizeGroupId(group || groupId || 'group1');
    const parsedStandard = normalizeStandard(standard);
    const cleanSubject = String(subject).trim();
    const cleanMedium = String(medium).trim().toLowerCase() === 'tamil' ? 'Tamil' : 'English';
    const cleanTerm = term && String(term).trim() ? String(term).trim() : 'Full Year';
    const parsedUnit = unit != null && String(unit).trim() !== '' ? parseInt(String(unit), 10) : null;
    const cleanLesson = lesson && String(lesson).trim() ? String(lesson).trim() : null;
    const cleanBookName = (bookName && String(bookName).trim())
      ? String(bookName).trim()
      : generateSamacheerBookName({
          standard: parsedStandard,
          subject: cleanSubject,
          medium: cleanMedium,
          term: cleanTerm,
        });

    if (!cleanBookName) {
      if (fs.existsSync(uploadedFilePath)) fs.unlinkSync(uploadedFilePath);
      return res.status(400).json({ status: 'error', message: 'Book Name could not be generated or validated.' });
    }
    const fileSize = req.file.size;

    const targetReplaceId = req.params.id
      ? parseInt(req.params.id, 10)
      : replaceId
        ? parseInt(String(replaceId), 10)
        : NaN;
    const hasValidReplaceId = !isNaN(targetReplaceId) && targetReplaceId > 0;
    const shouldReplace =
      String(replace).toLowerCase() === 'true' ||
      replace === true ||
      hasValidReplaceId ||
      req.method === 'PUT';

    // 1. Check if replacing a specific textbook by ID
    let existingRecord: { id: number; file_path: string; status: string } | null = null;
    if (hasValidReplaceId) {
      const idRes = await pool.query(
        `SELECT id, file_path, status FROM textbooks WHERE id = $1`,
        [targetReplaceId]
      );
      if (idRes.rows.length > 0) {
        existingRecord = idRes.rows[0];
      }
    }

    // 2. Duplicate check: group_id, standard, subject, medium, term, book_name
    const duplicateRes = await pool.query(
      `SELECT id, file_path, status FROM textbooks 
       WHERE group_id = $1 AND standard = $2 AND LOWER(subject) = LOWER($3) 
         AND medium = $4 AND term = $5 AND LOWER(book_name) = LOWER($6)`,
      [cleanGroupId, parsedStandard, cleanSubject, cleanMedium, cleanTerm, cleanBookName]
    );
    const duplicateSpecRecord = duplicateRes.rows[0] || null;

    if (!existingRecord && duplicateSpecRecord) {
      existingRecord = duplicateSpecRecord;
    }

    let textbookId: number;

    let effectiveFilePath = uploadedFilePath;
    let googleDriveFileId: string | null = null;
    let driveFolderId: string | null = null;
    const pdfFileName = cleanBookName.toLowerCase().endsWith('.pdf') ? cleanBookName : `${cleanBookName}.pdf`;

    try {
      const storedTokens = await getStoredTokens();
      if (storedTokens?.refreshToken) {
        const uploadedDrive = await uploadFileToDrive({
          filePath: uploadedFilePath,
          fileName: pdfFileName,
          mimeType: 'application/pdf',
        });
        googleDriveFileId = uploadedDrive.id;
        driveFolderId = uploadedDrive.folderId;
        effectiveFilePath = `gdrive://${uploadedDrive.id}`;
      }
    } catch (driveErr: any) {
      console.error('[Textbooks Upload] Google Drive upload failed:', driveErr.message);
      if (process.env.VERCEL) {
        if (fs.existsSync(uploadedFilePath)) {
          try { fs.unlinkSync(uploadedFilePath); } catch {}
        }
        return res.status(502).json({
          status: 'error',
          message: `Google Drive upload failed: ${driveErr.message}`,
        });
      }
    }

    if (existingRecord) {
      if (!shouldReplace) {
        // Clean up newly uploaded file to avoid orphaned files on disk
        if (fs.existsSync(uploadedFilePath)) {
          fs.unlinkSync(uploadedFilePath);
        }
        return res.status(409).json({
          status: 'error',
          message: `A textbook with this specification already exists (ID: ${existingRecord.id}, "${cleanBookName}"). To overwrite it, confirm replace.`,
          existingId: existingRecord.id,
        });
      }

      // If replacing by ID and the updated metadata also collides with a different row, remove the colliding duplicate
      if (duplicateSpecRecord && duplicateSpecRecord.id !== existingRecord.id) {
        if (duplicateSpecRecord.file_path && fs.existsSync(duplicateSpecRecord.file_path)) {
          try {
            fs.unlinkSync(duplicateSpecRecord.file_path);
          } catch {}
        }
        await pool.query(`DELETE FROM textbooks WHERE id = $1`, [duplicateSpecRecord.id]);
      }

      // Remove old file from disk before updating
      if (
        existingRecord.file_path &&
        existingRecord.file_path !== uploadedFilePath &&
        fs.existsSync(existingRecord.file_path)
      ) {
        try {
          fs.unlinkSync(existingRecord.file_path);
        } catch {}
      }

      const updateRes = await pool.query(
        `UPDATE textbooks 
         SET group_id = $1,
             standard = $2,
             subject = $3,
             medium = $4,
             term = $5,
             book_name = $6,
             file_path = $7,
             file_size = $8,
             google_drive_file_id = COALESCE($9, google_drive_file_id),
             unit = COALESCE($10, unit),
             lesson = COALESCE($11, lesson),
             status = 'uploaded',
             error_message = NULL,
             updated_at = CURRENT_TIMESTAMP 
         WHERE id = $12 
         RETURNING *`,
        [
          cleanGroupId,
          parsedStandard,
          cleanSubject,
          cleanMedium,
          cleanTerm,
          cleanBookName,
          effectiveFilePath,
          fileSize,
          googleDriveFileId,
          isNaN(Number(parsedUnit)) ? null : parsedUnit,
          cleanLesson,
          existingRecord.id,
        ]
      );
      textbookId = updateRes.rows[0].id;
    } else {
      // Insert new textbook
      const insertRes = await pool.query(
        `INSERT INTO textbooks (group_id, standard, subject, medium, term, book_name, file_path, file_size, google_drive_file_id, unit, lesson, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'uploaded')
         RETURNING *`,
        [
          cleanGroupId,
          parsedStandard,
          cleanSubject,
          cleanMedium,
          cleanTerm,
          cleanBookName,
          effectiveFilePath,
          fileSize,
          googleDriveFileId,
          isNaN(Number(parsedUnit)) ? null : parsedUnit,
          cleanLesson,
        ]
      );
      textbookId = insertRes.rows[0].id;
    }

    // Sync to google_drive_materials when uploaded to Google Drive
    if (googleDriveFileId) {
      await pool.query(
        `INSERT INTO google_drive_materials (
           file_name, original_file_name, mime_type, file_size,
           google_drive_file_id, google_drive_folder_id,
           tnpsc_group, subject, standard, medium, term, unit, lesson,
           upload_status, sync_status, uploaded_by
         ) VALUES ($1, $2, 'application/pdf', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'completed', 'ACTIVE', 'textbook-upload')
         ON CONFLICT (google_drive_file_id) DO UPDATE SET
           file_name = EXCLUDED.file_name,
           file_size = EXCLUDED.file_size,
           tnpsc_group = EXCLUDED.tnpsc_group,
           subject = EXCLUDED.subject,
           standard = EXCLUDED.standard,
           medium = EXCLUDED.medium,
           term = EXCLUDED.term,
           unit = COALESCE(EXCLUDED.unit, google_drive_materials.unit),
           lesson = COALESCE(EXCLUDED.lesson, google_drive_materials.lesson),
           upload_status = 'completed',
           sync_status = 'ACTIVE',
           updated_at = CURRENT_TIMESTAMP`,
        [
          pdfFileName,
          req.file.originalname || pdfFileName,
          fileSize,
          googleDriveFileId,
          driveFolderId,
          cleanGroupId,
          cleanSubject,
          parsedStandard,
          cleanMedium,
          cleanTerm,
          isNaN(Number(parsedUnit)) ? 1 : parsedUnit,
          cleanLesson,
        ]
      );
    }

    // Await PDF extraction locally; on Vercel run bounded extraction or skip temp cleanup until done
    if (!process.env.VERCEL) {
      await processTextbookPdf({
        textbookId,
        filePath: fs.existsSync(uploadedFilePath) ? uploadedFilePath : effectiveFilePath,
        groupId: cleanGroupId,
        standard: parsedStandard,
        subject: cleanSubject,
        medium: cleanMedium,
        term: cleanTerm,
      });
    } else if (googleDriveFileId) {
      await processAutomaticPdfExtraction({
        textbookId,
        maxDurationMs: 6500,
        pageLimit: 5,
      }).catch((e: any) => console.warn('[Textbooks Upload] Bounded extraction notice:', e.message));
    }

    if (googleDriveFileId && fs.existsSync(uploadedFilePath)) {
      try { fs.unlinkSync(uploadedFilePath); } catch {}
    }

    const finalRes = await pool.query(
      `SELECT status, page_count, error_message, file_size FROM textbooks WHERE id = $1`,
      [textbookId]
    );
    const finalRow = finalRes.rows[0] || {
      status: 'completed',
      page_count: 0,
      error_message: null,
      file_size: fileSize,
    };

    if (finalRow.status === 'failed') {
      return res.status(422).json({
        status: 'error',
        message: finalRow.error_message || 'PDF uploaded, but text extraction and indexing failed.',
        data: {
          id: textbookId,
          groupId: cleanGroupId,
          standard: parsedStandard,
          subject: cleanSubject,
          medium: cleanMedium,
          term: cleanTerm,
          bookName: cleanBookName,
          fileSize: Number(finalRow.file_size || fileSize),
          pageCount: finalRow.page_count || 0,
          status: finalRow.status,
          errorMessage: finalRow.error_message,
        },
      });
    }

    return res.status(201).json({
      status: 'success',
      message:
        finalRow.status === 'completed'
          ? `Textbook uploaded and indexed successfully (${finalRow.page_count || 0} pages).`
          : 'Textbook uploaded and processing started.',
      data: {
        id: textbookId,
        groupId: cleanGroupId,
        standard: parsedStandard,
        subject: cleanSubject,
        medium: cleanMedium,
        term: cleanTerm,
        bookName: cleanBookName,
        fileSize: Number(finalRow.file_size || fileSize),
        pageCount: finalRow.page_count || 0,
        status: finalRow.status,
        errorMessage: finalRow.error_message,
      },
    });
  } catch (error: any) {
    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      try {
        fs.unlinkSync(uploadedFilePath);
      } catch {}
    }
    console.error('[Textbooks Route] Upload error:', error);
    return res.status(500).json({
      status: 'error',
      message: error.message || 'Failed to upload textbook.',
    });
  }
}

/**
 * POST /api/textbooks/upload (Protected Admin)
 * Uploads textbook PDF, records metadata, prevents duplicates, starts async processing.
 */
router.post('/upload', requireAdminAuth, fileUploadLimiter, handlePdfUpload, handleUploadOrReplaceTextbook);

/**
 * PUT /api/textbooks/:id (Protected Admin)
 * Replaces an existing textbook PDF by ID and re-indexes it.
 */
router.put('/:id', requireAdminAuth, handlePdfUpload, handleUploadOrReplaceTextbook);

/**
 * GET /api/textbooks/catalog (Public / Admin)
 * Returns the authoritative Samacheer Kalvi Classes 6–12 catalogue with groups, standards, subjects, mediums and terms.
 */
router.get('/catalog', (_req: Request, res: Response) => {
  return res.status(200).json({
    status: 'success',
    data: {
      groups: TNPSC_GROUPS_LIST,
      standards: STANDARDS_LIST,
      catalog: SAMACHEER_CATALOG,
    },
  });
});

/**
 * GET /api/textbooks (Public / Admin)
 * Returns list of textbooks with filters.
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const { group, groupId, standard, subject, medium, status, search } = req.query;
    const effectiveGroup = group || groupId;

    const [driveIdentity, driveSummary] = await Promise.all([
      getConnectedDriveAccountIdentity().catch(() => ({
        connected: false,
        driveApiVerified: false,
        folderAccessible: false,
        accountEmail: null,
        accountId: null,
        connectionStatus: 'NOT_CONNECTED' as const,
      })),
      getDriveConnectionSummary().catch(() => null),
    ]);
    const isDriveConnected = Boolean(
      driveIdentity.connected &&
        driveIdentity.driveApiVerified &&
        driveSummary?.driveApiVerified &&
        driveIdentity.accountEmail
    );
    const connectedEmail = driveIdentity.accountEmail || '';

    if (!isDriveConnected) {
      return res.status(200).json({
        status: 'success',
        driveConnected: false,
        driveApiVerified: false,
        countsVisible: false,
        connectionState: driveSummary?.oauthStatus || 'DISCONNECTED',
        connectedAccountEmail: null,
        disconnectedMessage:
          driveSummary?.disconnectedMessage ||
          'Connect your Google Drive account to view and manage your PDF textbooks.',
        metrics: {
          totalTextbooks: 0,
          stagingCount: 0,
          publishedCount: 0,
          classesCovered: 0,
          countsVisible: false,
          driveConnected: false,
          driveApiVerified: false,
          connectedAccountEmail: null,
          disconnectedMessage:
            driveSummary?.disconnectedMessage ||
            'Connect your Google Drive account to view and manage your PDF textbooks.',
          verifiedCounts: {
            actualDrivePdfCount: 0,
            validMetadataCount: 0,
            pendingReviewCount: 0,
            publishedCount: 0,
            duplicateFilesCount: 0,
            missingDriveFilesCount: 0,
            invalidPdfCount: 0,
            standardsCoveredCount: 0,
          },
          cachedMetadata: null,
        },
        data: [],
      });
    }

    const conditions: string[] = ['deleted_at IS NULL'];
    const values: any[] = [];
    let pIdx = 1;

    if (isDriveConnected) {
      conditions.push(
        `(google_drive_file_id IS NULL OR (LOWER(COALESCE(drive_account_email, '')) = LOWER($${pIdx++}) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false))`
      );
      values.push(connectedEmail);
    } else {
      // Never serve Drive-backed cached records as live textbooks when Google Drive is disconnected
      conditions.push(`google_drive_file_id IS NULL`);
    }

    if (effectiveGroup && typeof effectiveGroup === 'string' && effectiveGroup !== 'all') {
      conditions.push(`group_id = $${pIdx++}`);
      values.push(normalizeGroupId(effectiveGroup));
    }

    if (standard && typeof standard === 'string' && standard !== 'all') {
      conditions.push(`standard = $${pIdx++}`);
      values.push(normalizeStandard(standard));
    }

    if (subject && typeof subject === 'string' && subject !== 'all' && subject.trim() !== '') {
      conditions.push(`LOWER(subject) = LOWER($${pIdx++})`);
      values.push(subject.trim());
    }

    if (medium && typeof medium === 'string' && medium !== 'all') {
      conditions.push(`LOWER(medium) = LOWER($${pIdx++})`);
      values.push(medium.trim());
    }

    if (status && typeof status === 'string' && status !== 'all') {
      conditions.push(`status = $${pIdx++}`);
      values.push(status.trim());
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      conditions.push(`(LOWER(book_name) LIKE $${pIdx} OR LOWER(subject) LIKE $${pIdx})`);
      values.push(`%${search.trim().toLowerCase()}%`);
      pIdx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const query = `
      SELECT id, group_id, standard, subject, medium, term, unit, lesson, book_name, file_size, page_count, status, error_message,
             pdf_type, total_pages, native_pages, ocr_pages, failed_pages, completion_percentage,
             extraction_status, extraction_method, extracted_at, google_drive_file_id, file_path,
             publication_status, review_status, drive_available, drive_account_email,
             indexed_pages, indexing_status, indexed_lessons_count, last_indexed_at, created_at, updated_at
      FROM textbooks
      ${whereClause}
      ORDER BY standard ASC, subject ASC, id DESC
    `;

    const result = await pool.query(query, values);

    // Separated verified metrics (scoped strictly to connected Drive account; never counts unavailable/cached Drive rows when disconnected)
    const metricsResult = await pool.query(
      `
      SELECT
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (
              google_drive_file_id IS NULL
              OR ($1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)
            )
        )::int AS total_count,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (
              (google_drive_file_id IS NOT NULL AND $1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false AND UPPER(COALESCE(publication_status, 'PENDING_REVIEW')) IN ('PENDING_REVIEW', 'UNPUBLISHED'))
              OR (google_drive_file_id IS NULL AND status IN ('uploaded', 'processing', 'staging'))
            )
        )::int AS staging_count,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (
              (google_drive_file_id IS NOT NULL AND $1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false AND UPPER(COALESCE(publication_status, '')) = 'PUBLISHED')
              OR (google_drive_file_id IS NULL AND status IN ('completed', 'published'))
            )
        )::int AS published_count,
        COUNT(DISTINCT standard) FILTER (
          WHERE deleted_at IS NULL
            AND (
              google_drive_file_id IS NULL
              OR ($1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)
            )
        )::int AS standards_count
      FROM textbooks
      `,
      [isDriveConnected, connectedEmail]
    );
    const metricsRow = metricsResult.rows[0] || {};
    const vc = driveSummary?.verifiedCounts;
    const metrics = {
      totalTextbooks: isDriveConnected
        ? vc?.actualDrivePdfCount && vc.actualDrivePdfCount > 0
          ? vc.actualDrivePdfCount
          : parseInt(metricsRow?.total_count || '0', 10)
        : parseInt(metricsRow?.total_count || '0', 10),
      stagingCount: parseInt(metricsRow?.staging_count || '0', 10),
      publishedCount: parseInt(metricsRow?.published_count || '0', 10),
      classesCovered: parseInt(metricsRow?.standards_count || '0', 10),
      driveConnected: isDriveConnected,
      connectedAccountEmail: isDriveConnected ? connectedEmail : null,
      disconnectedMessage: isDriveConnected
        ? null
        : 'Google Drive Not Connected – Connect your account to load actual textbook data.',
      verifiedCounts: vc || {
        actualDrivePdfCount: 0,
        validMetadataCount: 0,
        pendingReviewCount: 0,
        publishedCount: 0,
        duplicateFilesCount: 0,
        missingDriveFilesCount: 0,
        invalidPdfCount: 0,
        standardsCoveredCount: 0,
      },
      cachedMetadata: driveSummary?.cachedMetadata || null,
    };

    return res.status(200).json({
      status: 'success',
      driveConnected: isDriveConnected,
      connectedAccountEmail: isDriveConnected ? connectedEmail : null,
      disconnectedMessage: metrics.disconnectedMessage,
      count: result.rows.length,
      metrics,
      data: result.rows.map((r) => ({
        id: r.id,
        groupId: r.group_id,
        standard: r.standard,
        subject: r.subject,
        medium: r.medium,
        term: r.term,
        bookName: r.book_name,
        fileSize: Number(r.file_size),
        pageCount: r.page_count,
        status: r.status,
        errorMessage: r.error_message,
        pdfType: r.pdf_type || 'UNKNOWN',
        totalPages: r.total_pages || r.page_count || 0,
        nativePages: r.native_pages || 0,
        ocrPages: r.ocr_pages || 0,
        failedPages: r.failed_pages || 0,
        completionPercentage: r.completion_percentage !== null ? Number(r.completion_percentage) : (r.extraction_status === 'COMPLETED' || r.status === 'completed' ? 100 : 0),
        extractionStatus: r.extraction_status || (r.status === 'completed' && (r.total_pages > 0 || r.page_count > 0) ? 'COMPLETED' : 'PENDING'),
        extractionMethod: r.extraction_method,
        extractedAt: r.extracted_at,
        indexedPages: Number(r.indexed_pages || 0),
        indexingStatus: r.indexing_status || 'PENDING',
        indexedLessonsCount: Number(r.indexed_lessons_count || 0),
        lastIndexedAt: r.last_indexed_at || null,
        googleDriveFileId: r.google_drive_file_id || (String(r.file_path || '').startsWith('gdrive://') ? String(r.file_path).replace('gdrive://', '').trim() : null),
        unit: r.unit ?? null,
        lesson: r.lesson || null,
        viewUrl: `/api/textbooks/${r.id}/view`,
        downloadUrl: `/api/textbooks/${r.id}/download`,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  } catch (error: any) {
    console.error('[Textbooks Route] List error:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to retrieve textbooks.' });
  }
});

/**
 * GET /api/textbooks/search-content (Public / Admin)
 * RAG search for textbook content pages based on syllabus parameters.
 */
router.get('/search-content', requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const { group, standard, subject, medium, term, unitId, lessonTitle, topic, textbookId } = req.query;

    const parsedStandard = normalizeStandard(standard);
    const parsedUnitId = unitId ? parseInt(String(unitId), 10) : undefined;
    const parsedTextbookId = textbookId ? parseInt(String(textbookId), 10) : undefined;

    const result = await retrieveRelevantTextbookContent({
      groupId: group ? normalizeGroupId(String(group)) : undefined,
      standard: parsedStandard,
      subject: String(subject || ''),
      medium: medium ? String(medium) : 'English',
      term: term ? String(term) : undefined,
      unitId: isNaN(Number(parsedUnitId)) ? undefined : parsedUnitId,
      lessonTitle: lessonTitle ? String(lessonTitle) : undefined,
      topic: topic ? String(topic) : undefined,
      textbookId: isNaN(Number(parsedTextbookId)) ? undefined : parsedTextbookId,
    });

    return res.status(200).json({
      status: 'success',
      data: result,
    });
  } catch (error: any) {
    console.error('[Textbooks Route] Search content error:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to retrieve textbook content.' });
  }
});

/**
 * GET /api/textbooks/metrics (Public / Admin)
 * Returns live HUD metrics for Textbook Management.
 */
router.get('/metrics', async (_req: Request, res: Response) => {
  try {
    const [driveIdentity, driveSummary] = await Promise.all([
      getConnectedDriveAccountIdentity().catch(() => ({
        connected: false,
        driveApiVerified: false,
        folderAccessible: false,
        accountEmail: null,
        accountId: null,
        connectionStatus: 'NOT_CONNECTED' as const,
      })),
      getDriveConnectionSummary().catch(() => null),
    ]);
    const isDriveConnected = Boolean(
      driveIdentity.connected &&
        driveIdentity.driveApiVerified &&
        driveSummary?.driveApiVerified &&
        driveIdentity.accountEmail
    );
    const connectedEmail = driveIdentity.accountEmail || '';

    if (!isDriveConnected) {
      return res.status(200).json({
        status: 'success',
        driveConnected: false,
        driveApiVerified: false,
        countsVisible: false,
        connectionState: driveSummary?.oauthStatus || 'DISCONNECTED',
        connectedAccountEmail: null,
        disconnectedMessage:
          driveSummary?.disconnectedMessage ||
          'Connect your Google Drive account to view and manage your PDF textbooks.',
        metrics: {
          totalTextbooks: 0,
          stagingCount: 0,
          publishedCount: 0,
          classesCovered: 0,
          countsVisible: false,
          driveConnected: false,
          driveApiVerified: false,
          connectedAccountEmail: null,
          disconnectedMessage:
            driveSummary?.disconnectedMessage ||
            'Connect your Google Drive account to view and manage your PDF textbooks.',
          verifiedCounts: {
            actualDrivePdfCount: 0,
            validMetadataCount: 0,
            pendingReviewCount: 0,
            publishedCount: 0,
            duplicateFilesCount: 0,
            missingDriveFilesCount: 0,
            invalidPdfCount: 0,
            standardsCoveredCount: 0,
          },
          cachedMetadata: null,
        },
      });
    }

    const metricsResult = await pool.query(
      `
      SELECT
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (
              google_drive_file_id IS NULL
              OR ($1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)
            )
        )::int AS total_count,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (
              (google_drive_file_id IS NOT NULL AND $1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false AND UPPER(COALESCE(publication_status, 'PENDING_REVIEW')) IN ('PENDING_REVIEW', 'UNPUBLISHED'))
              OR (google_drive_file_id IS NULL AND status IN ('uploaded', 'processing', 'staging'))
            )
        )::int AS staging_count,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (
              (google_drive_file_id IS NOT NULL AND $1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false AND UPPER(COALESCE(publication_status, '')) = 'PUBLISHED')
              OR (google_drive_file_id IS NULL AND status IN ('completed', 'published'))
            )
        )::int AS published_count,
        COUNT(DISTINCT standard) FILTER (
          WHERE deleted_at IS NULL
            AND (
              google_drive_file_id IS NULL
              OR ($1::boolean = true AND LOWER(COALESCE(drive_account_email, '')) = LOWER($2) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)
            )
        )::int AS standards_count
      FROM textbooks
      `,
      [isDriveConnected, connectedEmail]
    );
    const metricsRow = metricsResult.rows[0] || {};
    const vc = driveSummary?.verifiedCounts;
    return res.status(200).json({
      status: 'success',
      driveConnected: isDriveConnected,
      connectedAccountEmail: isDriveConnected ? connectedEmail : null,
      disconnectedMessage: isDriveConnected
        ? null
        : 'Google Drive Not Connected – Connect your account to load actual textbook data.',
      metrics: {
        totalTextbooks: isDriveConnected
          ? vc?.actualDrivePdfCount && vc.actualDrivePdfCount > 0
            ? vc.actualDrivePdfCount
            : parseInt(metricsRow?.total_count || '0', 10)
          : parseInt(metricsRow?.total_count || '0', 10),
        stagingCount: parseInt(metricsRow?.staging_count || '0', 10),
        publishedCount: parseInt(metricsRow?.published_count || '0', 10),
        classesCovered: parseInt(metricsRow?.standards_count || '0', 10),
        driveConnected: isDriveConnected,
        connectedAccountEmail: isDriveConnected ? connectedEmail : null,
        disconnectedMessage: isDriveConnected
          ? null
          : 'Google Drive Not Connected – Connect your account to load actual textbook data.',
        verifiedCounts: vc || {
          actualDrivePdfCount: 0,
          validMetadataCount: 0,
          pendingReviewCount: 0,
          publishedCount: 0,
          duplicateFilesCount: 0,
          missingDriveFilesCount: 0,
          invalidPdfCount: 0,
          standardsCoveredCount: 0,
        },
        cachedMetadata: driveSummary?.cachedMetadata || null,
      },
    });
  } catch (error: any) {
    console.error('[Textbooks Route] Metrics error:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to retrieve textbook metrics.' });
  }
});

/**
 * GET /api/textbooks/mcq-candidates (Public / Admin)
 * Maps a syllabus unit to real textbooks / Google Drive materials and returns
 * separate term and volume levels derived from stored metadata.
 */
router.get('/mcq-candidates', async (req: Request, res: Response) => {
  try {
    const groupId = normalizeGroupId(String(req.query.group || req.query.groupId || 'group4'));
    const subject = String(req.query.subject || '').trim();
    const standard = normalizeStandard(req.query.standard);
    const unitId = parseInt(String(req.query.unitId || req.query.unit || ''), 10);

    if (!subject) {
      return res.status(400).json({ status: 'error', message: 'subject is required.' });
    }
    if (!Number.isFinite(unitId) || unitId < 1) {
      return res.status(400).json({ status: 'error', message: 'unitId is required.' });
    }

    const data = await getMcqTextbookCandidates({ groupId, subject, standard, unitId });
    return res.status(200).json({
      status: 'success',
      data: { groupId, subject, standard, unitId, ...data },
    });
  } catch (error: any) {
    console.error('[Textbooks Route] MCQ candidates error:', error);
    return res.status(400).json({ status: 'error', message: error.message || 'Failed to map textbooks.' });
  }
});

/**
 * GET /api/textbooks/mcq-lessons (Public / Admin)
 * Returns processed lesson metadata for one selected textbook/term/volume.
 */
router.get('/mcq-lessons', async (req: Request, res: Response) => {
  try {
    const groupId = normalizeGroupId(String(req.query.group || req.query.groupId || 'group4'));
    const subject = String(req.query.subject || '').trim();
    const standard = normalizeStandard(req.query.standard);
    const unitId = parseInt(String(req.query.unitId || req.query.unit || ''), 10);
    const textbookId = req.query.textbookId ? parseInt(String(req.query.textbookId), 10) : undefined;
    const materialId = req.query.materialId ? parseInt(String(req.query.materialId), 10) : undefined;
    const gdriveFileId = req.query.gdriveFileId ? String(req.query.gdriveFileId).trim() : undefined;
    const term = req.query.term ? String(req.query.term).trim() : undefined;
    const volume = req.query.volume ? String(req.query.volume).trim() : undefined;

    if (!subject || !Number.isFinite(unitId) || unitId < 1) {
      return res.status(400).json({ status: 'error', message: 'subject and unitId are required.' });
    }
    if (!textbookId && !materialId && !gdriveFileId) {
      return res.status(400).json({ status: 'error', message: 'A textbook or Drive material must be selected.' });
    }

    const data = await getMcqLessons({
      groupId,
      subject,
      standard,
      unitId,
      textbookId,
      materialId,
      gdriveFileId,
      term,
      volume,
    });

    return res.status(200).json({
      status: 'success',
      data: {
        ...data,
        message: data.lessons.length === 0
          ? 'No processed lessons were found for this textbook. Upload/process the PDF and try again.'
          : null,
      },
    });
  } catch (error: any) {
    console.error('[Textbooks Route] MCQ lessons error:', error);
    return res.status(400).json({ status: 'error', message: error.message || 'Failed to load lessons.' });
  }
});

/**
 * =========================================================================
 * GLOBAL TEXTBOOK INDEXING CONTROL CENTER ENDPOINTS (Standards 6–12)
 * =========================================================================
 */

/**
 * GET /api/textbooks/indexing/overview (Protected Admin)
 * Live metrics across all textbooks, PDFs, pages, syllabus lessons, and recent jobs.
 */
router.get('/indexing/overview', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const overview = await getIndexingControlCenterOverview();
    return res.status(200).json({ status: 'success', data: overview });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Overview error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to load indexing overview.' });
  }
});

/**
 * GET /api/textbooks/indexing/errors (Protected Admin)
 * Returns detailed failed page logs and any textbooks with incomplete indexing.
 */
router.get('/indexing/errors', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const [failedPages, incompleteTextbooks] = await Promise.all([
      getFailedExtractionPages(),
      pool.query(`
        SELECT t.id, t.standard, t.subject, t.medium, t.term, t.book_name, t.status,
               t.page_count, t.indexed_pages, t.indexing_status, t.failed_pages, t.error_message
        FROM textbooks t
        WHERE COALESCE(t.indexing_status, 'PENDING') <> 'COMPLETED'
           OR COALESCE(t.failed_pages, 0) > 0
           OR COALESCE(t.indexed_pages, 0) = 0
        ORDER BY t.standard ASC, t.id ASC
      `),
    ]);
    return res.status(200).json({
      status: 'success',
      data: {
        failedPages,
        incompleteTextbooks: incompleteTextbooks.rows,
      },
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Errors fetch error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to load error logs.' });
  }
});

/**
 * POST /api/textbooks/indexing/scan-all (Protected Admin)
 * Scans all textbooks and returns fresh live overview & verification status.
 */
router.post('/indexing/scan-all', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const [overview, verification] = await Promise.all([
      getIndexingControlCenterOverview(),
      verifyAllTextbooksIntegrity(),
    ]);
    return res.status(200).json({
      status: 'success',
      message: `Scanned ${overview.totalTextbooks} textbooks (${overview.totalPages} pages, ${overview.indexedPages} indexed, ${overview.failedPages} failed).`,
      data: { overview, verification },
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Scan error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Scan failed.' });
  }
});

/**
 * POST /api/textbooks/indexing/index-all (Protected Admin)
 * Chunked, resumable indexing of extracted pages across Standards 6–12.
 */
router.post('/indexing/index-all', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = await runChunkedIndexingBatch({
      cursorTextbookId: body.cursorTextbookId ? Number(body.cursorTextbookId) : 0,
      batchSize: body.batchSize ? Number(body.batchSize) : 10,
      standard: body.standard && body.standard !== 'all' ? Number(body.standard) : undefined,
      medium: body.medium && body.medium !== 'all' ? String(body.medium) : undefined,
      onlyIncomplete: Boolean(body.onlyIncomplete),
      jobId: body.jobId ? String(body.jobId) : undefined,
    });
    return res.status(200).json({
      status: 'success',
      message: result.hasMore
        ? `Indexed ${result.succeeded}/${result.processed} textbooks (${result.remaining} remaining)...`
        : `Completed indexing batch: ${result.succeeded} succeeded, ${result.failed} failed.`,
      data: result,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Index-all error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Indexing batch failed.' });
  }
});

/**
 * POST /api/textbooks/indexing/repair-mappings (Protected Admin)
 * Repairs missing syllabus_lessons <-> textbook page mappings in bounded chunks.
 */
router.post('/indexing/repair-mappings', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = await runChunkedIndexingBatch({
      cursorTextbookId: body.cursorTextbookId ? Number(body.cursorTextbookId) : 0,
      batchSize: body.batchSize ? Number(body.batchSize) : 12,
      standard: body.standard && body.standard !== 'all' ? Number(body.standard) : undefined,
      medium: body.medium && body.medium !== 'all' ? String(body.medium) : undefined,
      onlyIncomplete: false,
      jobId: body.jobId ? String(body.jobId) : undefined,
    });
    const totalMapped = result.results.reduce((acc, r) => acc + r.mappedSyllabusLessons, 0);
    return res.status(200).json({
      status: 'success',
      message: result.hasMore
        ? `Repaired mappings for ${result.succeeded} textbooks (${totalMapped} lessons linked, ${result.remaining} remaining)...`
        : `Mapping repair completed: ${result.succeeded} textbooks processed (${totalMapped} lessons linked).`,
      data: result,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Repair mappings error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Mapping repair failed.' });
  }
});

/**
 * POST /api/textbooks/indexing/extract-missing (Protected Admin)
 * Triggers bounded extraction for any pending/unextracted PDFs.
 */
router.post('/indexing/extract-missing', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const summary = await extractAllPendingMaterials({
      limit: req.body?.limit ? Number(req.body.limit) : 1,
    });
    return res.status(200).json({
      status: 'success',
      message: summary.hasMore
        ? `Extracted slice (${summary.remaining} PDFs remaining).`
        : `Extraction check complete: ${summary.succeeded}/${summary.processed} processed.`,
      data: summary,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Extract missing error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Extract missing failed.' });
  }
});

/**
 * POST /api/textbooks/indexing/retry-failed (Protected Admin)
 * Retries all failed pages across all textbooks.
 */
router.post('/indexing/retry-failed', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const result = await retryAllFailedPages();
    return res.status(200).json({
      status: 'success',
      message: `Retried failed pages across ${result.materialsRetried} PDF(s): ${result.recoveredPages} recovered, ${result.remainingFailedPages} remaining failed.`,
      data: result,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Retry failed error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Retry failed pages error.' });
  }
});

/**
 * POST /api/textbooks/indexing/resume-jobs (Protected Admin)
 * Resumes the most recent interrupted indexing job from its saved cursor.
 */
router.post('/indexing/resume-jobs', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const lastJob = await pool.query(
      `SELECT job_id, cursor_textbook_id, filters
       FROM textbook_indexing_jobs
       WHERE status IN ('PROCESSING', 'PENDING', 'PARTIALLY_COMPLETED')
       ORDER BY updated_at DESC
       LIMIT 1`
    );
    const cursor = lastJob.rows[0]?.cursor_textbook_id ? Number(lastJob.rows[0].cursor_textbook_id) : 0;
    const jobId = lastJob.rows[0]?.job_id || undefined;
    const result = await runChunkedIndexingBatch({
      cursorTextbookId: cursor,
      batchSize: 10,
      onlyIncomplete: cursor === 0,
      jobId,
    });
    return res.status(200).json({
      status: 'success',
      message: result.processed === 0
        ? 'No interrupted or incomplete indexing jobs remain.'
        : result.hasMore
        ? `Resumed job ${result.jobId}: processed ${result.processed} textbooks (${result.remaining} remaining).`
        : `Resumed job ${result.jobId}: completed all remaining textbooks.`,
      data: result,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Resume jobs error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Resume jobs failed.' });
  }
});

/**
 * POST /api/textbooks/indexing/verify-all (Protected Admin)
 * Runs the automated data integrity & verification suite across all Standards 6–12.
 */
router.post('/indexing/verify-all', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const report = await verifyAllTextbooksIntegrity();
    return res.status(200).json({
      status: 'success',
      message: report.passed
        ? `Verification PASSED across ${report.totals.totalTextbooks} textbooks (${report.totals.indexedBodyPages} indexed body pages, 0 duplicates, 0 NULL lesson_ids).`
        : `Verification found ${report.issues.length} issue(s) across ${report.totals.totalTextbooks} textbooks.`,
      data: report,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Verify-all error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Verification failed.' });
  }
});

/**
 * POST /api/textbooks/:id/index (Protected Admin)
 * Indexes a single textbook's extracted pages & updates its syllabus lesson mappings.
 */
router.post('/:id/index', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const textbookId = parseInt(req.params.id, 10);
    if (!textbookId || isNaN(textbookId)) {
      return res.status(400).json({ status: 'error', message: 'Valid textbook ID is required.' });
    }
    const result = await indexTextbookPages(textbookId);
    return res.status(200).json({
      status: 'success',
      message: `Indexed ${result.indexedPages}/${result.totalPages} pages (${result.distinctLessons} lessons, ${result.mappedSyllabusLessons} syllabus mappings) for "${result.bookName}".`,
      data: result,
    });
  } catch (error: any) {
    console.error('[Textbooks Indexing] Single index error:', error);
    return res.status(500).json({ status: 'error', message: error?.message || 'Single textbook indexing failed.' });
  }
});

/**
 * GET /api/textbooks/:id (Public / Admin)
 * Returns single textbook details and processing job status.
 */
router.get('/:id', requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ status: 'error', message: 'Invalid textbook ID.' });
    }

    const tbRes = await pool.query(
      `SELECT id, group_id, standard, subject, medium, term, book_name, file_size, page_count, status, error_message, created_at, updated_at
       FROM textbooks WHERE id = $1`,
      [id]
    );

    if (tbRes.rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Textbook not found.' });
    }

    const jobRes = await pool.query(
      `SELECT id, status, progress_percent, step_description, error_message, updated_at
       FROM textbook_processing_jobs 
       WHERE textbook_id = $1 
       ORDER BY id DESC LIMIT 1`,
      [id]
    );

    const r = tbRes.rows[0];
    const job = jobRes.rows[0] || null;

    return res.status(200).json({
      status: 'success',
      data: {
        id: r.id,
        groupId: r.group_id,
        standard: r.standard,
        subject: r.subject,
        medium: r.medium,
        term: r.term,
        bookName: r.book_name,
        fileSize: Number(r.file_size),
        pageCount: r.page_count,
        status: r.status,
        errorMessage: r.error_message,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        job: job
          ? {
              status: job.status,
              progressPercent: job.progress_percent,
              stepDescription: job.step_description,
              errorMessage: job.error_message,
              updatedAt: job.updated_at,
            }
          : null,
      },
    });
  } catch (error: any) {
    console.error('[Textbooks Route] Details error:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to retrieve textbook.' });
  }
});

/**
 * Helper function: Handles synchronized bulk deletion for textbooks.
 * Supports:
 * 1. { ids: number[] } -> Delete selected textbooks
 * 2. { deleteAll: true, groupId?, standard?, subject?, medium?, status?, search? } -> Delete all matching filtered textbooks
 * Removes local disk files if present, cascades to textbook_content & textbook_processing_jobs, and deletes from textbooks.
 */
const handleBulkDeleteTextbooks = async (req: Request, res: Response) => {
  try {
    const { ids, deleteAll, groupId, standard, subject, medium, status, search } = req.body || {};

    let targetRows: { id: number; book_name: string; file_path: string }[] = [];

    if (Array.isArray(ids) && ids.length > 0) {
      const validIds = ids.map((id: any) => Number(id)).filter((id: number) => !isNaN(id) && id > 0);
      if (validIds.length === 0) {
        return res.status(400).json({ status: 'error', message: 'No valid textbook IDs provided.' });
      }
      const dbRes = await pool.query(
        `SELECT id, book_name, file_path FROM textbooks WHERE id = ANY($1)`,
        [validIds]
      );
      targetRows = dbRes.rows;
    } else if (deleteAll) {
      const conditions: string[] = [];
      const values: any[] = [];
      let idx = 1;

      if (groupId && groupId !== 'all') {
        conditions.push(`LOWER(group_id) = LOWER($${idx++})`);
        values.push(String(groupId));
      }
      if (standard && standard !== 'all') {
        const stdNum = parseInt(String(standard).replace(/\D/g, ''), 10);
        if (!isNaN(stdNum)) {
          conditions.push(`standard = $${idx++}`);
          values.push(stdNum);
        }
      }
      if (subject && subject !== 'all') {
        conditions.push(`(LOWER(subject) = LOWER($${idx}) OR LOWER(subject) LIKE '%' || LOWER($${idx}) || '%')`);
        values.push(String(subject));
        idx++;
      }
      if (medium && medium !== 'all') {
        conditions.push(`LOWER(medium) = LOWER($${idx++})`);
        values.push(String(medium));
      }
      if (status && status !== 'all') {
        conditions.push(`LOWER(status) = LOWER($${idx++})`);
        values.push(String(status));
      }
      if (search && String(search).trim()) {
        conditions.push(
          `(LOWER(book_name) LIKE '%' || LOWER($${idx}) || '%' OR LOWER(subject) LIKE '%' || LOWER($${idx}) || '%')`
        );
        values.push(String(search).trim());
        idx++;
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const dbRes = await pool.query(
        `SELECT id, book_name, file_path FROM textbooks ${whereClause}`,
        values
      );
      targetRows = dbRes.rows;
    } else {
      return res.status(400).json({ status: 'error', message: 'Provide either "ids" array or "deleteAll: true".' });
    }

    if (targetRows.length === 0) {
      return res.status(200).json({
        status: 'success',
        message: 'No textbooks found to delete.',
        deletedCount: 0,
        deletedIds: [],
      });
    }

    const targetIds = targetRows.map((r) => r.id);

    // 1. Remove physical files from disk if present
    for (const row of targetRows) {
      if (row.file_path && !row.file_path.startsWith('gdrive://') && fs.existsSync(row.file_path)) {
        try {
          fs.unlinkSync(row.file_path);
        } catch (fErr: any) {
          console.warn(`[BulkDeleteTextbooks] Failed to unlink file ${row.file_path}:`, fErr.message);
        }
      }
    }

    // 2. Cascade delete from textbook_content, textbook_processing_jobs, and textbooks
    await pool.query(`DELETE FROM textbook_content WHERE textbook_id = ANY($1)`, [targetIds]);
    await pool.query(`DELETE FROM textbook_processing_jobs WHERE textbook_id = ANY($1)`, [targetIds]);
    const deleteRes = await pool.query(`DELETE FROM textbooks WHERE id = ANY($1) RETURNING id`, [targetIds]);

    return res.status(200).json({
      status: 'success',
      message: `Successfully deleted ${deleteRes.rowCount} textbook(s) and their indexed content.`,
      deletedCount: deleteRes.rowCount,
      deletedIds: targetIds,
    });
  } catch (error: any) {
    console.error('[BulkDeleteTextbooks] Error:', error);
    return res.status(500).json({ status: 'error', message: error.message || 'Failed to delete textbooks.' });
  }
};

/**
 * DELETE /api/textbooks (Protected Admin)
 * Bulk deletes textbooks by IDs or by current filters.
 */
router.delete('/', requireAdminAuth, handleBulkDeleteTextbooks);

/**
 * POST /api/textbooks/bulk-delete (Protected Admin)
 * Alternative POST endpoint for bulk deleting textbooks.
 */
router.post('/bulk-delete', requireAdminAuth, handleBulkDeleteTextbooks);

/**
 * DELETE /api/textbooks/:id (Protected Admin)
 * Deletes textbook record, cascading to extracted pages and jobs, and removes file from disk.
 */
router.delete('/:id', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ status: 'error', message: 'Invalid textbook ID.' });
    }

    const tbRes = await pool.query(`SELECT id, file_path, book_name FROM textbooks WHERE id = $1`, [id]);
    if (tbRes.rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Textbook not found.' });
    }

    const { file_path, book_name } = tbRes.rows[0];

    // Remove file from disk
    if (file_path && fs.existsSync(file_path)) {
      try {
        fs.unlinkSync(file_path);
      } catch (fErr) {
        console.warn(`[Textbooks Route] Failed to unlink ${file_path}:`, fErr);
      }
    }

    // Cascade delete from textbook_content & pdf_extractions
    await pool.query(`DELETE FROM textbook_content WHERE textbook_id = $1`, [id]);
    await pool.query(`DELETE FROM pdf_extractions WHERE textbook_id = $1`, [id]);

    await pool.query(`DELETE FROM textbooks WHERE id = $1`, [id]);

    return res.status(200).json({
      status: 'success',
      message: `Textbook "${book_name}" and its indexed content deleted successfully.`,
    });
  } catch (error: any) {
    console.error('[Textbooks Route] Delete error:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to delete textbook.' });
  }
});

/**
 * POST /api/textbooks/:id/reprocess (Protected Admin)
 * Re-triggers PDF extraction and indexing for an existing textbook.
 */
router.post('/:id/reprocess', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ status: 'error', message: 'Invalid textbook ID.' });
    }

    const tbRes = await pool.query(
      `SELECT id, group_id, standard, subject, medium, file_path, book_name FROM textbooks WHERE id = $1`,
      [id]
    );

    if (tbRes.rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Textbook not found.' });
    }

    const r = tbRes.rows[0];

    const result = await processAutomaticPdfExtraction({
      textbookId: r.id,
      retryOnlyFailed: false,
    });

    if (result.status === 'FAILED') {
      return res.status(422).json({
        status: 'error',
        message: result.errorMessage || `Reprocessing failed for "${r.book_name}".`,
        data: result,
      });
    }

    return res.status(200).json({
      status: 'success',
      message: result.inProgress
        ? `Reprocessing started for "${r.book_name}" (${result.extractedPagesCount}/${result.totalPages} pages stored, continuing).`
        : `Reprocessing completed for "${r.book_name}" (${result.extractedPagesCount}/${result.totalPages} pages).`,
      data: { id: r.id, pageCount: result.extractedPagesCount, ...result },
    });
  } catch (error: any) {
    console.error('[Textbooks Route] Reprocess error:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to initiate reprocessing.' });
  }
});

/**
 * GET /api/textbooks/:id/view and /api/textbooks/:id/download
 * Streams the textbook PDF from Google Drive (with HTTP Range support) or local fallback.
 */
router.get(['/:id/view', '/:id/download'], requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ status: 'error', message: 'Valid textbook ID is required.' });
    }

    const tbRes = await pool.query(
      `SELECT id, book_name, file_path, file_size, google_drive_file_id, publication_status, drive_available
       FROM textbooks
       WHERE id = $1 AND deleted_at IS NULL
       LIMIT 1`,
      [id]
    );
    if (tbRes.rows.length === 0) {
      return res.status(404).json({ status: 'error', message: `Textbook #${id} not found.` });
    }

    const tb = tbRes.rows[0];
    const isAdmin = Boolean((req as any).adminUser);
    if (!isAdmin && String(tb.publication_status || '').toUpperCase() !== 'PUBLISHED') {
      return res.status(403).json({
        status: 'error',
        message: 'This textbook is not published in the Student Textbook Library.',
      });
    }
    if (!isAdmin && tb.drive_available === false) {
      return res.status(404).json({
        status: 'error',
        message: 'Original Google Drive PDF is currently unavailable.',
      });
    }

    const isDownload = req.path.endsWith('/download') || req.query.download === '1' || req.query.download === 'true';
    const rawName = String(tb.book_name || `textbook_${id}`).replace(/\.pdf$/i, '');
    const safeFileName = `${rawName}.pdf`;
    const safeAscii = safeFileName.replace(/["\\\r\n]/g, '_');

    let driveFileId: string | null = tb.google_drive_file_id || null;
    if (!driveFileId && String(tb.file_path || '').startsWith('gdrive://')) {
      driveFileId = String(tb.file_path).replace('gdrive://', '').trim();
    }
    if (!driveFileId) {
      const matRes = await pool.query(
        `SELECT google_drive_file_id FROM google_drive_materials
         WHERE google_drive_file_id IS NOT NULL
           AND (LOWER(file_name) = LOWER($1) OR LOWER(original_file_name) = LOWER($1))
         LIMIT 1`,
        [safeFileName]
      );
      if (matRes.rows.length > 0) {
        driveFileId = matRes.rows[0].google_drive_file_id;
      }
    }

    if (driveFileId) {
      const rangeHeader = req.headers.range as string | undefined;
      const fileResult = await getFileStream(driveFileId, rangeHeader);
      sendDrivePdfHttpResponse(
        req,
        res,
        {
          stream: fileResult.stream as any,
          fileName: safeFileName,
          fileSize: Number(fileResult.contentLength || tb.file_size || 0),
          contentLength: fileResult.contentLength,
          contentRange: fileResult.contentRange,
          mimeType: fileResult.contentType || 'application/pdf',
          statusCode: fileResult.statusCode,
        },
        isDownload
      );
      if (isDownload) {
        pool
          .query(`UPDATE textbooks SET download_count = COALESCE(download_count, 0) + 1 WHERE id = $1`, [id])
          .catch(() => {});
      }
      return;
    }

    if (tb.file_path && !String(tb.file_path).startsWith('gdrive://') && fs.existsSync(tb.file_path)) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${isDownload ? 'attachment' : 'inline'}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(safeFileName)}`
      );
      res.setHeader('Cache-Control', isDownload ? 'private, no-store' : 'private, max-age=300');
      fs.createReadStream(tb.file_path).pipe(res);
      return;
    }

    return res.status(404).json({
      status: 'error',
      message: `PDF file for textbook #${id} is not linked to Google Drive or present on disk.`,
    });
  } catch (err: any) {
    console.error('[TextbookView] Error:', err.message);
    if (!res.headersSent) {
      return res.status(err?.statusCode || 500).json({
        status: 'error',
        uiStatus: err?.uiStatus,
        message: err.message || 'Failed to load textbook PDF.',
      });
    }
  }
});

/**
 * GET /api/textbooks/:id/extraction-status
 * Returns extraction status and metrics for a textbook.
 */
router.get('/:id/extraction-status', async (req: Request, res: Response) => {
  try {
    const textbookId = parseInt(req.params.id, 10);
    if (!textbookId || isNaN(textbookId)) {
      return res.status(400).json({ status: 'error', message: 'Valid textbook ID is required.' });
    }

    const status = await getExtractionStatus({ textbookId });
    return res.status(200).json({ status: 'success', data: status });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err.message || 'Failed to check status.' });
  }
});

/**
 * GET /api/textbooks/extraction-overview
 * Returns aggregate extraction statistics across all registered PDF materials.
 */
router.get('/extraction-overview', async (_req: Request, res: Response) => {
  try {
    const overview = await getOverallExtractionOverview();
    return res.status(200).json({ status: 'success', data: overview });
  } catch (err: any) {
    console.error('[TextbookExtractionOverview] Error:', err.message);
    return res.status(500).json({ status: 'error', message: err.message || 'Failed to get extraction overview.' });
  }
});

/**
 * GET /api/textbooks/:id/extracted-pages
 * Returns extracted pages with Tamil/English text and metadata for Admin review.
 */
router.get('/:id/extracted-pages', requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const textbookId = parseInt(req.params.id, 10);
    if (!textbookId || isNaN(textbookId)) {
      return res.status(400).json({ status: 'error', message: 'Valid textbook ID is required.' });
    }

    const pagesData = await getExtractedPages({ textbookId });
    return res.status(200).json({ status: 'success', data: pagesData });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err.message || 'Failed to retrieve extracted pages.' });
  }
});

/**
 * POST /api/textbooks/:id/extract
 * Triggers automatic extraction (native or OCR) for textbook.
 */
router.post('/:id/extract', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const textbookId = parseInt(req.params.id, 10);
    if (!textbookId || isNaN(textbookId)) {
      return res.status(400).json({ status: 'error', message: 'Valid textbook ID is required.' });
    }

    const processAll = req.query.all === 'true' || req.body?.processAll === true;

    // Process a bounded slice or full document
    const result = await processAutomaticPdfExtraction({
      textbookId,
      retryOnlyFailed: false,
      processAllPages: processAll,
    });

    return res.status(200).json({
      status: result.success ? 'success' : 'error',
      message: result.inProgress
        ? `Extracting: ${result.extractedPagesCount}/${result.totalPages} pages stored, ${result.remainingPages} remaining.`
        : result.success
        ? `Successfully extracted ${result.extractedPagesCount}/${result.totalPages} pages.`
        : result.errorMessage || 'Extraction failed',
      data: result,
    });
  } catch (err: any) {
    console.error('[TextbookExtract] Error:', err.message);
    return res.status(500).json({ status: 'error', message: err.message || 'Extraction failed.' });
  }
});

/**
 * POST /api/textbooks/:id/retry-failed
 * Retries failed pages for a textbook.
 */
router.post('/:id/retry-failed', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const textbookId = parseInt(req.params.id, 10);
    if (!textbookId || isNaN(textbookId)) {
      return res.status(400).json({ status: 'error', message: 'Valid textbook ID is required.' });
    }

    const result = await processAutomaticPdfExtraction({
      textbookId,
      retryOnlyFailed: true,
    });

    return res.status(200).json({
      status: result.success ? 'success' : 'error',
      message: result.inProgress
        ? `Retrying failed pages: ${result.remainingPages} page(s) still pending.`
        : `Retry completed: ${result.nativePagesCount} native, ${result.ocrPagesCount} OCR, ${result.failedPagesCount} failed.`,
      data: result,
    });
  } catch (err: any) {
    console.error('[TextbookRetryFailed] Error:', err.message);
    return res.status(500).json({ status: 'error', message: err.message || 'Retry failed.' });
  }
});

// ============================================================================
// GOOGLE DRIVE TEXTBOOK LIBRARY (METADATA-ONLY IN NEON, STREAMING FROM DRIVE)
// ============================================================================

router.get('/drive-library/admin/overview', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const overview = await getAdminDriveTextbooksOverview();
    return res.status(200).json({ status: 'success', data: overview });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to load Google Drive Textbook Library overview.',
    });
  }
});

router.get('/drive-library/admin/list', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const filterParams = {
      standard: typeof req.query.standard === 'string' ? req.query.standard : undefined,
      termOrVolume: typeof req.query.termOrVolume === 'string' ? req.query.termOrVolume : undefined,
      medium: typeof req.query.medium === 'string' ? req.query.medium : undefined,
      subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
      publicationStatus: typeof req.query.publicationStatus === 'string' ? req.query.publicationStatus : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    };
    const [books, facets] = await Promise.all([
      listAdminDriveTextbooks(filterParams),
      getAdminDriveTextbookFacets(filterParams),
    ]);
    return res.status(200).json({ status: 'success', total: books.length, facets, data: books });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to list synchronized Google Drive textbooks.',
    });
  }
});

router.post('/drive-library/admin/sync', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const folderName =
      typeof req.body?.folderName === 'string' && req.body.folderName.trim()
        ? req.body.folderName.trim()
        : undefined;
    const summary = await syncGoogleDriveTextbooksMetadata({ folderName });
    return res.status(200).json({ status: 'success', data: summary });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to synchronize Google Drive textbooks.',
    });
  }
});

router.put('/drive-library/admin/:id(\\d+)', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const updated = await updateDriveTextbookMetadata(Number(req.params.id), req.body || {});
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Textbook record not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to update textbook metadata.',
    });
  }
});

router.post('/drive-library/admin/:id(\\d+)/verify', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const verified = await verifyDriveTextbookFile(Number(req.params.id));
    if (!verified) {
      return res.status(404).json({ status: 'error', message: 'Textbook record not found.' });
    }
    return res.status(200).json({ status: 'success', data: verified });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to verify Google Drive file.',
    });
  }
});

router.post('/drive-library/admin/bulk-status', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const action = req.body?.action as 'publish' | 'unpublish' | 'remove';
    if (!['publish', 'unpublish', 'remove'].includes(action)) {
      return res.status(400).json({ status: 'error', message: 'Invalid action. Use publish, unpublish, or remove.' });
    }
    const result = await bulkUpdateDriveTextbookPublication(ids, action);
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Bulk status update failed.',
    });
  }
});

router.post('/drive-library/admin/audit-access', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const onlyAvailable = req.query.onlyAvailable === 'true' || Boolean(req.body?.onlyAvailable);
    const report = await auditAllDriveTextbooksAccess({ onlyAvailable });
    return res.status(200).json({ status: 'success', data: report });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus,
      message: err?.message || 'Failed to verify Google Drive PDF accessibility.',
    });
  }
});

/**
 * GET /api/textbooks/library?standard=6..12
 * Student Textbook Library endpoint: strictly returns ONLY published, Drive-available textbooks
 * with dynamic Terms (6-10) or Volumes (11-12), Mediums, and Subjects.
 */
router.get('/library', async (req: Request, res: Response) => {
  try {
    const standard = Number(req.query.standard);
    if (!Number.isInteger(standard) || standard < 6 || standard > 12) {
      return res.status(400).json({
        status: 'error',
        message: 'Valid standard (6 to 12) is required.',
      });
    }
    const [data, driveSummary] = await Promise.all([
      getPublishedStudentLibraryForStandard(standard),
      getDriveConnectionSummary().catch(() => null),
    ]);
    const driveConnected = Boolean(driveSummary?.driveConnected);
    return res.status(200).json({
      status: 'success',
      data,
      driveStatus: {
        driveConnected,
        oauthStatus: driveSummary?.oauthStatus || 'DISCONNECTED',
        availabilityMessage: driveConnected
          ? null
          : 'Google Drive streaming is currently disconnected. Please ask an Admin to reconnect Google Drive.',
      },
    });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to load published Textbook Library.',
    });
  }
});

/**
 * GET /api/textbooks/library/:id/preview and /download
 * Secure backend streaming directly from Google Drive (never exposes OAuth credentials or stores PDFs in Neon).
 */
router.get('/library/:id(\\d+)/:mode(preview|download)', requireStudentOrAdminAuth, async (req: any, res: Response) => {
  try {
    const textbookId = Number(req.params.id);
    const isDownload = req.params.mode === 'download';
    const isAdmin = Boolean(req.adminUser);
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

    const streamed = await getDriveStreamForTextbook(textbookId, isAdmin, rangeHeader, isDownload);
    sendDrivePdfHttpResponse(req, res, streamed, isDownload);
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus,
      message: err?.message || 'Unable to download textbook PDF from Google Drive.',
    });
  }
});

export default router;

