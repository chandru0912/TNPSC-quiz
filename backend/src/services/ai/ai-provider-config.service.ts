/**
 * AI Provider Central Configuration Service
 * TNPSC Aspirant Orbit - Single Source of Truth for Claude AI & Google Gemini AI
 *
 * Implements centralized provider management:
 * - getProviderConfig(provider)
 * - getProviderStatus(provider)
 * - testProviderConnection(provider)
 * - getActiveProvider()
 * - updateProviderConfig(provider, config)
 */

import pool from '../../db';
import { encryptTokenValue, decryptTokenValue } from '../driveOAuthService';
import {
  AIProviderName,
  AIProviderConfigInfo,
  AIConnectionTestResult,
} from './ai-provider.interface';
import { AIProviderFactory } from './ai-provider.factory';
import {
  getGeminiApiKey,
  getGeminiModel,
  isVerifiedGeminiModel,
  maskGeminiApiKey,
  persistGeminiEnv,
  resolveGeminiModel,
  validateGeminiApiKeyFormat,
} from './providers/gemini/gemini.config';
import {
  getClaudeApiKey,
  getClaudeModel,
  maskClaudeApiKey,
  persistClaudeEnv,
} from './providers/claude/claude.config';
import {
  getOpenAiApiKey,
  getOpenAiModel,
  maskOpenAiApiKey,
  persistOpenAiEnv,
  resolveOpenAIModel,
} from './providers/openai/openai.config';
import {
  getOllamaBaseUrl,
  getOllamaModel,
  isLocalOllamaEnvironmentAllowed,
  persistOllamaEnv,
  resolveOllamaModel,
  validateLocalOllamaUrl,
} from './providers/ollama/ollama.config';
import { OllamaService } from './providers/ollama/ollama.service';
import {
  getNvidiaApiKey,
  getNvidiaBaseUrl,
  getNvidiaModel,
  maskNvidiaApiKey,
  normalizeNvidiaBaseUrl,
  persistNvidiaEnv,
  resolveNvidiaModel,
  validateNvidiaApiKeyFormat,
  validateNvidiaBaseUrl,
} from './providers/nemotron/nemotron.config';

function normalizeProviderName(provider?: AIProviderName | string | null): AIProviderName {
  const raw = String(provider || '').trim().toLowerCase();
  if (raw === 'gemini') return 'gemini';
  if (raw === 'openai') return 'openai';
  if (raw === 'ollama') return 'ollama';
  if (
    raw === 'nemotron' ||
    raw === 'nvidia' ||
    raw === 'nvidia-nemotron' ||
    raw === 'nvidia_nemotron' ||
    raw === 'nemotron-3-ultra'
  ) {
    return 'nemotron';
  }
  return 'claude';
}

export interface ProviderConfigRecord {
  provider: AIProviderName;
  name: string;
  model: string;
  temperature: number;
  maxTokens: number;
  isActive: boolean;
  isConfigured: boolean;
  configuredVia?: 'database' | 'env' | 'none';
  maskedKey: string;
  status: 'CONNECTED' | 'READY' | 'MODEL_NOT_AVAILABLE' | 'BILLING_REQUIRED' | 'OFFLINE';
  statusMessage?: string;
  lastTestedAt?: string;
}

const ENCRYPTED_KEY_PREFIX = 'enc:v1:';

export function encryptProviderApiKey(plainKey: string): string {
  const clean = plainKey.trim();
  const { ciphertext, iv, authTag } = encryptTokenValue(clean);
  return `${ENCRYPTED_KEY_PREFIX}${iv}:${authTag}:${ciphertext}`;
}

export function decryptProviderApiKey(storedValue?: string | null): string {
  if (!storedValue || typeof storedValue !== 'string') return '';
  const trimmed = storedValue.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith(ENCRYPTED_KEY_PREFIX)) {
    return trimmed;
  }
  try {
    const payload = trimmed.slice(ENCRYPTED_KEY_PREFIX.length);
    const [iv, authTag, ciphertext] = payload.split(':');
    if (!iv || !authTag || !ciphertext) return '';
    return decryptTokenValue(ciphertext, iv, authTag).trim();
  } catch (err: any) {
    console.warn('[AIConfig] Stored provider API key could not be decrypted; falling back to env:', err?.message || err);
    return '';
  }
}

export function isDatabaseConnectionError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EHOSTUNREACH' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '08000' ||
    code === '08001' ||
    code === '08003' ||
    code === '08006' ||
    code === '08P01'
  ) {
    return true;
  }
  return (
    msg.includes('connection terminated') ||
    msg.includes('timeout exceeded when trying to connect') ||
    msg.includes('database health check timeout') ||
    msg.includes('database connection unavailable') ||
    msg.includes('connect econnrefused') ||
    msg.includes('getaddrinfo enotfound') ||
    msg.includes('cannot connect to database')
  );
}

export class AIProviderConfigService {
  /**
   * Resolves the effective runtime API key for a provider:
   * 1. Decrypted PostgreSQL ai_provider_configs.api_key (survives serverless cold starts & restarts)
   * 2. Backend environment variable fallback (GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY)
   */
  static async getEffectiveApiKey(provider: AIProviderName): Promise<string> {
    const cleanProvider = normalizeProviderName(provider);
    if (cleanProvider === 'ollama') {
      return getOllamaBaseUrl();
    }
    const envKey =
      cleanProvider === 'gemini'
        ? getGeminiApiKey()
        : cleanProvider === 'openai'
        ? getOpenAiApiKey()
        : cleanProvider === 'nemotron'
        ? getNvidiaApiKey()
        : getClaudeApiKey();

    try {
      const res = await pool.query(
        'SELECT api_key FROM ai_provider_configs WHERE provider = $1 LIMIT 1',
        [cleanProvider]
      );
      const decryptedDbKey = decryptProviderApiKey(res.rows[0]?.api_key);
      if (decryptedDbKey) {
        if (cleanProvider === 'gemini' && process.env.GEMINI_API_KEY !== decryptedDbKey) {
          process.env.GEMINI_API_KEY = decryptedDbKey;
        }
        if (cleanProvider === 'nemotron' && process.env.NVIDIA_API_KEY !== decryptedDbKey) {
          process.env.NVIDIA_API_KEY = decryptedDbKey;
        }
        return decryptedDbKey;
      }
    } catch {
      // Fallback safely to environment key when DB is temporarily unreachable
    }
    return envKey;
  }

  /**
   * 1. getProviderConfig(provider)
   * Retrieves full configuration record from the database merged with environment credentials.
   */
  static async getProviderConfig(provider: AIProviderName): Promise<ProviderConfigRecord & { endpoint?: string; installedModels?: any[]; localhostOnly?: boolean }> {
    const cleanProvider = normalizeProviderName(provider);
    if (cleanProvider === 'ollama') {
      const liveStatus = await OllamaService.getStatus();
      const cfgStatus = (liveStatus.status || (liveStatus.configured ? 'READY' : 'OFFLINE')) as ProviderConfigRecord['status'];
      return {
        provider: 'ollama',
        name: 'Ollama Local AI',
        model: liveStatus.model || getOllamaModel(),
        temperature: 0.3,
        maxTokens: 4096,
        isActive: liveStatus.isActive,
        isConfigured: liveStatus.configured,
        configuredVia: liveStatus.configuredVia,
        maskedKey: liveStatus.endpoint || getOllamaBaseUrl(),
        endpoint: liveStatus.endpoint || getOllamaBaseUrl(),
        installedModels: liveStatus.installedModels || [],
        localhostOnly: true,
        status: cfgStatus,
        statusMessage: liveStatus.connected
          ? `Connected to ${liveStatus.endpoint} (${liveStatus.model})`
          : isLocalOllamaEnvironmentAllowed()
          ? `Local Ollama configured (${liveStatus.endpoint})`
          : 'Disabled outside localhost',
      };
    }

    const isGemini = cleanProvider === 'gemini';
    const isOpenAI = cleanProvider === 'openai';
    const isNemotron = cleanProvider === 'nemotron';

    // 1. Check environment variables
    const envKey = isGemini
      ? getGeminiApiKey()
      : isOpenAI
      ? getOpenAiApiKey()
      : isNemotron
      ? getNvidiaApiKey()
      : getClaudeApiKey();
    const envModel = isGemini
      ? getGeminiModel()
      : isOpenAI
      ? getOpenAiModel()
      : isNemotron
      ? getNvidiaModel()
      : getClaudeModel();

    // 2. Fetch database record
    let dbRow: any = null;
    try {
      const res = await pool.query(
        'SELECT * FROM ai_provider_configs WHERE provider = $1 LIMIT 1',
        [cleanProvider]
      );
      if (res.rows.length > 0) {
        dbRow = res.rows[0];
      }
    } catch (err) {
      console.warn(`[AIConfig] Could not query ai_provider_configs for ${cleanProvider}:`, err);
    }

    const decryptedDbKey = decryptProviderApiKey(dbRow?.api_key);
    const effectiveKey = (decryptedDbKey || envKey || '').trim();
    const isConfigured = effectiveKey.length > 5;
    const configuredVia: 'database' | 'env' | 'none' = decryptedDbKey
      ? 'database'
      : envKey
      ? 'env'
      : 'none';
    const maskedKey = isGemini
      ? maskGeminiApiKey(effectiveKey)
      : isOpenAI
      ? maskOpenAiApiKey(effectiveKey)
      : isNemotron
      ? maskNvidiaApiKey(effectiveKey)
      : maskClaudeApiKey(effectiveKey);
    const model =
      dbRow?.model ||
      envModel ||
      (isGemini
        ? 'gemini-3.5-flash'
        : isOpenAI
        ? 'gpt-4o-mini'
        : isNemotron
        ? getNvidiaModel()
        : 'claude-3-5-sonnet-20241022');
    const temperature = Number(dbRow?.temperature ?? 0.7);
    const maxTokens = Number(dbRow?.max_tokens ?? 4096);
    const isActive = Boolean(dbRow?.is_active);
    const status = (dbRow?.status || (isConfigured ? 'READY' : 'OFFLINE')) as any;
    const statusMessage = dbRow?.status_message || undefined;
    const lastTestedAt = dbRow?.last_tested_at ? new Date(dbRow.last_tested_at).toISOString() : undefined;

    return {
      provider: cleanProvider,
      name: isGemini
        ? 'Google Gemini AI'
        : isOpenAI
        ? 'OpenAI'
        : isNemotron
        ? 'NVIDIA Nemotron 3 Ultra'
        : 'Anthropic Claude AI',
      model,
      temperature,
      maxTokens,
      isActive,
      isConfigured,
      configuredVia,
      maskedKey,
      status,
      statusMessage,
      lastTestedAt,
      ...(isNemotron ? { endpoint: `${getNvidiaBaseUrl()}/chat/completions` } : {}),
    };
  }

  /**
   * 2. getProviderStatus(provider)
   * Returns standard AIProviderConfigInfo for the provider with real-time status.
   */
  static async getProviderStatus(provider: AIProviderName): Promise<AIProviderConfigInfo & {
    connected: boolean;
    status: 'CONNECTED' | 'READY' | 'MODEL_NOT_AVAILABLE' | 'BILLING_REQUIRED' | 'OFFLINE';
    statusMessage?: string;
    endpoint?: string;
    installedModels?: any[];
    localhostOnly?: boolean;
  }> {
    const cfg = await this.getProviderConfig(provider);
    const connected = cfg.status === 'CONNECTED';

    return {
      provider: cfg.provider,
      name: cfg.name,
      configured: cfg.isConfigured,
      connected,
      model: cfg.model,
      configuredVia: cfg.configuredVia || (cfg.isConfigured ? 'env' : 'none'),
      maskedKey: cfg.maskedKey,
      isActive: cfg.isActive,
      temperature: cfg.temperature,
      maxTokens: cfg.maxTokens,
      status: cfg.status,
      statusMessage: cfg.statusMessage,
      ...(cfg.provider === 'ollama'
        ? {
            endpoint: cfg.endpoint,
            installedModels: cfg.installedModels,
            localhostOnly: true,
          }
        : cfg.provider === 'nemotron'
        ? {
            endpoint: cfg.endpoint || `${getNvidiaBaseUrl()}/chat/completions`,
          }
        : {}),
    };
  }

  /**
   * 3. testProviderConnection(provider, options)
   * Executes genuine connection test against the respective AI API and persists results.
   */
  static async testProviderConnection(
    provider: AIProviderName,
    options?: { apiKey?: string; model?: string }
  ): Promise<AIConnectionTestResult> {
    const cleanProvider = normalizeProviderName(provider);
    const providerInstance = AIProviderFactory.getProvider(cleanProvider);

    // If options override is not provided, fetch stored key from PostgreSQL (decrypted) or env
    let apiKey = options?.apiKey;
    let model = options?.model;

    if (!apiKey) {
      const cfg = await this.getProviderConfig(cleanProvider);
      apiKey = await this.getEffectiveApiKey(cleanProvider);
      if (!model) model = cfg.model;
    }

    const testResult = await providerInstance.testConnection(apiKey, model);

    // Determine fine-grained status
    let dbStatus: 'CONNECTED' | 'READY' | 'MODEL_NOT_AVAILABLE' | 'BILLING_REQUIRED' | 'OFFLINE' = 'READY';
    if (testResult.success) {
      dbStatus = 'CONNECTED';
    } else if (testResult.errorType === 'model_not_found' || testResult.errorType === 'unsupported_model') {
      dbStatus = 'MODEL_NOT_AVAILABLE';
    } else if (testResult.errorType === 'quota_exceeded') {
      dbStatus = 'BILLING_REQUIRED';
    } else if (testResult.errorType === 'missing_api_key' || testResult.errorType === 'invalid_api_key') {
      dbStatus = 'OFFLINE';
    } else {
      dbStatus = 'READY';
    }

    // Persist test result into PostgreSQL (upsert so newly added providers like nemotron always persist)
    try {
      await pool.query(
        `INSERT INTO ai_provider_configs (provider, model, is_active, status, status_message, last_tested_at, updated_at)
         VALUES ($3, $4, false, $1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (provider) DO UPDATE SET
           status = EXCLUDED.status,
           status_message = EXCLUDED.status_message,
           last_tested_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP`,
        [dbStatus, testResult.message, cleanProvider, model || testResult.model || cleanProvider]
      );
    } catch (dbErr) {
      console.warn(`[AIConfig] Could not update test status in db for ${cleanProvider}:`, dbErr);
    }

    return testResult;
  }

  /**
   * 4. getActiveProvider()
   * Retrieves the current system default active AI provider.
   */
  static async getActiveProvider(): Promise<{
    provider: AIProviderName;
    name: string;
    model: string;
    configured: boolean;
    connected: boolean;
    maskedKey: string;
  }> {
    const activeInstance = await AIProviderFactory.getActiveProvider();
    const cfg = await this.getProviderConfig(activeInstance.name);

    return {
      provider: cfg.provider,
      name: cfg.name,
      model: cfg.model,
      configured: cfg.isConfigured,
      connected: cfg.status === 'CONNECTED',
      maskedKey: cfg.maskedKey,
    };
  }

  /**
   * 5. updateProviderConfig(provider, config)
   * Updates database configuration, syncs with .env securely, and updates runtime variables.
   */
  static async updateProviderConfig(
    provider: AIProviderName,
    config: {
      apiKey?: string;
      model?: string;
      baseUrl?: string;
      temperature?: number;
      maxTokens?: number;
      isActive?: boolean;
    }
  ): Promise<ProviderConfigRecord> {
    const cleanProvider = normalizeProviderName(provider);
    const isGemini = cleanProvider === 'gemini';
    const isOpenAI = cleanProvider === 'openai';
    const isOllama = cleanProvider === 'ollama';
    const isNemotron = cleanProvider === 'nemotron';

    if (isNemotron) {
      if (config.apiKey !== undefined && config.apiKey.trim()) {
        const keyCheck = validateNvidiaApiKeyFormat(config.apiKey.trim());
        if (!keyCheck.valid) {
          throw new Error(keyCheck.reason || 'Invalid NVIDIA API key format.');
        }
      }
      if (config.baseUrl !== undefined && config.baseUrl.trim()) {
        const urlCheck = validateNvidiaBaseUrl(config.baseUrl.trim());
        if (!urlCheck.valid) {
          throw new Error(urlCheck.reason || 'Invalid NVIDIA Base URL.');
        }
      }
    }

    if (isOllama) {
      if (!isLocalOllamaEnvironmentAllowed()) {
        throw new Error('Ollama Local AI can only be configured or activated in localhost development mode.');
      }
      if (config.apiKey !== undefined && config.apiKey.trim()) {
        const urlCheck = validateLocalOllamaUrl(config.apiKey.trim());
        if (!urlCheck.valid) {
          throw new Error(urlCheck.reason || 'Invalid localhost Ollama endpoint URL.');
        }
      }
    }

    // 0. Strict Gemini validation BEFORE mutating runtime env or PostgreSQL (preserves existing config on error)
    if (isGemini) {
      if (config.apiKey !== undefined && config.apiKey.trim()) {
        const keyCheck = validateGeminiApiKeyFormat(config.apiKey.trim());
        if (!keyCheck.valid) {
          throw new Error(keyCheck.reason || 'Invalid Google Gemini API key format.');
        }
      }
      if (config.model !== undefined && config.model.trim()) {
        const rawTrimmed = config.model.trim().replace(/^models\//i, '');
        if (!isVerifiedGeminiModel(rawTrimmed)) {
          throw new Error(
            `Unsupported Gemini model "${rawTrimmed}". Please choose a verified model (gemini-3.5-flash, gemini-3.5-flash-lite, gemini-2.5-flash, gemini-2.5-flash-lite, gemini-2.5-pro, gemini-3.1-flash-lite, or gemini-flash-latest).`
          );
        }
      }
    }

    // 1. Persist to PostgreSQL ai_provider_configs using a dedicated transaction client (prevents pool leaks)
    const trimmedApiKey = config.apiKey !== undefined ? config.apiKey.trim() : '';
    const encryptedApiKey = !isOllama && trimmedApiKey ? encryptProviderApiKey(trimmedApiKey) : null;

    const client = await pool.connect();
    let targetModel: string;
    try {
      await client.query('BEGIN');
      if (config.isActive) {
        await client.query('UPDATE ai_provider_configs SET is_active = false');
      }

      const existingRes = await client.query(
        'SELECT * FROM ai_provider_configs WHERE provider = $1',
        [cleanProvider]
      );

      targetModel = config.model?.trim()
        ? (isGemini
            ? resolveGeminiModel(config.model.trim())
            : isOpenAI
            ? resolveOpenAIModel(config.model.trim())
            : isOllama
            ? resolveOllamaModel(config.model.trim())
            : isNemotron
            ? resolveNvidiaModel(config.model.trim())
            : config.model.trim())
        : (existingRes.rows[0]?.model ||
            (isGemini
              ? getGeminiModel()
              : isOpenAI
              ? getOpenAiModel()
              : isOllama
              ? getOllamaModel()
              : isNemotron
              ? getNvidiaModel()
              : getClaudeModel()));

      const targetTemp = config.temperature ?? Number(existingRes.rows[0]?.temperature ?? 0.7);
      const targetTokens = config.maxTokens ?? Number(existingRes.rows[0]?.max_tokens ?? 4096);
      const targetActive = config.isActive !== undefined ? config.isActive : Boolean(existingRes.rows[0]?.is_active);

      await client.query(
        `INSERT INTO ai_provider_configs (provider, model, temperature, max_tokens, is_active, api_key, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
         ON CONFLICT (provider) DO UPDATE SET
           model = EXCLUDED.model,
           temperature = EXCLUDED.temperature,
           max_tokens = EXCLUDED.max_tokens,
           is_active = EXCLUDED.is_active,
           api_key = COALESCE(EXCLUDED.api_key, ai_provider_configs.api_key),
           updated_at = CURRENT_TIMESTAMP`,
        [cleanProvider, targetModel, targetTemp, targetTokens, targetActive, encryptedApiKey]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // 2. Update runtime process.env immediately AFTER DB commit (never overwrite existing key with empty value).
    // Defer optional local .env sync via setImmediate so filesystem writes never block or interrupt the HTTP response.
    const shouldSyncLocalEnv = !process.env.VERCEL && process.env.NODE_ENV !== 'production';
    if (isOllama) {
      if (trimmedApiKey) {
        const check = validateLocalOllamaUrl(trimmedApiKey);
        if (check.valid) process.env.OLLAMA_BASE_URL = check.url;
      }
      process.env.OLLAMA_MODEL = targetModel;
      if (shouldSyncLocalEnv) {
        setImmediate(() => {
          try {
            persistOllamaEnv(trimmedApiKey || undefined, targetModel);
          } catch (e) {
            console.warn('[AIConfig] Deferred local Ollama .env sync skipped:', e);
          }
        });
      }
    } else if (trimmedApiKey) {
      if (isGemini) {
        process.env.GEMINI_API_KEY = trimmedApiKey;
        process.env.GEMINI_MODEL = targetModel;
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistGeminiEnv(trimmedApiKey, targetModel);
            } catch (e) {
              console.warn('[AIConfig] Deferred local Gemini .env sync skipped:', e);
            }
          });
        }
      } else if (isOpenAI) {
        process.env.OPENAI_API_KEY = trimmedApiKey;
        process.env.OPENAI_MODEL = targetModel;
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistOpenAiEnv(trimmedApiKey, targetModel);
            } catch (e) {
              console.warn('[AIConfig] Deferred local OpenAI .env sync skipped:', e);
            }
          });
        }
      } else if (isNemotron) {
        process.env.NVIDIA_API_KEY = trimmedApiKey;
        process.env.NVIDIA_MODEL = targetModel;
        if (config.baseUrl?.trim()) {
          process.env.NVIDIA_BASE_URL = normalizeNvidiaBaseUrl(config.baseUrl.trim());
        }
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistNvidiaEnv(trimmedApiKey, targetModel, config.baseUrl);
            } catch (e) {
              console.warn('[AIConfig] Deferred local Nemotron .env sync skipped:', e);
            }
          });
        }
      } else {
        process.env.ANTHROPIC_API_KEY = trimmedApiKey;
        process.env.CLAUDE_MODEL = targetModel;
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistClaudeEnv(trimmedApiKey, targetModel);
            } catch (e) {
              console.warn('[AIConfig] Deferred local Claude .env sync skipped:', e);
            }
          });
        }
      }
    } else if (config.model !== undefined && config.model.trim()) {
      if (isGemini) {
        process.env.GEMINI_MODEL = targetModel;
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistGeminiEnv(undefined, targetModel);
            } catch (e) {
              console.warn('[AIConfig] Deferred local Gemini model .env sync skipped:', e);
            }
          });
        }
      } else if (isOpenAI) {
        process.env.OPENAI_MODEL = targetModel;
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistOpenAiEnv(undefined, targetModel);
            } catch (e) {
              console.warn('[AIConfig] Deferred local OpenAI model .env sync skipped:', e);
            }
          });
        }
      } else if (isNemotron) {
        process.env.NVIDIA_MODEL = targetModel;
        if (config.baseUrl?.trim()) {
          process.env.NVIDIA_BASE_URL = normalizeNvidiaBaseUrl(config.baseUrl.trim());
        }
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistNvidiaEnv(undefined, targetModel, config.baseUrl);
            } catch (e) {
              console.warn('[AIConfig] Deferred local Nemotron model .env sync skipped:', e);
            }
          });
        }
      } else {
        process.env.CLAUDE_MODEL = targetModel;
        if (shouldSyncLocalEnv) {
          setImmediate(() => {
            try {
              persistClaudeEnv(undefined, targetModel);
            } catch (e) {
              console.warn('[AIConfig] Deferred local Claude model .env sync skipped:', e);
            }
          });
        }
      }
    }

    return this.getProviderConfig(cleanProvider);
  }

  /**
   * Returns aggregated status for all providers.
   */
  static async getAllStatuses(): Promise<any[]> {
    const [claudeStatus, geminiStatus, openaiStatus, ollamaStatus, nemotronStatus] = await Promise.all([
      this.getProviderStatus('claude'),
      this.getProviderStatus('gemini'),
      this.getProviderStatus('openai'),
      this.getProviderStatus('ollama'),
      this.getProviderStatus('nemotron'),
    ]);
    return [claudeStatus, geminiStatus, openaiStatus, ollamaStatus, nemotronStatus];
  }
}

