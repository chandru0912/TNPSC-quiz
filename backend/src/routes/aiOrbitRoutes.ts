/**
 * Admin-Only AI ASPIRANT ORBIT Routes
 * Mounted at /api/admin/orbit (and compatibility aliases)
 *
 * SECURITY: EVERY route enforces `requireAdminAuth`. Student JWTs receive HTTP 403; unauthenticated receive 401.
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth, AuthenticatedRequest } from '../middleware/auth';
import {
  aiOrbitService,
  type OrbitAgentId,
  type OrbitTaskType,
} from '../services/aiOrbitService';

const router = Router();

// Enforce Admin-only authentication globally for the entire AI Aspirant Orbit API
router.use(requireAdminAuth);

const VALID_AGENT_IDS = new Set<OrbitAgentId>([
  'orbit_head',
  'agent_a1_syllabus',
  'agent_a2_generation',
  'agent_a3_verification',
  'agent_a4_duplicate',
  'agent_a5_publishing',
  'agent_b1_textbook',
  'agent_b2_extraction',
  'agent_b3_notes_gen',
  'agent_b4_notes_verify',
  'agent_b5_notes_publish',
  'agent_c1_planner',
  'agent_c2_generator',
  'agent_c3_validator',
  'agent_c4_reviewer',
  'agent_c5_publisher',
  'agent_d1_collector',
  'agent_d2_extractor',
  'agent_d3_verifier',
  'agent_d4_organizer',
  'agent_d5_publisher',
]);

const VALID_TASK_TYPES = new Set<OrbitTaskType>([
  'question_bank_workflow',
  'question_bank_audit',
  'question_bank_publish',
  'study_notes_workflow',
  'study_notes_audit',
  'study_notes_publish',
  'mock_test_workflow',
  'mock_test_audit',
  'mock_test_publish',
  'previous_papers_audit',
  'previous_papers_publish',
]);

/**
 * GET /api/admin/orbit/overview
 */
router.get('/overview', async (_req: Request, res: Response) => {
  try {
    const overview = await aiOrbitService.getOverview();
    return res.status(200).json({ status: 'success', ...overview });
  } catch (err: any) {
    console.error('[AI Orbit /overview Error]:', err);
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load AI Aspirant Orbit.' });
  }
});

/**
 * GET /api/admin/orbit/stream
 * Real-time SSE stream pushing live Orbit agent transitions, task updates, and activity logs.
 */
router.get('/stream', async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  try {
    const overview = await aiOrbitService.getOverview();
    res.write(`event: snapshot\n`);
    res.write(`data: ${JSON.stringify(overview)}\n\n`);
  } catch (err) {
    console.warn('[AI Orbit SSE snapshot warning]:', err);
  }

  const unsub = aiOrbitService.subscribe((evt) => {
    if (res.writableEnded) return;
    res.write(`id: ${evt.eventId}\n`);
    res.write(`event: ${evt.eventType}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsub();
    if (!res.writableEnded) res.end();
  });
});

/**
 * POST /api/admin/orbit/tasks/dispatch
 */
router.post('/tasks/dispatch', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const taskType = String(body.taskType || '') as OrbitTaskType;
    if (!VALID_TASK_TYPES.has(taskType)) {
      return res.status(400).json({ status: 'error', message: `Invalid taskType "${taskType}".` });
    }
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const task = await aiOrbitService.dispatchTask({
      taskType,
      title: body.title ? String(body.title) : undefined,
      payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
      adminUser,
    });
    return res.status(201).json({ status: 'success', task });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to dispatch Orbit task.' });
  }
});

/**
 * POST /api/admin/orbit/pipelines/:workflowId/stop
 * Also reachable via /api/admin/agents/pipeline/:workflowId/stop
 * Stops an active pipeline (accepts workflowId, taskId, or "active").
 */
const handleStopPipeline = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const workflowId = String(req.params.workflowId || 'active').trim();
    const reason = req.body?.reason ? String(req.body.reason).trim() : undefined;
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const result = await aiOrbitService.stopPipeline(workflowId, adminUser, reason);
    return res.status(200).json({ ...result, pipelineStatus: result.status, status: 'success' });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to stop pipeline.' });
  }
};

router.post('/pipelines/:workflowId/stop', handleStopPipeline);
router.post('/pipeline/:workflowId/stop', handleStopPipeline);

/**
 * POST /api/admin/orbit/pipelines/:workflowId/retry-stage
 * Retries ONLY the failed stage without re-running completed upstream agents.
 */
const handleRetryFailedStage = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const workflowId = String(req.params.workflowId || 'latest').trim();
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const task = await aiOrbitService.retryFailedStage(workflowId, adminUser);
    return res.status(200).json({ status: 'success', task });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to retry stage.' });
  }
};

router.post('/pipelines/:workflowId/retry-stage', handleRetryFailedStage);
router.post('/pipeline/:workflowId/retry-stage', handleRetryFailedStage);

/**
 * POST /api/admin/orbit/pipelines/:workflowId/resume
 * Resumes an interrupted, paused, or failed pipeline from the first incomplete stage using PostgreSQL state.
 */
const handleResumePipeline = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const workflowId = String(req.params.workflowId || 'latest').trim();
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const task = await aiOrbitService.resumePipeline(workflowId, adminUser);
    return res.status(200).json({ status: 'success', task });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to resume pipeline.' });
  }
};

router.post('/pipelines/:workflowId/resume', handleResumePipeline);
router.post('/pipeline/:workflowId/resume', handleResumePipeline);

/**
 * POST /api/admin/orbit/agents/:agentId/stop
 * Also reachable via /api/admin/agents/:agentId/stop
 * Stops an individual agent and blocks dependent downstream agents in its pipeline.
 */
const handleStopAgent = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const agentId = req.params.agentId as OrbitAgentId;
    if (!VALID_AGENT_IDS.has(agentId)) {
      return res.status(400).json({ status: 'error', message: 'Invalid agentId.' });
    }
    const reason = req.body?.reason ? String(req.body.reason).trim() : undefined;
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const result = await aiOrbitService.stopAgent(agentId, adminUser, reason);
    return res.status(200).json({ ...result, agentStatus: result.status, status: 'success' });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to stop agent.' });
  }
};

router.post('/agents/:agentId/stop', handleStopAgent);
router.post('/:agentId/stop', handleStopAgent);

/**
 * POST /api/admin/orbit/agents/:agentId/pause
 */
router.post('/agents/:agentId/pause', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const agentId = req.params.agentId as OrbitAgentId;
    if (!VALID_AGENT_IDS.has(agentId)) {
      return res.status(400).json({ status: 'error', message: 'Invalid agentId.' });
    }
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    await aiOrbitService.setAgentPaused(agentId, true, adminUser);
    return res.status(200).json({ status: 'success' });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to pause agent.' });
  }
});

/**
 * POST /api/admin/orbit/agents/:agentId/resume
 */
router.post('/agents/:agentId/resume', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const agentId = req.params.agentId as OrbitAgentId;
    if (!VALID_AGENT_IDS.has(agentId)) {
      return res.status(400).json({ status: 'error', message: 'Invalid agentId.' });
    }
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    await aiOrbitService.setAgentPaused(agentId, false, adminUser);
    return res.status(200).json({ status: 'success' });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to resume agent.' });
  }
});

/**
 * POST /api/admin/orbit/agents/:agentId/config
 */
router.post('/agents/:agentId/config', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const agentId = req.params.agentId as OrbitAgentId;
    if (!VALID_AGENT_IDS.has(agentId)) {
      return res.status(400).json({ status: 'error', message: 'Invalid agentId.' });
    }
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const agent = await aiOrbitService.updateAgentConfig(
      agentId,
      {
        displayName: req.body?.displayName ? String(req.body.displayName) : undefined,
        config: req.body?.config && typeof req.body.config === 'object' ? req.body.config : undefined,
      },
      adminUser
    );
    return res.status(200).json({ status: 'success', agent });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to update agent config.' });
  }
});

/**
 * POST /api/admin/orbit/tasks/:taskId/retry
 */
router.post('/tasks/:taskId/retry', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adminUser = req.adminUser?.name || req.adminUser?.username || 'admin';
    const task = await aiOrbitService.retryTask(req.params.taskId, adminUser);
    return res.status(201).json({ status: 'success', task });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to retry Orbit task.' });
  }
});

export default router;
