/**
 * Central AI Agent Registry & Diagnostics Service
 * Single source of truth for AI Private Hub agents (`claude`, `gemini`, `ollama`, `nemotron`).
 *
 * Ensures:
 * - No previously registered agent can disappear from the Hub without being detected & surfaced.
 * - Duplicate registrations are prevented via primary-key upserts and diagnostics checks.
 * - Enable / Disable toggles, connection health, and last execution logs persist in PostgreSQL.
 */

import pool from '../../db';
import { AIProviderName, AIConnectionTestResult } from './ai-provider.interface';
import { AIProviderConfigService } from './ai-provider-config.service';
import { getOllamaBaseUrl } from './providers/ollama/ollama.config';
import { getNvidiaBaseUrl } from './providers/nemotron/nemotron.config';

export interface RegisteredAIAgent {
  id: AIProviderName;
  name: string;
  description: string;
  category: string;
  provider: AIProviderName;
  model: string;
  endpoint: string | null;
  maskedKey: string;
  enabled: boolean;
  isActive: boolean;
  configured: boolean;
  connected: boolean;
  agentStatus: 'ACTIVE' | 'READY' | 'DISABLED' | 'OFFLINE' | 'MODEL_NOT_AVAILABLE' | 'BILLING_REQUIRED';
  workflowStatus: 'ACTIVE_ENGINE' | 'STANDBY' | 'DISABLED' | 'LOCALHOST_ONLY';
  connectionStatus: string;
  statusMessage?: string;
  lastExecutionStatus: string;
  lastExecutionAt: string | null;
  lastError: string | null;
  capabilities: string[];
  workflowRoute: string;
  installedModels?: any[];
  localhostOnly?: boolean;
}

export interface AgentRegistryDiagnostics {
  healthy: boolean;
  totalRegistered: number;
  expectedCount: number;
  missingAgents: string[];
  duplicateAgents: string[];
  disabledAgents: string[];
  offlineAgents: string[];
  warnings: string[];
  checkedAt: string;
}

interface CanonicalHubAgentSpec {
  id: AIProviderName;
  name: string;
  description: string;
  category: string;
  defaultModel: string;
  defaultEndpoint: string | null;
  workflowRoute: string;
  capabilities: string[];
}

const CANONICAL_HUB_AGENTS: CanonicalHubAgentSpec[] = [
  {
    id: 'claude',
    name: 'Anthropic Claude AI',
    description:
      'Cloud reasoning and bilingual Tamil/English TNPSC study notes & MCQ generation agent powered by Anthropic Messages API.',
    category: 'Cloud Reasoning & Generation Agent',
    defaultModel: 'claude-3-5-sonnet-20241022',
    defaultEndpoint: 'https://api.anthropic.com/v1/messages',
    workflowRoute: '/admin/ai-agent-workflow',
    capabilities: [
      'TNPSC MCQ Generation',
      'Study Notes Synthesis',
      'Bilingual Tamil/English',
      'Prompt Versioning',
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini AI',
    description:
      'Multimodal batch generation, syllabus mapping, and verification agent powered by Google Generative AI with dynamic model registry.',
    category: 'Cloud Batch & Verification Agent',
    defaultModel: 'gemini-3.5-flash',
    defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta',
    workflowRoute: '/admin/ai-agent-workflow',
    capabilities: [
      'Batch MCQ Generation',
      'Dynamic Model Registry',
      'Syllabus Mapping',
      'Quality Verification',
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama Local AI',
    description:
      'Privacy-first localhost AI agent running local open-weight models (qwen3:8b) via loopback API for Stage 7 MCQ generation.',
    category: 'Local Private Inference Agent',
    defaultModel: 'qwen3:8b',
    defaultEndpoint: 'http://127.0.0.1:11434',
    workflowRoute: '/admin/ai-agent-workflow',
    capabilities: [
      'Localhost Loopback Execution',
      'Zero Cloud API Calls',
      'Qwen3 Tamil/English MCQs',
      'Stage 7 Engine',
    ],
  },
  {
    id: 'nemotron',
    name: 'NVIDIA Nemotron 3 Ultra',
    description:
      'Enterprise 550B parameter NVIDIA NIM cloud inference agent for textbook-grounded TNPSC MCQs and Tamil syllabus spell validation.',
    category: 'Enterprise NIM Inference Agent',
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    defaultEndpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    workflowRoute: '/admin/ai-agent-workflow',
    capabilities: [
      '550B Reasoning Engine',
      'Tamil Syllabus Spell Check',
      'Stage 7 Direct Execution',
      'Textbook Evidence MCQs',
    ],
  },
];

let schemaReadyPromise: Promise<void> | null = null;

async function ensureSchema(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_agent_registry (
          agent_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          category TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          endpoint TEXT,
          enabled BOOLEAN NOT NULL DEFAULT true,
          workflow_route TEXT NOT NULL DEFAULT '/admin/ai-agent-workflow',
          capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
          last_execution_status TEXT,
          last_execution_at TIMESTAMP,
          last_error TEXT,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
}

export class AIAgentRegistryService {
  /**
   * Ensures all canonical AI Private Hub agents exist in `ai_agent_registry` without duplicates,
   * preserving admin `enabled` flags and refreshing model/endpoint defaults from active configs.
   */
  static async syncCanonicalAgents(): Promise<void> {
    await ensureSchema();
    for (const spec of CANONICAL_HUB_AGENTS) {
      const endpoint =
        spec.id === 'ollama'
          ? getOllamaBaseUrl()
          : spec.id === 'nemotron'
          ? `${getNvidiaBaseUrl()}/chat/completions`
          : spec.defaultEndpoint;

      await pool.query(
        `INSERT INTO ai_agent_registry (
          agent_id, name, description, category, provider, model, endpoint,
          enabled, workflow_route, capabilities, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (agent_id) DO UPDATE SET
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          category = EXCLUDED.category,
          provider = EXCLUDED.provider,
          workflow_route = EXCLUDED.workflow_route,
          capabilities = EXCLUDED.capabilities,
          endpoint = COALESCE(EXCLUDED.endpoint, ai_agent_registry.endpoint),
          updated_at = CURRENT_TIMESTAMP`,
        [
          spec.id,
          spec.name,
          spec.description,
          spec.category,
          spec.id,
          spec.defaultModel,
          endpoint,
          spec.workflowRoute,
          JSON.stringify(spec.capabilities),
        ]
      );
    }
  }

  /**
   * Returns all registered Hub agents enriched with live provider status & latest generation logs.
   */
  static async getRegisteredAgents(): Promise<RegisteredAIAgent[]> {
    await this.syncCanonicalAgents();

    const [registryRes, providerStatuses, logsRes] = await Promise.all([
      pool.query(
        `SELECT agent_id, name, description, category, provider, model, endpoint, enabled,
                workflow_route, capabilities, last_execution_status, last_execution_at, last_error
         FROM ai_agent_registry
         WHERE agent_id = ANY($1::text[])
         ORDER BY CASE agent_id
           WHEN 'claude' THEN 1
           WHEN 'gemini' THEN 2
           WHEN 'ollama' THEN 3
           WHEN 'nemotron' THEN 4
           ELSE 99
         END`,
        [CANONICAL_HUB_AGENTS.map((a) => a.id)]
      ),
      AIProviderConfigService.getAllStatuses(),
      pool.query(
        `SELECT DISTINCT ON (provider)
                provider, status, error_message, created_at
         FROM ai_generation_logs
         ORDER BY provider, created_at DESC`
      ).catch(() => ({ rows: [] as any[] })),
    ]);

    const statusByProvider = new Map<string, any>(
      (providerStatuses || []).map((s: any) => [String(s.provider), s])
    );
    const latestLogByProvider = new Map<string, any>(
      (logsRes.rows || []).map((l: any) => [String(l.provider), l])
    );

    return registryRes.rows.map((row: any) => {
      const id = row.agent_id as AIProviderName;
      const live = statusByProvider.get(id) || {};
      const lastLog = latestLogByProvider.get(id);

      const enabled = Boolean(row.enabled);
      const isActive = Boolean(live.isActive);
      const configured = Boolean(live.configured);
      const connected = Boolean(live.connected);
      const rawConnStatus = String(live.status || (configured ? 'READY' : 'OFFLINE'));

      let agentStatus: RegisteredAIAgent['agentStatus'] = 'READY';
      if (!enabled) {
        agentStatus = 'DISABLED';
      } else if (isActive && connected) {
        agentStatus = 'ACTIVE';
      } else if (
        rawConnStatus === 'MODEL_NOT_AVAILABLE' ||
        rawConnStatus === 'BILLING_REQUIRED' ||
        rawConnStatus === 'OFFLINE'
      ) {
        agentStatus = rawConnStatus as RegisteredAIAgent['agentStatus'];
      } else if (connected) {
        agentStatus = 'READY';
      } else if (!configured) {
        agentStatus = 'OFFLINE';
      }

      let workflowStatus: RegisteredAIAgent['workflowStatus'] = 'STANDBY';
      if (!enabled) {
        workflowStatus = 'DISABLED';
      } else if (isActive) {
        workflowStatus = 'ACTIVE_ENGINE';
      } else if (id === 'ollama' && !live.localhostOnly) {
        workflowStatus = 'LOCALHOST_ONLY';
      }

      const logMs = lastLog?.created_at ? new Date(lastLog.created_at).getTime() : 0;
      const regMs = row.last_execution_at ? new Date(row.last_execution_at).getTime() : 0;
      const preferRegistryTest = Boolean(row.last_execution_status) && regMs >= logMs;

      const lastExecutionStatus = preferRegistryTest
        ? String(row.last_execution_status).toUpperCase()
        : lastLog?.status
        ? String(lastLog.status).toUpperCase()
        : connected
        ? 'VERIFIED'
        : 'IDLE';

      const lastExecutionAt = preferRegistryTest
        ? new Date(row.last_execution_at).toISOString()
        : lastLog?.created_at
        ? new Date(lastLog.created_at).toISOString()
        : null;

      const lastError = preferRegistryTest
        ? row.last_error || null
        : row.last_error ||
          (lastLog?.status === 'failed' ? lastLog.error_message : null) ||
          (!connected && live.statusMessage && rawConnStatus !== 'CONNECTED' ? live.statusMessage : null);

      const endpoint =
        id === 'ollama'
          ? live.endpoint || row.endpoint || getOllamaBaseUrl()
          : id === 'nemotron'
          ? live.endpoint || row.endpoint || `${getNvidiaBaseUrl()}/chat/completions`
          : row.endpoint || null;

      return {
        id,
        name: row.name,
        description: row.description,
        category: row.category,
        provider: id,
        model: live.model || row.model,
        endpoint,
        maskedKey: live.maskedKey || '',
        enabled,
        isActive,
        configured,
        connected,
        agentStatus,
        workflowStatus,
        connectionStatus: rawConnStatus,
        statusMessage: live.statusMessage,
        lastExecutionStatus,
        lastExecutionAt,
        lastError,
        capabilities: Array.isArray(row.capabilities) ? row.capabilities : [],
        workflowRoute: row.workflow_route || '/admin/ai-agent-workflow',
        ...(live.installedModels ? { installedModels: live.installedModels } : {}),
        ...(id === 'ollama' ? { localhostOnly: true } : {}),
      };
    });
  }

  /**
   * Audits agent registration completeness, duplicates, disabled flags, and offline providers.
   */
  static async getDiagnostics(preloadedAgents?: RegisteredAIAgent[]): Promise<AgentRegistryDiagnostics> {
    await ensureSchema();
    const agents = preloadedAgents || (await this.getRegisteredAgents());

    const expectedIds = CANONICAL_HUB_AGENTS.map((a) => a.id);
    const presentIds = new Set(agents.map((a) => a.id));
    const missingAgents = expectedIds.filter((id) => !presentIds.has(id));

    const nameCounts = new Map<string, number>();
    for (const a of agents) {
      const key = a.name.trim().toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }
    const duplicateAgents = Array.from(nameCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([name]) => name);

    const disabledAgents = agents.filter((a) => !a.enabled).map((a) => a.id);
    const offlineAgents = agents.filter((a) => a.enabled && (!a.configured || !a.connected)).map((a) => a.id);

    const warnings: string[] = [];
    if (missingAgents.length > 0) {
      warnings.push(`Missing registered Hub agents: ${missingAgents.join(', ')}`);
    }
    if (duplicateAgents.length > 0) {
      warnings.push(`Duplicate agent names detected: ${duplicateAgents.join(', ')}`);
    }
    if (disabledAgents.length > 0) {
      warnings.push(`Disabled agents: ${disabledAgents.join(', ')}`);
    }
    if (offlineAgents.length > 0) {
      warnings.push(`Agents pending verification or offline: ${offlineAgents.join(', ')}`);
    }

    return {
      healthy: missingAgents.length === 0 && duplicateAgents.length === 0,
      totalRegistered: agents.length,
      expectedCount: expectedIds.length,
      missingAgents,
      duplicateAgents,
      disabledAgents,
      offlineAgents,
      warnings,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Enables or disables a registered agent in PostgreSQL without erasing credentials/logs.
   */
  static async setAgentEnabled(agentId: string, enabled: boolean): Promise<RegisteredAIAgent> {
    await this.syncCanonicalAgents();
    const normalized = String(agentId || '').trim().toLowerCase();
    const isKnown = CANONICAL_HUB_AGENTS.some((a) => a.id === normalized);
    if (!isKnown) {
      throw new Error(`Unknown AI Private Hub agent ID: "${agentId}"`);
    }

    await pool.query(
      `UPDATE ai_agent_registry
       SET enabled = $1, updated_at = CURRENT_TIMESTAMP
       WHERE agent_id = $2`,
      [Boolean(enabled), normalized]
    );

    const all = await this.getRegisteredAgents();
    const updated = all.find((a) => a.id === normalized);
    if (!updated) {
      throw new Error(`Agent "${normalized}" not found after toggle.`);
    }
    return updated;
  }

  /**
   * Executes a real connection & readiness verification for a registered agent and records the outcome.
   */
  static async testAgent(agentId: string): Promise<{
    agent: RegisteredAIAgent;
    testResult: AIConnectionTestResult;
  }> {
    await this.syncCanonicalAgents();
    const normalized = String(agentId || '').trim().toLowerCase();
    const spec = CANONICAL_HUB_AGENTS.find((a) => a.id === normalized);
    if (!spec) {
      throw new Error(`Unknown AI Private Hub agent ID: "${agentId}"`);
    }

    const testResult = await AIProviderConfigService.testProviderConnection(spec.id);

    await pool.query(
      `UPDATE ai_agent_registry
       SET last_execution_status = $1,
           last_execution_at = CURRENT_TIMESTAMP,
           last_error = $2,
           model = COALESCE($3, model),
           updated_at = CURRENT_TIMESTAMP
       WHERE agent_id = $4`,
      [
        testResult.success ? 'VERIFIED' : 'FAILED',
        testResult.success ? null : testResult.message,
        testResult.model || null,
        spec.id,
      ]
    );

    const all = await this.getRegisteredAgents();
    const agent = all.find((a) => a.id === spec.id)!;
    return { agent, testResult };
  }
}
