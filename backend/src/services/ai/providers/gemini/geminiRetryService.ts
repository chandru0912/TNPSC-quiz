/**
 * geminiRetryService.ts
 *
 * Reusable Retry and Model Fallback Engine for Google Gemini.
 *
 * Capabilities:
 * 1. Automatic exponential backoff with jitter (2s, 4s, 8s, 16s) for temporary 503, 500, 502, 504, 429.
 * 2. Model fallback to secondary models (gemini-2.5-flash, gemini-2.0-flash, gemini-1.5-flash, etc.) when 503 high demand occurs.
 * 3. Respects Retry-After headers if provided by Google.
 * 4. Preserves configured primary model without silently mutating database/env state.
 * 5. Structured logging (Request ID, Primary Model, Fallback Model, Status, Attempt, Duration, Result).
 */

import { classifyGeminiError, ClassifiedGeminiError } from './gemini.validator';
import { getGeminiModel, getGeminiFallbackModels, verifyAvailableGeminiModels } from './gemini.config';
import { geminiQueueService } from './geminiQueueService';
import { geminiModelRegistry } from './geminiModelRegistry';

export interface GeminiExecuteOptions {
  requestId?: string;
  primaryModel?: string;
  fallbackModels?: string[];
  apiKey?: string;
  verifyFallbacks?: boolean;
  maxRetries?: number; // Default: 5
  retryDelaysMs?: number[]; // Default: [2000, 5000, 10000, 20000, 40000]
  signal?: AbortSignal;
  onRetry?: (attempt: number, delayMs: number, error: ClassifiedGeminiError, model: string) => void;
}

export interface GeminiExecutionResult<T> {
  data: T;
  modelUsed: string;
  requestId: string;
  attempts: number;
  durationMs: number;
  isFallback: boolean;
}

export class GeminiRetryService {
  // 5-step smart exponential backoff schedule: 2s, 5s, 10s, 20s, 40s (+ jitter)
  static readonly DEFAULT_DELAYS = [2000, 5000, 10000, 20000, 40000];
  static readonly MAX_RETRIES = 5;

  /**
   * Generates a unique request identifier for structured tracing.
   */
  static generateRequestId(): string {
    return `req_gemini_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  }

  /**
   * Helper sleep with jitter (+/-15%, bounded 50ms..60s) and AbortSignal cancellation support.
   */
  private static async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      const abortErr = new Error('Gemini request cancelled by administrator.');
      (abortErr as any).name = 'AbortError';
      (abortErr as any).retryable = false;
      throw abortErr;
    }
    const jitterBand = Math.max(10, Math.floor(ms * 0.15));
    const jitter = Math.floor(Math.random() * (jitterBand * 2 + 1)) - jitterBand;
    const finalDelay = Math.max(20, Math.min(60_000, ms + jitter));
    return new Promise((resolve, reject) => {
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
      }, finalDelay);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Executes a Gemini API generator function with automated retry and model fallback.
   *
   * @param executeFn A function taking the current model identifier and returning a Promise of result T.
   * @param options Execution settings including custom models, max retries, delays, and callbacks.
   */
  static async executeWithRetryAndFallback<T>(
    executeFn: (model: string) => Promise<T>,
    options?: GeminiExecuteOptions
  ): Promise<GeminiExecutionResult<T>> {
    const requestId = options?.requestId || this.generateRequestId();
    const primaryModel = options?.primaryModel || getGeminiModel();
    const configuredFallbacks = options?.fallbackModels || getGeminiFallbackModels();

    // Verify available models for this API key before attempting fallback models
    let availableModelSet: Set<string> | null = null;
    if (options?.verifyFallbacks !== false && options?.apiKey) {
      availableModelSet = await verifyAvailableGeminiModels(options.apiKey, options.signal);
    }

    const filteredFallbacks = configuredFallbacks.filter((m) => {
      if (m === primaryModel) return false;
      if (geminiModelRegistry.isModelKnownUnavailable(m)) return false;
      if (availableModelSet && availableModelSet.size > 0) {
        return availableModelSet.has(m.toLowerCase());
      }
      return true;
    });

    // Model sequence: prioritize probe-verified healthy models and exclude known-404 unavailable models
    const modelSequence = geminiModelRegistry.getVerifiedFallbackOrder(primaryModel, filteredFallbacks);

    const maxRetries = options?.maxRetries ?? this.MAX_RETRIES;
    const retryDelays = options?.retryDelaysMs || this.DEFAULT_DELAYS;
    const overallStart = Date.now();

    let lastError: ClassifiedGeminiError = {
      message: 'Initial state',
      statusCode: 500,
      errorType: 'unknown_error',
      retryable: true,
    };

    let totalAttemptsCount = 0;

    for (let modelIdx = 0; modelIdx < modelSequence.length; modelIdx++) {
      const currentModel = modelSequence[modelIdx];
      const isFallback = currentModel !== primaryModel;

      if (isFallback) {
        console.warn(
          `[GeminiRetryService] [${requestId}] Switched to fallback model: "${currentModel}" (Primary was: "${primaryModel}")`
        );
      }

      // Retry loop for the current model
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        if (options?.signal?.aborted) {
          const abortErr = new Error('Gemini request cancelled by administrator.');
          (abortErr as any).name = 'AbortError';
          (abortErr as any).retryable = false;
          throw abortErr;
        }
        totalAttemptsCount++;
        const attemptStart = Date.now();

        console.info(
          `[GeminiRetryService] [${requestId}] Attempt ${attempt}/${maxRetries} using model "${currentModel}"`
        );

        try {
          geminiQueueService.recordAttempt(currentModel);
          const result = await executeFn(currentModel);
          const duration = Date.now() - overallStart;
          geminiQueueService.recordSuccess(currentModel);
          geminiModelRegistry.recordModelOutcome(currentModel, true, 200, null, Date.now() - attemptStart);

          console.info(
            `[GeminiRetryService] [${requestId}] SUCCESS: Model="${currentModel}" (Fallback=${isFallback}) Attempts=${totalAttemptsCount} Duration=${duration}ms`
          );

          return {
            data: result,
            modelUsed: currentModel,
            requestId,
            attempts: totalAttemptsCount,
            durationMs: duration,
            isFallback,
          };
        } catch (rawError: any) {
          if (options?.signal?.aborted || rawError?.name === 'AbortError' || String(rawError?.message || '').toLowerCase().includes('cancelled by administrator')) {
            throw rawError;
          }
          const durationAttempt = Date.now() - attemptStart;
          const classified = classifyGeminiError(rawError);
          lastError = classified;
          geminiModelRegistry.recordModelOutcome(
            currentModel,
            false,
            classified.statusCode,
            classified.message,
            durationAttempt
          );

          console.warn(
            `[GeminiRetryService] [${requestId}] FAILED Attempt ${attempt}/${maxRetries} on "${currentModel}": [${classified.statusCode}] ${classified.message} (${durationAttempt}ms)`
          );

          const isModelNotFound = classified.statusCode === 404 || classified.errorType === 'model_not_found';
          const isModelQuotaExceeded =
            classified.statusCode === 429 && classified.errorType === 'quota_exceeded';

          // If the model itself is not found/deprecated (404) or its model-specific quota is exhausted:
          // Advance to the next verified fallback model in the sequence if one exists.
          if (isModelNotFound || isModelQuotaExceeded) {
            if (modelIdx < modelSequence.length - 1) {
              console.warn(
                `[GeminiRetryService] [${requestId}] Model "${currentModel}" ${
                  isModelQuotaExceeded ? 'quota exhausted' : 'not found / deprecated'
                }. Advancing to verified fallback model "${modelSequence[modelIdx + 1]}".`
              );
              break;
            }
          }

          // Fail fast on permanent non-retryable errors (400 bad request, 401/403 invalid API key, safety block)
          if (
            !classified.retryable &&
            !isModelNotFound &&
            !isModelQuotaExceeded
          ) {
            geminiQueueService.recordFailure(currentModel, classified.statusCode, classified.message);
            console.error(
              `[GeminiRetryService] [${requestId}] Non-retryable error encountered: [${classified.statusCode}] ${classified.message}`
            );
            const err = new Error(classified.message) as any;
            err.statusCode = classified.statusCode;
            err.errorType = classified.errorType;
            err.requestId = requestId;
            err.retryable = false;
            throw err;
          }

          // On 503 overload or 504 timeout, retry primary at least twice with backoff before switching
          // to a verified fallback model so transient 2-5s spikes recover cleanly without thrashing models.
          if (
            (classified.statusCode === 503 || classified.statusCode === 504) &&
            modelIdx < modelSequence.length - 1 &&
            attempt >= Math.min(2, maxRetries)
          ) {
            console.warn(
              `[GeminiRetryService] [${requestId}] Model "${currentModel}" returned ${classified.statusCode} after ${attempt} attempts. Switching to verified fallback model "${modelSequence[modelIdx + 1]}".`
            );
            break;
          }

          // If retries remain for this model, wait smart exponential backoff (2s, 5s, 10s, 20s, 40s) + jitter
          if (attempt < maxRetries) {
            const delayBase = retryDelays[attempt - 1] ?? retryDelays[retryDelays.length - 1] ?? 40_000;
            const delayMs = classified.retryAfterSeconds
              ? Math.min(60_000, Math.max(delayBase, classified.retryAfterSeconds * 1000))
              : delayBase;

            geminiQueueService.recordRetry(currentModel, classified.statusCode, classified.message);
            console.info(
              `[GeminiRetryService] [${requestId}] Waiting ${delayMs}ms before attempt ${attempt + 1}/${maxRetries} on "${currentModel}"...`
            );

            if (options?.onRetry) {
              options.onRetry(attempt, delayMs, classified, currentModel);
            }

            await this.sleep(delayMs, options?.signal);
          }
        }
      }
    }

    // All models and retry attempts exhausted
    const totalDuration = Date.now() - overallStart;
    geminiQueueService.recordFailure(modelSequence[modelSequence.length - 1] || primaryModel, lastError.statusCode, lastError.message);
    console.error(
      `[GeminiRetryService] [${requestId}] ALL MODELS EXHAUSTED after ${totalAttemptsCount} attempts (${totalDuration}ms). Final Status: ${lastError.statusCode}. Error: ${lastError.message}`
    );

    const finalModel = modelSequence[modelSequence.length - 1] || primaryModel;
    const finalErr = new Error(
      `Gemini AI Service Error [${lastError.statusCode}] on endpoint v1beta/models/${finalModel}:generateContent: ${lastError.message} (Tried ${modelSequence.join(', ')} over ${totalAttemptsCount} attempts)`
    ) as any;
    finalErr.statusCode = lastError.statusCode;
    finalErr.errorType = lastError.errorType;
    finalErr.requestId = requestId;
    finalErr.retryable = lastError.retryable;
    throw finalErr;
  }
}

export default GeminiRetryService;
