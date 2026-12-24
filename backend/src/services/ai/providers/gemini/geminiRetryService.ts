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
  maxRetries?: number; // Configurable via GEMINI_MAX_RETRIES (Default: 5)
  maxRetryDurationMs?: number; // Configurable via GEMINI_MAX_RETRY_DURATION_MS (Default: 180000ms)
  retryDelaysMs?: number[]; // Default: [2000, 5000, 10000, 20000, 40000]
  signal?: AbortSignal;
  /** Optional check before each retry/fallback; if it returns an already-committed result, skip retrying */
  checkPriorSuccess?: () => Promise<TResultCheck | null>;
  onRetry?: (
    attempt: number,
    delayMs: number,
    error: ClassifiedGeminiError,
    model: string,
    meta?: { maxRetries: number; nextRetryAt: string; willFallback: boolean; nextModel?: string }
  ) => void;
}

export interface TResultCheck {
  recovered: boolean;
  data?: any;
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
  static readonly DEFAULT_MAX_RETRY_DURATION_MS = 180_000;

  static getConfiguredMaxRetries(override?: number): number {
    if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
      return Math.min(10, Math.floor(override));
    }
    const envVal = Number(process.env.GEMINI_MAX_RETRIES);
    if (Number.isFinite(envVal) && envVal >= 1) {
      return Math.min(10, Math.floor(envVal));
    }
    return this.MAX_RETRIES;
  }

  static getConfiguredMaxRetryDurationMs(override?: number): number {
    if (typeof override === 'number' && Number.isFinite(override) && override >= 1_000) {
      return Math.min(600_000, Math.floor(override));
    }
    const envVal = Number(process.env.GEMINI_MAX_RETRY_DURATION_MS);
    if (Number.isFinite(envVal) && envVal >= 5_000) {
      return Math.min(600_000, Math.floor(envVal));
    }
    return this.DEFAULT_MAX_RETRY_DURATION_MS;
  }

  /**
   * Computes retry delay with exponential backoff + jitter while strictly respecting Retry-After
   * (never sleeping less than Retry-After when the server supplies it).
   */
  static computeRetryDelayMs(
    baseDelayMs: number,
    retryAfterSeconds?: number,
    remainingBudgetMs?: number
  ): number {
    let computed: number;
    if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      const retryAfterMs = Math.min(90_000, Math.ceil(retryAfterSeconds * 1000));
      // Additive-only jitter (+0..10%) so we NEVER violate Retry-After minimum wait
      const additiveJitter = Math.floor(Math.random() * Math.max(50, Math.floor(retryAfterMs * 0.1)));
      computed = Math.min(90_000, Math.max(retryAfterMs, baseDelayMs) + additiveJitter);
    } else {
      const jitterBand = Math.max(10, Math.floor(baseDelayMs * 0.2));
      const jitter = Math.floor(Math.random() * (jitterBand * 2 + 1)) - jitterBand;
      computed = Math.max(20, Math.min(60_000, baseDelayMs + jitter));
    }
    if (typeof remainingBudgetMs === 'number' && Number.isFinite(remainingBudgetMs) && remainingBudgetMs > 0) {
      computed = Math.min(computed, Math.max(20, remainingBudgetMs));
    }
    return computed;
  }

  /**
   * Generates a unique request identifier for structured tracing.
   */
  static generateRequestId(): string {
    return `req_gemini_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  }

  /**
   * Helper sleep for an already-computed delay with AbortSignal cancellation support.
   */
  private static async sleep(finalDelayMs: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      const abortErr = new Error('Gemini request cancelled by administrator.');
      (abortErr as any).name = 'AbortError';
      (abortErr as any).retryable = false;
      throw abortErr;
    }
    const finalDelay = Math.max(20, Math.min(90_000, Math.round(finalDelayMs)));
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
      if (typeof (timer as any).unref === 'function') (timer as any).unref();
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

    const maxRetries = this.getConfiguredMaxRetries(options?.maxRetries);
    const maxRetryDurationMs = this.getConfiguredMaxRetryDurationMs(options?.maxRetryDurationMs);
    const retryDelays = options?.retryDelaysMs || this.DEFAULT_DELAYS;
    const overallStart = Date.now();
    let budgetExhausted = false;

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
        if (totalAttemptsCount > 0 && Date.now() - overallStart >= maxRetryDurationMs) {
          budgetExhausted = true;
          console.warn(
            `[GeminiRetryService] [${requestId}] Max retry duration (${maxRetryDurationMs}ms) reached after ${totalAttemptsCount} attempts. Stopping retries.`
          );
          break;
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
          const isExplicitInvalidModelName =
            isModelNotFound &&
            !/^gemini-[\w.-]+$/i.test(currentModel);
          const isModelQuotaExceeded =
            classified.statusCode === 429 && classified.errorType === 'quota_exceeded';

          // Fail fast immediately if caller passed a malformed/invalid model identifier
          if (isExplicitInvalidModelName) {
            geminiQueueService.recordFailure(currentModel, 404, classified.message);
            console.error(
              `[GeminiRetryService] [${requestId}] Invalid model name "${currentModel}" (HTTP 404). Failing fast without retry.`
            );
            const err = new Error(`Invalid Gemini model name "${currentModel}": ${classified.message}`) as any;
            err.statusCode = 404;
            err.errorType = 'model_not_found';
            err.modelUsed = currentModel;
            err.requestId = requestId;
            err.retryable = false;
            throw err;
          }

          // If a known Gemini model is deprecated/unavailable (404) or its model-specific quota is exhausted:
          // Advance to the next verified fallback model in the sequence if one exists.
          if (isModelNotFound || isModelQuotaExceeded) {
            if (modelIdx < modelSequence.length - 1) {
              console.warn(
                `[GeminiRetryService] [${requestId}] Model "${currentModel}" ${
                  isModelQuotaExceeded ? 'quota exhausted' : 'not found / deprecated'
                } (HTTP ${classified.statusCode}). Advancing to verified fallback model "${modelSequence[modelIdx + 1]}".`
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
              `[GeminiRetryService] [${requestId}] Non-retryable error encountered: HTTP=${classified.statusCode} Model="${currentModel}" Error=${classified.message}`
            );
            const err = new Error(classified.message) as any;
            err.statusCode = classified.statusCode;
            err.errorType = classified.errorType;
            err.modelUsed = currentModel;
            err.requestId = requestId;
            err.retryable = false;
            throw err;
          }

          // Before retrying or falling back, verify whether the previous request already produced/saved output
          if (options?.checkPriorSuccess) {
            try {
              const prior = await options.checkPriorSuccess();
              if (prior?.recovered) {
                const duration = Date.now() - overallStart;
                console.info(
                  `[GeminiRetryService] [${requestId}] Pre-retry verification confirmed prior output was already saved — skipping retry/fallback.`
                );
                return {
                  data: prior.data as T,
                  modelUsed: currentModel,
                  requestId,
                  attempts: totalAttemptsCount,
                  durationMs: duration,
                  isFallback,
                };
              }
            } catch {
              // Non-fatal check
            }
          }

          const remainingBudgetMs = maxRetryDurationMs - (Date.now() - overallStart);
          if (remainingBudgetMs <= 50) {
            budgetExhausted = true;
            console.warn(
              `[GeminiRetryService] [${requestId}] Retry duration budget (${maxRetryDurationMs}ms) exhausted on HTTP ${classified.statusCode} (model="${currentModel}").`
            );
            break;
          }

          // On 503 overload or 504 timeout, retry primary at least twice with backoff before switching
          // to a verified fallback model so transient 2-5s spikes recover cleanly without thrashing models.
          const willSwitchToFallback =
            (classified.statusCode === 503 || classified.statusCode === 504) &&
            modelIdx < modelSequence.length - 1 &&
            attempt >= Math.min(2, maxRetries);

          if (willSwitchToFallback) {
            const nextModel = modelSequence[modelIdx + 1];
            const fallbackDelayMs = this.computeRetryDelayMs(
              Math.min(2000, retryDelays[0] ?? 2000),
              classified.retryAfterSeconds,
              remainingBudgetMs
            );
            console.warn(
              `[GeminiRetryService] [${requestId}] HTTP=${classified.statusCode} Model="${currentModel}" Attempt=${attempt}/${maxRetries} -> Switching to verified fallback model "${nextModel}" after ${fallbackDelayMs}ms.`
            );
            if (options?.onRetry) {
              options.onRetry(attempt, fallbackDelayMs, classified, currentModel, {
                maxRetries,
                nextRetryAt: new Date(Date.now() + fallbackDelayMs).toISOString(),
                willFallback: true,
                nextModel,
              });
            }
            await this.sleep(fallbackDelayMs, options?.signal);
            break;
          }

          // If retries remain for this model, wait smart exponential backoff (2s, 5s, 10s, 20s, 40s) + jitter
          if (attempt < maxRetries) {
            const delayBase = retryDelays[attempt - 1] ?? retryDelays[retryDelays.length - 1] ?? 40_000;
            const delayMs = this.computeRetryDelayMs(delayBase, classified.retryAfterSeconds, remainingBudgetMs);
            const nextRetryAt = new Date(Date.now() + delayMs).toISOString();

            geminiQueueService.recordRetry(currentModel, classified.statusCode, classified.message);
            console.info(
              `[GeminiRetryService] [${requestId}] HTTP=${classified.statusCode} Model="${currentModel}" RetryDelay=${delayMs}ms${
                classified.retryAfterSeconds ? ` (Retry-After=${classified.retryAfterSeconds}s)` : ''
              } NextAttempt=${attempt + 1}/${maxRetries}`
            );

            if (options?.onRetry) {
              options.onRetry(attempt, delayMs, classified, currentModel, {
                maxRetries,
                nextRetryAt,
                willFallback: false,
              });
            }

            await this.sleep(delayMs, options?.signal);
          }
        }
      }
      if (budgetExhausted) break;
    }

    // All models and retry attempts exhausted
    const totalDuration = Date.now() - overallStart;
    const finalModel = modelSequence[modelSequence.length - 1] || primaryModel;
    geminiQueueService.recordFailure(finalModel, lastError.statusCode, lastError.message);
    console.error(
      `[GeminiRetryService] [${requestId}] ALL MODELS EXHAUSTED: HTTP=${lastError.statusCode} Model="${finalModel}" Attempts=${totalAttemptsCount} Duration=${totalDuration}ms BudgetExhausted=${budgetExhausted} FinalError="${lastError.message}"`
    );

    const finalErr = new Error(
      `Gemini AI Service Error [${lastError.statusCode}] on endpoint v1beta/models/${finalModel}:generateContent: ${lastError.message} (Tried ${modelSequence.join(', ')} over ${totalAttemptsCount} attempts)`
    ) as any;
    finalErr.statusCode = lastError.statusCode;
    finalErr.errorType = lastError.errorType;
    finalErr.modelUsed = finalModel;
    finalErr.retryAfterSeconds = lastError.retryAfterSeconds;
    finalErr.requestId = requestId;
    finalErr.retryable = lastError.retryable;
    throw finalErr;
  }
}

export default GeminiRetryService;
