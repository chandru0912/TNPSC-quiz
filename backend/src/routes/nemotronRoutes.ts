/**
 * Dedicated NVIDIA Nemotron 3 Ultra API Routes
 * Endpoints:
 * - GET  /api/nemotron/status (Protected): Current config & masked key (never exposes NVIDIA_API_KEY)
 * - GET  /api/nemotron/test   (Protected): Real POST /chat/completions connectivity check
 * - POST /api/nemotron/test   (Protected): Test connection with optional overrides
 * - POST /api/nemotron/config (Protected): Update NVIDIA Nemotron credentials/model securely
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth } from '../middleware/auth';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import {
  NEMOTRON_DEFAULT_BASE_URL,
  NEMOTRON_DEFAULT_MODEL,
  getNvidiaBaseUrl,
  getNvidiaModel,
} from '../services/ai/providers/nemotron/nemotron.config';
import { NemotronService } from '../services/ai/providers/nemotron/nemotron.service';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';

const router = Router();

router.get('/status', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const status = await NemotronService.getStatus();
    return res.status(200).json({
      success: true,
      ...status,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      provider: 'nemotron',
      name: 'NVIDIA Nemotron 3 Ultra',
      model: getNvidiaModel(),
      baseUrl: getNvidiaBaseUrl(),
      message: error?.message || 'Failed to read NVIDIA Nemotron status.',
    });
  }
});

router.get('/test', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const effectiveKey = await AIProviderConfigService.getEffectiveApiKey('nemotron');
    const result = await AIProviderConfigService.testProviderConnection('nemotron', {
      apiKey: effectiveKey,
    });
    const httpStatus = result.success ? 200 : 400;
    return res.status(httpStatus).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      provider: 'NVIDIA Nemotron 3 Ultra',
      model: getNvidiaModel(),
      baseUrl: getNvidiaBaseUrl(),
      message: error?.message || 'Failed to test NVIDIA Nemotron connection.',
    });
  }
});

router.post('/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { apiKey, model, baseUrl } = req.body || {};
    const effectiveKey =
      typeof apiKey === 'string' && apiKey.trim()
        ? apiKey.trim()
        : await AIProviderConfigService.getEffectiveApiKey('nemotron');
    const result = baseUrl
      ? await NemotronService.testConnection(effectiveKey, model, baseUrl)
      : await AIProviderConfigService.testProviderConnection('nemotron', {
          apiKey: effectiveKey,
          model,
        });
    const httpStatus = result.success ? 200 : 400;
    return res.status(httpStatus).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      provider: 'NVIDIA Nemotron 3 Ultra',
      model: getNvidiaModel(),
      baseUrl: getNvidiaBaseUrl(),
      message: error?.message || 'Failed to test NVIDIA Nemotron connection.',
    });
  }
});

router.post('/config', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { apiKey, model, baseUrl, isActive } = req.body || {};

    if (apiKey !== undefined && typeof apiKey !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid API key format.' });
    }
    if (model !== undefined && typeof model !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid model format.' });
    }
    if (baseUrl !== undefined && typeof baseUrl !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid baseUrl format.' });
    }

    const updated = await AIProviderConfigService.updateProviderConfig('nemotron', {
      apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : undefined,
      model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
      baseUrl: typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : undefined,
      isActive: typeof isActive === 'boolean' ? isActive : undefined,
    });

    if (typeof isActive === 'boolean' && isActive) {
      aiWorkflowOrchestratorService.broadcastActiveProviderChanged({
        provider: 'nemotron',
        name: 'NVIDIA Nemotron 3 Ultra',
        model: updated.model,
        endpoint: `${getNvidiaBaseUrl()}/chat/completions`,
        connected: updated.status === 'CONNECTED',
      });
    }

    return res.status(200).json({
      success: true,
      ...updated,
      provider: 'nemotron',
      name: 'NVIDIA Nemotron 3 Ultra',
      defaultBaseUrl: NEMOTRON_DEFAULT_BASE_URL,
      defaultModel: NEMOTRON_DEFAULT_MODEL,
      message: 'NVIDIA Nemotron 3 Ultra configuration saved securely.',
    });
  } catch (error: any) {
    return res.status(400).json({
      success: false,
      message: error?.message || 'Failed to save NVIDIA Nemotron configuration.',
    });
  }
});

export default router;
