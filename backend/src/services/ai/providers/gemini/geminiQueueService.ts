/**
 * Centralized Gemini Generation Queue & Live Telemetry Service
 *
 * Enforces strictly controlled concurrency (default: 1 concurrent Gemini generation request,
 * configurable via GEMINI_MAX_CONCURRENCY) + inter-request pacing to prevent 429/503 storms.
 */

export interface GeminiQueueTelemetry {
  activeCount: number;
  queuedCount: number;
  maxConcurrency: number;
  activeModel: string | null;
  lastApiStatus: string;
  retryCount: number;
  totalRequests: number;
  totalFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureReason: string | null;
}

interface QueueWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

class GeminiQueueService {
  private activeCount = 0;
  private readonly waiters: QueueWaiter[] = [];
  private lastRequestCompletedAt = 0;

  // Live telemetry for Admin Dashboard diagnostics
  private activeModel: string | null = null;
  private lastApiStatus = 'READY';
  private retryCount = 0;
  private totalRequests = 0;
  private totalFailures = 0;
  private lastSuccessAt: string | null = null;
  private lastFailureAt: string | null = null;
  private lastFailureReason: string | null = null;

  getMaxConcurrency(): number {
    const raw = Number(process.env.GEMINI_MAX_CONCURRENCY);
    if (Number.isInteger(raw) && raw >= 1 && raw <= 5) {
      return raw;
    }
    return 1; // Default: strictly 1 concurrent Gemini request to prevent 429/503 overload
  }

  getMinIntervalMs(): number {
    const raw = Number(process.env.GEMINI_MIN_REQUEST_INTERVAL_MS);
    if (Number.isFinite(raw) && raw >= 0 && raw <= 10_000) {
      return raw;
    }
    return 600;
  }

  private createAbortError(): Error {
    const err = new Error('Gemini request cancelled by administrator.');
    (err as any).name = 'AbortError';
    (err as any).retryable = false;
    return err;
  }

  private async acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw this.createAbortError();
    }

    const maxConc = this.getMaxConcurrency();
    if (this.activeCount < maxConc) {
      this.activeCount += 1;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: QueueWaiter = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const idx = this.waiters.indexOf(waiter);
          if (idx !== -1) this.waiters.splice(idx, 1);
          reject(this.createAbortError());
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });
  }

  private releaseSlot(): void {
    this.lastRequestCompletedAt = Date.now();
    const maxConc = this.getMaxConcurrency();

    while (this.waiters.length > 0 && this.activeCount <= maxConc) {
      const next = this.waiters.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(this.createAbortError());
        continue;
      }
      // Slot transfers directly to the next queued waiter
      next.resolve();
      return;
    }

    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  private async enforceSpacing(signal?: AbortSignal): Promise<void> {
    const minInterval = this.getMinIntervalMs();
    if (minInterval <= 0 || this.lastRequestCompletedAt === 0) return;

    const waitMs = this.lastRequestCompletedAt + minInterval - Date.now();
    if (waitMs <= 0) return;

    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(this.createAbortError());
      const onAbort = () => {
        clearTimeout(timer);
        reject(this.createAbortError());
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, waitMs);
      if (typeof (timer as any).unref === 'function') (timer as any).unref();
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Executes a Gemini generation operation inside the centralized concurrency queue.
   */
  async enqueue<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquireSlot(signal);
    this.totalRequests += 1;
    try {
      await this.enforceSpacing(signal);
      return await fn();
    } finally {
      this.releaseSlot();
    }
  }

  recordAttempt(model: string): void {
    this.activeModel = model;
  }

  recordRetry(model: string, statusCode: number, reason: string): void {
    this.activeModel = model;
    this.retryCount += 1;
    this.lastApiStatus = `${statusCode} RETRYING`;
    this.lastFailureReason = reason.slice(0, 300);
    this.lastFailureAt = new Date().toISOString();
  }

  recordSuccess(model: string): void {
    this.activeModel = model;
    this.lastApiStatus = '200 OK';
    this.lastSuccessAt = new Date().toISOString();
    this.lastFailureReason = null;
  }

  recordFailure(model: string, statusCode: number, reason: string): void {
    this.activeModel = model;
    this.totalFailures += 1;
    this.lastApiStatus =
      statusCode === 429
        ? '429 RATE_LIMITED'
        : statusCode === 503
        ? '503 OVERLOADED'
        : statusCode === 500
        ? '500 SERVER_ERROR'
        : statusCode === 401 || statusCode === 403
        ? `${statusCode} AUTH_ERROR`
        : `${statusCode} ERROR`;
    this.lastFailureAt = new Date().toISOString();
    this.lastFailureReason = reason.slice(0, 300);
  }

  getTelemetry(): GeminiQueueTelemetry {
    return {
      activeCount: this.activeCount,
      queuedCount: this.waiters.length,
      maxConcurrency: this.getMaxConcurrency(),
      activeModel: this.activeModel,
      lastApiStatus: this.lastApiStatus,
      retryCount: this.retryCount,
      totalRequests: this.totalRequests,
      totalFailures: this.totalFailures,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      lastFailureReason: this.lastFailureReason,
    };
  }

  /** Used only by unit tests to reset counters cleanly */
  resetForTests(): void {
    this.lastRequestCompletedAt = 0;
    this.activeModel = null;
    this.lastApiStatus = 'READY';
    this.retryCount = 0;
    this.totalRequests = 0;
    this.totalFailures = 0;
    this.lastSuccessAt = null;
    this.lastFailureAt = null;
    this.lastFailureReason = null;
  }
}

export const geminiQueueService = new GeminiQueueService();
export default geminiQueueService;
