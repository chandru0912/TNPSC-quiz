import { Router, Request, Response } from 'express';
import {
  AuthenticatedRequest,
  optionalStudentAuth,
  requireAdminAuth,
  requireStudentAuth,
  StudentAuthenticatedRequest,
} from '../middleware/auth';
import {
  CURRENT_AFFAIRS_TOPICS,
  addCurrentAffairsItem,
  copyPreviousCurrentAffairsDay,
  deleteCurrentAffairsItem,
  getAdminCurrentAffairsDay,
  getAdminCurrentAffairsOverview,
  getStudentCurrentAffairsArchive,
  getStudentCurrentAffairsDay,
  getStudentCurrentAffairsMonth,
  getStudentCurrentAffairsToday,
  getTodayInIndia,
  importCurrentAffairsItems,
  recordCurrentAffairsAttempt,
  updateCurrentAffairsDay,
  updateCurrentAffairsItem,
} from '../services/currentAffairsService';

function sendError(res: Response, error: any, fallback: string) {
  const statusCode = Number(error?.statusCode) || 500;
  if (statusCode >= 500) console.error('[Current Affairs Error]:', error);
  return res.status(statusCode).json({
    status: 'error',
    message: error?.message || fallback,
  });
}

const router = Router();

router.get('/topics', (_req: Request, res: Response) => {
  return res.status(200).json({
    status: 'success',
    data: { today: getTodayInIndia(), topics: CURRENT_AFFAIRS_TOPICS },
  });
});

router.get('/today', optionalStudentAuth, async (req: StudentAuthenticatedRequest, res: Response) => {
  try {
    const data = await getStudentCurrentAffairsToday(req.studentUser?.studentId);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to load today’s Current Affairs.');
  }
});

router.get('/archive', optionalStudentAuth, async (req: StudentAuthenticatedRequest, res: Response) => {
  try {
    const data = await getStudentCurrentAffairsArchive(req.query.month, req.studentUser?.studentId);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to load Current Affairs archive.');
  }
});

router.get('/month/:month', optionalStudentAuth, async (req: StudentAuthenticatedRequest, res: Response) => {
  try {
    const data = await getStudentCurrentAffairsMonth(req.params.month, req.studentUser?.studentId);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to load monthly Current Affairs.');
  }
});

router.get('/days/:date', optionalStudentAuth, async (req: StudentAuthenticatedRequest, res: Response) => {
  try {
    const data = await getStudentCurrentAffairsDay(req.params.date, req.studentUser?.studentId);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to load Current Affairs for this date.');
  }
});

router.post(
  '/days/:date/attempt',
  requireStudentAuth,
  async (req: StudentAuthenticatedRequest, res: Response) => {
    try {
      const data = await recordCurrentAffairsAttempt(
        req.params.date,
        req.studentUser!.studentId,
        req.body?.answers,
        req.body?.timeSpentSeconds
      );
      return res.status(201).json({ status: 'success', data });
    } catch (error: any) {
      return sendError(res, error, 'Failed to save Current Affairs attempt.');
    }
  }
);

export const adminCurrentAffairsRouter = Router();
adminCurrentAffairsRouter.use(requireAdminAuth);

adminCurrentAffairsRouter.get('/overview', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await getAdminCurrentAffairsOverview(req.query.month);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to load Current Affairs admin overview.');
  }
});

adminCurrentAffairsRouter.get('/days/:date', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await getAdminCurrentAffairsDay(req.params.date, req.adminUser?.username);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to load Current Affairs day.');
  }
});

adminCurrentAffairsRouter.put('/days/:date', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await updateCurrentAffairsDay(req.params.date, req.body || {}, req.adminUser?.username);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to update Current Affairs day.');
  }
});

adminCurrentAffairsRouter.post('/days/:date/items', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await addCurrentAffairsItem(req.params.date, req.body || {}, req.adminUser?.username);
    return res.status(201).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to add Current Affairs item.');
  }
});

adminCurrentAffairsRouter.post('/days/:date/import', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const items = Array.isArray(body) ? body : body.items;
    const data = await importCurrentAffairsItems(
      req.params.date,
      items,
      {
        publish: Boolean(body.publish),
        title: body.title ? String(body.title) : undefined,
        summary: body.summary ? String(body.summary) : undefined,
      },
      req.adminUser?.username
    );
    return res.status(201).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to import Current Affairs items.');
  }
});

adminCurrentAffairsRouter.post('/days/:date/publish', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await updateCurrentAffairsDay(
      req.params.date,
      { status: 'published', publishAt: req.body?.publishAt ?? null },
      req.adminUser?.username
    );
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to publish Current Affairs day.');
  }
});

adminCurrentAffairsRouter.post('/days/:date/unpublish', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await updateCurrentAffairsDay(
      req.params.date,
      { status: 'staging' },
      req.adminUser?.username
    );
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to unpublish Current Affairs day.');
  }
});

adminCurrentAffairsRouter.post('/days/:date/copy-previous', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const data = await copyPreviousCurrentAffairsDay(
      req.params.date,
      {
        sourceDate: body.sourceDate,
        publish: Boolean(body.publish),
        publishAt: body.publishAt,
        title: body.title ? String(body.title) : undefined,
        summary: body.summary !== undefined ? String(body.summary) : undefined,
      },
      req.adminUser?.username
    );
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to copy previous day Current Affairs update.');
  }
});

adminCurrentAffairsRouter.put('/items/:itemId', async (req: Request, res: Response) => {
  try {
    const data = await updateCurrentAffairsItem(req.params.itemId, req.body || {});
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to update Current Affairs item.');
  }
});

adminCurrentAffairsRouter.delete('/items/:itemId', async (req: Request, res: Response) => {
  try {
    const data = await deleteCurrentAffairsItem(req.params.itemId);
    return res.status(200).json({ status: 'success', data });
  } catch (error: any) {
    return sendError(res, error, 'Failed to delete Current Affairs item.');
  }
});

export default router;
