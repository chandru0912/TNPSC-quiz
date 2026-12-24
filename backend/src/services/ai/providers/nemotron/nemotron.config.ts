/**
 * NVIDIA Nemotron 3 Ultra Configuration Management
 * OpenAI-compatible NVIDIA NIM / Integrate endpoint:
 *   Base URL: https://integrate.api.nvidia.com/v1
 *   Model:    nvidia/nemotron-3-ultra-550b-a55b
 *   Auth:     process.env.NVIDIA_API_KEY (never exposed to frontend)
 */

import fs from 'fs';
import path from 'path';

export const NEMOTRON_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const NEMOTRON_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
export const NEMOTRON_DEFAULT_TIMEOUT_MS = 150_000;

export function normalizeNvidiaBaseUrl(rawUrl?: string): string {
  const cleaned = String(rawUrl || '')
    .trim()
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');
  return cleaned || NEMOTRON_DEFAULT_BASE_URL;
}

export function validateNvidiaBaseUrl(rawUrl?: string): { valid: boolean; normalized: string; reason?: string } {
  const normalized = normalizeNvidiaBaseUrl(rawUrl);
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol === 'https:') {
      return { valid: true, normalized };
    }
    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase());
    if (parsed.protocol === 'http:' && isLoopback) {
      return { valid: true, normalized };
    }
    return {
      valid: false,
      normalized,
      reason: 'NVIDIA_BASE_URL must use https:// (http:// is allowed only for loopback test mocks).',
    };
  } catch {
    return {
      valid: false,
      normalized,
      reason: `Invalid NVIDIA Base URL "${normalized}".`,
    };
  }
}

export function resolveNvidiaModel(rawModel?: string): string {
  const model = String(rawModel || '').trim();
  if (!model) return NEMOTRON_DEFAULT_MODEL;
  const lower = model.toLowerCase();
  if (lower === 'nemotron' || lower === 'nemotron-3-ultra' || lower === 'nvidia/nemotron-3-ultra') {
    return NEMOTRON_DEFAULT_MODEL;
  }
  return model;
}

export function getNvidiaApiKey(): string {
  return String(process.env.NVIDIA_API_KEY || '').trim();
}

export function getNvidiaBaseUrl(): string {
  return normalizeNvidiaBaseUrl(process.env.NVIDIA_BASE_URL || NEMOTRON_DEFAULT_BASE_URL);
}

export function getNvidiaModel(): string {
  return resolveNvidiaModel(process.env.NVIDIA_MODEL || NEMOTRON_DEFAULT_MODEL);
}

export function getNvidiaTimeoutMs(): number {
  const raw = Number(process.env.NVIDIA_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 10_000 && raw <= 300_000) {
    return Math.round(raw);
  }
  return NEMOTRON_DEFAULT_TIMEOUT_MS;
}

export function validateNvidiaApiKeyFormat(rawKey?: string): { valid: boolean; reason?: string } {
  const key = String(rawKey || '').trim();
  if (!key) {
    return {
      valid: false,
      reason: 'NVIDIA API key is missing. Set NVIDIA_API_KEY in backend environment variables or Admin Panel.',
    };
  }
  if (key.length < 16) {
    return {
      valid: false,
      reason: 'NVIDIA API key appears malformed (too short). Expected an nvapi-... key.',
    };
  }
  return { valid: true };
}

export function maskNvidiaApiKey(key?: string): string {
  const raw = String(key || getNvidiaApiKey()).trim();
  if (!raw) return '';
  if (raw.length <= 12) return '••••••••';
  const prefix = raw.slice(0, 8);
  const suffix = raw.slice(-4);
  return `${prefix}••••••••••••${suffix}`;
}

export function persistNvidiaEnv(apiKey?: string, model?: string, baseUrl?: string): void {
  const envPaths = [
    path.resolve(process.cwd(), 'backend', '.env'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../../../.env'),
    path.resolve(__dirname, '../../../../../backend/.env'),
  ];

  const upsert = (content: string, key: string, value: string): string => {
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(content)) {
      return content.replace(regex, `${key}=${value}`);
    }
    return `${content.trimEnd()}\n${key}=${value}\n`;
  };

  for (const p of envPaths) {
    if (!fs.existsSync(p)) continue;
    try {
      let content = fs.readFileSync(p, 'utf8');
      if (apiKey !== undefined && apiKey.trim()) {
        content = upsert(content, 'NVIDIA_API_KEY', apiKey.trim());
      }
      if (model !== undefined && model.trim()) {
        content = upsert(content, 'NVIDIA_MODEL', resolveNvidiaModel(model));
      }
      if (baseUrl !== undefined && baseUrl.trim()) {
        content = upsert(content, 'NVIDIA_BASE_URL', normalizeNvidiaBaseUrl(baseUrl));
      }
      fs.writeFileSync(p, content, 'utf8');
    } catch (e) {
      console.warn('[NemotronConfig] Could not update env file:', e);
    }
  }
}
