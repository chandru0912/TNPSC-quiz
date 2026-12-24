/**
 * Dedicated Ollama Local AI Routes (Localhost Only — NEVER exposed publicly)
 * Endpoints (all protected by requireAdminAuth + requireLocalhostOllamaOnly):
 * - GET  /api/ollama/status          : Ollama server health, model availability & active state
 * - GET  /api/ollama/models          : Installed local Ollama models from /api/tags
 * - GET  /api/ollama/test            : Tests local Ollama connectivity & inference
 * - POST /api/ollama/test            : Tests local Ollama with optional endpoint/model overrides
 * - POST /api/ollama/config          : Saves local endpoint & model into ai_provider_configs
 * - POST /api/ollama/test-tamil-mcqs : Localhost test endpoint generating 5 validated Tamil MCQs
 */

import { Router, Request, Response, NextFunction } from 'express';
import { requireAdminAuth } from '../middleware/auth';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import {
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_MODEL,
  getOllamaBaseUrl,
  getOllamaModel,
  isLocalOllamaEnvironmentAllowed,
} from '../services/ai/providers/ollama/ollama.config';
import { OllamaService } from '../services/ai/providers/ollama/ollama.service';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';

const router = Router();

function isLoopbackAddress(addr?: string | null): boolean {
  if (!addr) return false;
  const clean = addr.replace(/^::ffff:/i, '').trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

function requireLocalhostOllamaOnly(req: Request, res: Response, next: NextFunction) {
  if (!isLocalOllamaEnvironmentAllowed()) {
    return res.status(403).json({
      success: false,
      status: 'FORBIDDEN',
      message: 'Ollama Local AI endpoints are disabled in cloud/Vercel production environments.',
    });
  }

  const hostHeader = String(req.headers.host || '').split(':')[0].toLowerCase();
  const forwardedFor = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const remoteIp = req.ip || req.socket?.remoteAddress || '';
  const isLocalHostHeader = hostHeader === 'localhost' || hostHeader === '127.0.0.1' || hostHeader === '';
  const isLocalPeer = isLoopbackAddress(forwardedFor || remoteIp);

  if (!isLocalHostHeader && !isLocalPeer) {
    return res.status(403).json({
      success: false,
      status: 'FORBIDDEN',
      message: 'Ollama Local AI is accessible only from localhost.',
    });
  }

  return next();
}

router.use(requireLocalhostOllamaOnly);

router.get('/status', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const status = await AIProviderConfigService.getProviderStatus('ollama');
    return res.status(200).json({
      success: true,
      displayName: 'Ollama Local AI',
      defaultEndpoint: DEFAULT_OLLAMA_BASE_URL,
      defaultModel: DEFAULT_OLLAMA_MODEL,
      ...status,
      endpoint: status.endpoint || getOllamaBaseUrl(),
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to inspect Ollama Local AI status.',
    });
  }
});

router.get('/models', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const models = await OllamaService.listInstalledModels();
    return res.status(200).json({
      success: true,
      endpoint: getOllamaBaseUrl(),
      defaultModel: DEFAULT_OLLAMA_MODEL,
      models,
    });
  } catch (error: any) {
    return res.status(503).json({
      success: false,
      endpoint: getOllamaBaseUrl(),
      models: [],
      message: error?.message || 'Unable to fetch local Ollama models.',
    });
  }
});

router.get('/test', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const result = await AIProviderConfigService.testProviderConnection('ollama');
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      provider: 'Ollama Local AI',
      model: getOllamaModel(),
      message: error?.message || 'Local Ollama connection test failed.',
    });
  }
});

router.post('/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { endpoint, baseUrl, model } = req.body || {};
    const targetUrl = typeof endpoint === 'string' ? endpoint : typeof baseUrl === 'string' ? baseUrl : undefined;
    const result = await AIProviderConfigService.testProviderConnection('ollama', {
      apiKey: targetUrl,
      model: typeof model === 'string' ? model : undefined,
    });
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      provider: 'Ollama Local AI',
      model: getOllamaModel(),
      message: error?.message || 'Local Ollama connection test failed.',
    });
  }
});

router.post('/config', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { endpoint, baseUrl, model } = req.body || {};
    const targetUrl = typeof endpoint === 'string' ? endpoint : typeof baseUrl === 'string' ? baseUrl : undefined;
    const updated = await AIProviderConfigService.updateProviderConfig('ollama', {
      apiKey: targetUrl,
      model: typeof model === 'string' ? model : undefined,
    });
    if (updated.isActive) {
      const status = await AIProviderConfigService.getProviderStatus('ollama').catch(() => null);
      aiWorkflowOrchestratorService.broadcastActiveProviderChanged({
        provider: 'ollama',
        name: updated.name,
        model: updated.model,
        endpoint: status?.endpoint || getOllamaBaseUrl(),
        connected: Boolean(status?.connected),
      });
    }
    return res.status(200).json({
      success: true,
      displayName: 'Ollama Local AI',
      message: `Ollama Local AI configuration saved (Model: ${updated.model}).`,
      ...updated,
    });
  } catch (error: any) {
    return res.status(400).json({
      success: false,
      message: error?.message || 'Failed to save Ollama configuration.',
    });
  }
});

router.post('/test-tamil-mcqs', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const topic = String(req.body?.topic || 'சங்க இலக்கியம் & திருக்குறள் (6th Standard Tamil)');
    const modelOverride = typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : undefined;

    const prompt = `Generate exactly 5 high-quality TNPSC Group 4 multiple-choice questions strictly in pure Unicode Tamil about "${topic}".

Return ONLY valid JSON with this exact schema:
{
  "questions": [
    {
      "question": "தமிழ் கேள்வி",
      "options": ["விருப்பம் A", "விருப்பம் B", "விருப்பம் C", "விருப்பம் D"],
      "correctAnswer": 0,
      "explanation": "விரிவான தமிழ் விளக்கம்",
      "difficulty": "Medium"
    }
  ]
}

Rules:
- Exactly 5 questions in the "questions" array.
- Every question must have 4 distinct Tamil options, 0-based integer correctAnswer (0..3), and clear Tamil explanation.`;

    const validated: Array<{
      question: string;
      options: string[];
      correctAnswer: number;
      explanation: string;
      difficulty: string;
    }> = [];
    const seenQuestions = new Set<string>();

    for (let attempt = 1; attempt <= 2 && validated.length < 5; attempt++) {
      const needed = 5 - validated.length;
      const attemptPrompt =
        attempt === 1
          ? prompt
          : `${prompt}\n\nIMPORTANT: Previously accepted ${validated.length} question(s): ${validated
              .map((v, idx) => `${idx + 1}. ${v.question.slice(0, 80)}`)
              .join(' | ')}. Generate ${Math.min(5, needed + 1)} NEW, different question(s) with 4 strictly distinct non-repeating options.`;

      const parsed = await OllamaService.generateJson<{ questions: any[] }>(attemptPrompt, {
        systemPrompt: 'You are a Tamil medium TNPSC exam question expert. Output valid JSON only.',
        modelOverride,
        temperature: attempt === 1 ? 0.25 : 0.45,
        maxTokens: 4096,
        timeoutMs: 120_000,
      });

      const items = Array.isArray(parsed?.questions) ? parsed.questions : Array.isArray(parsed) ? parsed : [];
      for (const q of items) {
        if (validated.length >= 5) break;
        if (
          !q ||
          typeof q.question !== 'string' ||
          !Array.isArray(q.options) ||
          q.options.length !== 4 ||
          typeof q.explanation !== 'string'
        ) {
          continue;
        }
        const questionText = String(q.question).trim();
        const opts = q.options.map((o: any) => String(o || '').trim());
        const explanationText = String(q.explanation).trim();
        const distinctOpts = new Set(opts.map((o: string) => o.toLowerCase()).filter(Boolean));
        const qKey = questionText.toLowerCase();
        if (!questionText || !explanationText || distinctOpts.size !== 4 || seenQuestions.has(qKey)) {
          continue;
        }
        seenQuestions.add(qKey);
        validated.push({
          question: questionText,
          options: opts,
          correctAnswer: Number.isInteger(Number(q.correctAnswer))
            ? Math.min(3, Math.max(0, Number(q.correctAnswer)))
            : 0,
          explanation: explanationText,
          difficulty: String(q.difficulty || 'Medium'),
        });
      }
    }

    if (validated.length !== 5) {
      return res.status(422).json({
        success: false,
        message: `Expected 5 valid Tamil MCQs from Ollama, received ${validated.length}.`,
        questions: validated,
      });
    }

    return res.status(200).json({
      success: true,
      provider: 'Ollama Local AI',
      model: modelOverride || getOllamaModel(),
      count: validated.length,
      questions: validated,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to generate test Tamil MCQs via Ollama.',
    });
  }
});

export default router;
