/**
 * Google Gemini Provider Service
 * Implements IAIProvider using official @google/generative-ai SDK.
 */

import { GoogleGenerativeAI } from '@google/generative-ai';
import {
  IAIProvider,
  AIProviderName,
  AIProviderConfigInfo,
  AIConnectionTestResult,
  AICompletionOptions,
} from '../../ai-provider.interface';
import {
  getGeminiApiKey,
  getGeminiModel,
  isVerifiedGeminiModel,
  maskGeminiApiKey,
  resolveGeminiModel,
  persistGeminiEnv,
  validateGeminiApiKeyFormat,
} from './gemini.config';
import { parseGeminiJsonResponse, classifyGeminiError } from './gemini.validator';
import {
  extractGeminiSdkResponse,
  GeminiResponseMetadata,
} from './geminiResponseHandler';
import { GeminiRetryService } from './geminiRetryService';
import { geminiQueueService } from './geminiQueueService';
import { executeWithCircuitBreaker } from '../../../circuitBreakerService';
import { decryptTokenValue } from '../../../driveOAuthService';
import pool from '../../../../db';

/**
 * Resolves a model-aware per-request Gemini API timeout (separate from worker execution timeout).
 * - Thinking / Pro / heavy Flash models default to 90s so complex JSON+explanation responses never abort prematurely.
 * - Flash-Lite models default to 65s.
 * - Explicit options.timeoutMs or GEMINI_REQUEST_TIMEOUT_MS env var overrides cleanly (bounded 5s..180s).
 */
export function getModelAwareGeminiTimeoutMs(modelName: string, overrideMs?: number): number {
  const clamp = (ms: number) => Math.max(5_000, Math.min(180_000, Math.round(ms)));
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return clamp(overrideMs);
  }
  const envTimeout = Number(process.env.GEMINI_REQUEST_TIMEOUT_MS);
  if (Number.isFinite(envTimeout) && envTimeout >= 5_000) {
    return clamp(envTimeout);
  }
  const normalized = String(modelName || '').toLowerCase();
  if (/flash-lite/.test(normalized)) {
    return 65_000;
  }
  if (/gemini-3\.[5-9]|gemini-4|pro|thinking/.test(normalized)) {
    return 90_000;
  }
  if (/flash/.test(normalized)) {
    return 80_000;
  }
  return 75_000;
}

export class GeminiProviderService implements IAIProvider {
  readonly name: AIProviderName = 'gemini';
  readonly displayName = 'Google Gemini AI';

  isConfigured(): boolean {
    return getGeminiApiKey().length > 5;
  }

  async getStatus(): Promise<AIProviderConfigInfo & { connected?: boolean; status?: string }> {
    const key = getGeminiApiKey();
    let model = getGeminiModel();
    let isActive = false;
    let connected = false;
    let status = key.length > 5 ? 'READY' : 'OFFLINE';

    try {
      const res = await pool.query(
        'SELECT is_active, model, status, temperature, max_tokens FROM ai_provider_configs WHERE provider = $1',
        ['gemini']
      );
      if (res.rows.length > 0) {
        isActive = Boolean(res.rows[0].is_active);
        if (res.rows[0].model) model = res.rows[0].model;
        if (res.rows[0].status) {
          status = res.rows[0].status;
          connected = res.rows[0].status === 'CONNECTED';
        }
      }
    } catch {
      // Table may not yet be initialized
    }

    return {
      provider: 'gemini',
      name: this.displayName,
      configured: key.length > 5,
      connected,
      model,
      configuredVia: key ? 'env' : 'none',
      maskedKey: maskGeminiApiKey(key),
      isActive,
      status,
    };
  }

  async testConnection(
    apiKeyOverride?: string,
    modelOverride?: string
  ): Promise<AIConnectionTestResult> {
    const apiKey = (apiKeyOverride || getGeminiApiKey()).trim();
    const rawModel = (modelOverride || getGeminiModel()).trim();
    const model = resolveGeminiModel(rawModel);
    const start = Date.now();

    if (!apiKey) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'Google Gemini',
        model,
        message: 'Google Gemini API key is not configured. Set GEMINI_API_KEY in backend environment.',
        errorType: 'missing_api_key',
        latencyMs: 0,
      };
    }

    const keyCheck = validateGeminiApiKeyFormat(apiKey);
    if (!keyCheck.valid) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'Google Gemini',
        model,
        message: keyCheck.reason || 'Invalid Gemini API key format.',
        errorType: 'invalid_api_key',
        latencyMs: 0,
      };
    }

    if (!isVerifiedGeminiModel(model)) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'Google Gemini',
        model,
        message: `Unsupported Gemini model "${model}". Select a verified model (e.g., gemini-3.5-flash, gemini-3.5-flash-lite, gemini-2.5-flash, gemini-2.5-pro).`,
        errorType: 'unsupported_model',
        latencyMs: 0,
      };
    }

    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const geminiModel = genAI.getGenerativeModel({
        model,
        generationConfig: {
          // Gemini 3.5 thinking models consume hidden thoughtsTokenCount before visible text;
          // 512 tokens guarantees the visible confirmation reply is never starved.
          maxOutputTokens: 512,
          temperature: 0.1,
        },
      });

      const response = await geminiModel.generateContent(
        'Reply with exactly: Gemini API connection successful'
      );

      const latencyMs = Date.now() - start;
      const reply = response.response.text().trim();

      return {
        success: true,
        status: 'CONNECTED',
        provider: 'Google Gemini',
        model,
        message: `Google Gemini API connection successful. Verified with model ${model}.`,
        reply,
        latencyMs,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      const classified = classifyGeminiError(err);
      const mappedErrorType =
        classified.errorType === 'service_unavailable' || classified.errorType === 'timeout'
          ? 'network_error'
          : classified.errorType;

      return {
        success: false,
        status: 'FAILED',
        provider: 'Google Gemini',
        model,
        message: classified.message,
        errorType: mappedErrorType as any,
        latencyMs,
      };
    }
  }

  async updateCredentials(
    apiKey?: string,
    model?: string,
    persist: boolean = true
  ): Promise<AIProviderConfigInfo> {
    if (apiKey !== undefined && apiKey.trim()) {
      process.env.GEMINI_API_KEY = apiKey.trim();
    }
    if (model !== undefined && model.trim()) {
      const resolved = resolveGeminiModel(model.trim());
      process.env.GEMINI_MODEL = resolved;
    }

    if (persist) {
      persistGeminiEnv(apiKey, model);
      try {
        await pool.query(
          `INSERT INTO ai_provider_configs (provider, model, is_active, updated_at)
           VALUES ('gemini', $1, false, CURRENT_TIMESTAMP)
           ON CONFLICT (provider) DO UPDATE SET
             model = EXCLUDED.model,
             updated_at = CURRENT_TIMESTAMP`,
          [getGeminiModel()]
        );
      } catch (dbErr) {
        console.warn('[GeminiService] Database config sync note:', dbErr);
      }
    }

    return this.getStatus();
  }

  private readonly modelLastRequestAt = new Map<string, number>();

  private async paceModelRequest(modelName: string, signal?: AbortSignal): Promise<void> {
    const configuredInterval = Number(process.env.GEMINI_MIN_REQUEST_INTERVAL_MS);
    const minIntervalMs =
      Number.isFinite(configuredInterval) && configuredInterval >= 0 ? configuredInterval : 250;
    if (minIntervalMs <= 0) return;

    const now = Date.now();
    const last = this.modelLastRequestAt.get(modelName) || 0;
    const waitMs = last + minIntervalMs - now;
    if (waitMs > 0) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          const abortErr = new Error('Gemini request cancelled by administrator.');
          (abortErr as any).name = 'AbortError';
          (abortErr as any).retryable = false;
          return reject(abortErr);
        }
        const onAbort = () => {
          clearTimeout(timer);
          const abortErr = new Error('Gemini request cancelled by administrator.');
          (abortErr as any).name = 'AbortError';
          (abortErr as any).retryable = false;
          reject(abortErr);
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, waitMs);
        if (typeof (timer as any).unref === 'function') (timer as any).unref();
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    this.modelLastRequestAt.set(modelName, Date.now());
  }

  async generateTextWithMetadata(
    prompt: string,
    options?: AICompletionOptions
  ): Promise<{ text: string; metadata: GeminiResponseMetadata }> {
    let apiKey = getGeminiApiKey();
    let primaryModel = getGeminiModel();
    try {
      const dbRes = await pool.query('SELECT model, api_key FROM ai_provider_configs WHERE provider = $1', ['gemini']);
      if (dbRes.rows[0]?.model) primaryModel = resolveGeminiModel(dbRes.rows[0].model);
      if (dbRes.rows[0]?.api_key) {
        const rawStored = String(dbRes.rows[0].api_key).trim();
        let decrypted = rawStored;
        if (rawStored.startsWith('enc:v1:')) {
          const [iv, authTag, ciphertext] = rawStored.slice('enc:v1:'.length).split(':');
          decrypted = iv && authTag && ciphertext ? decryptTokenValue(ciphertext, iv, authTag).trim() : '';
        }
        if (decrypted) {
          apiKey = decrypted;
          process.env.GEMINI_API_KEY = decrypted;
        }
      }
    } catch {}

    if (!apiKey) {
      throw new Error('Google Gemini API key is missing. Set GEMINI_API_KEY in the environment or Admin Settings.');
    }

    const genAI = new GoogleGenerativeAI(apiKey);

    // IMPORTANT: GeminiRetryService wraps executeWithCircuitBreaker per individual attempt,
    // NEVER wrapping the entire multi-retry + backoff sequence inside one 40s-45s breaker timeout.
    const execResult = await geminiQueueService.enqueue(
      () =>
        GeminiRetryService.executeWithRetryAndFallback<{ text: string; metadata: GeminiResponseMetadata }>(
          async (currentModel: string) => {
            await this.paceModelRequest(currentModel, options?.signal);

            return await executeWithCircuitBreaker(
              { service: 'gemini_api', maxRetries: 0 },
              async () => {
                const isThinkingModel = /gemini-3\.[5-9]|gemini-4|gemini-2\.5-pro/i.test(currentModel);
                const requestedMaxTokens = options?.maxTokens || 16384;
                const effectiveMaxTokens =
                  isThinkingModel && options?.responseFormat === 'json'
                    ? Math.min(32768, Math.max(requestedMaxTokens, 20480))
                    : Math.min(32768, requestedMaxTokens);

                const modelConfig: any = {
                  model: currentModel,
                  generationConfig: {
                    temperature: options?.temperature !== undefined ? options.temperature : 0.4,
                    maxOutputTokens: effectiveMaxTokens,
                  },
                };

                if (options?.systemPrompt) {
                  modelConfig.systemInstruction = options.systemPrompt;
                }

                if (options?.responseFormat === 'json') {
                  modelConfig.generationConfig.responseMimeType = 'application/json';
                  if (options.responseSchema) {
                    modelConfig.generationConfig.responseSchema = options.responseSchema;
                  }
                }

                // Disable hidden thinking overhead for Flash models in structured JSON MCQ batches
                // so batches complete in ~3-8s instead of spending 40-75s on hidden thought tokens.
                const isFlashThinkingModel =
                  /gemini-2\.5-flash|gemini-3\.[5-9]-flash/i.test(currentModel) && !/flash-lite/i.test(currentModel);
                let appliedThinkingConfig = false;
                if (options?.responseFormat === 'json' && isFlashThinkingModel) {
                  modelConfig.generationConfig.thinkingConfig = { thinkingBudget: 0 };
                  appliedThinkingConfig = true;
                }

                const geminiModel = genAI.getGenerativeModel(modelConfig);
                const timeoutMs = getModelAwareGeminiTimeoutMs(currentModel, options?.timeoutMs);

                const reqAbortController = new AbortController();
                const onCallerAbort = () => reqAbortController.abort(options?.signal?.reason || new Error('Cancelled'));
                if (options?.signal) {
                  if (options.signal.aborted) {
                    const abortErr = new Error('Gemini request cancelled by administrator.');
                    (abortErr as any).name = 'AbortError';
                    (abortErr as any).retryable = false;
                    throw abortErr;
                  }
                  options.signal.addEventListener('abort', onCallerAbort, { once: true });
                }

                let timedOut = false;
                const timer = setTimeout(() => {
                  timedOut = true;
                  reqAbortController.abort(new Error(`Timeout after ${timeoutMs}ms`));
                }, timeoutMs);
                if (typeof (timer as any).unref === 'function') {
                  (timer as any).unref();
                }

                const callStart = Date.now();
                let result: any;
                try {
                  try {
                    result = await geminiModel.generateContent(prompt, { signal: reqAbortController.signal } as any);
                  } catch (innerErr: any) {
                    const innerMsg = String(innerErr?.message || '');
                    if (appliedThinkingConfig && /thinkingConfig|thinkingBudget|unknown name|invalid argument/i.test(innerMsg)) {
                      const fallbackCfg = {
                        ...modelConfig,
                        generationConfig: { ...modelConfig.generationConfig },
                      };
                      delete fallbackCfg.generationConfig.thinkingConfig;
                      const fallbackGeminiModel = genAI.getGenerativeModel(fallbackCfg);
                      result = await fallbackGeminiModel.generateContent(prompt, { signal: reqAbortController.signal } as any);
                    } else {
                      throw innerErr;
                    }
                  }
                } catch (sdkErr: any) {
                  if (timedOut) {
                    const tErr = new Error(`Google Gemini API request timed out after ${timeoutMs}ms on model "${currentModel}"`);
                    (tErr as any).statusCode = 504;
                    (tErr as any).errorType = 'GEMINI_TIMEOUT';
                    (tErr as any).timeoutMs = timeoutMs;
                    (tErr as any).model = currentModel;
                    throw tErr;
                  }
                  if (options?.signal?.aborted) {
                    const abortErr = new Error('Gemini request cancelled by administrator.');
                    (abortErr as any).name = 'AbortError';
                    (abortErr as any).retryable = false;
                    throw abortErr;
                  }
                  throw sdkErr;
                } finally {
                  clearTimeout(timer);
                  options?.signal?.removeEventListener('abort', onCallerAbort);
                }

                return extractGeminiSdkResponse(result, currentModel, Date.now() - callStart);
              }
            );
          },
          {
            primaryModel,
            apiKey,
            verifyFallbacks: true,
            signal: options?.signal,
          }
        ),
      options?.signal
    );

    return {
      text: execResult.data.text,
      metadata: {
        ...execResult.data.metadata,
        modelName: execResult.modelUsed,
        isFallback: execResult.isFallback,
        attempts: execResult.attempts,
        durationMs: execResult.durationMs,
      },
    };
  }

  async generateText(prompt: string, options?: AICompletionOptions): Promise<string> {
    const { text } = await this.generateTextWithMetadata(prompt, options);
    return text;
  }

  async generateJson<T>(prompt: string, options?: AICompletionOptions): Promise<T> {
    const raw = await this.generateText(prompt, {
      ...options,
      responseFormat: 'json',
    });
    return parseGeminiJsonResponse<T>(raw);
  }
}

export const GeminiService = new GeminiProviderService();
