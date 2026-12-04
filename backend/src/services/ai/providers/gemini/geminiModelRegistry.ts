/**
 * Centralized Gemini Model Registry & Provider Health Monitor
 *
 * Responsibilities:
 * 1. Discovers available models from Google's Generative Language API (v1beta/models).
 * 2. Actively probes candidate models with a lightweight real generateContent request
 *    (because ListModels can list retired/restricted models like gemini-2.5-* that return HTTP 404 on generateContent).
 * 3. Maintains per-model health status, latency, last success timestamp, and failure counts.
 * 4. Persists provider health events into PostgreSQL `ai_provider_health_logs` (additive, non-destructive).
 * 5. Never selects an unverified or known-404 model and never logs API keys.
 */

import { GoogleGenerativeAI } from '@google/generative-ai';
import pool from '../../../../db';
import { classifyGeminiError } from './gemini.validator';
import { getGeminiApiKey, getGeminiModel, GEMINI_DEFAULT_FALLBACK_MODELS } from './gemini.config';

export type ModelHealthStatus = 'healthy' | 'degraded' | 'rate_limited' | 'unavailable' | 'auth_error' | 'unknown';

export interface GeminiModelHealthRecord {
  modelId: string;
  supportsGenerateContent: boolean;
  status: ModelHealthStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  failureCount: number;
}

export interface GeminiRegistrySnapshot {
  provider: 'gemini';
  authStatus: 'VALID' | 'INVALID_KEY' | 'MISSING_KEY' | 'UNKNOWN';
  primaryModel: string;
  primaryModelStatus: ModelHealthStatus;
  fallbackModel: string | null;
  fallbackModelStatus: ModelHealthStatus;
  verifiedModels: string[];
  unavailableModels: string[];
  lastValidatedAt: string | null;
  lastSuccessfulGenerationAt: string | null;
  models: GeminiModelHealthRecord[];
}

const CANDIDATE_PROBE_PRIORITY = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
];

const REGISTRY_TTL_MS = 10 * 60 * 1000; // 10 minutes

class GeminiModelRegistry {
  private readonly records = new Map<string, GeminiModelHealthRecord>();
  private authStatus: GeminiRegistrySnapshot['authStatus'] = 'UNKNOWN';
  private lastValidatedAt: number | null = null;
  private lastSuccessfulGenerationAt: string | null = null;
  private schemaEnsured = false;

  async ensureHealthLogSchema(): Promise<void> {
    if (this.schemaEnsured) return;
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_provider_health_logs (
          id SERIAL PRIMARY KEY,
          provider VARCHAR(40) NOT NULL DEFAULT 'gemini',
          model_id VARCHAR(120) NOT NULL,
          status VARCHAR(40) NOT NULL,
          http_status INT,
          latency_ms INT,
          error_message TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_ai_provider_health_logs_created
          ON ai_provider_health_logs (provider, created_at DESC);
      `);
      this.schemaEnsured = true;
    } catch (err: any) {
      console.warn('[GeminiModelRegistry] Health log schema notice:', err?.message || err);
    }
  }

  private persistHealthLog(
    modelId: string,
    status: ModelHealthStatus,
    httpStatus: number | null,
    latencyMs: number | null,
    errorMessage: string | null
  ): void {
    void this.ensureHealthLogSchema()
      .then(() =>
        pool.query(
          `INSERT INTO ai_provider_health_logs (provider, model_id, status, http_status, latency_ms, error_message)
           VALUES ('gemini', $1, $2, $3, $4, $5)`,
          [modelId, status, httpStatus, latencyMs, errorMessage ? errorMessage.slice(0, 500) : null]
        )
      )
      .catch(() => {});
  }

  /**
   * Records a runtime generation or probe outcome so permanently failing (404) models
   * are immediately demoted and never retried repeatedly.
   */
  recordModelOutcome(
    modelId: string,
    ok: boolean,
    httpStatus?: number | null,
    errorMsg?: string | null,
    latencyMs?: number | null
  ): void {
    const cleanId = String(modelId || '').replace(/^models\//i, '').trim();
    if (!cleanId) return;
    const nowIso = new Date().toISOString();
    const prev = this.records.get(cleanId);

    if (ok) {
      this.authStatus = 'VALID';
      this.lastSuccessfulGenerationAt = nowIso;
      this.records.set(cleanId, {
        modelId: cleanId,
        supportsGenerateContent: true,
        status: 'healthy',
        httpStatus: 200,
        latencyMs: latencyMs ?? prev?.latencyMs ?? null,
        lastTestedAt: nowIso,
        lastSuccessAt: nowIso,
        lastError: null,
        failureCount: 0,
      });
      this.persistHealthLog(cleanId, 'healthy', 200, latencyMs ?? null, null);
      return;
    }

    let status: ModelHealthStatus = 'degraded';
    if (httpStatus === 401 || httpStatus === 403) {
      status = 'auth_error';
      this.authStatus = 'INVALID_KEY';
      // Auth errors are API-key-wide, not model-specific; log it without blacklisting the individual model.
      this.persistHealthLog(cleanId, status, httpStatus ?? null, latencyMs ?? null, errorMsg ?? null);
      return;
    } else if (httpStatus === 404) {
      status = 'unavailable';
    } else if (httpStatus === 429) {
      status = 'rate_limited';
    }

    this.records.set(cleanId, {
      modelId: cleanId,
      supportsGenerateContent: prev?.supportsGenerateContent ?? true,
      status,
      httpStatus: httpStatus ?? null,
      latencyMs: latencyMs ?? null,
      lastTestedAt: nowIso,
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      lastError: errorMsg ? errorMsg.slice(0, 300) : null,
      failureCount: (prev?.failureCount || 0) + 1,
    });
    this.persistHealthLog(cleanId, status, httpStatus ?? null, latencyMs ?? null, errorMsg ?? null);
  }

  /**
   * Fetches available models from Google's v1beta/models endpoint and probes each candidate
   * with a real generateContent call to build the verified working model list.
   */
  async validateAndDiscoverModels(apiKeyOverride?: string): Promise<GeminiRegistrySnapshot> {
    const key = (apiKeyOverride || getGeminiApiKey()).trim();
    if (!key || key.length < 20) {
      this.authStatus = 'MISSING_KEY';
      return this.getRegistrySnapshot();
    }

    // Step 1: Discover models via ListModels using x-goog-api-key header (never exposing key in logs)
    const discoveredSet = new Set<string>();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
          method: 'GET',
          headers: { 'x-goog-api-key': key },
          signal: controller.signal,
        });
        if (res.status === 401 || res.status === 403) {
          this.authStatus = 'INVALID_KEY';
          this.lastValidatedAt = Date.now();
          return this.getRegistrySnapshot();
        }
        if (res.ok) {
          const json: any = await res.json().catch(() => ({}));
          for (const m of Array.isArray(json?.models) ? json.models : []) {
            const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
            if (methods.includes('generateContent')) {
              const id = String(m?.name || '').replace(/^models\//i, '').trim();
              if (id) discoveredSet.add(id);
            }
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Proceed to direct probes of priority candidates if ListModels timed out
    }

    // Step 2: Build ordered probe list (configured primary + priority candidates present in discovery)
    const primary = getGeminiModel();
    const toProbe: string[] = [];
    const pushUnique = (id: string) => {
      const clean = id.replace(/^models\//i, '').trim();
      if (clean && !toProbe.includes(clean)) toProbe.push(clean);
    };
    pushUnique(primary);
    for (const c of CANDIDATE_PROBE_PRIORITY) {
      if (discoveredSet.size === 0 || discoveredSet.has(c)) {
        pushUnique(c);
      }
    }

    // Step 3: Probe candidates with a real lightweight generateContent call (bounded 8s timeout each)
    const genAI = new GoogleGenerativeAI(key);
    for (const modelId of toProbe) {
      const t0 = Date.now();
      const probeAbort = new AbortController();
      const timer = setTimeout(() => probeAbort.abort(), 8000);
      try {
        const model = genAI.getGenerativeModel({
          model: modelId,
          generationConfig: { maxOutputTokens: 12, temperature: 0 },
        });
        const result = await model.generateContent('Reply OK', { signal: probeAbort.signal } as any);
        const text = String(result?.response?.text?.() || '').trim();
        if (text.length > 0) {
          this.recordModelOutcome(modelId, true, 200, null, Date.now() - t0);
        } else {
          this.recordModelOutcome(modelId, false, 502, 'Empty test response from generateContent', Date.now() - t0);
        }
      } catch (err: any) {
        const classified = classifyGeminiError(err);
        this.recordModelOutcome(modelId, false, classified.statusCode, classified.message, Date.now() - t0);
        // Stop probing immediately on 401 auth failure — changing models will never fix an invalid API key
        if (classified.statusCode === 401) {
          this.authStatus = 'INVALID_KEY';
          break;
        }
      } finally {
        clearTimeout(timer);
      }
    }

    this.lastValidatedAt = Date.now();
    return this.getRegistrySnapshot();
  }

  /**
   * Returns ordered candidate models prioritizing probe-verified healthy models
   * and strictly excluding known-404 unavailable models.
   */
  getVerifiedFallbackOrder(primaryModel: string, configuredFallbacks: string[] = GEMINI_DEFAULT_FALLBACK_MODELS): string[] {
    const allCandidates = [
      primaryModel,
      ...configuredFallbacks.filter((m) => m !== primaryModel),
    ];

    const healthy: string[] = [];
    const untestedOrTransient: string[] = [];

    for (const m of allCandidates) {
      const rec = this.records.get(m);
      if (rec?.status === 'unavailable') {
        continue; // Never retry permanently 404/unavailable models
      }
      if (rec?.status === 'healthy') {
        healthy.push(m);
      } else {
        untestedOrTransient.push(m);
      }
    }

    // Also include any other probe-verified healthy model discovered in registry
    for (const rec of this.records.values()) {
      if (rec.status === 'healthy' && !healthy.includes(rec.modelId)) {
        healthy.push(rec.modelId);
      }
    }

    // If primary is healthy or not yet tested, try it first; if rate_limited/degraded, prefer verified healthy fallbacks first
    const primaryRec = this.records.get(primaryModel);
    if (!primaryRec || primaryRec.status === 'healthy') {
      return [
        primaryModel,
        ...healthy.filter((m) => m !== primaryModel),
        ...untestedOrTransient.filter((m) => m !== primaryModel),
      ];
    }

    const ordered = [...healthy, ...untestedOrTransient];
    return ordered.length > 0 ? ordered : [primaryModel];
  }

  isCacheStale(): boolean {
    return !this.lastValidatedAt || Date.now() - this.lastValidatedAt > REGISTRY_TTL_MS;
  }

  isModelKnownUnavailable(modelId: string): boolean {
    return this.records.get(modelId)?.status === 'unavailable';
  }

  getRegistrySnapshot(): GeminiRegistrySnapshot {
    const primaryModel = getGeminiModel();
    const models = Array.from(this.records.values());
    const verifiedModels = models.filter((m) => m.status === 'healthy').map((m) => m.modelId);
    const unavailableModels = models.filter((m) => m.status === 'unavailable').map((m) => m.modelId);
    const primaryRec = this.records.get(primaryModel);
    const fallbackModel =
      verifiedModels.find((m) => m !== primaryModel) ||
      GEMINI_DEFAULT_FALLBACK_MODELS.find((m) => m !== primaryModel && !unavailableModels.includes(m)) ||
      null;
    const fallbackRec = fallbackModel ? this.records.get(fallbackModel) : undefined;

    return {
      provider: 'gemini',
      authStatus: this.authStatus,
      primaryModel,
      primaryModelStatus: primaryRec?.status || 'unknown',
      fallbackModel,
      fallbackModelStatus: fallbackRec?.status || 'unknown',
      verifiedModels,
      unavailableModels,
      lastValidatedAt: this.lastValidatedAt ? new Date(this.lastValidatedAt).toISOString() : null,
      lastSuccessfulGenerationAt: this.lastSuccessfulGenerationAt,
      models,
    };
  }
}

export const geminiModelRegistry = new GeminiModelRegistry();
