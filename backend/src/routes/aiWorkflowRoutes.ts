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
import {
  fullSyllabusAutomationService,
  ALLOWED_QUESTIONS_PER_LESSON,
  AllowedQuestionsPerLesson,
  AUTOMATION_BATCH_SIZE,
} from '../services/fullSyllabusAutomationService';
import { geminiQueueService } from '../services/ai/providers/gemini/geminiQueueService';
import { getGeminiModel, getGeminiApiKey } from '../services/ai/providers/gemini/gemini.config';
import {
  getOllamaBaseUrl,
  getOllamaModel,
  isLocalOllamaEnvironmentAllowed,
} from '../services/ai/providers/ollama/ollama.config';
import { OllamaService } from '../services/ai/providers/ollama/ollama.service';
import {
  getNvidiaApiKey,
  getNvidiaBaseUrl,
  getNvidiaModel,
} from '../services/ai/providers/nemotron/nemotron.config';
import { NemotronService } from '../services/ai/providers/nemotron/nemotron.service';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { checkGoogleDrivePreflightHealth } from '../services/aiWorkflowTextbookResolver';

const router = Router();

/**
 * GET /api/admin/ai-workflow/stream
 * Persistent Admin-Only Live SSE Stream (connects immediately when Admin opens Live Workflow,
 * even before any job is started). Streams live events for BOTH Single Lesson workflows
 * and Sequential Full Syllabus Automation jobs, with periodic heartbeat events.
 */
router.get('/stream', requireAdminAuth, async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Immediately confirm live SSE connection
  res.write(`event: connected\n`);
  res.write(`data: ${JSON.stringify({ status: 'connected', ts: new Date().toISOString() })}\n\n`);

  // Send current persisted snapshots so dashboard synchronizes on connect / reconnect
  try {
    const [activeWorkflow, activeFullSyllabusJob, activeProviderCfg] = await Promise.all([
      aiWorkflowOrchestratorService.getLatestWorkflow().catch(() => null),
      fullSyllabusAutomationService.getLatestJob().catch(() => null),
      AIProviderConfigService.getActiveProvider().catch(() => null),
    ]);
    if (!res.writableEnded) {
      res.write(`event: snapshot\n`);
      res.write(
        `data: ${JSON.stringify({
          workflow: activeWorkflow,
          fullSyllabusJob: activeFullSyllabusJob,
          activeProvider: activeProviderCfg
            ? {
                provider: activeProviderCfg.provider,
                name: activeProviderCfg.name,
                model: activeProviderCfg.model,
                isActive: true,
                status: activeProviderCfg.connected ? 'CONNECTED' : 'READY',
                endpoint:
                  activeProviderCfg.provider === 'ollama'
                    ? getOllamaBaseUrl()
                    : activeProviderCfg.provider === 'nemotron'
                    ? `${getNvidiaBaseUrl()}/chat/completions`
                    : undefined,
              }
            : null,
        })}\n\n`
      );
    }
  } catch (err) {
    console.warn('[AI Workflow Global SSE Snapshot Warning]:', err);
  }

  const unsubWorkflow = aiWorkflowOrchestratorService.subscribeAll((evt: WorkflowEventRecord) => {
    if (res.writableEnded) return;
    res.write(`id: ${evt.eventId}\n`);
    res.write(`event: ${evt.eventType}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  });

  const unsubFull = fullSyllabusAutomationService.subscribeAll((evt: Record<string, unknown>) => {
    if (res.writableEnded) return;
    res.write(`event: full_syllabus_update\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(`event: heartbeat\n`);
      res.write(`data: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubWorkflow();
    unsubFull();
    if (!res.writableEnded) {
      res.end();
    }
  });
});

/**
 * GET /api/admin/ai-workflow/health
 * Live Gemini Queue/Model Telemetry + Google Drive OAuth Preflight Health for the Admin Dashboard.
 */
router.get('/health', requireAdminAuth, async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  try {
    const ollamaAllowed = isLocalOllamaEnvironmentAllowed();
    const [driveHealth, ollamaStatus, nemotronStatus, activeProviderCfg] = await Promise.all([
      checkGoogleDrivePreflightHealth(),
      ollamaAllowed ? OllamaService.getStatus().catch(() => null) : Promise.resolve(null),
      NemotronService.getStatus().catch(() => null),
      AIProviderConfigService.getActiveProvider().catch(() => null),
    ]);
    const geminiTelemetry = geminiQueueService.getTelemetry();
    return res.status(200).json({
      status: 'success',
      activeProvider: activeProviderCfg
        ? {
            provider: activeProviderCfg.provider,
            name: activeProviderCfg.name,
            model: activeProviderCfg.model,
            isActive: true,
            status: activeProviderCfg.connected ? 'CONNECTED' : 'READY',
            endpoint:
              activeProviderCfg.provider === 'ollama'
                ? (ollamaStatus?.endpoint || getOllamaBaseUrl())
                : activeProviderCfg.provider === 'nemotron'
                ? `${nemotronStatus?.baseUrl || getNvidiaBaseUrl()}/chat/completions`
                : undefined,
          }
        : null,
      gemini: {
        configured: getGeminiApiKey().length > 5,
        primaryModel: getGeminiModel(),
        ...geminiTelemetry,
      },
      nemotron: {
        configured: Boolean(nemotronStatus?.configured || getNvidiaApiKey().length >= 16),
        connected: Boolean(nemotronStatus?.connected),
        status: nemotronStatus?.status || (getNvidiaApiKey().length >= 16 ? 'READY' : 'OFFLINE'),
        model: nemotronStatus?.model || getNvidiaModel(),
        baseUrl: nemotronStatus?.baseUrl || getNvidiaBaseUrl(),
        endpoint: `${nemotronStatus?.baseUrl || getNvidiaBaseUrl()}/chat/completions`,
        lastExecution: nemotronStatus?.lastExecution || null,
        message: nemotronStatus?.connected
          ? `Connected to NVIDIA Nemotron (${nemotronStatus.model || getNvidiaModel()})`
          : nemotronStatus?.configured || getNvidiaApiKey().length >= 16
          ? `NVIDIA Nemotron configured (${nemotronStatus?.model || getNvidiaModel()})`
          : 'NVIDIA_API_KEY is not configured in backend environment.',
      },
      ollama: ollamaAllowed
        ? {
            available: true,
            localhostOnly: true,
            configured: Boolean(ollamaStatus?.configured),
            connected: Boolean(ollamaStatus?.connected),
            status: ollamaStatus?.status || 'OFFLINE',
            endpoint: ollamaStatus?.endpoint || getOllamaBaseUrl(),
            model: ollamaStatus?.model || getOllamaModel(),
            installedModels: ollamaStatus?.installedModels || [],
            message: ollamaStatus?.connected
              ? `Connected to ${ollamaStatus.endpoint || getOllamaBaseUrl()} (${ollamaStatus.model || getOllamaModel()})`
              : `Ollama offline or model "${ollamaStatus?.model || getOllamaModel()}" unavailable on localhost.`,
          }
        : {
            available: false,
            localhostOnly: true,
            configured: false,
            connected: false,
            status: 'DISABLED',
            endpoint: null,
            model: null,
            installedModels: [],
            message: 'Ollama Local AI is restricted to localhost environments.',
          },
      googleDrive: driveHealth,
      checkedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[AI Workflow /health Error]:', err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to check pipeline health.',
    });
  }
});

/**
 * GET /api/admin/ai-workflow/active
 * Recovers the latest workflow run state from PostgreSQL (for page refresh recovery).
 */
router.get('/active', requireAdminAuth, async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    const [latest, recent, activeProviderCfg] = await Promise.all([
      aiWorkflowOrchestratorService.getLatestWorkflow(),
      aiWorkflowOrchestratorService.listRecentWorkflows(10),
      AIProviderConfigService.getActiveProvider().catch(() => null),
    ]);
    return res.status(200).json({
      status: 'success',
      activeWorkflow: latest,
      activeProvider: activeProviderCfg
        ? {
            provider: activeProviderCfg.provider,
            name: activeProviderCfg.name,
            model: activeProviderCfg.model,
            isActive: true,
            status: activeProviderCfg.connected ? 'CONNECTED' : 'READY',
            endpoint:
              activeProviderCfg.provider === 'ollama'
                ? getOllamaBaseUrl()
                : activeProviderCfg.provider === 'nemotron'
                ? `${getNvidiaBaseUrl()}/chat/completions`
                : undefined,
          }
        : null,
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
        message: 'questionCount must be an integer between 1 and 100. Maximum allowed is 100 MCQs per generation request.',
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
      provider:
        body.provider === 'ollama' ||
        body.provider === 'claude' ||
        body.provider === 'openai' ||
        body.provider === 'gemini' ||
        body.provider === 'nemotron'
          ? body.provider
          : undefined,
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

// ============================================================================
// SEQUENTIAL FULL SYLLABUS AUTOMATION ROUTES (ADMIN-ONLY)
// Must be declared BEFORE `/:workflowId` wildcard routes!
// ============================================================================

/**
 * GET /api/admin/ai-workflow/full-syllabus/jobs
 * Lists recent Full Syllabus Automation jobs and returns the latest job snapshot.
 */
router.get('/full-syllabus/jobs', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const [activeJob, jobs] = await Promise.all([
      fullSyllabusAutomationService.getLatestJob(),
      fullSyllabusAutomationService.listJobs(20),
    ]);
    return res.status(200).json({
      status: 'success',
      activeJob,
      jobs,
    });
  } catch (err: any) {
    console.error('[Full Syllabus /jobs Error]:', err);
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load automation jobs.' });
  }
});

/**
 * GET /api/admin/ai-workflow/full-syllabus/preview
 * Returns real mapped syllabus counts for a TNPSC Group + Subject (+ optional Standard 6..12).
 */
router.get('/full-syllabus/preview', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const tnpscGroup = String(req.query.group || req.query.tnpscGroup || 'group1').trim();
    const subjectSlug = String(req.query.subject || req.query.subjectSlug || 'general-studies').trim();
    const rawStd = req.query.standard ?? req.query.standardNumber;
    let selectedStandard: number | undefined;
    if (rawStd !== undefined && String(rawStd).trim() !== '' && String(rawStd).trim().toLowerCase() !== 'all') {
      const parsedStd = Number(rawStd);
      if (!Number.isInteger(parsedStd) || parsedStd < 6 || parsedStd > 12) {
        return res.status(400).json({
          status: 'error',
          message: 'standard must be an integer between 6 and 12.',
        });
      }
      selectedStandard = parsedStd;
    }

    const rawQ = req.query.questionsPerLesson;
    const questionsPerLesson =
      rawQ !== undefined && ALLOWED_QUESTIONS_PER_LESSON.includes(Number(rawQ) as AllowedQuestionsPerLesson)
        ? Number(rawQ)
        : 100;

    const lessons = await fullSyllabusAutomationService.resolveSyllabusLessonsFromDb(
      tnpscGroup,
      subjectSlug,
      selectedStandard
    );
    const stdSet = new Set<number>();
    const unitSet = new Set<string>();
    for (const l of lessons) {
      stdSet.add(l.standardNumber);
      unitSet.add(`${l.standardNumber}::${l.unitNumber}`);
    }
    const batchesPerLesson = Math.max(1, Math.ceil(questionsPerLesson / AUTOMATION_BATCH_SIZE));
    return res.status(200).json({
      status: 'success',
      tnpscGroup,
      subjectSlug,
      selectedStandard: selectedStandard ?? null,
      totalStandards: stdSet.size,
      standards: Array.from(stdSet).sort((a, b) => a - b),
      totalUnits: unitSet.size,
      totalLessons: lessons.length,
      questionsPerLesson,
      batchesPerLesson,
      totalQuestionsTargeted: lessons.length * questionsPerLesson,
    });
  } catch (err: any) {
    console.error('[Full Syllabus /preview Error]:', err);
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to preview syllabus scope.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/start
 * Starts Standard-wise Sequential Full Syllabus Automation with:
 * 1. TNPSC Examination Group (`tnpscGroup`)
 * 2. Subject Selection (`subjectSlug`)
 * 3. Standard Selection (`standardNumber`: 6..12)
 * 4. Questions Count Per Lesson (`questionsPerLesson`: 20 | 30 | 50 | 80 | 100)
 */
router.post('/full-syllabus/start', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const tnpscGroup = String(body.tnpscGroup || body.group || body.examGroupId || '').trim();
    const subjectSlug = String(body.subjectSlug || body.subjectId || body.subject || '').trim();
    const subjectName = body.subjectName ? String(body.subjectName).trim() : undefined;

    if (!tnpscGroup || !subjectSlug) {
      return res.status(400).json({
        status: 'error',
        message: 'TNPSC Examination Group (tnpscGroup) and Subject (subjectSlug) are required.',
      });
    }

    const rawStd = body.standardNumber ?? body.standard;
    let standardNumber: number | null = null;
    if (rawStd !== undefined && rawStd !== null && String(rawStd).trim() !== '') {
      const parsedStd = Number(rawStd);
      if (!Number.isInteger(parsedStd) || parsedStd < 6 || parsedStd > 12) {
        return res.status(400).json({
          status: 'error',
          message: 'Standard selection must be between 6th Standard and 12th Standard (6–12).',
        });
      }
      standardNumber = parsedStd;
    }

    const rawQ = body.questionsPerLesson ?? body.questionCount;
    let questionsPerLesson: number | undefined;
    if (rawQ !== undefined && rawQ !== null && String(rawQ).trim() !== '') {
      const parsedQ = Number(rawQ);
      if (!ALLOWED_QUESTIONS_PER_LESSON.includes(parsedQ as AllowedQuestionsPerLesson)) {
        return res.status(400).json({
          status: 'error',
          message: 'Questions Count Per Lesson must be 20, 30, 50, 80, or 100.',
        });
      }
      questionsPerLesson = parsedQ;
    }

    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const job = await fullSyllabusAutomationService.startAutomationJob(
      {
        tnpscGroup,
        subjectSlug,
        subjectName,
        standardNumber,
        questionsPerLesson,
        strictStandardMode: standardNumber != null,
        language: body.language === 'tamil' ? 'tamil' : body.language === 'english' ? 'english' : undefined,
        difficulty: body.difficulty || undefined,
        provider:
          body.provider === 'ollama' ||
          body.provider === 'claude' ||
          body.provider === 'openai' ||
          body.provider === 'gemini' ||
          body.provider === 'nemotron'
            ? body.provider
            : undefined,
      },
      adminName
    );
    return res.status(201).json({ status: 'success', job });
  } catch (err: any) {
    console.error('[Full Syllabus /start Error]:', err);
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to start Full Syllabus Automation.' });
  }
});

/**
 * GET /api/admin/ai-workflow/full-syllabus/jobs/:jobId
 */
router.get('/full-syllabus/jobs/:jobId', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const job = await fullSyllabusAutomationService.getJobSnapshot(req.params.jobId);
    if (!job) {
      return res.status(404).json({ status: 'error', message: 'Automation job not found.' });
    }
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load automation job.' });
  }
});

/**
 * GET /api/admin/ai-workflow/full-syllabus/jobs/:jobId/stream
 * Real-time SSE stream for Full Syllabus Automation job progress.
 */
router.get('/full-syllabus/jobs/:jobId/stream', requireAdminAuth, async (req: Request, res: Response) => {
  const { jobId } = req.params;
  const job = await fullSyllabusAutomationService.getJobSnapshot(jobId);
  if (!job) {
    return res.status(404).json({ status: 'error', message: 'Automation job not found.' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`event: snapshot\n`);
  res.write(`data: ${JSON.stringify({ job })}\n\n`);

  const unsub = fullSyllabusAutomationService.subscribe(jobId, (evt) => {
    if (res.writableEnded) return;
    res.write(`event: ${String(evt.eventType || 'update')}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(`event: heartbeat\n`);
      res.write(`data: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsub();
    if (!res.writableEnded) res.end();
  });
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/pause
 */
router.post('/full-syllabus/jobs/:jobId/pause', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const job = await fullSyllabusAutomationService.pauseJob(req.params.jobId);
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to pause automation job.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/resume
 */
router.post('/full-syllabus/jobs/:jobId/resume', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const job = await fullSyllabusAutomationService.resumeJob(req.params.jobId, adminName);
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to resume automation job.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/stop
 */
router.post('/full-syllabus/jobs/:jobId/stop', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const job = await fullSyllabusAutomationService.stopJob(req.params.jobId);
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to stop automation job.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/retry
 * Retries a specific failed lesson (`{ taskId }`) or all failed lessons in the job.
 */
router.post('/full-syllabus/jobs/:jobId/retry', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const taskId = req.body?.taskId ? String(req.body.taskId) : undefined;
    const job = await fullSyllabusAutomationService.retryFailedLesson(req.params.jobId, taskId, adminName);
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to retry failed lesson.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/retry-batch
 * Retries ONLY a specific failed batch (or failed batches in a lesson) without touching completed batches.
 */
router.post('/full-syllabus/jobs/:jobId/retry-batch', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const taskId = req.body?.taskId ? String(req.body.taskId).trim() : '';
    const batchNumber =
      req.body?.batchNumber !== undefined && req.body?.batchNumber !== null
        ? Number(req.body.batchNumber)
        : undefined;
    if (!taskId) {
      return res.status(400).json({ status: 'error', message: 'taskId is required to retry a failed batch.' });
    }
    const job = await fullSyllabusAutomationService.retryFailedBatch(
      req.params.jobId,
      taskId,
      batchNumber,
      adminName
    );
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to retry failed batch.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/resume-lesson
 * Resumes an interrupted, failed, or partially completed lesson from its last checkpoint
 * without touching completed batches.
 */
router.post('/full-syllabus/jobs/:jobId/resume-lesson', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const taskId = req.body?.taskId ? String(req.body.taskId).trim() : '';
    if (!taskId) {
      return res.status(400).json({ status: 'error', message: 'taskId is required to resume a lesson.' });
    }
    const job = await fullSyllabusAutomationService.resumeLessonTask(
      req.params.jobId,
      taskId,
      adminName
    );
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to resume lesson.' });
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/resume-all-pending
 * Resumes all pending, failed, and partially completed lessons in the job without touching completed batches.
 */
router.post('/full-syllabus/jobs/:jobId/resume-all-pending', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const job = await fullSyllabusAutomationService.retryFailedLesson(
      req.params.jobId,
      undefined,
      adminName
    );
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    // If no failed/partial lessons exist, simply resume pending lessons
    try {
      const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
      const job = await fullSyllabusAutomationService.resumeJob(req.params.jobId, adminName);
      return res.status(200).json({ status: 'success', job });
    } catch (resumeErr: any) {
      return res.status(400).json({
        status: 'error',
        message: resumeErr?.message || err?.message || 'Failed to resume pending lessons.',
      });
    }
  }
});

/**
 * POST /api/admin/ai-workflow/full-syllabus/jobs/:jobId/sync
 * Syncs live PostgreSQL counts and task statuses for the job.
 */
router.post('/full-syllabus/jobs/:jobId/sync', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const job = await fullSyllabusAutomationService.syncDatabaseCounts(req.params.jobId);
    return res.status(200).json({ status: 'success', job });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to sync database counts.' });
  }
});

/**
 * GET /api/admin/ai-workflow/approval/pending
 * Lists workflow batches awaiting Admin approval or needing publishing retry (Admin-only).
 */
router.get('/approval/pending', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const limit = Number(req.query.limit || 20);
    const batches = await aiWorkflowOrchestratorService.getPendingApprovalBatches(limit);
    return res.status(200).json({ status: 'success', batches });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load pending approval batches.' });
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
      res.write(`event: heartbeat\n`);
      res.write(`data: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`);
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
 * GET /api/admin/ai-workflow/:workflowId/batch-questions
 * Retrieves all verified/staged questions for a batch with answers, explanations, and eligibility status.
 */
router.get('/:workflowId/batch-questions', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const data = await aiWorkflowOrchestratorService.getBatchQuestionsForReview(req.params.workflowId);
    return res.status(200).json({ status: 'success', ...data });
  } catch (err: any) {
    const code = /not found/i.test(String(err?.message || '')) ? 404 : 400;
    return res.status(code).json({ status: 'error', message: err?.message || 'Failed to load batch questions.' });
  }
});

/**
 * GET /api/admin/ai-workflow/:workflowId/publishing-logs
 * Returns Stage 12–14 approval summary, publishing execution status, and detailed logs.
 */
router.get('/:workflowId/publishing-logs', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const data = await aiWorkflowOrchestratorService.getPublishingStatusAndLogs(req.params.workflowId);
    return res.status(200).json({ ...data, workflowStatus: data.status, status: 'success' });
  } catch (err: any) {
    const code = /not found/i.test(String(err?.message || '')) ? 404 : 400;
    return res.status(code).json({ status: 'error', message: err?.message || 'Failed to load publishing logs.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/approve
 * One-Click Admin Approval endpoint — validates & bulk-approves all eligible verified questions in the batch,
 * then automatically triggers Stage 13 Publishing Agent -> Stage 14 Live Website.
 */
router.post('/:workflowId/approve', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const autoPublish = req.body?.autoPublish !== false;
    const workflow = await aiWorkflowOrchestratorService.approveAndPublish(req.params.workflowId, adminName, {
      autoPublish,
    });
    return res.status(200).json({
      status: 'success',
      workflow,
      approvalSummary: workflow.approvalSummary,
    });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to approve and publish workflow.' });
  }
});

/**
 * POST /api/admin/ai-workflow/:workflowId/publish
 * Idempotent Stage 13 Publishing Agent trigger / retry for approved questions in a batch.
 * Preserves already-published questions and never creates duplicates.
 */
router.post('/:workflowId/publish', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminName = req.adminUser?.name || req.adminUser?.username || 'admin';
    const workflow = await aiWorkflowOrchestratorService.approveAndPublish(req.params.workflowId, adminName, {
      autoPublish: true,
      retryPublishOnly: true,
    });
    return res.status(200).json({
      status: 'success',
      workflow,
      approvalSummary: workflow.approvalSummary,
    });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to publish approved questions.' });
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
