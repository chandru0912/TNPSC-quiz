/**
 * Central AI Private Hub Skills Library Registry Service
 * Single source of truth for permanent reusable AI skills in TNPSC Study Hub.
 *
 * Guarantees:
 * - Permanent registration of `tnpsc-elite-question-generator` ("TNPSC Elite Question Generation Engine")
 * - Zero duplicate skill registrations (skill_id PRIMARY KEY upsert)
 * - Real-time status indicators: skillInstalled, skillActive, aiModelConnected, generationReady
 * - Model usage & explicit fallback telemetry persisted in PostgreSQL
 */

import pool from '../../db';
import { AIProviderName } from './ai-provider.interface';
import { AIProviderConfigService } from './ai-provider-config.service';

export const ELITE_GENERATOR_SKILL_ID = 'tnpsc-elite-question-generator';
export const ELITE_GENERATOR_SKILL_NAME = 'TNPSC Elite Question Generation Engine';
export const ELITE_GENERATOR_SKILL_VERSION = '2.0.0-unified';

// Requested permanent skill identity (master spec). Kept as a separate canonical
// registry entry so existing code paths using ELITE_GENERATOR_SKILL_ID keep working.
export const ULTIMATE_TEXTBOOK_SKILL_ID = 'TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL';
export const ULTIMATE_TEXTBOOK_SKILL_NAME = 'TNPSC Ultimate Textbook Intelligence & MCQ Generation Skill';
export const ULTIMATE_TEXTBOOK_SKILL_VERSION = '1.0.0-nemotron';

export interface SkillStatusIndicators {
  skillInstalled: boolean;
  skillActive: boolean;
  aiModelConnected: boolean;
  generationReady: boolean;
}

export interface RegisteredAISkill {
  skillId: string;
  skillName: string;
  version: string;
  description: string;
  category: string;
  primaryProvider: AIProviderName;
  primaryModel: string;
  supportedProviders: AIProviderName[];
  defaultLessonTarget: number;
  difficultyDistribution: { EASY: number; MEDIUM: number; HARD: number };
  availableIn: string[];
  enabled: boolean;
  statusIndicators: SkillStatusIndicators;
  connectedProviders: Array<{
    provider: AIProviderName;
    name: string;
    model: string;
    configured: boolean;
    connected: boolean;
    isActive: boolean;
  }>;
  lastExecution: {
    executedAt: string | null;
    providerUsed: string | null;
    modelUsed: string | null;
    fallbackUsed: boolean;
    fallbackReason: string | null;
    status: string | null;
    questionsGenerated: number;
    lastError: string | null;
  };
  totalExecutions: number;
  totalQuestionsGenerated: number;
  updatedAt: string;
}

export interface SkillRegistryDiagnostics {
  healthy: boolean;
  totalRegistered: number;
  expectedCount: number;
  missingSkills: string[];
  duplicateSkills: string[];
  checkedAt: string;
}

interface CanonicalSkillSpec {
  skillId: string;
  skillName: string;
  version: string;
  description: string;
  category: string;
  primaryProvider: AIProviderName;
  supportedProviders: AIProviderName[];
  defaultLessonTarget: number;
  difficultyDistribution: { EASY: number; MEDIUM: number; HARD: number };
  availableIn: string[];
}

const CANONICAL_HUB_SKILLS: CanonicalSkillSpec[] = [
  {
    skillId: ELITE_GENERATOR_SKILL_ID,
    skillName: ELITE_GENERATOR_SKILL_NAME,
    version: ELITE_GENERATOR_SKILL_VERSION,
    description:
      'Permanent TNPSC examination-standard MCQ engine generating 100 unique textbook-grounded questions per lesson (30% Easy / 50% Medium / 20% Hard) across Standards 6-12 with strict syllabus hierarchy, semantic & reverse-question deduplication, and multi-provider support led by NVIDIA Nemotron 3 Ultra.',
    category: 'TNPSC Exam Question Generation',
    primaryProvider: 'nemotron',
    supportedProviders: ['nemotron', 'claude', 'gemini', 'openai', 'ollama'],
    defaultLessonTarget: 100,
    difficultyDistribution: { EASY: 30, MEDIUM: 50, HARD: 20 },
    availableIn: [
      'AI Private Hub - Skills Library',
      'NVIDIA Nemotron 3 Ultra',
      'AI Agent Live Workflow',
      'MCQ Generation',
      'Full Syllabus Automation',
      'Admin Question Generation',
    ],
  },
  {
    skillId: ULTIMATE_TEXTBOOK_SKILL_ID,
    skillName: ULTIMATE_TEXTBOOK_SKILL_NAME,
    version: ULTIMATE_TEXTBOOK_SKILL_VERSION,
    description:
      'Permanent TNPSC textbook-intelligence MCQ skill for NVIDIA Nemotron 3 Ultra. Reads full Samacheer Kalvi lesson content and book-back/in-text exercises (including tables/diagrams/examples), generates exam-standard MCQs with question-first construction, strict 1-100 exact-count batching, semantic+concept dedupe, independent quality verification (>=85), and staging-only persistence with source traceability.',
    category: 'TNPSC Exam Question Generation',
    primaryProvider: 'nemotron',
    supportedProviders: ['nemotron', 'claude', 'gemini', 'openai', 'ollama'],
    defaultLessonTarget: 100,
    difficultyDistribution: { EASY: 20, MEDIUM: 50, HARD: 30 },
    availableIn: [
      'AI Private Hub - Skills Library',
      'NVIDIA Nemotron 3 Ultra',
      'AI Agent Live Workflow',
      'MCQ Generation',
      'Full Syllabus Automation',
      'Admin Question Generation',
    ],
  },
];

let skillSchemaPromise: Promise<void> | null = null;

async function ensureSkillsSchema(): Promise<void> {
  if (!skillSchemaPromise) {
    skillSchemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_skills_registry (
          skill_id TEXT PRIMARY KEY,
          skill_name TEXT NOT NULL,
          version TEXT NOT NULL DEFAULT '2.0.0-unified',
          description TEXT NOT NULL,
          category TEXT NOT NULL,
          primary_provider TEXT NOT NULL DEFAULT 'nemotron',
          supported_providers JSONB NOT NULL DEFAULT '["nemotron","claude","gemini","openai","ollama"]'::jsonb,
          default_lesson_target INTEGER NOT NULL DEFAULT 100,
          difficulty_distribution JSONB NOT NULL DEFAULT '{"EASY":30,"MEDIUM":50,"HARD":20}'::jsonb,
          available_in JSONB NOT NULL DEFAULT '[]'::jsonb,
          enabled BOOLEAN NOT NULL DEFAULT true,
          last_executed_at TIMESTAMP,
          last_provider_used TEXT,
          last_model_used TEXT,
          last_fallback_used BOOLEAN NOT NULL DEFAULT false,
          last_fallback_reason TEXT,
          last_status TEXT,
          total_executions INTEGER NOT NULL DEFAULT 0,
          total_questions_generated INTEGER NOT NULL DEFAULT 0,
          last_questions_generated INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
    })().catch((err) => {
      skillSchemaPromise = null;
      throw err;
    });
  }
  await skillSchemaPromise;
}

export class AISkillRegistryService {
  /**
   * Idempotent upsert of all canonical AI Private Hub skills so they persist without duplicates.
   */
  static async syncCanonicalSkills(): Promise<void> {
    await ensureSkillsSchema();
    for (const spec of CANONICAL_HUB_SKILLS) {
      await pool.query(
        `INSERT INTO ai_skills_registry (
           skill_id, skill_name, version, description, category,
           primary_provider, supported_providers, default_lesson_target,
           difficulty_distribution, available_in, enabled, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10::jsonb, true, CURRENT_TIMESTAMP)
         ON CONFLICT (skill_id) DO UPDATE SET
           skill_name = EXCLUDED.skill_name,
           version = EXCLUDED.version,
           description = EXCLUDED.description,
           category = EXCLUDED.category,
           primary_provider = EXCLUDED.primary_provider,
           supported_providers = EXCLUDED.supported_providers,
           default_lesson_target = EXCLUDED.default_lesson_target,
           difficulty_distribution = EXCLUDED.difficulty_distribution,
           available_in = EXCLUDED.available_in,
           updated_at = CURRENT_TIMESTAMP`,
        [
          spec.skillId,
          spec.skillName,
          spec.version,
          spec.description,
          spec.category,
          spec.primaryProvider,
          JSON.stringify(spec.supportedProviders),
          spec.defaultLessonTarget,
          JSON.stringify(spec.difficultyDistribution),
          JSON.stringify(spec.availableIn),
        ]
      );
    }
  }

  static async getRegisteredSkills(): Promise<RegisteredAISkill[]> {
    await this.syncCanonicalSkills();

    const [rowsRes, providerStatuses] = await Promise.all([
      pool.query(
        `SELECT skill_id, skill_name, version, description, category,
                primary_provider, supported_providers, default_lesson_target,
                difficulty_distribution, available_in, enabled,
                last_executed_at, last_provider_used, last_model_used,
                last_fallback_used, last_fallback_reason, last_status,
                total_executions, total_questions_generated, last_questions_generated,
                last_error, updated_at
         FROM ai_skills_registry
         WHERE skill_id = ANY($1::text[])
         ORDER BY skill_id ASC`,
        [CANONICAL_HUB_SKILLS.map((s) => s.skillId)]
      ),
      AIProviderConfigService.getAllStatuses(),
    ]);

    const connectedProviders = (providerStatuses || []).map((st: any) => ({
      provider: st.provider as AIProviderName,
      name: String(st.name || st.provider),
      model: String(st.model || ''),
      configured: Boolean(st.configured),
      connected: Boolean(st.connected),
      isActive: Boolean(st.isActive),
    }));

    return rowsRes.rows.map((row: any) => {
      const enabled = Boolean(row.enabled);
      const primaryProvider = (row.primary_provider || 'nemotron') as AIProviderName;
      const primaryInfo = connectedProviders.find((p) => p.provider === primaryProvider);
      const anyConnectedOrConfigured = connectedProviders.some((p) => p.connected || p.configured);
      const primaryReady = Boolean(primaryInfo && (primaryInfo.connected || primaryInfo.configured));
      const aiModelConnected = primaryReady || anyConnectedOrConfigured;
      const statusIndicators: SkillStatusIndicators = {
        skillInstalled: true,
        skillActive: enabled,
        aiModelConnected,
        generationReady: enabled && aiModelConnected,
      };

      const supportedProviders: AIProviderName[] = Array.isArray(row.supported_providers)
        ? row.supported_providers
        : ['nemotron', 'claude', 'gemini', 'openai', 'ollama'];

      const availableIn: string[] = Array.isArray(row.available_in) ? row.available_in : [];

      return {
        skillId: String(row.skill_id),
        skillName: String(row.skill_name),
        version: String(row.version),
        description: String(row.description),
        category: String(row.category),
        primaryProvider,
        primaryModel: primaryInfo?.model || 'nvidia/nemotron-3-ultra-550b-a55b',
        supportedProviders,
        defaultLessonTarget: Number(row.default_lesson_target || 100),
        difficultyDistribution: row.difficulty_distribution || { EASY: 30, MEDIUM: 50, HARD: 20 },
        availableIn,
        enabled,
        statusIndicators,
        connectedProviders,
        lastExecution: {
          executedAt: row.last_executed_at ? new Date(row.last_executed_at).toISOString() : null,
          providerUsed: row.last_provider_used || null,
          modelUsed: row.last_model_used || null,
          fallbackUsed: Boolean(row.last_fallback_used),
          fallbackReason: row.last_fallback_reason || null,
          status: row.last_status || null,
          questionsGenerated: Number(row.last_questions_generated || 0),
          lastError: row.last_error || null,
        },
        totalExecutions: Number(row.total_executions || 0),
        totalQuestionsGenerated: Number(row.total_questions_generated || 0),
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
      };
    });
  }

  static async getSkillById(skillId: string = ELITE_GENERATOR_SKILL_ID): Promise<RegisteredAISkill | null> {
    const skills = await this.getRegisteredSkills();
    return skills.find((s) => s.skillId === skillId) || null;
  }

  static async setSkillEnabled(skillId: string, enabled: boolean): Promise<RegisteredAISkill> {
    await this.syncCanonicalSkills();
    const spec = CANONICAL_HUB_SKILLS.find((s) => s.skillId === skillId);
    if (!spec) {
      throw new Error(`Unknown AI skill "${skillId}".`);
    }
    await pool.query(
      `UPDATE ai_skills_registry SET enabled = $2, updated_at = CURRENT_TIMESTAMP WHERE skill_id = $1`,
      [skillId, enabled]
    );
    const updated = await this.getSkillById(skillId);
    if (!updated) throw new Error(`Skill "${skillId}" not found after update.`);
    return updated;
  }

  static async getDiagnostics(skillsInput?: RegisteredAISkill[]): Promise<SkillRegistryDiagnostics> {
    const skills = skillsInput || (await this.getRegisteredSkills());
    const expectedIds = CANONICAL_HUB_SKILLS.map((s) => s.skillId);
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const sk of skills) {
      if (seen.has(sk.skillId)) duplicates.push(sk.skillId);
      seen.add(sk.skillId);
    }
    const missing = expectedIds.filter((id) => !seen.has(id));
    return {
      healthy: missing.length === 0 && duplicates.length === 0,
      totalRegistered: skills.length,
      expectedCount: expectedIds.length,
      missingSkills: missing,
      duplicateSkills: duplicates,
      checkedAt: new Date().toISOString(),
    };
  }

  static async recordSkillExecution(params: {
    skillId?: string;
    providerUsed: string;
    modelUsed: string;
    fallbackUsed?: boolean;
    fallbackReason?: string | null;
    status: 'completed' | 'partial' | 'failed';
    questionsGenerated: number;
    errorMessage?: string | null;
  }): Promise<void> {
    try {
      await this.syncCanonicalSkills();
      const targetId = params.skillId || ELITE_GENERATOR_SKILL_ID;
      await pool.query(
        `UPDATE ai_skills_registry
         SET last_executed_at = CURRENT_TIMESTAMP,
             last_provider_used = $2,
             last_model_used = $3,
             last_fallback_used = $4,
             last_fallback_reason = $5,
             last_status = $6,
             last_questions_generated = $7,
             total_executions = total_executions + 1,
             total_questions_generated = total_questions_generated + $7,
             last_error = $8,
             updated_at = CURRENT_TIMESTAMP
         WHERE skill_id = $1`,
        [
          targetId,
          params.providerUsed,
          params.modelUsed,
          Boolean(params.fallbackUsed),
          params.fallbackReason || null,
          params.status,
          Math.max(0, Math.round(params.questionsGenerated || 0)),
          params.errorMessage ? String(params.errorMessage).slice(0, 1000) : null,
        ]
      );
    } catch (err) {
      console.warn('[AISkillRegistry] Failed to record skill execution telemetry:', err);
    }
  }
}
