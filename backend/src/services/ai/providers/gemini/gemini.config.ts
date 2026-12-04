/**
 * Google Gemini Configuration Management
 * Handles API key resolution, model aliases, and secure local environment persistence.
 */

import fs from 'fs';
import path from 'path';

export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash';

export interface VerifiedGeminiModelOption {
  id: string;
  label: string;
  recommended?: boolean;
}

/**
 * Live-verified active Google Gemini models confirmed against generateContent on v1beta.
 * Deprecated 1.5 / 2.0 / 2.5 models that return HTTP 404 are excluded and auto-mapped in resolveGeminiModel().
 */
export const VERIFIED_GEMINI_MODELS: VerifiedGeminiModelOption[] = [
  { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash (Recommended: Current Fast Stable)', recommended: true },
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite (Ultra-Fast, Zero Thinking Overhead)' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (Compact Fast Fallback)' },
  { id: 'gemini-3.6-flash', label: 'gemini-3.6-flash (Next-Gen Flash)' },
  { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash (High-Capacity Flash)' },
];

const VERIFIED_MODEL_ID_SET = new Set(VERIFIED_GEMINI_MODELS.map((m) => m.id));

export function isVerifiedGeminiModel(rawModel?: string): boolean {
  const clean = String(rawModel || '').replace(/^models\//i, '').trim().toLowerCase();
  return VERIFIED_MODEL_ID_SET.has(clean);
}

export function validateGeminiApiKeyFormat(rawKey?: string): { valid: boolean; reason?: string } {
  const key = String(rawKey || '').trim();
  if (!key) return { valid: false, reason: 'Gemini API key cannot be empty.' };
  if (key.length < 20) {
    return { valid: false, reason: 'Gemini API key is too short (minimum 20 characters).' };
  }
  if (/\s/.test(key)) {
    return { valid: false, reason: 'Gemini API key must not contain whitespace.' };
  }
  if (!/^[0-9A-Za-z._\-]+$/.test(key)) {
    return { valid: false, reason: 'Gemini API key contains invalid characters.' };
  }
  return { valid: true };
}

/**
 * Normalizes model aliases to valid, currently active Gemini model identifiers.
 */
export function resolveGeminiModel(rawModel?: string): string {
  const model = String(rawModel || '').replace(/^models\//i, '').trim().toLowerCase();
  if (!model) return GEMINI_DEFAULT_MODEL;

  if (VERIFIED_MODEL_ID_SET.has(model)) {
    return model;
  }
  if (model === 'gemini-3.5') return 'gemini-3.5-flash';
  if (model === 'flash-lite' || model === 'gemini-2.5-flash-lite' || model === 'gemini-flash-lite-latest') {
    return 'gemini-3.5-flash-lite';
  }

  // Legacy / retired 1.5, 2.0, and 2.5 aliases (which return HTTP 404 on generateContent) -> map to verified 3.5 Flash
  if (
    model === 'gemini-flash' ||
    model === 'gemini-flash-latest' ||
    model === 'gemini-1.5-flash' ||
    model === 'flash' ||
    model === 'gemini-pro' ||
    model === 'gemini-1.5-pro' ||
    model === 'pro' ||
    model === 'gemini-2.0-flash' ||
    model === 'gemini-2-flash' ||
    model === 'gemini-2.0' ||
    model === 'gemini-2.5-flash' ||
    model === 'gemini-2.5-pro'
  ) {
    return 'gemini-3.5-flash';
  }

  return String(rawModel || '').replace(/^models\//i, '').trim();
}

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function getGeminiModel(): string {
  return resolveGeminiModel(process.env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL);
}

export const GEMINI_DEFAULT_FALLBACK_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
];

interface VerifiedModelsCacheEntry {
  keyFingerprint: string;
  models: Set<string>;
  fetchedAt: number;
}

let verifiedModelsCache: VerifiedModelsCacheEntry | null = null;
const MODELS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Verifies currently available Gemini models for the configured API key via Google's ListModels API.
 * Cached for 10 minutes; returns null (fail-open) if network/fetch is unavailable in offline/test environments.
 */
export async function verifyAvailableGeminiModels(
  apiKey?: string,
  signal?: AbortSignal
): Promise<Set<string> | null> {
  const key = (apiKey || getGeminiApiKey()).trim();
  if (!key || key.length < 20) return null;

  const fingerprint = `${key.slice(0, 6)}:${key.slice(-4)}`;
  if (
    verifiedModelsCache &&
    verifiedModelsCache.keyFingerprint === fingerprint &&
    Date.now() - verifiedModelsCache.fetchedAt < MODELS_CACHE_TTL_MS
  ) {
    return verifiedModelsCache.models;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  if (typeof (timer as any).unref === 'function') (timer as any).unref();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`,
      { method: 'GET', signal: controller.signal }
    );
    if (!resp.ok) {
      return null;
    }
    const json: any = await resp.json();
    const models = new Set<string>();
    for (const m of Array.isArray(json?.models) ? json.models : []) {
      const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (methods.includes('generateContent') && typeof m?.name === 'string') {
        models.add(m.name.replace(/^models\//i, '').trim().toLowerCase());
      }
    }
    if (models.size > 0) {
      verifiedModelsCache = { keyFingerprint: fingerprint, models, fetchedAt: Date.now() };
      return models;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export function getGeminiFallbackModels(): string[] {
  const envVal = process.env.GEMINI_FALLBACK_MODELS;
  if (envVal) {
    const list = envVal
      .split(',')
      .map((m) => resolveGeminiModel(m.trim()))
      .filter(Boolean);
    if (list.length > 0) return list;
  }
  return GEMINI_DEFAULT_FALLBACK_MODELS;
}

export function maskGeminiApiKey(key?: string): string {
  const raw = key || getGeminiApiKey();
  if (!raw) return '';
  if (raw.length <= 10) return '••••••••';
  const prefix = raw.slice(0, 6);
  const suffix = raw.slice(-4);
  return `${prefix}••••••••••••${suffix}`;
}

/**
 * Persists Gemini credentials to backend .env file safely without disturbing other variables.
 */
export function persistGeminiEnv(apiKey?: string, model?: string): void {
  const envPaths = [
    path.resolve(process.cwd(), 'backend', '.env'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../../../.env'),
    path.resolve(__dirname, '../../../../../backend/.env'),
  ];

  for (const p of envPaths) {
    if (fs.existsSync(p)) {
      try {
        let content = fs.readFileSync(p, 'utf8');
        if (apiKey !== undefined && apiKey.trim()) {
          const cleanKey = apiKey.trim();
          if (/^GEMINI_API_KEY=.*/m.test(content)) {
            content = content.replace(/^GEMINI_API_KEY=.*$/m, `GEMINI_API_KEY=${cleanKey}`);
          } else {
            content += `\nGEMINI_API_KEY=${cleanKey}\n`;
          }
        }
        if (model !== undefined && model.trim()) {
          const cleanModel = model.trim();
          if (/^GEMINI_MODEL=.*/m.test(content)) {
            content = content.replace(/^GEMINI_MODEL=.*$/m, `GEMINI_MODEL=${cleanModel}`);
          } else {
            content += `\nGEMINI_MODEL=${cleanModel}\n`;
          }
        }
        fs.writeFileSync(p, content, 'utf8');
      } catch (e) {
        console.warn(`[GeminiConfig] Could not update ${p}:`, e);
      }
    }
  }
}

