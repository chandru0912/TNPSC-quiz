/**
 * Ollama Local AI Provider Service
 * Runs strictly on localhost (http://127.0.0.1:11434) alongside Google Gemini & Anthropic Claude.
 * Preserves full provider isolation — never interferes with Gemini or production deployments.
 */

import pool from '../../../../db';
import {
  AIProviderConfigInfo,
  AIConnectionTestResult,
  AICompletionOptions,
  AIProviderName,
  IAIProvider,
} from '../../ai-provider.interface';
import {
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_MODEL,
  getOllamaBaseUrl,
  getOllamaModel,
  getOllamaTimeoutMs,
  isLocalOllamaEnvironmentAllowed,
  persistOllamaEnv,
  resolveOllamaModel,
  validateLocalOllamaUrl,
} from './ollama.config';

export interface OllamaModelInfo {
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  modifiedAt?: string;
}

function stripThinkAndFences(raw: string): string {
  return String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function parseJsonResilient<T>(rawText: string): T {
  const cleaned = stripThinkAndFences(rawText);
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt extracting outermost JSON object or array
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    const firstArr = cleaned.indexOf('[');
    const lastArr = cleaned.lastIndexOf(']');

    const candidates: string[] = [];
    if (firstObj !== -1 && lastObj > firstObj) {
      candidates.push(cleaned.slice(firstObj, lastObj + 1));
    }
    if (firstArr !== -1 && lastArr > firstArr) {
      candidates.push(cleaned.slice(firstArr, lastArr + 1));
    }

    for (const candidate of candidates) {
      try {
        return JSON.parse(candidate) as T;
      } catch {
        // continue
      }
    }
    throw new Error(`Ollama returned malformed JSON output: ${cleaned.slice(0, 220)}`);
  }
}

export class OllamaProviderService implements IAIProvider {
  readonly name: AIProviderName = 'ollama';
  readonly displayName = 'Ollama Local AI';

  isConfigured(): boolean {
    if (!isLocalOllamaEnvironmentAllowed()) return false;
    return validateLocalOllamaUrl(getOllamaBaseUrl()).valid;
  }

  async listInstalledModels(endpointOverride?: string): Promise<OllamaModelInfo[]> {
    if (!isLocalOllamaEnvironmentAllowed()) {
      throw new Error('Ollama Local AI is disabled outside localhost environments.');
    }
    const urlCheck = validateLocalOllamaUrl(endpointOverride || getOllamaBaseUrl());
    if (!urlCheck.valid) {
      throw new Error(urlCheck.reason || 'Invalid Ollama localhost URL.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const res = await fetch(`${urlCheck.url}/api/tags`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Ollama server returned HTTP ${res.status} on /api/tags.`);
      }
      const data: any = await res.json();
      const models: any[] = Array.isArray(data?.models) ? data.models : [];
      return models.map((m) => ({
        name: String(m.name || m.model || ''),
        sizeBytes: typeof m.size === 'number' ? m.size : undefined,
        parameterSize: m.details?.parameter_size || undefined,
        quantization: m.details?.quantization_level || undefined,
        modifiedAt: m.modified_at || undefined,
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus(): Promise<
    AIProviderConfigInfo & {
      connected?: boolean;
      status?: string;
      endpoint?: string;
      installedModels?: OllamaModelInfo[];
      localhostOnly?: boolean;
    }
  > {
    const allowed = isLocalOllamaEnvironmentAllowed();
    let model = getOllamaModel();
    let endpoint = getOllamaBaseUrl();
    let isActive = false;
    let connected = false;
    let status: string = allowed ? 'READY' : 'OFFLINE';

    try {
      const res = await pool.query(
        'SELECT is_active, model, status, api_key FROM ai_provider_configs WHERE provider = $1 LIMIT 1',
        ['ollama']
      );
      if (res.rows.length > 0) {
        isActive = Boolean(res.rows[0].is_active);
        if (res.rows[0].model) model = String(res.rows[0].model);
        if (res.rows[0].status) {
          status = String(res.rows[0].status);
          connected = status === 'CONNECTED';
        }
      }
    } catch {
      // Table may not yet be initialized
    }

    let installedModels: OllamaModelInfo[] = [];
    if (allowed) {
      try {
        installedModels = await this.listInstalledModels(endpoint);
        const hasSelectedModel = installedModels.some(
          (m) => m.name.toLowerCase() === model.toLowerCase()
        );
        if (hasSelectedModel) {
          connected = true;
          status = 'CONNECTED';
        } else if (installedModels.length > 0) {
          connected = false;
          status = 'MODEL_NOT_AVAILABLE';
        }
      } catch {
        connected = false;
        status = 'OFFLINE';
      }
    }

    return {
      provider: 'ollama',
      name: this.displayName,
      configured: allowed && validateLocalOllamaUrl(endpoint).valid,
      connected,
      model,
      configuredVia: process.env.OLLAMA_MODEL ? 'env' : 'none',
      maskedKey: endpoint,
      endpoint,
      isActive,
      status,
      installedModels,
      localhostOnly: true,
    };
  }

  async testConnection(
    endpointOverride?: string,
    modelOverride?: string
  ): Promise<AIConnectionTestResult> {
    const started = Date.now();
    const targetModel = resolveOllamaModel(modelOverride || getOllamaModel());
    const urlCheck = validateLocalOllamaUrl(endpointOverride || getOllamaBaseUrl());

    if (!isLocalOllamaEnvironmentAllowed()) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'Ollama Local AI',
        model: targetModel,
        message: 'Ollama Local AI is restricted to localhost development environments.',
        errorType: 'network_error',
        latencyMs: 0,
      };
    }

    if (!urlCheck.valid) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'Ollama Local AI',
        model: targetModel,
        message: urlCheck.reason || 'Invalid Ollama localhost URL.',
        errorType: 'network_error',
        latencyMs: 0,
      };
    }

    try {
      const models = await this.listInstalledModels(urlCheck.url);
      const matched = models.find((m) => m.name.toLowerCase() === targetModel.toLowerCase());
      if (!matched) {
        return {
          success: false,
          status: 'FAILED',
          provider: 'Ollama Local AI',
          model: targetModel,
          message: `Local Ollama is online at ${urlCheck.url}, but model "${targetModel}" is not installed. Run: ollama pull ${targetModel}`,
          errorType: 'model_not_found',
          latencyMs: Date.now() - started,
        };
      }

      const reply = await this.generateText('Reply with exactly: Ollama Local AI connection successful', {
        modelOverride: targetModel,
        endpointOverride: urlCheck.url,
        temperature: 0.1,
        maxTokens: 64,
        timeoutMs: 30_000,
      });

      return {
        success: true,
        status: 'CONNECTED',
        provider: 'Ollama Local AI',
        model: targetModel,
        message: `Ollama Local AI connected at ${urlCheck.url} (${targetModel}).`,
        reply: reply.slice(0, 120),
        latencyMs: Date.now() - started,
      };
    } catch (err: any) {
      return {
        success: false,
        status: 'FAILED',
        provider: 'Ollama Local AI',
        model: targetModel,
        message: err?.message || `Unable to connect to local Ollama at ${urlCheck.url}. Ensure "ollama serve" is running.`,
        errorType: /not found|model/i.test(String(err?.message || '')) ? 'model_not_found' : 'network_error',
        latencyMs: Date.now() - started,
      };
    }
  }

  async updateCredentials(
    endpointOverride?: string,
    model?: string,
    persist: boolean = true
  ): Promise<AIProviderConfigInfo> {
    if (!isLocalOllamaEnvironmentAllowed()) {
      throw new Error('Ollama configuration updates are allowed only on localhost.');
    }

    const urlCheck = validateLocalOllamaUrl(endpointOverride || getOllamaBaseUrl());
    if (!urlCheck.valid) {
      throw new Error(urlCheck.reason || 'Invalid localhost Ollama endpoint.');
    }
    const targetModel = resolveOllamaModel(model || getOllamaModel());
    process.env.OLLAMA_BASE_URL = urlCheck.url;
    process.env.OLLAMA_MODEL = targetModel;

    if (persist) {
      persistOllamaEnv(urlCheck.url, targetModel);
      await pool.query(
        `INSERT INTO ai_provider_configs (provider, model, is_active, updated_at)
         VALUES ('ollama', $1, false, CURRENT_TIMESTAMP)
         ON CONFLICT (provider) DO UPDATE SET
           model = EXCLUDED.model,
           updated_at = CURRENT_TIMESTAMP`,
        [targetModel]
      ).catch(() => {});
    }

    return this.getStatus();
  }

  private async resolveRuntimeConfig(): Promise<{ endpoint: string; model: string }> {
    let model = getOllamaModel();
    try {
      const res = await pool.query(
        'SELECT model FROM ai_provider_configs WHERE provider = $1 LIMIT 1',
        ['ollama']
      );
      if (res.rows[0]?.model) {
        model = resolveOllamaModel(res.rows[0].model);
      }
    } catch {
      // Fallback safely to env/default
    }
    return {
      endpoint: getOllamaBaseUrl() || DEFAULT_OLLAMA_BASE_URL,
      model: model || DEFAULT_OLLAMA_MODEL,
    };
  }

  async generateText(
    prompt: string,
    options?: AICompletionOptions & { modelOverride?: string; endpointOverride?: string }
  ): Promise<string> {
    if (!isLocalOllamaEnvironmentAllowed()) {
      throw new Error('Ollama Local AI is strictly restricted to localhost environments.');
    }

    const runtime = await this.resolveRuntimeConfig();
    const endpointCheck = validateLocalOllamaUrl(options?.endpointOverride || runtime.endpoint);
    if (!endpointCheck.valid) {
      throw new Error(endpointCheck.reason || 'Invalid Ollama endpoint.');
    }
    const model = resolveOllamaModel(options?.modelOverride || runtime.model);
    const timeoutMs = getOllamaTimeoutMs(options?.timeoutMs);

    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (options?.systemPrompt) {
      messages.push({ role: 'system', content: options.systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const body: Record<string, any> = {
      model,
      messages,
      stream: false,
      think: false,
      options: {
        temperature: options?.temperature ?? 0.3,
        num_predict: options?.maxTokens || 4096,
      },
    };

    if (options?.responseFormat === 'json') {
      body.format = 'json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error('Ollama request aborted by caller.');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const targetUrl = `${endpointCheck.url}/api/chat`;
    const execTimestamp = new Date().toISOString();
    const ollamaRequestId = `ollama_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    try {
      console.info(
        '[OllamaExecution]',
        JSON.stringify({
          provider: 'ollama',
          model,
          endpoint: targetUrl,
          method: 'POST',
          executionTimestamp: execTimestamp,
          requestId: ollamaRequestId,
          generationStatus: 'REQUEST_SENT',
        })
      );

      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const payload: any = await response.json().catch(() => null);
      if (!response.ok) {
        const msg = payload?.error || `Ollama API error (HTTP ${response.status})`;
        throw new Error(String(msg));
      }

      const content = payload?.message?.content ?? payload?.response ?? '';
      const cleaned = stripThinkAndFences(String(content));
      if (!cleaned) {
        throw new Error('Received empty response from Ollama Local AI.');
      }
      console.info(
        '[OllamaExecution]',
        JSON.stringify({
          provider: 'ollama',
          model: payload?.model || model,
          endpoint: targetUrl,
          method: 'POST',
          executionTimestamp: new Date().toISOString(),
          requestId: ollamaRequestId,
          generationStatus: 'RESPONSE_RECEIVED',
          httpStatus: response.status,
        })
      );
      return cleaned;
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error(`Ollama Local AI request timed out after ${Math.round(timeoutMs / 1000)}s.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async generateJson<T>(
    prompt: string,
    options?: AICompletionOptions & { modelOverride?: string; endpointOverride?: string }
  ): Promise<T> {
    const raw = await this.generateText(prompt, {
      ...options,
      responseFormat: 'json',
    });
    return parseJsonResilient<T>(raw);
  }
}

export const OllamaService = new OllamaProviderService();
