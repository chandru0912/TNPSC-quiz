import { Router, Request, Response } from 'express';
import {
  optionalStudentAuth,
  requireAdminAuth,
  StudentAuthenticatedRequest,
} from '../middleware/auth';
import {
  addTestToAdminBatch,
  checkTestBatchPracticeAnswer,
  createAdminTestBatch,
  deleteAdminTestBatch,
  deleteAdminTestBatchTest,
  getTestBatchTestForRunner,
  listTestBatches,
  migrateUnitWiseMockTestsToTestBatches,
  submitTestBatchExam,
  updateAdminTestBatch,
  updateAdminTestBatchTest,
} from '../services/testBatchService';

const studentTestBatchRouter = Router();
export const adminTestBatchRouter = Router();

adminTestBatchRouter.use(requireAdminAuth);

// ---------------- Admin Endpoints ----------------
adminTestBatchRouter.post('/sync-mock-tests', async (_req: Request, res: Response) => {
  try {
    const result = await migrateUnitWiseMockTestsToTestBatches({ force: true });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to sync unit-wise mock tests.' });
  }
});

adminTestBatchRouter.get('/', async (req: Request, res: Response) => {
  try {
    const examGroup =
      typeof req.query.exam_group === 'string'
        ? req.query.exam_group
        : typeof req.query.exam === 'string'
          ? req.query.exam
          : undefined;
    const unit =
      typeof req.query.unit === 'string'
        ? req.query.unit
        : typeof req.query.unit_code === 'string'
          ? req.query.unit_code
          : undefined;
    const batches = await listTestBatches({ includeDrafts: true, includeQuestions: true, examGroup, unit });
    return res.status(200).json({ status: 'success', data: batches });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load test batches.' });
  }
});

adminTestBatchRouter.post('/', async (req: Request, res: Response) => {
  try {
    const created = await createAdminTestBatch(req.body || {});
    return res.status(201).json({ status: 'success', data: created });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to create test batch.' });
  }
});

adminTestBatchRouter.put('/:batchId(\\d+)', async (req: Request, res: Response) => {
  try {
    const updated = await updateAdminTestBatch(Number(req.params.batchId), req.body || {});
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Test batch not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to update test batch.' });
  }
});

adminTestBatchRouter.patch('/:batchId(\\d+)/status', async (req: Request, res: Response) => {
  try {
    const status = req.body?.status === 'published' ? 'published' : 'draft';
    const updated = await updateAdminTestBatch(Number(req.params.batchId), { status });
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Test batch not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to update batch status.' });
  }
});

adminTestBatchRouter.delete('/:batchId(\\d+)', async (req: Request, res: Response) => {
  try {
    const ok = await deleteAdminTestBatch(Number(req.params.batchId));
    if (!ok) {
      return res.status(404).json({ status: 'error', message: 'Test batch not found.' });
    }
    return res.status(200).json({ status: 'success' });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to delete test batch.' });
  }
});

adminTestBatchRouter.post('/:batchId(\\d+)/tests', async (req: Request, res: Response) => {
  try {
    const added = await addTestToAdminBatch(Number(req.params.batchId), req.body || {});
    if (!added) {
      return res.status(404).json({ status: 'error', message: 'Target test batch not found.' });
    }
    return res.status(201).json({ status: 'success', data: added });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to add test to batch.' });
  }
});

adminTestBatchRouter.put('/tests/:testId(\\d+)', async (req: Request, res: Response) => {
  try {
    const updated = await updateAdminTestBatchTest(Number(req.params.testId), req.body || {});
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Test not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to update test.' });
  }
});

adminTestBatchRouter.patch('/tests/:testId(\\d+)/status', async (req: Request, res: Response) => {
  try {
    const status = req.body?.status === 'published' ? 'published' : 'draft';
    const updated = await updateAdminTestBatchTest(Number(req.params.testId), { status });
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Test not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Failed to update test status.' });
  }
});

adminTestBatchRouter.delete('/tests/:testId(\\d+)', async (req: Request, res: Response) => {
  try {
    const ok = await deleteAdminTestBatchTest(Number(req.params.testId));
    if (!ok) {
      return res.status(404).json({ status: 'error', message: 'Test not found.' });
    }
    return res.status(200).json({ status: 'success' });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to delete test.' });
  }
});

// ---------------- Student / Public Endpoints ----------------
studentTestBatchRouter.get('/', async (req: Request, res: Response) => {
  try {
    const examGroup =
      typeof req.query.exam_group === 'string'
        ? req.query.exam_group
        : typeof req.query.exam === 'string'
          ? req.query.exam
          : undefined;
    const unit =
      typeof req.query.unit === 'string'
        ? req.query.unit
        : typeof req.query.unit_code === 'string'
          ? req.query.unit_code
          : undefined;
    const batches = await listTestBatches({ includeDrafts: false, includeQuestions: false, examGroup, unit });
    return res.status(200).json({ status: 'success', data: batches });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load test batches.' });
  }
});

studentTestBatchRouter.get('/tests/:testId(\\d+)', async (req: Request, res: Response) => {
  try {
    const data = await getTestBatchTestForRunner(Number(req.params.testId));
    if (!data) {
      return res.status(404).json({ status: 'error', message: 'Published batch test not found.' });
    }
    return res.status(200).json({ status: 'success', data });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load batch test.' });
  }
});

studentTestBatchRouter.post('/tests/:testId(\\d+)/practice/check', async (req: Request, res: Response) => {
  try {
    const { questionId, selectedOption } = req.body || {};
    if (questionId === undefined || typeof selectedOption !== 'number') {
      return res.status(400).json({ status: 'error', message: 'questionId and selectedOption are required.' });
    }
    const result = await checkTestBatchPracticeAnswer(Number(req.params.testId), questionId, selectedOption);
    if (!result) {
      return res.status(404).json({ status: 'error', message: 'Question not found in batch test.' });
    }
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to check answer.' });
  }
});

studentTestBatchRouter.post(
  '/tests/:testId(\\d+)/submit',
  optionalStudentAuth,
  async (req: StudentAuthenticatedRequest, res: Response) => {
    try {
      const { answers = {}, timeSpentSeconds = 0 } = req.body || {};
      const result = await submitTestBatchExam(
        Number(req.params.testId),
        answers,
        Number(timeSpentSeconds),
        req.studentUser?.studentId ?? null
      );
      if (!result) {
        return res.status(404).json({ status: 'error', message: 'Batch test not found.' });
      }
      return res.status(200).json({ status: 'success', data: result });
    } catch (err: any) {
      return res.status(500).json({ status: 'error', message: err?.message || 'Failed to submit batch test.' });
    }
  }
);

export default studentTestBatchRouter;
