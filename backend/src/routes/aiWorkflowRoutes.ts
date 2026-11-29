/**
 * Admin Real-Time Multi-Agent AI Workflow Routes
 * Mounted at /api/admin/ai-workflow (and compatibility aliases)
 *
 * All endpoints strictly require Admin authentication (`requireAdminAuth`).
 * SSE stream uses standard `text/event-stream` with monotonic `id:` and `Last-Event-ID` replay.
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth, AuthenticatedRequest } from '../middleware/auth';
import {
  aiWorkflowOrchestratorService,
  WorkflowEventRecord,
  WorkflowStartConfig,
} from '../services/aiWorkflowOrchestratorService';

const router = Router();

/**
 * GET /api/admin/ai-workflow/active
 * Recovers the latest workflow run state from PostgreSQL (for page refresh recovery).
 */
router.get('/active', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const latest = await aiWorkflowOrchestratorService.getLatestWorkflow();
    const recent = await aiWorkflowOrchestratorService.listRecentWorkflows(10);
    return res.status(200).json({
      status: 'success',
      activeWorkflow: latest,
      recentWorkflows: recent.map((w) => ({
        workflowId: w.workflowId,
        status: w.status,
        currentStageKey: w.currentStageKey,
        overallProgress: w.overallProgress,
        lessonTitle: w.config.lessonTitle,
        subject: w.config.subject,
        standard: w.config.standard,
        questionCount: w.config.questionCount,
        stagedCount: w.stagedQuestionIds.length,
        publishedCount: w.publishedQuestionIds.length,
        startedAt: w.startedAt,
        updatedAt: w.updatedAt,
      })),
    });
  } catch (err: any) {
    console.error('[AI Workflow /active Error]:', err);
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load workflow state.' });
  }
});

/**
 * POST /api/admin/ai-workflow/start
 * Starts a real multi-agent workflow run with validated syllabus & textbook parameters.
 */
router.post('/start', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const rawCount = body.questionCount === undefined ? 50 : Number(body.questionCount);
    if (!Number.isFinite(rawCount) || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > 100) {
      return res.status(400).json({
        status: 'error',
        message: 'questionCount must be an integer between 1 and 100. Maximum allowed is 100 MCQs per task.',
      });
    }

    const rawStandard = Number(body.standard ?? body.standardId ?? 6);
    if (!Number.isInteger(rawStandard) || rawStandard < 6 || rawStandard > 12) {
      return res.status(400).json({
        status: 'error',
        message: 'standard must be between 6 and 12.',
      });
    }

    const config: WorkflowStartConfig = {
      category: String(body.category || body.examGroupId || 'group1'),
      examGroupId: String(body.examGroupId || body.category || 'group1'),
      subjectId: body.subjectId ? String(body.subjectId) : undefined,
      standard: rawStandard,
      standardId: rawStandard,
      subject: String(body.subject || 'General Studies'),
      unitId: Number(body.unitId || 1),
      unitTitle: body.unitTitle ? String(body.unitTitle) : undefined,
      lessonTitle: String(body.lessonTitle || '').trim(),
      lessonId: body.lessonId ? String(body.lessonId) : undefined,
      topic: body.topic ? String(body.topic) : undefined,
      language: body.language === 'tamil' ? 'tamil' : 'english',
      questionCount: rawCount,
      difficulty: body.difficulty || 'Mixed',
      provider: body.provider || 'gemini',
      textbookId: body.textbookId ? Number(body.textbookId) : undefined,
      customText: body.customText ? String(body.customText) : undefined,
      targetSystem: body.targetSystem === 'main_practice' ? 'main_practice' : 'study_materials',
    };

    if (!config.lessonTitle) {
      return res.status(400).json({
        status: 'error',
        message: 'lessonTitle is required to start the AI Agent Workflow.',
      });
    }

    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const workflow = await aiWorkflowOrchestratorService.startWorkflow(config, adminName);

    return res.status(201).json({
      status: 'success',
      workflow,
    });
  } catch (err: any) {
    console.error('[AI Workflow /start Error]:', err);
    return res.status(400).json({
      status: 'error',
      message: err?.message || 'Failed to start AI workflow.',
    });
  }
});

/**
 * GET /api/admin/ai-workflow/:workflowId
 * Returns the full persisted snapshot of a workflow run.
 */
router.get('/:workflowId', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const workflow = await aiWorkflowOrchestratorService.getWorkflow(req.params.workflowId);
    if (!workflow) {
      return res.status(404).json({ status: 'error', message: 'Workflow not found.' });
    }
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    console.error('[AI Workflow GET Error]:', err);
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load workflow.' });
  }
});

/**
 * GET /api/admin/ai-workflow/:workflowId/stream
 * Real-time SSE (`text/event-stream`) endpoint with `Last-Event-ID` replay & deduplication.
 */
router.get('/:workflowId/stream', requireAdminAuth, async (req: Request, res: Response) => {
  const { workflowId } = req.params;
  const workflow = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
  if (!workflow) {
    return res.status(404).json({ status: 'error', message: 'Workflow not found.' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const headerLastId = req.headers['last-event-id'];
  const queryLastId = req.query.lastEventId;
  const afterEventId = Math.max(
    0,
    Number(headerLastId ?? queryLastId ?? 0) || 0
  );

  const sentEventIds = new Set<number>();

  const writeSseEvent = (evt: WorkflowEventRecord) => {
    if (res.writableEnded || sentEventIds.has(evt.eventId)) return;
    sentEventIds.add(evt.eventId);
    res.write(`id: ${evt.eventId}\n`);
    res.write(`event: ${evt.eventType}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };

  // Send initial full state snapshot so reconnecting clients synchronize immediately
  res.write(`event: snapshot\n`);
  res.write(`data: ${JSON.stringify({ workflow })}\n\n`);

  // Replay any missed events since Last-Event-ID
  try {
    const missedEvents = await aiWorkflowOrchestratorService.getEventsSince(workflowId, afterEventId);
    for (const evt of missedEvents) {
      writeSseEvent(evt);
    }
  } catch (err) {
    console.warn('[AI Workflow SSE Replay Warning]:', err);
  }

  // Subscribe to live events
  const unsubscribe = aiWorkflowOrchestratorService.subscribe(workflowId, (evt) => {
    writeSseEvent(evt);
  });

  // Keep-alive heartbeat every 15s
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    if (!res.writableEnded) {
      res.end();
    }
  });
});

/**
 * POST /api/admin/ai-workflow/:workflowId/pause
 */
router.post('/:workflowId/pause', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const workflow = await aiWorkflowOrchestratorService.pauseWorkflow(req.params.workflowId);
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to pause workflow.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/resume
 */
router.post('/:workflowId/resume', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const workflow = await aiWorkflowOrchestratorService.resumeWorkflow(req.params.workflowId);
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to resume workflow.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/stop
 */
router.post('/:workflowId/stop', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const workflow = await aiWorkflowOrchestratorService.stopWorkflow(req.params.workflowId);
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to stop workflow.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/retry
 */
router.post('/:workflowId/retry', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const workflow = await aiWorkflowOrchestratorService.retryFailedStage(req.params.workflowId);
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to retry failed stage.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/approve
 * Mandatory Admin Approval endpoint — triggers Publishing Agent -> Live Website.
 */
router.post('/:workflowId/approve', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const workflow = await aiWorkflowOrchestratorService.approveAndPublish(req.params.workflowId, adminName);
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to approve and publish workflow.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/reject
 * Mandatory Admin Rejection endpoint — keeps questions in staging, routes back to revision.
 */
router.post('/:workflowId/reject', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const reason = req.body?.reason ? String(req.body.reason) : undefined;
    const workflow = await aiWorkflowOrchestratorService.rejectStagingBatch(
      req.params.workflowId,
      adminName,
      reason
    );
    return res.status(200).json({ status: 'success', workflow });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to reject workflow.' });
  }
});

export default router;
