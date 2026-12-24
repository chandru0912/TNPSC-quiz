/**
 * Admin Lesson Mapping Management Routes
 * Mounted at /api/admin/lesson-mappings (and compatibility aliases)
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth, AuthenticatedRequest } from '../middleware/auth';
import pool from '../db';
import {
  UnifiedLessonMappingService,
  TNPSC_GROUP_CONFIGS,
  normalizeMedium,
} from '../services/unifiedLessonMappingService';

const router = Router();

/**
 * GET /api/admin/lesson-mappings
 * Lists lesson mappings with Group, Subject, Standard, Medium, Term/Volume, Unit, Status, Search filters + stats.
 */
router.get('/', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const result = await UnifiedLessonMappingService.listLessonMappings({
      group: typeof req.query.group === 'string' ? req.query.group : undefined,
      subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
      standard: typeof req.query.standard === 'string' ? req.query.standard : undefined,
      medium: typeof req.query.medium === 'string' ? req.query.medium : undefined,
      term: typeof req.query.term === 'string' ? req.query.term : undefined,
      unit: typeof req.query.unit === 'string' ? req.query.unit : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      verificationStatus: typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 50,
      offset: req.query.offset ? Number(req.query.offset) : 0,
    });

    return res.status(200).json({
      status: 'success',
      groupConfigs: TNPSC_GROUP_CONFIGS,
      ...result,
    });
  } catch (err: any) {
    console.error('[LessonMappingRoutes GET / Error]:', err?.message || err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to load lesson mappings.',
    });
  }
});

/**
 * GET /api/admin/lesson-mappings/textbooks
 * Returns available textbooks from Textbook Management for manual mapping selection.
 */
router.get('/textbooks', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const standard = req.query.standard ? Number(req.query.standard) : null;
    const medium = typeof req.query.medium === 'string' && req.query.medium !== 'all'
      ? normalizeMedium(req.query.medium)
      : null;

    const where: string[] = ['deleted_at IS NULL'];
    const vals: any[] = [];
    if (standard && Number.isInteger(standard)) {
      vals.push(standard);
      where.push(`standard = $${vals.length}`);
    }
    if (medium) {
      vals.push(medium.toLowerCase());
      where.push(`LOWER(COALESCE(medium, 'english')) = $${vals.length}`);
    }

    const r = await pool.query(
      `SELECT id, standard, subject, medium, term, volume, book_name, status, indexing_status,
              COALESCE(page_count, 0)::int AS page_count, COALESCE(indexed_pages, 0)::int AS indexed_pages
       FROM textbooks
       WHERE ${where.join(' AND ')}
       ORDER BY standard ASC, subject ASC, term ASC, id DESC
       LIMIT 200`,
      vals
    );
    return res.status(200).json({ status: 'success', textbooks: r.rows });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to fetch textbooks.' });
  }
});

/**
 * POST /api/admin/lesson-mappings/resolve
 * Resolves and persists a single lesson mapping packet using Exact/Normalized/Fuzzy/Semantic engine.
 */
router.post('/resolve', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    if (!b.lessonTitle || !b.standard || !b.subject) {
      return res.status(400).json({
        status: 'error',
        message: 'tnpscGroup, subject, standard, and lessonTitle are required.',
      });
    }

    const packet = await UnifiedLessonMappingService.resolveLessonMappingPacket({
      tnpscGroup: String(b.tnpscGroup || b.group || 'group1'),
      subject: String(b.subject),
      subjectId: b.subjectId ? String(b.subjectId) : undefined,
      standard: Number(b.standard),
      medium: normalizeMedium(b.medium || 'English'),
      term: b.term ? String(b.term) : null,
      volume: b.volume ? String(b.volume) : null,
      unitId: Number(b.unitId || 1),
      unitTitle: b.unitTitle ? String(b.unitTitle) : undefined,
      lessonId: b.lessonId ? String(b.lessonId) : null,
      lessonNumber: b.lessonNumber ? String(b.lessonNumber) : null,
      lessonTitle: String(b.lessonTitle).trim(),
      topics: Array.isArray(b.topics) ? b.topics.map(String) : undefined,
      textbookId: b.textbookId ? Number(b.textbookId) : null,
      persist: b.persist !== false,
    });

    return res.status(200).json({ status: 'success', packet });
  } catch (err: any) {
    return res.status(400).json({
      status: 'error',
      message: err?.message || 'Failed to resolve lesson mapping.',
    });
  }
});

/**
 * POST /api/admin/lesson-mappings/bulk-validate
 * Bulk validates & maps syllabus lessons for a Group / Subject / Standard / Medium.
 */
router.post('/bulk-validate', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    const summary = await UnifiedLessonMappingService.bulkValidateAndMap({
      group: b.group ? String(b.group) : undefined,
      subject: b.subject ? String(b.subject) : undefined,
      standard: b.standard && b.standard !== 'all' ? Number(b.standard) : undefined,
      medium:
        b.medium && String(b.medium).toLowerCase() !== 'all'
          ? normalizeMedium(b.medium)
          : 'all',
      onlyUnmapped: b.onlyUnmapped === true,
      limit: b.limit ? Number(b.limit) : 150,
      offset: b.offset ? Number(b.offset) : 0,
    });
    return res.status(200).json({ status: 'success', summary });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Bulk validation failed.' });
  }
});

/**
 * POST /api/admin/lesson-mappings/repair
 * Repairs broken textbook references, deduplicates mappings, and aligns Tamil mediums.
 */
router.post('/repair', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    const summary = await UnifiedLessonMappingService.reconcileAndRepairMappings({
      group: b.group ? String(b.group) : undefined,
      standard: b.standard && b.standard !== 'all' ? Number(b.standard) : undefined,
    });
    return res.status(200).json({ status: 'success', summary });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Mapping repair failed.' });
  }
});

/**
 * POST /api/admin/lesson-mappings/rerun-failed
 * Re-runs all FAILED / REJECTED / PENDING_REVIEW / PENDING_EXTRACTION mappings.
 */
router.post('/rerun-failed', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    const summary = await UnifiedLessonMappingService.rerunFailedMappings({
      group: b.group ? String(b.group) : undefined,
      standard: b.standard && b.standard !== 'all' ? Number(b.standard) : undefined,
      limit: b.limit ? Number(b.limit) : 150,
    });
    return res.status(200).json({ status: 'success', summary });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Re-run failed mappings error.' });
  }
});

/**
 * GET /api/admin/lesson-mappings/extraction-progress
 * Live textbook PDF extraction + lesson-mapping progress directly from PostgreSQL.
 */
router.get('/extraction-progress', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const progress = await UnifiedLessonMappingService.getExtractionAndMappingProgress();
    return res.status(200).json({ status: 'success', ...progress });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to read extraction progress.' });
  }
});

/**
 * POST /api/admin/lesson-mappings/extract-batch
 * Runs a resumable bounded batch of textbook PDF extractions + lesson re-mapping.
 */
router.post('/extract-batch', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    const result = await UnifiedLessonMappingService.runResumableExtractionAndRemappingBatch({
      mode: b.mode === 'failed_only' ? 'failed_only' : b.mode === 'all_unextracted' ? 'all_unextracted' : 'blocking_first',
      batchSize: b.batchSize ? Number(b.batchSize) : 2,
      concurrency: b.concurrency ? Number(b.concurrency) : 2,
      jobId: b.jobId ? String(b.jobId) : undefined,
      forceReExtract: Boolean(b.forceReExtract),
      processAllPages: b.processAllPages !== false,
      retryFailedMappingsAfter: Boolean(b.retryFailedMappingsAfter),
    });
    return res.status(200).json({ status: 'success', result });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Batch extraction failed.' });
  }
});

/**
 * POST /api/admin/lesson-mappings/re-evaluate-pending
 * Re-evaluates all pending/review mappings against extracted textbook content.
 */
router.post('/re-evaluate-pending', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body || {};
    const summary = await UnifiedLessonMappingService.reEvaluateAllPendingAgainstExtracted({
      group: b.group ? String(b.group) : undefined,
      includeRetryableFailed: Boolean(b.includeRetryableFailed),
      limit: b.limit ? Number(b.limit) : 1000,
    });
    return res.status(200).json({ status: 'success', summary });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Re-evaluation failed.' });
  }
});

/**
 * PATCH /api/admin/lesson-mappings/:id/approve
 * Approves a mapping (optionally overriding textbookId / page range after DB validation).
 */
router.patch('/:id/approve', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ status: 'error', message: 'Invalid mapping ID.' });
    }
    const adminName = req.adminUser?.username || req.adminUser?.name || 'admin';
    const b = req.body || {};
    const updated = await UnifiedLessonMappingService.approveMapping(id, adminName, {
      textbookId: b.textbookId ? Number(b.textbookId) : undefined,
      sourcePageStart: b.sourcePageStart ? Number(b.sourcePageStart) : undefined,
      sourcePageEnd: b.sourcePageEnd ? Number(b.sourcePageEnd) : undefined,
      reviewNotes: b.reviewNotes ? String(b.reviewNotes) : undefined,
    });
    return res.status(200).json({ status: 'success', mapping: updated });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to approve mapping.' });
  }
});

/**
 * PATCH /api/admin/lesson-mappings/:id/reject
 * Rejects a mapping and flags it for manual review.
 */
router.patch('/:id/reject', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ status: 'error', message: 'Invalid mapping ID.' });
    }
    const adminName = req.adminUser?.username || req.adminUser?.name || 'admin';
    const updated = await UnifiedLessonMappingService.rejectMapping(
      id,
      adminName,
      req.body?.reviewNotes ? String(req.body.reviewNotes) : undefined
    );
    return res.status(200).json({ status: 'success', mapping: updated });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to reject mapping.' });
  }
});

export default router;
