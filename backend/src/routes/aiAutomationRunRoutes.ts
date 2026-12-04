/**
 * Admin-Only AI Agent Run Management Routes
 * Mounted at /api/admin/automation
 *
 * Endpoints:
 * - GET    /api/admin/automation/runs           (list runs with optional status filter)
 * - POST   /api/admin/automation/stop-all       (stop all active runs safely)
 * - POST   /api/admin/automation/:jobId/stop    (stop a specific run safely)
 * - DELETE /api/admin/automation/:jobId         (delete a single inactive run + exclusive staging MCQs)
 * - DELETE /api/admin/automation                (delete all runs after stopping + explicit confirmation)
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth } from '../middleware/auth';
import { aiAutomationRunManagementService } from '../services/aiAutomationRunManagementService';

const router = Router();

/**
 * GET /api/admin/automation/runs
 */
router.get('/runs', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const status = req.query.status ? String(req.query.status) : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    const result = await aiAutomationRunManagementService.listRuns({ status, limit });
    return res.status(200).json({
      status: 'success',
      ...result,
    });
  } catch (err: any) {
    console.error('[Admin Automation /runs Error]:', err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to load automation runs.',
    });
  }
});

/**
 * POST /api/admin/automation/stop-all
 */
router.post('/stop-all', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const reason = req.body?.reason ? String(req.body.reason) : 'Stopped all active runs by Administrator';
    const result = await aiAutomationRunManagementService.stopAllActiveRuns(reason);
    return res.status(200).json({
      status: 'success',
      message:
        result.totalStopped > 0
          ? `Stopped ${result.totalStopped} active automation run(s) safely.`
          : 'No active automation runs were executing.',
      ...result,
    });
  } catch (err: any) {
    console.error('[Admin Automation /stop-all Error]:', err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to stop active automation runs.',
    });
  }
});

/**
 * POST /api/admin/automation/:jobId/stop
 */
router.post('/:jobId/stop', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const reason = req.body?.reason ? String(req.body.reason) : 'Stopped by Administrator';
    const result = await aiAutomationRunManagementService.stopRun(req.params.jobId, reason);
    return res.status(200).json({
      status: 'success',
      jobId: result.jobId,
      runType: result.runType,
      runStatus: result.status,
      message: result.message,
    });
  } catch (err: any) {
    const isNotFound = /not found/i.test(err?.message || '');
    return res.status(isNotFound ? 404 : 400).json({
      status: 'error',
      message: err?.message || 'Failed to stop automation run.',
    });
  }
});

/**
 * DELETE /api/admin/automation/:jobId
 */
router.delete('/:jobId', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const outcome = await aiAutomationRunManagementService.deleteSingleRun(req.params.jobId);
    if (!outcome.ok) {
      return res.status(outcome.statusCode).json({
        status: 'error',
        message: outcome.message,
      });
    }
    return res.status(200).json({
      status: 'success',
      ...outcome,
    });
  } catch (err: any) {
    console.error('[Admin Automation DELETE /:jobId Error]:', err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to delete automation run.',
    });
  }
});

/**
 * DELETE /api/admin/automation
 * Requires explicit `{ confirmationText: "DELETE ALL RUNS" }`.
 */
router.delete('/', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const confirmationText = String(req.body?.confirmationText || '');
    const outcome = await aiAutomationRunManagementService.deleteAllRuns(confirmationText);
    if (!outcome.ok) {
      return res.status(outcome.statusCode).json({
        status: 'error',
        message: outcome.message,
      });
    }
    return res.status(200).json({
      status: 'success',
      ...outcome,
    });
  } catch (err: any) {
    console.error('[Admin Automation DELETE / Error]:', err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to delete all automation runs.',
    });
  }
});

export default router;
