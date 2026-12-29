import dotenv from 'dotenv';
import path from 'path';

// Reliably load environment variables: backend/.env FIRST so server OAuth credentials are never shadowed by root .env.local
dotenv.config({ path: path.resolve(__dirname, '../.env') }); // backend/.env when running from dist/ or src/
dotenv.config({ path: path.resolve(process.cwd(), 'backend', '.env') }); // backend/.env when started from repo root
dotenv.config({ path: path.resolve(__dirname, '../../backend/.env') }); // fallback
dotenv.config(); // Root .env
dotenv.config({ path: path.resolve(process.cwd(), '.env.local') }); // Root .env.local

import express, { Request, Response, NextFunction } from 'express';
import cors, { CorsOptions } from 'cors';
import pool, { getDatabaseIdentity, isDatabaseConnectivityError, classifyDatabaseError } from './db';
import { ensureDatabaseSchema } from './migrate';
import { isTrustedOrigin } from './config/trustedOrigins';
import { normalizePayloadUnicode } from './utils/tamilUnicode';
import questionsRouter from './routes/questions';
import authRouter, { getConfiguredAdminCount } from './routes/auth';
import { assertStudentJwtSecretReady, generateAdminToken, verifyAdminToken, requireStudentAuth, StudentAuthenticatedRequest } from './middleware/auth';
import { isProdEnv } from './middleware/auth';
import notesRouter from './routes/notes';
import textbooksRouter from './routes/textbooks';
import studyMaterialQuestionsRouter from './routes/studyMaterialQuestions';
import syllabusRouter from './routes/syllabusRoutes';
import studyMaterialRouter from './routes/studyMaterialRoutes';
import aiGenerationRouter from './routes/aiGeneration';
import claudeRouter from './routes/claudeRoutes';
import geminiRouter from './routes/geminiRoutes';
import ollamaRouter from './routes/ollamaRoutes';
import nemotronRouter from './routes/nemotronRoutes';
import { isLocalOllamaEnvironmentAllowed } from './services/ai/providers/ollama/ollama.config';
import driveRouter from './routes/drive';
import studentRouter from './routes/student';
import previousPapersRouter, { adminPreviousPapersRouter } from './routes/previousPapersRoutes';
import testBatchRouter, { adminTestBatchRouter } from './routes/testBatchRoutes';
import { getStudentDashboardData } from './services/studentDashboardService';
import analyticsRouter from './routes/analyticsRoutes';
import studyManagementRouter from './routes/studyMaterialsManagementRoutes';
import aiSyllabusImportRouter from './routes/aiSyllabusImportRoutes';
import mcqGenerationJobsRouter from './routes/mcqGenerationJobs';
import aiWorkflowRouter from './routes/aiWorkflowRoutes';
import aiAutomationRunRouter from './routes/aiAutomationRunRoutes';
import { fullSyllabusAutomationService } from './services/fullSyllabusAutomationService';
import aiOrbitRouter from './routes/aiOrbitRoutes';
import { adminMockTestsRouter, studentMockTestsRouter } from './routes/mockTestsRoutes';
import subscriptionsRouter, { adminSubscriptionsRouter } from './routes/subscriptionsRoutes';
import currentAffairsRouter, { adminCurrentAffairsRouter } from './routes/currentAffairsRoutes';
import { studentSupportRouter, adminSupportRouter } from './routes/supportRoutes';
import lessonMappingRouter from './routes/lessonMappingRoutes';
import { AISyllabusJobService } from './services/aiSyllabusJobService';
import tnpscEliteMcqSkillRouter from './routes/tnpscEliteMcqSkillRoutes';
import {
  securityHeadersMiddleware,
  requestInputValidationMiddleware,
} from './middleware/security';
import {
  generalStudentApiLimiter,
  mcqPracticeLimiter,
  searchApiLimiter,
  getRateLimiterHealth,
} from './middleware/rateLimiter';
import {
  CACHE_MIDDLEWARE_PRESETS,
  cacheInvalidationMiddleware,
  responseCacheMiddleware,
} from './middleware/cacheMiddleware';
import { cacheService, CACHE_CONFIG } from './services/cacheService';
import { getAllCircuitBreakerSnapshots } from './services/circuitBreakerService';
import { requireAdminAuth } from './middleware/auth';
import { validateGoogleOAuthStartupConfig } from './services/googleAuthService';
import { validateDriveOAuthConfig } from './services/driveOAuthService';

const app = express();
const PORT = process.env.PORT || 5000;

// Trust exactly 1 reverse proxy hop (Vercel Edge / reverse proxy) — never blindly trust chained X-Forwarded-For
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Disable ETag generation globally so dynamic API endpoints never return HTTP 304 (Not Modified)
app.set('etag', false);

const corsOptions: CorsOptions = {
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    // In production, require explicit Origin header for credentialed requests
    // In development, allow same-origin requests without Origin header for local testing convenience
    if (!origin) {
      if (isProdEnv) {
        return callback(null, false);
      }
      // Development: allow requests without Origin (e.g., curl, Postman, same-origin)
      return callback(null, true);
    }
    if (isTrustedOrigin(origin)) {
      return callback(null, true);
    }
    // Disallow untrusted origins without throwing a 500 error (strictly no wildcard with credentials)
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'Origin',
    'Cache-Control',
    'Pragma',
    'Expires',
    'If-None-Match',
    'If-Modified-Since',
    'Last-Event-ID',
  ],
  optionsSuccessStatus: 200,
};

app.use(securityHeadersMiddleware);
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Explicit Origin validation middleware — actually blocks untrusted origins
// CORS callback(null, false) only omits headers; this middleware returns 403 before route handlers execute
app.use((req: Request, res: Response, next: NextFunction) => {
  // Skip origin validation for health checks and root info endpoints
  if (req.path === '/api/health' || req.path === '/api/db-health' || req.path === '/' || req.path === '/api' || req.path === '/api/') {
    return next();
  }

  // Google OAuth callbacks arrive as top-level redirects from accounts.google.com,
  // so their Referer is Google's origin, not the frontend's. The callback handler
  // validates the signed state + authorization code itself; exempting these exact
  // GET paths from the Referer check is required for Drive connect to complete.
  // Note: on Vercel the request first arrives as /dist/server.js?__vpath=/api/...
  // (path normalisation runs later), so resolve the effective path from __vpath too.
  const effectivePath = (() => {
    try {
      const u = new URL(req.url, 'http://localhost');
      return u.searchParams.get('__vpath') || req.path;
    } catch {
      return req.path;
    }
  })();
  if (
    req.method === 'GET' &&
    (effectivePath === '/api/drive/oauth/callback' || effectivePath === '/api/drive/callback')
  ) {
    return next();
  }

  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';

  // In production, require explicit Origin header for cross-origin requests
  // For same-origin requests (no Origin), allow through (validated by isTrustedAuthOriginRequest)
  if (!originHeader) {
    if (isProdEnv) {
      // Check Referer as fallback for same-origin browser requests
      const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
      if (refererHeader && !isTrustedOrigin(refererHeader)) {
        return res.status(403).json({
          status: 'error',
          message: 'Forbidden: Referer origin not allowed',
        });
      }
      // No Origin, no Referer - allow same-origin / non-browser (validated downstream)
      return next();
    }
    // Development: allow requests without Origin
    return next();
  }

  // Origin header present - must be explicitly trusted
  if (!isTrustedOrigin(originHeader)) {
    return res.status(403).json({
      status: 'error',
      message: 'Forbidden: Origin not allowed',
    });
  }

  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(requestInputValidationMiddleware);
app.use(searchApiLimiter);

// Ensure UTF-8 JSON charset and Unicode NFC normalization for all Tamil/English API payloads
// (HTTP compression is handled cleanly by Vercel Edge / reverse proxy)
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.body && typeof req.body === 'object') {
    req.body = normalizePayloadUnicode(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = normalizePayloadUnicode(req.query);
  }
  const origJson = res.json.bind(res);
  res.json = (body: any) => {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    return origJson(body);
  };
  next();
});

// Safeguard: Normalize any accidental Vercel /dist/server.js prefix or edge rewrite routing
app.use((req: Request, _res: Response, next: NextFunction) => {
  const isServerJs = (p?: string | null): boolean =>
    !p || p.startsWith('/dist/server.js') || p.startsWith('dist/server.js');

  // 1. Check if rewrite forwarded path via query param __vpath (from backend/vercel.json)
  if (req.url.includes('__vpath=')) {
    try {
      const u = new URL(req.url, 'http://localhost');
      const vpath = u.searchParams.get('__vpath');
      if (vpath && !isServerJs(vpath)) {
        u.searchParams.delete('__vpath');
        const qs = u.search ? u.search : '';
        const normalized = vpath.startsWith('/') ? vpath : `/${vpath}`;
        req.url = `${normalized}${qs}`;
        req.originalUrl = req.url;
        return next();
      }
    } catch {
      // ignore URL parse errors
    }
  }

  // 2. If req.url has a subpath after /dist/server.js (e.g. /dist/server.js/api/admin/login)
  if (req.url.startsWith('/dist/server.js')) {
    const subpath = req.url.slice('/dist/server.js'.length);
    if (subpath && subpath.startsWith('/') && !subpath.startsWith('/?')) {
      req.url = subpath;
      req.originalUrl = subpath;
      return next();
    }

    // 3. Inspect headers for original path, strictly excluding any header that points to /dist/server.js
    let resolvedPath = '';

    // Check Vercel rewrite capture group regex matches (e.g. 1=api%2Fadmin%2Flogin)
    const routeMatches = req.headers['x-now-route-matches'];
    if (routeMatches && typeof routeMatches === 'string') {
      const m = routeMatches.match(/(?:^|&)1=([^&]*)/);
      if (m && m[1]) {
        try {
          const dec = decodeURIComponent(m[1]);
          if (!isServerJs(dec)) {
            resolvedPath = dec.startsWith('/') ? dec : `/${dec}`;
          }
        } catch {
          // fallback
        }
      }
    }

    if (!resolvedPath) {
      const headerCandidates = [
        req.headers['x-invoke-path'] as string,
        req.headers['x-forwarded-uri'] as string,
        req.headers['x-original-url'] as string,
        req.headers['x-rewrite-url'] as string,
        req.headers['x-matched-path'] as string,
        req.headers['x-vercel-matched-path'] as string,
      ];

      for (const candidate of headerCandidates) {
        if (candidate && typeof candidate === 'string' && !isServerJs(candidate)) {
          resolvedPath = candidate.startsWith('/') ? candidate : `/${candidate}`;
          break;
        }
      }
    }

    if (resolvedPath && !isServerJs(resolvedPath)) {
      const queryStr = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      req.url = resolvedPath.includes('?') ? resolvedPath : `${resolvedPath}${queryStr}`;
      req.originalUrl = req.url;
    } else if (subpath && subpath.startsWith('?')) {
      req.url = `/${subpath}`;
      req.originalUrl = req.url;
    } else {
      req.url = '/';
      req.originalUrl = '/';
    }
  }

  next();
});

// Prevent HTTP 304 (Not Modified) and stale edge/browser caching on all API endpoints
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  delete req.headers['if-none-match'];
  delete req.headers['if-modified-since'];
  delete req.headers['if-match'];
  delete req.headers['if-unmodified-since'];

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  next();
});

// Root info and health check handler for GET requests
app.get(['/', '/api', '/api/'], (req: Request, res: Response) => {
  res.status(200).json({
    status: 'online',
    service: 'TNPSC Quiz Backend API',
    method: req.method,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    endpoints: {
      health: '/api/health',
      dbHealth: '/api/db-health',
      adminAuth: '/api/admin/login',
      questions: '/api/questions',
      notes: '/api/notes',
      textbooks: '/api/textbooks',
      ai: '/api/ai',
      drive: '/api/drive',
      student: '/api/student',
      analytics: '/api/analytics',
      studyManagement: '/api/study-management',
      syllabus: '/api/syllabus',
    },
  });
});

// Informational endpoints for GET requests to prevent 404s when testing in browser
app.get('/api/admin', (_req, res) => {
  res.status(200).json({
    status: 'online',
    service: 'Admin API',
    endpoints: {
      login: 'POST /api/admin/login',
      verify: 'GET /api/admin/verify',
      users: 'GET /api/admin/users',
    },
  });
});

app.get(['/api/admin/login', '/admin/login', '/api/api/admin/login'], (_req, res) => {
  res.status(200).json({
    status: 'online',
    service: 'Admin Auth API',
    message: 'Admin authentication endpoint is online. Submit admin credentials using POST /api/admin/login.',
    endpoint: 'POST /api/admin/login',
  });
});

// Primary admin authentication router entry point for production Vercel & local
app.post(['/api/admin/login', '/admin/login', '/api/api/admin/login'], (req: Request, res: Response, next: NextFunction) => {
  return authRouter(req, res, next);
});

app.all(['/api/admin/login', '/admin/login', '/api/api/admin/login'], (req: Request, res: Response) => {
  res.setHeader('Allow', 'GET, POST, OPTIONS');
  return res.status(405).json({
    status: 'error',
    message: `Method Not Allowed (405): ${req.method} is not supported on ${req.originalUrl}. Use POST with application/json credentials.`,
  });
});

// Fallback: If a browser visits /admin on the backend API server (e.g. after OAuth),
// seamlessly forward to the frontend Admin Dashboard preserving all query parameters.
app.get('/admin', (req: Request, res: Response) => {
  const queryStr = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const frontendUrl = (
    process.env.FRONTEND_URL ||
    'https://tnpsc-quiz-lrkivhxrn-moonzoro.vercel.app'
  ).replace(/\/+$/, '');
  return res.redirect(`${frontendUrl}/admin${queryStr}`);
});

app.get('/api/ai', (_req, res) => {
  res.status(200).json({
    status: 'online',
    service: 'Claude AI Generation API',
    endpoints: {
      status: 'GET /api/ai/status',
      testConnection: 'POST /api/ai/test-connection',
      generate: 'POST /api/ai/generate',
    },
  });
});

// Ensure PostgreSQL schema tables exist before handling data routes
const requireSchemaMiddleware = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    await ensureDatabaseSchema();
    next();
  } catch (err: any) {
    if (isDatabaseConnectivityError(err) && !res.headersSent) {
      const classified = classifyDatabaseError(err);
      return res.status(classified.httpStatus).json({
        success: false,
        status: 'error',
        errorCode: classified.errorCode,
        message: classified.message,
        error: {
          code: classified.errorCode,
          details: process.env.NODE_ENV === 'production' ? undefined : err?.message,
        },
      });
    }
    next(err);
  }
};

app.use(['/api/admin/analytics', '/admin/analytics', '/api/api/admin/analytics', '/api/admin/overview', '/admin/overview'], requireSchemaMiddleware, analyticsRouter);
app.use(['/api/admin/lesson-mappings', '/admin/lesson-mappings', '/api/api/admin/lesson-mappings'], requireSchemaMiddleware, lessonMappingRouter);
app.use(['/api/admin/support', '/admin/support', '/api/api/admin/support'], requireSchemaMiddleware, adminSupportRouter);
app.use(['/api/support', '/support'], requireSchemaMiddleware, generalStudentApiLimiter, studentSupportRouter);

app.use('/api/admin', authRouter);
app.use('/admin', authRouter);
app.use('/api/api/admin', authRouter);

const invalidateMcqCache = cacheInvalidationMiddleware(['mcq:', 'metrics:questions:', 'metrics:study_material_questions:']);
const invalidateStudyMaterialsCache = cacheInvalidationMiddleware(['study_materials:', 'syllabus:', 'metrics:notes:']);
const invalidateAllContentCache = cacheInvalidationMiddleware(['syllabus:', 'study_materials:', 'mcq:', 'metrics:questions:', 'metrics:study_material_questions:', 'metrics:notes:']);

app.use('/api/questions', requireSchemaMiddleware, mcqPracticeLimiter, invalidateMcqCache, CACHE_MIDDLEWARE_PRESETS.mcq, questionsRouter);
app.use('/questions', requireSchemaMiddleware, mcqPracticeLimiter, invalidateMcqCache, CACHE_MIDDLEWARE_PRESETS.mcq, questionsRouter);
app.use('/api/api/questions', requireSchemaMiddleware, mcqPracticeLimiter, invalidateMcqCache, CACHE_MIDDLEWARE_PRESETS.mcq, questionsRouter);

app.use('/api/study-materials/questions', requireSchemaMiddleware, mcqPracticeLimiter, invalidateMcqCache, CACHE_MIDDLEWARE_PRESETS.mcq, studyMaterialQuestionsRouter);
app.use('/study-materials/questions', requireSchemaMiddleware, mcqPracticeLimiter, invalidateMcqCache, CACHE_MIDDLEWARE_PRESETS.mcq, studyMaterialQuestionsRouter);
app.use('/api/api/study-materials/questions', requireSchemaMiddleware, mcqPracticeLimiter, invalidateMcqCache, CACHE_MIDDLEWARE_PRESETS.mcq, studyMaterialQuestionsRouter);

app.use('/api/study-materials', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.studyMaterials, studyMaterialRouter);
app.use('/study-materials', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.studyMaterials, studyMaterialRouter);
app.use('/api/api/study-materials', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.studyMaterials, studyMaterialRouter);

app.use('/api/syllabus', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.syllabus, syllabusRouter);
app.use('/syllabus', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.syllabus, syllabusRouter);
app.use('/api/api/syllabus', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.syllabus, syllabusRouter);

app.use('/api/notes', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.studyMaterials, notesRouter);
app.use('/notes', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.studyMaterials, notesRouter);
app.use('/api/api/notes', requireSchemaMiddleware, invalidateStudyMaterialsCache, CACHE_MIDDLEWARE_PRESETS.studyMaterials, notesRouter);

app.use('/api/textbooks', requireSchemaMiddleware, invalidateStudyMaterialsCache, textbooksRouter);
app.use('/textbooks', requireSchemaMiddleware, invalidateStudyMaterialsCache, textbooksRouter);
app.use('/api/api/textbooks', requireSchemaMiddleware, invalidateStudyMaterialsCache, textbooksRouter);

app.use('/api/ai', requireSchemaMiddleware, invalidateAllContentCache, aiGenerationRouter);
app.use('/ai', requireSchemaMiddleware, invalidateAllContentCache, aiGenerationRouter);
app.use('/api/api/ai', requireSchemaMiddleware, invalidateAllContentCache, aiGenerationRouter);

// TNPSC Elite MCQ Generation Skill Routes (NVIDIA Nemotron 3 Ultra)
app.use(
  ['/api/admin/elite-mcq-skill', '/admin/elite-mcq-skill', '/api/api/admin/elite-mcq-skill'],
  requireSchemaMiddleware,
  invalidateMcqCache,
  tnpscEliteMcqSkillRouter
);

app.use(
  ['/api/admin/mcq-generation/jobs', '/admin/mcq-generation/jobs', '/api/api/admin/mcq-generation/jobs'],
  requireSchemaMiddleware,
  invalidateMcqCache,
  mcqGenerationJobsRouter
);

app.use(
  ['/api/admin/ai-workflow', '/admin/ai-workflow', '/api/api/admin/ai-workflow'],
  requireSchemaMiddleware,
  invalidateMcqCache,
  aiWorkflowRouter
);

app.use(
  ['/api/admin/automation', '/admin/automation', '/api/api/admin/automation'],
  requireSchemaMiddleware,
  invalidateMcqCache,
  aiAutomationRunRouter
);

app.use(
  ['/api/admin/orbit', '/admin/orbit', '/api/api/admin/orbit', '/api/admin/agents', '/admin/agents'],
  requireSchemaMiddleware,
  invalidateMcqCache,
  aiOrbitRouter
);


app.use('/api/claude', requireSchemaMiddleware, claudeRouter);
app.use('/claude', requireSchemaMiddleware, claudeRouter);
app.use('/api/api/claude', requireSchemaMiddleware, claudeRouter);

app.use('/api/gemini', requireSchemaMiddleware, geminiRouter);
app.use('/gemini', requireSchemaMiddleware, geminiRouter);
app.use('/api/api/gemini', requireSchemaMiddleware, geminiRouter);

if (isLocalOllamaEnvironmentAllowed()) {
  app.use('/api/ollama', requireSchemaMiddleware, ollamaRouter);
  app.use('/ollama', requireSchemaMiddleware, ollamaRouter);
  app.use('/api/api/ollama', requireSchemaMiddleware, ollamaRouter);
}

app.use('/api/nemotron', requireSchemaMiddleware, nemotronRouter);
app.use('/nemotron', requireSchemaMiddleware, nemotronRouter);
app.use('/api/api/nemotron', requireSchemaMiddleware, nemotronRouter);

app.use('/api/drive', requireSchemaMiddleware, invalidateStudyMaterialsCache, driveRouter);
app.use('/drive', requireSchemaMiddleware, invalidateStudyMaterialsCache, driveRouter);
app.use('/api/api/drive', requireSchemaMiddleware, invalidateStudyMaterialsCache, driveRouter);

app.use('/api/student', requireSchemaMiddleware, generalStudentApiLimiter, studentRouter);
app.use('/student', requireSchemaMiddleware, generalStudentApiLimiter, studentRouter);
app.use('/api/api/student', requireSchemaMiddleware, generalStudentApiLimiter, studentRouter);

const publicExamCatalogCache = responseCacheMiddleware({
  namespace: 'mcq',
  ttlMs: CACHE_CONFIG.ttl.mcqMs,
  shouldCache: (req) => !req.path.includes('/sessions') && !req.path.includes('/result'),
});

app.use(['/api/admin/previous-papers', '/admin/previous-papers', '/api/api/admin/previous-papers'], requireSchemaMiddleware, invalidateMcqCache, adminPreviousPapersRouter);
app.use(['/api/previous-papers', '/previous-papers', '/api/api/previous-papers'], requireSchemaMiddleware, mcqPracticeLimiter, publicExamCatalogCache, previousPapersRouter);

app.use(['/api/admin/test-batches', '/admin/test-batches', '/api/api/admin/test-batches'], requireSchemaMiddleware, invalidateMcqCache, adminTestBatchRouter);
app.use(['/api/test-batches', '/test-batches', '/api/api/test-batches'], requireSchemaMiddleware, mcqPracticeLimiter, testBatchRouter);

app.get(['/api/dashboard/performance', '/dashboard/performance'], requireSchemaMiddleware, generalStudentApiLimiter, requireStudentAuth, async (req: StudentAuthenticatedRequest, res: Response) => {
  try {
    const data = await getStudentDashboardData(req.studentUser!.studentId);
    if (!data) {
      return res.status(404).json({ status: 'error', message: 'Student account not found.' });
    }
    return res.status(200).json({ status: 'success', data });
  } catch (err: any) {
    console.error('[Dashboard Performance Error]:', err);
    return res.status(500).json({ status: 'error', message: err.message || 'Failed to load dashboard performance.' });
  }
});

app.use(['/api/analytics', '/analytics', '/api/api/analytics', '/api/overview', '/overview'], requireSchemaMiddleware, analyticsRouter);

app.use(['/api/study-management/ai-import', '/study-management/ai-import', '/api/api/study-management/ai-import'], requireSchemaMiddleware, invalidateAllContentCache, aiSyllabusImportRouter);
app.use('/api/study-management', requireSchemaMiddleware, invalidateAllContentCache, studyManagementRouter);
app.use('/study-management', requireSchemaMiddleware, invalidateAllContentCache, studyManagementRouter);
app.use('/api/api/study-management', requireSchemaMiddleware, invalidateAllContentCache, studyManagementRouter);

app.use(['/api/admin/mock-tests', '/admin/mock-tests', '/api/api/admin/mock-tests'], requireSchemaMiddleware, invalidateMcqCache, adminMockTestsRouter);
app.use(['/api/mock-tests', '/mock-tests', '/api/api/mock-tests'], requireSchemaMiddleware, mcqPracticeLimiter, publicExamCatalogCache, studentMockTestsRouter);

app.use(['/api/admin/subscriptions', '/admin/subscriptions', '/api/api/admin/subscriptions'], requireSchemaMiddleware, adminSubscriptionsRouter);
app.use(['/api/subscriptions', '/subscriptions', '/api/api/subscriptions'], requireSchemaMiddleware, generalStudentApiLimiter, subscriptionsRouter);

app.use(['/api/admin/current-affairs', '/admin/current-affairs', '/api/api/admin/current-affairs'], requireSchemaMiddleware, adminCurrentAffairsRouter);
app.use(['/api/current-affairs', '/current-affairs', '/api/api/current-affairs'], requireSchemaMiddleware, generalStudentApiLimiter, currentAffairsRouter);

// Admin-only Circuit Breaker Monitoring Endpoint (never exposes secrets or credentials)
app.get(
  ['/api/admin/circuit-breakers', '/admin/circuit-breakers', '/api/api/admin/circuit-breakers'],
  requireAdminAuth,
  (_req: Request, res: Response) => {
    return res.status(200).json({
      status: 'success',
      data: getAllCircuitBreakerSnapshots(),
    });
  }
);

// Lightweight /api/health endpoint: DB-free liveness by default; pass ?checkDb=1 (or ?db=1 / ?readiness=1) for bounded DB readiness check
app.get('/api/health', async (req: Request, res: Response) => {
  const checkDb =
    req.query.checkDb === '1' ||
    req.query.checkDb === 'true' ||
    req.query.db === '1' ||
    req.query.db === 'true' ||
    req.query.readiness === '1' ||
    req.query.readiness === 'true';

  const dbId = getDatabaseIdentity();
  let dbStatus: 'connected' | 'disconnected' | 'skipped' = 'skipped';
  let dbLatencyMs: number | null = null;
  let dbErrorCode: string | undefined;

  if (checkDb) {
    const startDb = Date.now();
    try {
      const probePromise = pool.query('SELECT 1 AS result');
      probePromise.catch(() => {});
      await Promise.race([
        probePromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Database health check timeout')), 2500)),
      ]);
      dbStatus = 'connected';
      dbLatencyMs = Date.now() - startDb;
    } catch (err: any) {
      dbStatus = 'disconnected';
      dbErrorCode = classifyDatabaseError(err).errorCode;
    }
  }

  let jwtOk = false;
  try {
    const probeToken = generateAdminToken('__health_probe__', 'Health Probe', 'admin');
    const verified = verifyAdminToken(probeToken);
    jwtOk = Boolean(verified && verified.username === '__health_probe__');
  } catch {
    jwtOk = false;
  }

  let studentJwtOk = false;
  try {
    assertStudentJwtSecretReady();
    studentJwtOk = true;
  } catch {
    studentJwtOk = false;
  }

  const configuredAdmins = getConfiguredAdminCount();
  const authReady = jwtOk && studentJwtOk && configuredAdmins > 0;

  res.status(200).json({
    status: 'ok',
    mode: checkDb ? 'readiness' : 'liveness',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    services: {
      backendServer: {
        status: 'ok',
        uptime: process.uptime(),
      },
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
        isLocalHost: dbId.isLocalHost,
        isPooled: dbId.isPooled,
        ...(dbErrorCode ? { errorCode: dbErrorCode } : {}),
      },
      authentication: {
        status: authReady ? 'ready' : 'degraded',
        jwtVerification: jwtOk ? 'ok' : 'error',
        studentJwtVerification: studentJwtOk ? 'ok' : 'error',
        configuredAdminAccounts: configuredAdmins,
      },
      rateLimiting: getRateLimiterHealth(),
      caching: cacheService.getStats(),
    },
  });
});

// Database health check endpoint running PostgreSQL identity & connection inspection (no credentials exposed)
app.get('/api/db-health', async (_req: Request, res: Response) => {
  const dbId = getDatabaseIdentity();
  try {
    const start = Date.now();
    const queryResult = await pool.query(`
      SELECT 
        NOW() AS current_time,
        current_database() AS current_db,
        current_user AS current_user_name,
        inet_server_addr()::text AS server_addr,
        inet_server_port() AS server_port,
        version() AS pg_version
    `);
    const latencyMs = Date.now() - start;
    const row = queryResult.rows[0];

    const isNeon = Boolean(
      dbId.host.toLowerCase().includes('neon.tech') ||
      (row.pg_version && row.pg_version.toLowerCase().includes('neon')) ||
      row.current_db === 'neondb'
    );

    res.status(200).json({
      status: 'connected',
      message: 'PostgreSQL database connection is healthy and verified',
      connectionTest: {
        query: 'SELECT current_database(), current_user, inet_server_addr(), inet_server_port(), version()',
        serverTime: row.current_time,
        latencyMs,
      },
      databaseInfo: {
        dbEnv: dbId.dbEnv,
        host: dbId.host,
        port: Number(row.server_port || dbId.port),
        serverAddr: row.server_addr || null,
        databaseName: row.current_db,
        connectedUser: row.current_user_name,
        isLocalHost: dbId.isLocalHost,
        isNeonDatabase: isNeon,
        serverVersion: (row.pg_version || '').split(' on ')[0] || row.pg_version,
      },
      sslActive: dbId.sslEnabled,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    res.status(503).json({
      status: 'error',
      dbStatus: 'disconnected',
      message: 'Failed to connect to PostgreSQL database',
      databaseInfo: {
        dbEnv: dbId.dbEnv,
        host: dbId.host,
        port: dbId.port,
        databaseName: dbId.database,
        isLocalHost: dbId.isLocalHost,
      },
      error: error.message || 'Database connection error',
      timestamp: new Date().toISOString(),
    });
  }
});

// JSON 404 handler for unmatched routes (prevents Express default HTML 404 responses)
app.use((req: Request, res: Response) => {
  res.status(404).json({
    status: 'error',
    message: `Not Found (404): Route ${req.method} ${req.originalUrl} does not exist on this server.`,
  });
});

// Global JSON error handler to ensure runtime or middleware errors never drop CORS headers or return raw HTML
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Server Error]:', err?.message || err);
  if (isDatabaseConnectivityError(err)) {
    const classified = classifyDatabaseError(err);
    return res.status(classified.httpStatus).json({
      status: 'error',
      code: classified.errorCode,
      message: classified.message,
    });
  }
  const statusCode = typeof err?.status === 'number' ? err.status : typeof err?.statusCode === 'number' ? err.statusCode : 500;
  res.status(statusCode).json({
    status: 'error',
    message: err?.message || 'Internal server error',
  });
});

process.on('unhandledRejection', (reason: any) => {
  console.warn('[Server] Handled asynchronous promise rejection:', reason?.message || reason);
});

process.on('uncaughtException', (err: any) => {
  console.error('[Server] Uncaught exception prevented from crashing process:', err?.message || err);
});

if (!process.env.VERCEL) {
  // Validate JWT secrets at startup to fail fast on misconfiguration
  try {
    assertStudentJwtSecretReady();
    console.log('[Security Startup] STUDENT_JWT_SECRET validation passed');
  } catch (err: any) {
    console.error('[Security Startup] FATAL: STUDENT_JWT_SECRET validation failed:', err?.message || err);
    process.exit(1);
  }

  ensureDatabaseSchema()
    .then(() => {
      AISyllabusJobService.recoverOrphanedJobs().catch((err) => {
        console.warn('[Server Startup] Job recovery warning:', err?.message || err);
      });
      fullSyllabusAutomationService.recoverUnfinishedJobs().catch((err) => {
        console.warn('[Server Startup] Full syllabus automation recovery warning:', err?.message || err);
      });
    })
    .catch((err) => {
      console.warn('[Server Startup] Schema check warning:', err?.message || err);
    });
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    const studentOAuth = validateGoogleOAuthStartupConfig();
    if (!studentOAuth.valid) {
      console.warn('[OAuth Startup Validation] Warnings:', studentOAuth.warnings.join(' | '));
    } else {
      console.log('[OAuth Startup Validation] Student Google OAuth configured (GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET present).');
    }
    const driveOAuth = validateDriveOAuthConfig();
    if (!driveOAuth.valid) {
      console.warn('[Drive OAuth Startup Validation] Warnings:', driveOAuth.errors.join(' | '));
    } else {
      console.log(`[Drive OAuth Startup Validation] Google Drive OAuth configured (redirectUri=${driveOAuth.redirectUri}).`);
    }
  });
}

export default app;
