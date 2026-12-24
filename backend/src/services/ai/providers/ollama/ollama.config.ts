import fs from 'fs';
import path from 'path';

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = 'qwen3:8b';

const LOCALHOST_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Ensures Ollama integration never runs in Vercel or non-local production environments.
 */
export function isLocalOllamaEnvironmentAllowed(): boolean {
  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    return false;
  }
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_LOCAL_OLLAMA !== 'true') {
    return false;
  }
  return true;
}

/**
 * Validates and normalizes Ollama endpoint URL, restricting strictly to localhost/loopback
 * so private local inference is never pointed at arbitrary external hosts.
 */
export function validateLocalOllamaUrl(rawUrl?: string | null): {
  valid: boolean;
  url: string;
  reason?: string;
} {
  const candidate = String(rawUrl || process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, url: DEFAULT_OLLAMA_BASE_URL, reason: 'Ollama endpoint must use http:// on localhost.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (!LOCALHOST_HOSTNAMES.has(hostname)) {
      return {
        valid: false,
        url: DEFAULT_OLLAMA_BASE_URL,
        reason: `Ollama endpoint host "${hostname}" is blocked. Only localhost (127.0.0.1 / localhost) is permitted.`,
      };
    }
    return { valid: true, url: `${parsed.protocol}//${parsed.host}` };
  } catch {
    return { valid: false, url: DEFAULT_OLLAMA_BASE_URL, reason: 'Invalid Ollama base URL format.' };
  }
}

export function getOllamaBaseUrl(): string {
  const check = validateLocalOllamaUrl(process.env.OLLAMA_BASE_URL);
  return check.valid ? check.url : DEFAULT_OLLAMA_BASE_URL;
}

export function getOllamaModel(): string {
  const raw = (process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL).trim();
  return raw || DEFAULT_OLLAMA_MODEL;
}

export function resolveOllamaModel(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  return trimmed || DEFAULT_OLLAMA_MODEL;
}

export function getOllamaTimeoutMs(overrideMs?: number): number {
  const envVal = Number(process.env.OLLAMA_REQUEST_TIMEOUT_MS);
  const base =
    typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0
      ? overrideMs
      : Number.isFinite(envVal) && envVal >= 5_000
      ? envVal
      : 120_000;
  return Math.max(5_000, Math.min(300_000, Math.round(base)));
}

/**
 * Updates local backend/.env non-destructively (never runs on Vercel/production).
 */
export function persistOllamaEnv(baseUrl?: string, model?: string): void {
  if (!isLocalOllamaEnvironmentAllowed()) return;
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;

    let content = fs.readFileSync(envPath, 'utf-8');
    const upsertVar = (key: string, val: string) => {
      const regex = new RegExp(`^${key}=.*$`, 'm');
      if (regex.test(content)) {
        content = content.replace(regex, `${key}=${val}`);
      } else {
        content += `\n${key}=${val}`;
      }
    };

    if (baseUrl !== undefined && baseUrl.trim()) {
      const checked = validateLocalOllamaUrl(baseUrl);
      if (checked.valid) {
        upsertVar('OLLAMA_BASE_URL', checked.url);
        process.env.OLLAMA_BASE_URL = checked.url;
      }
    }
    if (model !== undefined && model.trim()) {
      const resolved = resolveOllamaModel(model);
      upsertVar('OLLAMA_MODEL', resolved);
      process.env.OLLAMA_MODEL = resolved;
    }
    fs.writeFileSync(envPath, content, 'utf-8');
  } catch (err) {
    console.warn('[OllamaConfig] Could not persist local .env:', err);
  }
}
