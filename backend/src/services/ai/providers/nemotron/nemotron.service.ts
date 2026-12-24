/**
 * NVIDIA Nemotron 3 Ultra Provider Service
 * Implements IAIProvider using OpenAI-compatible Chat Completions:
 *   POST https://integrate.api.nvidia.com/v1/chat/completions
 *   Model: nvidia/nemotron-3-ultra-550b-a55b
 *
 * Built for reliability:
 * - Strict backend NVIDIA_API_KEY loading (never exposed to frontend or logs)
 * - No assumption of native Structured Outputs; robust <think>/fence stripping + JSON repair
 * - Intelligent HTTP error classification (401/403/404 fast-fail, 429 Retry-After + jitter backoff, 5xx bounded retries)
 * - Zero silent fallback to Gemini or any other AI provider
 * - Token usage and execution metadata logging
 */

import {
  IAIProvider,
  AIProviderName,
  AIProviderConfigInfo,
  AIConnectionTestResult,
  AICompletionOptions,
} from '../../ai-provider.interface';
import {
  NEMOTRON_DEFAULT_BASE_URL,
  NEMOTRON_DEFAULT_MODEL,
  getNvidiaApiKey,
  getNvidiaBaseUrl,
  getNvidiaModel,
  getNvidiaTimeoutMs,
  maskNvidiaApiKey,
  normalizeNvidiaBaseUrl,
  persistNvidiaEnv,
  resolveNvidiaModel,
  validateNvidiaApiKeyFormat,
  validateNvidiaBaseUrl,
} from './nemotron.config';
import pool from '../../../../db';
import { executeWithCircuitBreaker } from '../../../circuitBreakerService';

export interface NemotronTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface NemotronExecutionMeta {
  provider: 'nemotron';
  model: string;
  endpoint: string;
  requestId: string;
  statusCode: number;
  finishReason: string | null;
  rawChars: number;
  latencyMs: number;
  retryCount: number;
  usage: NemotronTokenUsage | null;
  timestamp: string;
}

export interface NemotronClassifiedError {
  statusCode: number;
  errorType:
    | 'missing_api_key'
    | 'invalid_api_key'
    | 'permission_denied'
    | 'model_not_found'
    | 'rate_limit'
    | 'timeout'
    | 'bad_request'
    | 'server_error'
    | 'network_error'
    | 'invalid_json'
    | 'truncated_output';
  retryable: boolean;
  retryAfterMs?: number;
  message: string;
}

export class NemotronHttpError extends Error {
  readonly statusCode: number;
  readonly classified: NemotronClassifiedError;

  constructor(classified: NemotronClassifiedError) {
    super(classified.message);
    this.name = 'NemotronHttpError';
    this.statusCode = classified.statusCode;
    this.classified = classified;
  }
}

export function stripNemotronReasoningAndFences(raw: string): string {
  let text = String(raw || '').trim();
  // Remove complete <think>...</think> blocks emitted by reasoning models
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Remove unclosed leading <think> prefix up to first JSON bracket/brace if present
  if (/^<think>/i.test(text)) {
    const jsonStart = text.search(/[\[{]/);
    if (jsonStart >= 0) {
      text = text.slice(jsonStart).trim();
    } else {
      text = text.replace(/^<think>/i, '').trim();
    }
  }
  // Remove markdown fences (```json ... ``` or ``` ... ```)
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    text = fenced[1].trim();
  } else {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  }
  return text;
}

function escapeControlCharsInsideJsonStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function cleanCommonJsonNoise(candidate: string): string {
  return escapeControlCharsInsideJsonStrings(
    candidate
      .replace(/^\uFEFF/, '')
      // Replace smart quotes around delimiters while keeping inner text readable
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'")
      // Remove trailing commas before closing ] or }
      .replace(/,\s*([}\]])/g, '$1')
      .trim()
  );
}

function extractBalancedJsonSubstring(text: string, openChar: '[' | '{', closeChar: ']' | '}'): string | null {
  const start = text.indexOf(openChar);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
}

/**
 * Salvages individual complete JSON objects inside a truncated array (common when non-structured output truncates).
 */
function salvageObjectsFromTruncatedArray(text: string): any[] | null {
  const arrayStart = text.indexOf('[');
  const scanFrom = arrayStart >= 0 ? arrayStart + 1 : 0;
  const objects: any[] = [];

  let i = scanFrom;
  while (i < text.length) {
    const objStart = text.indexOf('{', i);
    if (objStart < 0) break;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let objEnd = -1;

    for (let j = objStart; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          objEnd = j;
          break;
        }
      }
    }

    if (objEnd < 0) break;

    const slice = cleanCommonJsonNoise(text.slice(objStart, objEnd + 1));
    try {
      const parsed = JSON.parse(slice);
      if (parsed && typeof parsed === 'object') {
        objects.push(parsed);
      }
    } catch {
      // Skip corrupted partial object
    }
    i = objEnd + 1;
  }

  return objects.length > 0 ? objects : null;
}

/**
 * Robust JSON extraction & repair for Nemotron 3 Ultra (which lacks native Structured Output enforcement).
 */
export function parseNemotronJsonResponse<T = any>(rawText: string): T {
  const cleaned = cleanCommonJsonNoise(stripNemotronReasoningAndFences(rawText));
  if (!cleaned) {
    throw new Error('NVIDIA Nemotron returned empty content instead of JSON.');
  }

  const attempts: string[] = [cleaned];
  const balancedArray = extractBalancedJsonSubstring(cleaned, '[', ']');
  const balancedObject = extractBalancedJsonSubstring(cleaned, '{', '}');
  // Prefer array when '[' precedes '{'; if array was truncated (balancedArray === null),
  // skip balancedObject so we don't grab only element #0 before salvageObjectsFromTruncatedArray runs.
  const arrIdx = cleaned.indexOf('[');
  const objIdx = cleaned.indexOf('{');
  if (arrIdx >= 0 && (objIdx < 0 || arrIdx < objIdx)) {
    if (balancedArray) attempts.push(cleanCommonJsonNoise(balancedArray));
  } else {
    if (balancedObject) attempts.push(cleanCommonJsonNoise(balancedObject));
    if (balancedArray) attempts.push(cleanCommonJsonNoise(balancedArray));
  }

  for (const candidate of attempts) {
    try {
      return JSON.parse(candidate) as T;
    } catch {
      // Try stripping ASCII control characters except \n \r \t inside literals
      try {
        const sanitized = candidate.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
        return JSON.parse(sanitized) as T;
      } catch {
        // Continue to next candidate or truncated salvage
      }
    }
  }

  const salvaged = salvageObjectsFromTruncatedArray(cleaned);
  if (salvaged && salvaged.length > 0) {
    return salvaged as unknown as T;
  }

  throw new Error('NVIDIA Nemotron returned invalid or unparseable JSON response.');
}

export function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) {
      return Math.min(30_000, diff);
    }
  }
  return undefined;
}

export function classifyNemotronHttpFailure(
  statusCode: number,
  rawBody: string,
  retryAfterHeader: string | null = null,
  model?: string
): NemotronClassifiedError {
  const safeDetail = String(rawBody || '')
    .replace(/nvapi-[A-Za-z0-9_-]{8,}/g, 'nvapi-***')
    .slice(0, 240)
    .trim();

  if (statusCode === 401) {
    return {
      statusCode,
      errorType: 'invalid_api_key',
      retryable: false,
      message: `NVIDIA Nemotron authentication failed (HTTP 401). Check NVIDIA_API_KEY in backend configuration.${safeDetail ? ` (${safeDetail})` : ''}`,
    };
  }
  if (statusCode === 403) {
    return {
      statusCode,
      errorType: 'permission_denied',
      retryable: false,
      message: `NVIDIA Nemotron access forbidden (HTTP 403). Verify account permissions for model "${model || getNvidiaModel()}".${safeDetail ? ` (${safeDetail})` : ''}`,
    };
  }
  if (statusCode === 404) {
    return {
      statusCode,
      errorType: 'model_not_found',
      retryable: false,
      message: `NVIDIA Nemotron model or endpoint not found (HTTP 404) for model "${model || getNvidiaModel()}" at ${getNvidiaBaseUrl()}/chat/completions.${safeDetail ? ` (${safeDetail})` : ''}`,
    };
  }
  if (statusCode === 400 || statusCode === 422) {
    return {
      statusCode,
      errorType: 'bad_request',
      retryable: false,
      message: `NVIDIA Nemotron rejected the request payload (HTTP ${statusCode}).${safeDetail ? ` ${safeDetail}` : ''}`,
    };
  }
  if (statusCode === 429) {
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    return {
      statusCode,
      errorType: 'rate_limit',
      retryable: true,
      retryAfterMs,
      message: `NVIDIA Nemotron rate limit reached (HTTP 429).${retryAfterMs ? ` Retry-After ${Math.ceil(retryAfterMs / 1000)}s.` : ''}${safeDetail ? ` ${safeDetail}` : ''}`,
    };
  }
  if (statusCode === 408) {
    return {
      statusCode,
      errorType: 'timeout',
      retryable: true,
      message: 'NVIDIA Nemotron API request timed out (HTTP 408).',
    };
  }
  if (statusCode >= 500 && statusCode <= 599) {
    return {
      statusCode,
      errorType: 'server_error',
      retryable: true,
      message: `NVIDIA Nemotron temporary server error (HTTP ${statusCode}).${safeDetail ? ` ${safeDetail}` : ''}`,
    };
  }
  return {
    statusCode: statusCode || 500,
    errorType: 'server_error',
    retryable: false,
    message: `NVIDIA Nemotron API error (HTTP ${statusCode || 'unknown'}).${safeDetail ? ` ${safeDetail}` : ''}`,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class NemotronProviderService implements IAIProvider {
  readonly name: AIProviderName = 'nemotron';
  readonly displayName = 'NVIDIA Nemotron 3 Ultra';
  private lastExecutionMeta: NemotronExecutionMeta | null = null;

  getLastExecutionMeta(): NemotronExecutionMeta | null {
    return this.lastExecutionMeta;
  }

  isConfigured(): boolean {
    return validateNvidiaApiKeyFormat(getNvidiaApiKey()).valid;
  }

  async getStatus(): Promise<
    AIProviderConfigInfo & {
      connected?: boolean;
      status?: string;
      baseUrl?: string;
      timeoutMs?: number;
      lastExecution?: NemotronExecutionMeta | null;
    }
  > {
    const key = getNvidiaApiKey();
    let model = getNvidiaModel();
    let baseUrl = getNvidiaBaseUrl();
    let isActive = false;
    let connected = false;
    let dbHasKey = false;
    let status = key.length >= 16 ? 'READY' : 'OFFLINE';

    try {
      const res = await pool.query(
        'SELECT is_active, model, status, api_key FROM ai_provider_configs WHERE provider = $1',
        ['nemotron']
      );
      if (res.rows.length > 0) {
        isActive = Boolean(res.rows[0].is_active);
        if (res.rows[0].model) model = resolveNvidiaModel(res.rows[0].model);
        if (res.rows[0].api_key && String(res.rows[0].api_key).trim().length > 0) {
          dbHasKey = true;
          if (status === 'OFFLINE') status = 'READY';
        }
        if (res.rows[0].status) {
          status = res.rows[0].status;
          connected = res.rows[0].status === 'CONNECTED';
        }
      }
    } catch {
      // Ignore if table not initialized yet
    }

    const configured = key.length >= 16 || dbHasKey;
    return {
      provider: 'nemotron',
      name: this.displayName,
      configured,
      connected,
      model,
      baseUrl,
      timeoutMs: getNvidiaTimeoutMs(),
      configuredVia: key ? 'env' : dbHasKey ? 'database' : 'none',
      maskedKey: maskNvidiaApiKey(key),
      isActive,
      status,
      lastExecution: this.lastExecutionMeta,
    };
  }

  private async callChatCompletions(params: {
    apiKey: string;
    baseUrl: string;
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    maxRetries: number;
    disableThinking?: boolean;
  }): Promise<{
    text: string;
    usage: NemotronTokenUsage | null;
    requestId: string;
    latencyMs: number;
    retryCount: number;
    statusCode: number;
    endpoint: string;
  }> {
    const endpoint = `${normalizeNvidiaBaseUrl(params.baseUrl)}/chat/completions`;
    // Compute effective max retries: for truncation (finish_reason=length) and rate limits, allow at least 4 retries
    const effectiveMaxRetries = Math.max(params.maxRetries, 4);
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= effectiveMaxRetries) {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), params.timeoutMs);

      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${params.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            model: params.model,
            messages: params.messages,
            temperature: params.temperature,
            max_tokens: params.maxTokens,
            stream: false,
            ...(params.disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          }),
          signal: controller.signal,
        });

        clearTimeout(timer);
        const latencyMs = Date.now() - startedAt;
        const headerRequestId = res.headers.get('x-request-id') || res.headers.get('nvcf-reqid') || '';

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          const classified = classifyNemotronHttpFailure(
            res.status,
            errText,
            res.headers.get('retry-after'),
            params.model
          );
          const httpErr = new NemotronHttpError(classified);
          // effectiveMaxRetries already computed at loop start (max of params.maxRetries and 4)
          const httpEffectiveMaxRetries = classified.statusCode === 429 ? effectiveMaxRetries : params.maxRetries;
          if (!classified.retryable || attempt >= httpEffectiveMaxRetries) {
            throw httpErr;
          }

          const defaultBackoff =
            classified.statusCode === 429
              ? Math.min(30_000, 3_000 * Math.pow(2, attempt))
              : Math.min(15_000, 1_500 * Math.pow(2, attempt));
          const baseDelay = classified.retryAfterMs ?? defaultBackoff;
          const jitter = Math.floor(Math.random() * 500);
          console.warn(
            `[NemotronService] Transient error (${classified.statusCode}, attempt ${attempt + 1}/${
              httpEffectiveMaxRetries + 1
            }), retrying in ${baseDelay + jitter}ms`
          );
          attempt++;
          await sleep(baseDelay + jitter);
          continue;
        }

        const data: any = await res.json();
        const choiceContent = data?.choices?.[0]?.message?.content;
        const finishReason = data?.choices?.[0]?.finish_reason;
        const text =
          typeof choiceContent === 'string'
            ? choiceContent.trim()
            : Array.isArray(choiceContent)
            ? choiceContent
                .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
                .join('\n')
                .trim()
            : '';

        // When finishReason === 'length', check if complete JSON MCQ objects can be salvaged
        // so already-generated questions are never thrown away unnecessarily.
        if (finishReason === 'length') {
          let canSalvagePartialJson = false;
          if (params.disableThinking && text.length > 200) {
            try {
              const salvagedPayload = parseNemotronJsonResponse<any>(text);
              const salvagedItems = Array.isArray(salvagedPayload?.questions)
                ? salvagedPayload.questions
                : Array.isArray(salvagedPayload)
                ? salvagedPayload
                : [];
              if (salvagedItems.length > 0) {
                canSalvagePartialJson = true;
                console.warn(
                  `[NemotronService] Response hit finish_reason=length but salvaged ${salvagedItems.length} complete JSON item(s) — returning partial JSON for checkpointing.`
                );
              }
            } catch {
              canSalvagePartialJson = false;
            }
          }
          if (!canSalvagePartialJson) {
            const isLastAttempt = attempt >= effectiveMaxRetries;
            const classified = {
              statusCode: 200,
              errorType: 'truncated_output' as const,
              retryable: !isLastAttempt,
              retryAfterMs: undefined,
              message: isLastAttempt
                ? `NVIDIA Nemotron response truncated (finish_reason=length) after ${effectiveMaxRetries + 1} attempts. Max retries exhausted.`
                : `NVIDIA Nemotron response truncated (finish_reason=length). Output exceeded max_tokens limit. Retrying with reduced batch size.`,
            };
            const httpErr = new NemotronHttpError(classified);
            if (isLastAttempt) {
              throw httpErr;
            }
            const defaultBackoff = Math.min(15_000, 1_500 * Math.pow(2, attempt));
            const baseDelay = classified.retryAfterMs ?? defaultBackoff;
            const jitter = Math.floor(Math.random() * 500);
            console.warn(
              `[NemotronService] Output truncated (finish_reason=length, attempt ${attempt + 1}/${effectiveMaxRetries + 1}), retrying in ${baseDelay + jitter}ms`
            );
            attempt++;
            await sleep(baseDelay + jitter);
            continue;
          }
        }

        if (!text) {
          throw new Error(
            `NVIDIA Nemotron returned empty content${finishReason ? ` (finish_reason=${finishReason})` : ''}.`
          );
        }

        const rawUsage = data?.usage;
        const usage: NemotronTokenUsage | null = rawUsage
          ? {
              promptTokens: Number(rawUsage.prompt_tokens) || 0,
              completionTokens: Number(rawUsage.completion_tokens) || 0,
              totalTokens:
                Number(rawUsage.total_tokens) ||
                (Number(rawUsage.prompt_tokens) || 0) + (Number(rawUsage.completion_tokens) || 0),
            }
          : null;

        const requestId = String(headerRequestId || data?.id || `nemotron_${Date.now()}`);
        this.lastExecutionMeta = {
          provider: 'nemotron',
          model: String(data?.model || params.model),
          endpoint,
          requestId,
          statusCode: res.status,
          finishReason: finishReason ? String(finishReason) : null,
          rawChars: text.length,
          latencyMs,
          retryCount: attempt,
          usage,
          timestamp: new Date().toISOString(),
        };

        console.info('[NemotronService] Execution telemetry:', JSON.stringify(this.lastExecutionMeta));

        return {
          text,
          usage,
          requestId,
          latencyMs,
          retryCount: attempt,
          statusCode: res.status,
          endpoint,
        };
      } catch (err: any) {
        clearTimeout(timer);
        lastError = err;

        if (err instanceof NemotronHttpError) {
          throw err;
        }

        const isAbort = err?.name === 'AbortError';
        if (isAbort) {
          const timeoutErr = new NemotronHttpError({
            statusCode: 408,
            errorType: 'timeout',
            retryable: true,
            message: `NVIDIA Nemotron API request timed out after ${Math.round(params.timeoutMs / 1000)}s.`,
          });
          // Timeout errors use the standard maxRetries (not extended for truncation)
          if (attempt >= params.maxRetries) {
            throw timeoutErr;
          }
          attempt++;
          const waitMs = Math.min(8000, 1000 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 300);
          await sleep(waitMs);
          continue;
        }

        const msg = String(err?.message || 'Network connection error reaching NVIDIA NIM API.');
        if (attempt >= params.maxRetries) {
          throw new NemotronHttpError({
            statusCode: 503,
            errorType: 'network_error',
            retryable: false,
            message: `NVIDIA Nemotron connection failure: ${msg.replace(/nvapi-[A-Za-z0-9_-]{8,}/g, 'nvapi-***')}`,
          });
        }
        attempt++;
        await sleep(1000 * attempt + Math.floor(Math.random() * 300));
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('NVIDIA Nemotron execution failed after bounded retries.');
  }

  async testConnection(
    apiKeyOverride?: string,
    modelOverride?: string,
    baseUrlOverride?: string
  ): Promise<
    AIConnectionTestResult & {
      baseUrl?: string;
      endpoint?: string;
      usage?: NemotronTokenUsage | null;
      requestId?: string;
    }
  > {
    const apiKey = String(apiKeyOverride || getNvidiaApiKey()).trim();
    const model = resolveNvidiaModel(modelOverride || getNvidiaModel());
    const urlCheck = validateNvidiaBaseUrl(baseUrlOverride || getNvidiaBaseUrl());
    const start = Date.now();

    if (!urlCheck.valid) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'NVIDIA Nemotron 3 Ultra',
        model,
        baseUrl: urlCheck.normalized,
        message: urlCheck.reason || 'Invalid NVIDIA Base URL.',
        errorType: 'invalid_base_url',
        latencyMs: 0,
      };
    }

    const keyCheck = validateNvidiaApiKeyFormat(apiKey);
    if (!keyCheck.valid) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'NVIDIA Nemotron 3 Ultra',
        model,
        baseUrl: urlCheck.normalized,
        message: keyCheck.reason || 'NVIDIA API key is missing.',
        errorType: 'missing_api_key',
        latencyMs: 0,
      };
    }

    try {
      const result = await this.callChatCompletions({
        apiKey,
        baseUrl: urlCheck.normalized,
        model,
        messages: [{ role: 'user', content: 'Reply with only: NVIDIA Nemotron connection successful' }],
        temperature: 0,
        maxTokens: 128,
        timeoutMs: 30_000,
        maxRetries: 0,
        disableThinking: true,
      });

      return {
        success: true,
        status: 'CONNECTED',
        provider: 'NVIDIA Nemotron 3 Ultra',
        model,
        baseUrl: urlCheck.normalized,
        endpoint: result.endpoint,
        requestId: result.requestId,
        usage: result.usage,
        message: `NVIDIA Nemotron 3 Ultra connection successful. Verified model ${model}.`,
        reply: result.text.slice(0, 160),
        latencyMs: result.latencyMs,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      // Map Nemotron-specific error types to the standard AIConnectionTestResult errorType union
      const rawErrorType = err instanceof NemotronHttpError ? err.classified.errorType : 'network_error';
      const errorType: AIConnectionTestResult['errorType'] =
        rawErrorType === 'truncated_output' ? 'server_error' : rawErrorType;
      return {
        success: false,
        status: 'FAILED',
        provider: 'NVIDIA Nemotron 3 Ultra',
        model,
        baseUrl: urlCheck.normalized,
        endpoint: `${urlCheck.normalized}/chat/completions`,
        message: err?.message || 'Failed to connect to NVIDIA Nemotron 3 Ultra.',
        errorType,
        latencyMs,
      };
    }
  }

  async updateCredentials(
    apiKey?: string,
    model?: string,
    persist: boolean = true,
    baseUrl?: string
  ): Promise<AIProviderConfigInfo> {
    if (apiKey !== undefined && apiKey.trim()) {
      process.env.NVIDIA_API_KEY = apiKey.trim();
    }
    if (model !== undefined && model.trim()) {
      process.env.NVIDIA_MODEL = resolveNvidiaModel(model);
    }
    if (baseUrl !== undefined && baseUrl.trim()) {
      const checked = validateNvidiaBaseUrl(baseUrl);
      if (!checked.valid) {
        throw new Error(checked.reason || 'Invalid NVIDIA Base URL.');
      }
      process.env.NVIDIA_BASE_URL = checked.normalized;
    }

    if (persist) {
      persistNvidiaEnv(apiKey, model, baseUrl);
      try {
        await pool.query(
          `INSERT INTO ai_provider_configs (provider, model, is_active, updated_at)
           VALUES ('nemotron', $1, COALESCE((SELECT is_active FROM ai_provider_configs WHERE provider = 'nemotron'), false), CURRENT_TIMESTAMP)
           ON CONFLICT (provider) DO UPDATE SET
             model = EXCLUDED.model,
             updated_at = CURRENT_TIMESTAMP`,
          [getNvidiaModel()]
        );
      } catch (dbErr) {
        console.warn('[NemotronService] Database config sync note:', dbErr);
      }
    }

    return this.getStatus();
  }

  async generateText(
    prompt: string,
    options?: AICompletionOptions & { apiKeyOverride?: string; baseUrlOverride?: string }
  ): Promise<string> {
    const apiKey = String(options?.apiKeyOverride || getNvidiaApiKey()).trim();
    const keyCheck = validateNvidiaApiKeyFormat(apiKey);
    if (!keyCheck.valid) {
      throw new Error(keyCheck.reason || 'NVIDIA_API_KEY is not configured.');
    }

    const baseUrl = normalizeNvidiaBaseUrl(options?.baseUrlOverride || getNvidiaBaseUrl());
    const model = resolveNvidiaModel(options?.modelOverride || getNvidiaModel());
    const timeoutMs =
      typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
        ? Math.min(300_000, Math.max(10_000, options.timeoutMs))
        : getNvidiaTimeoutMs();
    const maxRetries =
      options?.retryCount !== undefined ? Math.min(6, Math.max(0, options.retryCount)) : 4;

    const jsonReminder =
      options?.responseFormat === 'json'
        ? '\n\nCRITICAL OUTPUT FORMAT: Respond with ONLY valid raw JSON. Do NOT wrap inside markdown fences (```json), do NOT include <think> blocks, and do NOT include any explanatory prose outside the JSON.'
        : '';

    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (options?.systemPrompt) {
      messages.push({ role: 'system', content: `${options.systemPrompt}${jsonReminder}` });
    }
    messages.push({ role: 'user', content: `${prompt}${options?.systemPrompt ? '' : jsonReminder}` });

    const execResult = await executeWithCircuitBreaker(
      { service: 'nemotron_api', maxRetries: 0 },
      () =>
        this.callChatCompletions({
          apiKey,
          baseUrl,
          model,
          messages,
          temperature: options?.temperature ?? 0.25,
          maxTokens: options?.maxTokens ?? (options?.responseFormat === 'json' ? 12288 : 4096),
          timeoutMs,
          maxRetries,
          disableThinking: options?.responseFormat === 'json',
        })
    );

    return execResult.text;
  }

  async generateJson<T>(
    prompt: string,
    options?: AICompletionOptions & { apiKeyOverride?: string; baseUrlOverride?: string }
  ): Promise<T> {
    const raw = await this.generateText(prompt, {
      ...options,
      responseFormat: 'json',
    });
    return parseNemotronJsonResponse<T>(raw);
  }
}

export const NemotronService = new NemotronProviderService();
export { NEMOTRON_DEFAULT_BASE_URL, NEMOTRON_DEFAULT_MODEL };
