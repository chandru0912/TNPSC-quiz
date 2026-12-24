/**
 * aiSyllabusImportRoutes.ts
 *
 * REST Endpoints for the 12-step AI Syllabus Import Engine.
 */

import { Router, Request, Response } from 'express';
import { AISyllabusEngineService } from '../services/aiSyllabusEngineService';
import { AISyllabusJobService } from '../services/aiSyllabusJobService';
import { TamilSyllabusSpellChecker } from '../services/TamilSyllabusSpellChecker';
import { clearStudyMaterialsTranslationCache } from '../services/studyMaterialsTranslationService';
import { invalidateCachePrefix } from '../utils/cache';
import { requireAdminAuth } from '../middleware/auth';
import { aiGenerationLimiter } from '../middleware/rateLimiter';

const router = Router();

function sendErrorResponse(res: Response, err: any, defaultMsg: string) {
  const isJsonErr =
    err.name === 'GeminiJsonParseError' ||
    String(err.message || '').includes('invalid JSON') ||
    String(err.message || '').includes('Invalid syllabus schema') ||
    String(err.message || '').includes('Invalid JSON structure');
  const statusCode =
    err.statusCode ||
    (isJsonErr ? 422 : String(err.message || '').includes('503') ? 503 : String(err.message || '').includes('429') ? 429 : 500);
  return res.status(statusCode).json({
    success: false,
    statusCode,
    errorType:
      err.errorType ||
      (isJsonErr ? 'invalid_json_syntax' : statusCode === 503 ? 'service_unavailable' : statusCode === 429 ? 'rate_limit' : 'unknown_error'),
    message: err.message || defaultMsg,
    retryable: err.retryable !== undefined ? err.retryable : (statusCode === 503 || statusCode === 429 || statusCode === 504),
    requestId: err.requestId,
  });
}

/**
 * POST /api/study-management/ai-import/analyze
 * Step 04: Analyze raw syllabus text and extract canonical parent units
 */
router.post('/analyze', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { examId, rawText, targetSubject } = req.body;

    if (!examId || !rawText) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'examId and rawText are required.',
      });
    }

    const units = await AISyllabusEngineService.analyzeSyllabus(
      String(examId),
      String(rawText),
      targetSubject ? String(targetSubject) : undefined
    );

    return res.status(200).json({
      success: true,
      units,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /analyze error:', err);
    return sendErrorResponse(res, err, 'Failed to analyze syllabus text.');
  }
});

/**
 * POST /api/study-management/ai-import/match
 * Steps 05–08: Match selected textbook TOC chapters into Single Parent Units
 */
router.post('/match', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { units, textbookIds } = req.body;

    if (!Array.isArray(units) || !Array.isArray(textbookIds)) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'units and textbookIds must be arrays.',
      });
    }

    const matchedUnits = await AISyllabusEngineService.matchTextbooks(units, textbookIds);

    return res.status(200).json({
      success: true,
      units: matchedUnits,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /match error:', err);
    return sendErrorResponse(res, err, 'Failed to match textbooks.');
  }
});

/**
 * GET /api/study-management/ai-import/canonical-units
 * Get authoritative canonical units and standard-wise textbook lessons for a specific subject
 */
router.get('/canonical-units', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const examId = String(req.query.examId || 'group4');
    const subjectId = String(req.query.subjectId || 'general-studies');
    const standardsParam = req.query.standards ? String(req.query.standards) : '6,7,8,9,10,11,12';
    const standards = standardsParam
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => !isNaN(n) && n >= 6 && n <= 12);

    const units = AISyllabusEngineService.getCanonicalUnitsForSubject(
      examId,
      subjectId,
      standards.length > 0 ? standards : [6, 7, 8, 9, 10, 11, 12]
    );

    return res.status(200).json({
      success: true,
      subjectId,
      units,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /canonical-units error:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to fetch canonical units.',
    });
  }
});

/**
 * POST /api/study-management/ai-import/generate-notes
 * Step 10: Generate bilingual study notes for a specific lesson
 */
router.post('/generate-notes', requireAdminAuth, aiGenerationLimiter, async (req: Request, res: Response) => {
  try {
    const { lessonTitle, standard, topics } = req.body;

    if (!lessonTitle || !standard || !Array.isArray(topics)) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'lessonTitle, standard, and topics are required.',
      });
    }

    const notes = await AISyllabusEngineService.generateLessonNotes(
      String(lessonTitle),
      Number(standard),
      topics.map((t) => String(t))
    );

    return res.status(200).json({
      success: true,
      notes,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /generate-notes error:', err);
    return sendErrorResponse(res, err, 'Failed to generate study notes.');
  }
});

/**
 * POST /api/study-management/ai-import/generate-mcqs
 * Step 11: Generate exam-standard 4-option MCQs for a lesson
 */
router.post('/generate-mcqs', requireAdminAuth, aiGenerationLimiter, async (req: Request, res: Response) => {
  try {
    const { lessonTitle, standard, topics } = req.body;

    if (!lessonTitle || !standard || !Array.isArray(topics)) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'lessonTitle, standard, and topics are required.',
      });
    }

    const mcqs = await AISyllabusEngineService.generateLessonMCQs(
      String(lessonTitle),
      Number(standard),
      topics.map((t) => String(t))
    );

    return res.status(200).json({
      success: true,
      mcqs,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /generate-mcqs error:', err);
    return sendErrorResponse(res, err, 'Failed to generate MCQs.');
  }
});

/**
 * POST /api/study-management/ai-import/validate-audit
 * Comprehensive 9-Step Zero-Missing-Content Validation & AI Import Review Dashboard (Sections 5, 7, 8)
 */
router.post('/validate-audit', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { examId, units, selectedStandards } = req.body;
    if (!examId || !Array.isArray(units)) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'examId and units are required.',
      });
    }

    const auditResult = AISyllabusEngineService.validateSyllabusImportAudit({
      examId,
      units,
      selectedStandards,
    });

    return res.status(200).json({
      success: true,
      ...auditResult,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /validate-audit error:', err);
    return sendErrorResponse(res, err, 'Failed to validate syllabus import audit.');
  }
});

/**
 * POST /api/study-management/ai-import/validate-tamil
 * Pre-publish validation and 14-point summary audit report for General Tamil
 */
router.post('/validate-tamil', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { examId, units, selectedStandards } = req.body;
    if (!examId || !Array.isArray(units)) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'examId and units are required.',
      });
    }

    const validationResult = AISyllabusEngineService.validateGeneralTamilImport({
      examId,
      units,
      selectedStandards,
    });

    return res.status(200).json({
      success: true,
      ...validationResult,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /validate-tamil error:', err);
    return sendErrorResponse(res, err, 'Failed to validate General Tamil import.');
  }
});

/**
 * POST /api/study-management/ai-import/publish
 * Step 12: Atomic database publish with Safe Non-Destructive Merge (Option A)
 */
router.post('/publish', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const payload = req.body;

    if (!payload.examId || !Array.isArray(payload.units)) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'Valid publish payload with examId and units is required.',
      });
    }

    const result = await AISyllabusEngineService.publishSyllabusTransaction(payload);

    return res.status(200).json(result);
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /publish error:', err);
    return sendErrorResponse(res, err, 'Failed to publish syllabus.');
  }
});

/**
 * POST /api/study-management/ai-import/jobs/start
 * Enqueue an asynchronous Analyze & Match background job (no 30s timeout).
 */
router.post('/jobs/start', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const {
      examId,
      rawText,
      textbookIds = [],
      selectedStandards = [],
      batchSize = 5,
      targetSubject,
    } = req.body;

    if (!examId || !rawText || !String(rawText).trim()) {
      return res.status(400).json({
        success: false,
        statusCode: 400,
        message: 'examId and rawText are required.',
      });
    }

    const job = await AISyllabusJobService.startJob({
      examId: String(examId),
      rawText: String(rawText),
      textbookIds: Array.isArray(textbookIds) ? textbookIds.map(Number) : [],
      selectedStandards: Array.isArray(selectedStandards) ? selectedStandards.map(Number) : [],
      batchSize: Number(batchSize) || 5,
      targetSubject: targetSubject ? String(targetSubject) : undefined,
    });

    return res.status(202).json({
      success: true,
      job,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /jobs/start error:', err);
    return sendErrorResponse(res, err, 'Failed to start background syllabus import job.');
  }
});

/**
 * GET /api/study-management/ai-import/jobs/:jobId
 * Poll background syllabus import job status, batch progress, and units.
 */
router.get('/jobs/:jobId', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const job = await AISyllabusJobService.getJob(jobId);
    if (!job) {
      return res.status(404).json({
        success: false,
        statusCode: 404,
        message: `Syllabus import job '${jobId}' not found.`,
      });
    }
    return res.status(200).json({
      success: true,
      job,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] GET /jobs/:jobId error:', err);
    return sendErrorResponse(res, err, 'Failed to fetch syllabus job status.');
  }
});

/**
 * POST /api/study-management/ai-import/jobs/:jobId/pause
 * Pause a running background syllabus import job cleanly after current step.
 */
router.post('/jobs/:jobId/pause', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const job = await AISyllabusJobService.pauseJob(jobId);
    if (!job) {
      return res.status(404).json({
        success: false,
        statusCode: 404,
        message: `Syllabus import job '${jobId}' not found.`,
      });
    }
    return res.status(200).json({
      success: true,
      job,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /jobs/:jobId/pause error:', err);
    return sendErrorResponse(res, err, 'Failed to pause syllabus job.');
  }
});

/**
 * POST /api/study-management/ai-import/jobs/:jobId/resume
 * Resume a paused background syllabus import job from saved checkpoint.
 */
router.post('/jobs/:jobId/resume', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const job = await AISyllabusJobService.resumeJob(jobId);
    if (!job) {
      return res.status(404).json({
        success: false,
        statusCode: 404,
        message: `Syllabus import job '${jobId}' not found.`,
      });
    }
    return res.status(200).json({
      success: true,
      job,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /jobs/:jobId/resume error:', err);
    return sendErrorResponse(res, err, 'Failed to resume syllabus job.');
  }
});

/**
 * POST /api/study-management/ai-import/jobs/:jobId/retry-failed
 * Retry only failed stage/batches without repeating completed work.
 */
router.post('/jobs/:jobId/retry-failed', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const job = await AISyllabusJobService.retryFailed(jobId);
    if (!job) {
      return res.status(404).json({
        success: false,
        statusCode: 404,
        message: `Syllabus import job '${jobId}' not found.`,
      });
    }
    return res.status(200).json({
      success: true,
      job,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] /jobs/:jobId/retry-failed error:', err);
    return sendErrorResponse(res, err, 'Failed to retry failed batches.');
  }
});

// ============================================================================
// TAMIL SYLLABUS SPELLING CORRECTION & VALIDATION STAGING ENDPOINTS
// ============================================================================

/**
 * GET /api/study-management/ai-import/tamil-validation/staging
 */
router.get('/tamil-validation/staging', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const examId = req.query.examId ? String(req.query.examId) : undefined;
    const subjectId = req.query.subjectId ? String(req.query.subjectId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const result = await TamilSyllabusSpellChecker.listStagingItems({ examId, subjectId, status });
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] GET /tamil-validation/staging error:', err);
    return sendErrorResponse(res, err, 'Failed to fetch Tamil validation staging records.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/scan
 * Scans PostgreSQL Tamil syllabus units, lessons, topics & translations and stages corrections safely.
 */
router.post('/tamil-validation/scan', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const {
      examId,
      subjectId,
      standardNumber,
      includeClean = false,
      useAi = true,
      limitPerCategory = 80,
    } = req.body || {};
    const result = await TamilSyllabusSpellChecker.scanAndStageDatabaseRecords({
      examId: examId ? String(examId) : undefined,
      subjectId: subjectId ? String(subjectId) : undefined,
      standardNumber: standardNumber ? Number(standardNumber) : undefined,
      includeClean: Boolean(includeClean),
      useAi: Boolean(useAi),
      limitPerCategory: Number(limitPerCategory) || 80,
    });
    const staging = await TamilSyllabusSpellChecker.listStagingItems({
      examId: examId ? String(examId) : undefined,
      subjectId: subjectId ? String(subjectId) : undefined,
    });
    return res.status(200).json({
      success: true,
      scanned: result.scanned,
      errorsDetected: result.errorsDetected,
      correctionsSuggested: result.correctionsSuggested,
      rows: staging.rows,
      metrics: staging.metrics,
    });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/scan error:', err);
    return sendErrorResponse(res, err, 'Failed to run Tamil spelling scan.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/validate-draft
 * Runs two-stage NVIDIA NIM Tamil spell/grammar/textbook check on AI Syllabus Import draft units.
 */
router.post('/tamil-validation/validate-draft', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { examId = 'group1', units = [], useAi = true } = req.body || {};
    if (!Array.isArray(units)) {
      return res.status(400).json({ success: false, message: 'units array is required.' });
    }
    const result = await AISyllabusEngineService.validateDraftUnitsTamil({
      examId: String(examId),
      units,
      useAi: Boolean(useAi),
    });
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/validate-draft error:', err);
    return sendErrorResponse(res, err, 'Failed to validate draft Tamil syllabus content.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/check-text
 * Single-string live NVIDIA NIM spell & terminology validation (used for Revalidate & manual edits).
 */
router.post('/tamil-validation/check-text', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { tamilText, fieldType, englishReference, standard, subject, useAi = true } = req.body || {};
    if (typeof tamilText !== 'string' || !tamilText.trim()) {
      return res.status(400).json({ success: false, message: 'tamilText is required.' });
    }
    const result = await TamilSyllabusSpellChecker.checkAndValidateText({
      tamilText,
      fieldType: fieldType ? String(fieldType) : undefined,
      englishReference: englishReference ? String(englishReference) : null,
      standard: standard ? Number(standard) : null,
      subject: subject ? String(subject) : null,
      useAi: Boolean(useAi),
    });
    return res.status(200).json({ success: true, result });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/check-text error:', err);
    return sendErrorResponse(res, err, 'Failed to validate Tamil text.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/bulk-approve
 */
router.post('/tamil-validation/bulk-approve', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
    if (ids.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one staging id is required.' });
    }
    const adminUser = (req as any).admin?.username || (req as any).user?.username || 'admin';
    const result = await TamilSyllabusSpellChecker.bulkApproveCorrections(ids, String(adminUser));
    clearStudyMaterialsTranslationCache();
    invalidateCachePrefix('syllabus:');
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/bulk-approve error:', err);
    return sendErrorResponse(res, err, 'Failed to bulk approve corrections.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/:id/approve
 */
router.post('/tamil-validation/:id/approve', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: 'Valid staging id is required.' });
    }
    const adminUser = (req as any).admin?.username || (req as any).user?.username || 'admin';
    const overrideText = typeof req.body?.correctedText === 'string' ? req.body.correctedText : undefined;
    const result = await TamilSyllabusSpellChecker.approveAndPublishCorrection(id, String(adminUser), overrideText);
    clearStudyMaterialsTranslationCache();
    invalidateCachePrefix('syllabus:');
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/:id/approve error:', err);
    return sendErrorResponse(res, err, 'Failed to approve Tamil correction.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/:id/reject
 */
router.post('/tamil-validation/:id/reject', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: 'Valid staging id is required.' });
    }
    const adminUser = (req as any).admin?.username || (req as any).user?.username || 'admin';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const row = await TamilSyllabusSpellChecker.rejectCorrection(id, String(adminUser), reason);
    return res.status(200).json({ success: true, row });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/:id/reject error:', err);
    return sendErrorResponse(res, err, 'Failed to reject Tamil correction.');
  }
});

/**
 * POST /api/study-management/ai-import/tamil-validation/:id/revalidate
 */
router.post('/tamil-validation/:id/revalidate', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, message: 'Valid staging id is required.' });
    }
    const manualText = typeof req.body?.manualText === 'string' ? req.body.manualText : undefined;
    const row = await TamilSyllabusSpellChecker.revalidateStagingItem(id, manualText);
    return res.status(200).json({ success: true, row });
  } catch (err: any) {
    console.error('[aiSyllabusImportRoutes] POST /tamil-validation/:id/revalidate error:', err);
    return sendErrorResponse(res, err, 'Failed to revalidate Tamil correction.');
  }
});

export default router;
