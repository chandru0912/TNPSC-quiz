/**
 * Dedicated Google Gemini API Routes
 * Endpoints:
 * - GET  /api/gemini/test   (Protected): Tests Google Gemini API connection directly
 * - POST /api/gemini/test   (Protected): Tests connection with optional override credentials
 * - GET  /api/gemini/status (Protected): Returns current Gemini configuration & key masking
 * - POST /api/gemini/config (Protected): Updates Gemini credentials securely on backend
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth } from '../middleware/auth';
import {
  AIProviderConfigService,
  isDatabaseConnectionError,
} from '../services/ai/ai-provider-config.service';
import { VERIFIED_GEMINI_MODELS } from '../services/ai/providers/gemini/gemini.config';
import { geminiModelRegistry } from '../services/ai/providers/gemini/geminiModelRegistry';
import pool from '../db';

const router = Router();

function mapGeminiErrorCode(errorType?: string): string {
  switch (errorType) {
    case 'missing_api_key':
    case 'invalid_api_key':
      return 'GEMINI_INVALID_API_KEY';
    case 'quota_exceeded':
      return 'GEMINI_QUOTA_EXCEEDED';
    case 'model_not_found':
    case 'unsupported_model':
      return 'GEMINI_UNSUPPORTED_MODEL';
    case 'network_error':
      return 'GEMINI_NETWORK_ERROR';
    default:
      return 'GEMINI_CONNECTION_FAILED';
  }
}

/**
 * GET /api/gemini/models (Protected)
 * Returns the live-verified list of supported Google Gemini model IDs.
 */
router.get('/models', requireAdminAuth, (_req: Request, res: Response) => {
  return res.status(200).json({
    success: true,
    models: VERIFIED_GEMINI_MODELS,
    registry: geminiModelRegistry.getRegistrySnapshot(),
  });
});

/**
 * POST /api/gemini/models/validate (Protected)
 * Actively discovers and probes Gemini models with real generateContent requests
 * and returns verified working models + health snapshot.
 */
router.post('/models/validate', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const apiKey = await AIProviderConfigService.getEffectiveApiKey('gemini');
    const snapshot = await geminiModelRegistry.validateAndDiscoverModels(apiKey);
    return res.status(200).json({
      success: true,
      registry: snapshot,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to validate Gemini models.',
    });
  }
});

/**
 * GET /api/gemini/health (Protected)
 * Returns current Gemini provider auth status, primary/fallback model health, and verified models.
 */
router.get('/health', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const forceValidate = req.query.validate === 'true';
    if (forceValidate || geminiModelRegistry.isCacheStale()) {
      const apiKey = await AIProviderConfigService.getEffectiveApiKey('gemini');
      await geminiModelRegistry.validateAndDiscoverModels(apiKey);
    }
    return res.status(200).json({
      success: true,
      registry: geminiModelRegistry.getRegistrySnapshot(),
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to inspect Gemini model health.',
    });
  }
});

/**
 * GET /api/gemini/test (Protected)
 * Real Google Gemini API connectivity test.
 * Enforces zero cross-provider fallback or mocking.
 */
router.get('/test', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const result = await AIProviderConfigService.testProviderConnection('gemini');
    const httpStatus = result.success ? 200 : 400;
    return res.status(httpStatus).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      provider: 'Google Gemini',
      message: error?.message || 'Server error while testing Gemini API connection.',
    });
  }
});

/**
 * POST /api/gemini/test (Protected)
 * Supports testing with optional runtime overrides before persisting.
 */
router.post('/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { apiKey, model } = req.body || {};
    geminiLiveProbeCache = null;
    const result = await AIProviderConfigService.testProviderConnection('gemini', { apiKey, model });
    const httpStatus = result.success ? 200 : 400;
    if (!result.success) {
      return res.status(httpStatus).json({
        ...result,
        error: {
          code: mapGeminiErrorCode(result.errorType),
          details: result.message,
        },
      });
    }
    return res.status(200).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      provider: 'Google Gemini',
      message: error?.message || 'Server error while testing Gemini API connection.',
      error: {
        code: 'GEMINI_BACKEND_ERROR',
        details: error?.message || 'Unexpected backend error during Gemini connection test.',
      },
    });
  }
});

/**
 * GET /api/gemini/status (Protected)
 * Returns active provider, model, safely masked key, and live-verified Gemini API health
 * independent of PostgreSQL availability.
 */
let geminiLiveProbeCache: {
  expiresAt: number;
  status: 'CONNECTED' | 'OFFLINE' | 'INVALID_API_KEY' | 'QUOTA_EXCEEDED' | 'MODEL_UNAVAILABLE';
  connected: boolean;
  message: string;
  model: string;
} | null = null;

router.get('/status', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const forceLive = req.query.live === 'true' || req.query.refresh === 'true';
    const statusInfo = await AIProviderConfigService.getProviderStatus('gemini');

    let liveStatus: 'CONNECTED' | 'OFFLINE' | 'INVALID_API_KEY' | 'QUOTA_EXCEEDED' | 'MODEL_UNAVAILABLE' =
      statusInfo.configured ? (statusInfo.connected ? 'CONNECTED' : 'OFFLINE') : 'OFFLINE';
    let liveConnected = statusInfo.connected;
    let liveMessage = statusInfo.statusMessage || (statusInfo.configured ? 'Gemini API key configured.' : 'GEMINI_API_KEY is not configured.');

    if (statusInfo.configured) {
      if (!forceLive && geminiLiveProbeCache && Date.now() < geminiLiveProbeCache.expiresAt) {
        liveStatus = geminiLiveProbeCache.status;
        liveConnected = geminiLiveProbeCache.connected;
        liveMessage = geminiLiveProbeCache.message;
      } else {
        const probe = await AIProviderConfigService.testProviderConnection('gemini');
        if (probe.success) {
          liveStatus = 'CONNECTED';
          liveConnected = true;
          liveMessage = probe.message;
        } else if (probe.errorType === 'invalid_api_key' || probe.errorType === 'missing_api_key') {
          liveStatus = 'INVALID_API_KEY';
          liveConnected = false;
          liveMessage = probe.message;
        } else if (probe.errorType === 'quota_exceeded') {
          liveStatus = 'QUOTA_EXCEEDED';
          liveConnected = false;
          liveMessage = probe.message;
        } else if (probe.errorType === 'model_not_found' || probe.errorType === 'unsupported_model') {
          liveStatus = 'MODEL_UNAVAILABLE';
          liveConnected = false;
          liveMessage = probe.message;
        } else {
          liveStatus = 'OFFLINE';
          liveConnected = false;
          liveMessage = probe.message;
        }
        geminiLiveProbeCache = {
          expiresAt: Date.now() + 60_000,
          status: liveStatus,
          connected: liveConnected,
          message: liveMessage,
          model: probe.model || statusInfo.model,
        };
      }
    }

    return res.status(200).json({
      success: true,
      provider: 'Google Gemini',
      status: liveStatus,
      configured: statusInfo.configured,
      connected: liveConnected,
      statusMessage: liveMessage,
      name: 'Google Gemini AI',
      model: statusInfo.model,
      maskedKey: statusInfo.maskedKey,
      configuredVia: statusInfo.configuredVia,
      isActive: statusInfo.isActive,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, status: 'OFFLINE', message: err.message });
  }
});

/**
 * POST /api/gemini/config (Protected)
 * Updates and persists Google Gemini API credentials securely in PostgreSQL.
 * Always returns structured JSON with explicit HTTP status codes (200/400/503/500).
 */
router.post('/config', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { apiKey, model } = body;

    if (apiKey !== undefined && typeof apiKey !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invalid API key format.',
        errorCode: 'GEMINI_INVALID_API_KEY',
        error: { code: 'GEMINI_INVALID_API_KEY', details: 'API key must be a string.' },
      });
    }

    if (model !== undefined && typeof model !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Invalid model format.',
        errorCode: 'GEMINI_UNSUPPORTED_MODEL',
        error: { code: 'GEMINI_UNSUPPORTED_MODEL', details: 'Model ID must be a string.' },
      });
    }

    const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : undefined;
    const trimmedModel = typeof model === 'string' ? model.trim() : undefined;

    if (!trimmedApiKey && !trimmedModel) {
      return res.status(400).json({
        success: false,
        message: 'Provide a Gemini API key or a verified Gemini model to save.',
        errorCode: 'GEMINI_EMPTY_CONFIG',
        error: {
          code: 'GEMINI_EMPTY_CONFIG',
          details: 'At least one of apiKey or model must be non-empty.',
        },
      });
    }

    // Verify PostgreSQL connectivity before starting config transaction
    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Database connection unavailable (health check timeout)')), 5000)
        ),
      ]);
    } catch (dbCheckErr: any) {
      console.error('[GeminiConfig] PostgreSQL connectivity check failed:', dbCheckErr?.message || dbCheckErr);
      return res.status(503).json({
        success: false,
        message: 'Database connection unavailable. Please try again once PostgreSQL is reachable.',
        errorCode: 'DATABASE_UNAVAILABLE',
        error: {
          code: 'DATABASE_UNAVAILABLE',
          details: dbCheckErr?.message || 'PostgreSQL connection check failed.',
        },
      });
    }

    geminiLiveProbeCache = null;
    const updated = await AIProviderConfigService.updateProviderConfig('gemini', {
      apiKey: trimmedApiKey,
      model: trimmedModel,
    });

    return res.status(200).json({
      success: true,
      provider: 'Google Gemini',
      message: `Gemini configuration saved successfully (Model: ${updated.model}).`,
      configured: updated.isConfigured,
      configuredVia: updated.configuredVia,
      name: 'Google Gemini AI',
      model: updated.model,
      maskedKey: updated.maskedKey,
    });
  } catch (error: any) {
    const msg = error?.message || 'Failed to update Gemini AI configuration.';

    if (isDatabaseConnectionError(error)) {
      console.error('[GeminiConfig] Database unavailable during save:', msg);
      return res.status(503).json({
        success: false,
        message: 'Database connection unavailable while saving Gemini configuration.',
        errorCode: 'DATABASE_UNAVAILABLE',
        error: {
          code: 'DATABASE_UNAVAILABLE',
          details: msg,
        },
      });
    }

    const isInvalidKey = /api key|whitespace|too short|invalid characters/i.test(msg);
    const isUnsupportedModel = /unsupported gemini model|model/i.test(msg);
    const isValidationError = isInvalidKey || isUnsupportedModel || /invalid|unsupported|empty|format/i.test(msg);

    if (isValidationError) {
      const errorCode = isUnsupportedModel
        ? 'GEMINI_UNSUPPORTED_MODEL'
        : isInvalidKey
        ? 'GEMINI_INVALID_API_KEY'
        : 'GEMINI_CONFIG_VALIDATION_FAILED';
      return res.status(400).json({
        success: false,
        message: msg,
        errorCode,
        error: {
          code: errorCode,
          details: msg,
        },
      });
    }

    console.error('[GeminiConfig] Unexpected error saving Gemini configuration:', msg);
    return res.status(500).json({
      success: false,
      message: msg,
      errorCode: 'GEMINI_CONFIG_SAVE_FAILED',
      error: {
        code: 'GEMINI_CONFIG_SAVE_FAILED',
        details: msg,
      },
    });
  }
});

export default router;

