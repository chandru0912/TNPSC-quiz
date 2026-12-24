/**
 * TNPSC Elite MCQ Generation Skill Routes
 * Dedicated Admin API endpoints for the Elite MCQ Generation Engine powered strictly by NVIDIA Nemotron 3 Ultra
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth, AuthenticatedRequest } from '../middleware/auth';
import {
  tnpscEliteMcqSkillService,
  EliteMcqGenerationRequest,
  EliteGenerationResult,
  EliteSkillStatus,
} from '../services/tnpscEliteMcqSkillService';

const router = Router();

router.get('/status', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const status: EliteSkillStatus = await tnpscEliteMcqSkillService.getStatus();
    return res.status(200).json({ status: 'ok', skill: status });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

router.post('/toggle', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ status: 'error', message: 'enabled boolean is required.' });
    }
    await tnpscEliteMcqSkillService.setEnabled(enabled);
    const status = await tnpscEliteMcqSkillService.getStatus();
    return res.status(200).json({
      status: 'ok',
      message: `Elite MCQ Generation Skill ${enabled ? 'enabled' : 'disabled'}.`,
      skill: status,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/admin/elite-mcq-skill/syllabus-options
 * Dynamically loads TNPSC Groups, Subjects, Standards 6-12, Terms, Units, Lessons, Topics & Textbooks
 */
router.get('/syllabus-options', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const options = await tnpscEliteMcqSkillService.getSyllabusOptions({
      examGroup: typeof req.query.examGroup === 'string' ? req.query.examGroup : undefined,
      subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
      standard: req.query.standard ? Number(req.query.standard) : undefined,
      term: typeof req.query.term === 'string' ? req.query.term : undefined,
      unitId: req.query.unitId ? Number(req.query.unitId) : undefined,
      lessonId: typeof req.query.lessonId === 'string' ? req.query.lessonId : undefined,
      language: req.query.language === 'tamil' ? 'tamil' : 'english',
    });
    return res.status(200).json({ status: 'ok', data: options });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to load syllabus options.' });
  }
});

/**
 * POST /api/admin/elite-mcq-skill/textbook-context
 * Reads and verifies the Samacheer Kalvi PDF textbook content, Important Concept Intelligence & Book-Back exercises
 */
router.post('/textbook-context', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const ctx = await tnpscEliteMcqSkillService.resolveTextbookContextForElite({
      examGroup: body.examGroup || 'group4',
      subject: body.subject || 'Science',
      standard: Number(body.standard || 6),
      term: body.term,
      unitId: Number(body.unitId || 1),
      unitTitle: body.unitTitle,
      lessonId: body.lessonId,
      lessonTitle: body.lessonTitle || body.topic || 'Unit 1',
      topic: body.topic,
      language: body.language === 'tamil' ? 'tamil' : 'english',
      textbookId: body.textbookId ? Number(body.textbookId) : undefined,
      textbookContent: body.textbookContent,
      sourcePages: Array.isArray(body.sourcePages) ? body.sourcePages : undefined,
    });
    const { content, ...metadata } = ctx;
    return res.status(200).json({
      status: 'ok',
      metadata,
      previewExcerpt: content.slice(0, 1500),
    });
  } catch (error: any) {
    return res.status(400).json({ status: 'error', message: error?.message || 'Unable to load textbook context.' });
  }
});

function buildEliteRequestFromBody(body: any): EliteMcqGenerationRequest {
  const requiredFields = ['examGroup', 'subject', 'standard', 'unitId', 'unitTitle', 'lessonTitle', 'questionTypes', 'language'];
  for (const field of requiredFields) {
    if (body[field] === undefined || body[field] === null || body[field] === '') {
      throw Object.assign(new Error(`Missing required field: ${field}`), { statusCode: 400 });
    }
  }
  const questionCount = body.questionCount !== undefined && body.questionCount !== null && body.questionCount !== ''
    ? Number(body.questionCount)
    : 100;
  if (!Number.isFinite(questionCount) || !Number.isInteger(questionCount) || questionCount < 1 || questionCount > 100) {
    throw Object.assign(new Error('questionCount must be an integer between 1 and 100 (max 100 per generation task)'), { statusCode: 400 });
  }
  const standard = Number(body.standard);
  if (!Number.isInteger(standard) || standard < 6 || standard > 12) {
    throw Object.assign(new Error('standard must be between 6 and 12'), { statusCode: 400 });
  }
  const rawProvider = body.provider ? String(body.provider).trim().toLowerCase() : undefined;
  const provider =
    rawProvider && ['nemotron', 'gemini', 'openai', 'ollama', 'claude'].includes(rawProvider)
      ? (rawProvider as EliteMcqGenerationRequest['provider'])
      : undefined;
  const rawFallback = body.fallbackProvider ? String(body.fallbackProvider).trim().toLowerCase() : undefined;
  const fallbackProvider =
    rawFallback && ['nemotron', 'gemini', 'openai', 'ollama', 'claude'].includes(rawFallback)
      ? (rawFallback as EliteMcqGenerationRequest['fallbackProvider'])
      : undefined;
  const dist = body.difficultyDistribution || {};
  return {
    ...(provider ? { provider } : {}),
    ...(body.modelOverride ? { modelOverride: String(body.modelOverride) } : {}),
    ...(fallbackProvider && fallbackProvider !== provider ? { fallbackProvider } : {}),
    ...(body.fallbackModel ? { fallbackModel: String(body.fallbackModel) } : {}),
    examGroup: body.examGroup,
    subject: body.subject,
    standard,
    term: body.term,
    unitId: Number(body.unitId),
    unitTitle: body.unitTitle,
    lessonTitle: body.lessonTitle,
    lessonId: body.lessonId,
    topic: body.topic,
    selectedTopics: body.selectedTopics,
    questionCount,
    subBatchSize: body.subBatchSize ? Math.min(10, Math.max(1, Number(body.subBatchSize))) : 10,
    difficultyDistribution: {
      EASY: Number(dist.EASY ?? dist.MODERATE ?? 20),
      MEDIUM: Number(dist.MEDIUM ?? dist.ADVANCED ?? 50),
      HARD: Number(dist.HARD ?? dist.EXPERT ?? 30),
    },
    questionTypes: Array.isArray(body.questionTypes) ? body.questionTypes : ['Conceptual Understanding'],
    language: body.language === 'tamil' ? 'tamil' : 'english',
    textbookContent: body.textbookContent,
    textbookId: body.textbookId ? Number(body.textbookId) : undefined,
    sourcePages: Array.isArray(body.sourcePages) ? body.sourcePages : undefined,
    minQualityScore: body.minQualityScore ? Number(body.minQualityScore) : undefined,
    strictDuplicateCheck: body.strictDuplicateCheck !== false,
    enableReverseQuestionDetection: body.enableReverseQuestionDetection !== false,
    enableCrossLanguageCheck: body.enableCrossLanguageCheck !== false,
    autoStage: Boolean(body.autoStage),
  };
}

/**
 * POST /api/admin/elite-mcq-skill/generate
 * Synchronous generation endpoint (auto-resolves textbook PDF content if textbookContent is omitted)
 */
router.post('/generate', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const request = buildEliteRequestFromBody(req.body || {});
    const result: EliteGenerationResult = await tnpscEliteMcqSkillService.generateEliteMcqs(request);
    return res.status(200).json({ status: 'ok', result });
  } catch (error: any) {
    console.error('[Elite Skill Generate] Error:', error);
    return res.status(error?.statusCode || 500).json({
      status: 'error',
      message: error.message || 'Failed to generate elite MCQs',
    });
  }
});

/**
 * POST /api/admin/elite-mcq-skill/jobs
 * Starts a persistent background Nemotron MCQ job for 10/25/50/100 questions without timeout risk
 */
router.post('/jobs', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const request = buildEliteRequestFromBody(req.body || {});
    const adminUsername = req.adminUser?.username || 'admin';
    const job = await tnpscEliteMcqSkillService.startEliteGenerationJob(request, adminUsername);
    return res.status(202).json({ status: 'ok', job });
  } catch (error: any) {
    return res.status(error?.statusCode || 500).json({
      status: 'error',
      message: error?.message || 'Failed to start Elite MCQ job.',
    });
  }
});

router.get('/jobs', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 15;
    const jobs = await tnpscEliteMcqSkillService.listEliteJobs(limit);
    return res.status(200).json({ status: 'ok', jobs });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to list jobs.' });
  }
});

router.get('/jobs/:jobId', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const job = await tnpscEliteMcqSkillService.getEliteJob(String(req.params.jobId));
    if (!job) {
      return res.status(404).json({ status: 'error', message: 'Generation job not found.' });
    }
    return res.status(200).json({ status: 'ok', job });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to read job.' });
  }
});

router.post('/jobs/:jobId/cancel', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    await tnpscEliteMcqSkillService.cancelEliteJob(String(req.params.jobId));
    return res.status(200).json({ status: 'ok', message: 'Cancellation requested.' });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to cancel job.' });
  }
});

/**
 * POST /api/admin/elite-mcq-skill/save-to-staging
 * Persists verified unique MCQs into PostgreSQL `questions` with status='staging' (requires Admin approval)
 */
router.post('/save-to-staging', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    if (!Array.isArray(body.questions) || body.questions.length === 0) {
      return res.status(400).json({ status: 'error', message: 'questions array is required.' });
    }
    const staged = await tnpscEliteMcqSkillService.saveEliteQuestionsToStaging({
      questions: body.questions,
      examGroup: body.examGroup || 'group4',
      subject: body.subject || 'General Studies',
      standard: Number(body.standard || 6),
      unitId: Number(body.unitId || 1),
      lessonId: body.lessonId,
      lessonTitle: body.lessonTitle || 'Unit 1',
      language: body.language === 'tamil' ? 'tamil' : 'english',
      term: body.term || null,
      textbookId: body.textbookId ? Number(body.textbookId) : null,
      sourcePdf: body.sourcePdf || null,
      provider: body.provider || undefined,
      modelId: body.modelId || undefined,
      jobId: body.jobId || undefined,
    });
    return res.status(200).json({ status: 'ok', ...staged });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error?.message || 'Failed to save MCQs to staging.' });
  }
});

router.get('/question-types', requireAdminAuth, async (_req: Request, res: Response) => {
  const questionTypes = [
    { value: 'Conceptual Understanding', label: 'Conceptual Understanding', description: 'Test deep understanding of core concepts, definitions, principles' },
    { value: 'Analytical', label: 'Analytical Reasoning', description: 'Require analysis, comparison, evaluation, or logical deduction' },
    { value: 'Application-based', label: 'Application-based', description: 'Apply concepts to novel situations or scientific problems' },
    { value: 'Statement-based', label: 'Statement I & Statement II', description: 'Evaluate Statement I and Statement II validity' },
    { value: 'Multiple-statement Evaluation', label: 'Multiple-statement Evaluation', description: 'Complex multi-statement combinations (i, ii, iii, iv)' },
    { value: 'Assertion and Reason', label: 'Assertion and Reason', description: 'Classic TNPSC format with Assertion [A] and Reason [R]' },
    { value: 'Match the Following', label: 'Match the Following', description: 'Two columns matching concepts to definitions/examples' },
    { value: 'Chronological Order', label: 'Chronological Order', description: 'Arrange events/rulers/discoveries in temporal sequence' },
    { value: 'Incorrect Statement Identification', label: 'Incorrect Statement Identification', description: 'Identify the ONE factually incorrect statement' },
    { value: 'Numerical Problem Solving', label: 'Numerical Problem Solving', description: 'Formula and unit conversions grounded in textbook data' },
    { value: 'Cause and Effect', label: 'Cause and Effect', description: 'Evaluate scientific or historical cause-and-effect links' },
    { value: 'Comparison-Based', label: 'Comparison-Based', description: 'Compare distinct concepts, quantities, or historical systems' },
    { value: 'Real-Life Application', label: 'Real-Life Application', description: 'Connect textbook principles to real-world uses' },
    { value: 'Concept Combination', label: 'Concept Combination', description: 'Synthesize multiple related ideas within the same lesson' },
    { value: 'Fact-based Conceptual', label: 'Fact-based Conceptual', description: 'High-value factual questions grounded in textbook data' },
  ];

  return res.status(200).json({ status: 'ok', questionTypes });
});

router.get('/difficulty-levels', requireAdminAuth, async (_req: Request, res: Response) => {
  const difficultyLevels = [
    { value: 'EASY', label: 'EASY', description: 'Fundamental syllabus knowledge and basic understanding' },
    { value: 'MEDIUM', label: 'MEDIUM', description: 'Conceptual understanding, comparison, and application' },
    { value: 'HARD', label: 'HARD', description: 'Deep conceptual analysis, complex reasoning, examination-level' },
  ];

  return res.status(200).json({ status: 'ok', difficultyLevels });
});

export default router;
