import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { GeminiProviderService } from '../services/ai/providers/gemini/gemini.service';
import { OllamaProviderService } from '../services/ai/providers/ollama/ollama.service';
import { NemotronService } from '../services/ai/providers/nemotron/nemotron.service';
import {
  aiWorkflowOrchestratorService,
  getProviderStageExecutionKey,
} from '../services/aiWorkflowOrchestratorService';
import {
  classifyAutomationError,
  classifyFailureCategory,
} from '../services/conceptCoverageAndFingerprintService';

async function waitForTerminal(workflowId: string, timeoutMs = 240_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const wf = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (wf && ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(wf.status)) {
      return wf;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Live workflow ${workflowId} timed out after ${timeoutMs}ms`);
}

async function main() {
  const origActive = await AIProviderConfigService.getActiveProvider().catch(() => null);
  const adminRow = (await pool.query('SELECT username FROM admin_users ORDER BY id ASC LIMIT 1')).rows[0];
  assert.ok(adminRow?.username, 'Admin user required');

  const origGeminiMethod = GeminiProviderService.prototype.generateTextWithMetadata;
  const origOllamaChat = OllamaProviderService.prototype.generateText;
  let geminiCalls = 0;
  let ollamaCalls = 0;

  GeminiProviderService.prototype.generateTextWithMetadata = async function (...args: any[]) {
    geminiCalls++;
    return origGeminiMethod.apply(this, args as any);
  };
  OllamaProviderService.prototype.generateText = async function (...args: any[]) {
    ollamaCalls++;
    return origOllamaChat.apply(this, args as any);
  };

  let createdWorkflowId: string | null = null;
  let createdQuestionIds: number[] = [];

  try {
    // 1. Ensure AI Private Hub active provider is NVIDIA Nemotron
    await AIProviderConfigService.updateProviderConfig('nemotron', { isActive: true });
    const activeCfg = await AIProviderConfigService.getActiveProvider();
    assert.equal(activeCfg.provider, 'nemotron', 'Active provider must be nemotron');
    assert.equal(activeCfg.model, 'nvidia/nemotron-3-ultra-550b-a55b');

    // 2. Verify Stage Execution IDs & Strict Provider Error Classification (zero GEMINI leakage)
    assert.equal(getProviderStageExecutionKey('nemotron'), 'nvidia_nemotron_mcq_generator');
    assert.equal(getProviderStageExecutionKey('ollama'), 'ollama_mcq_generator');
    assert.equal(getProviderStageExecutionKey('gemini'), 'gemini_mcq_generator');

    const nemotronCeilingErr = classifyAutomationError(
      new Error('Lesson workflow exceeded max execution ceiling (1200s)'),
      { provider: 'nemotron', stageKey: 'nvidia_nemotron_mcq_generator' }
    );
    assert.equal(nemotronCeilingErr.errorType, 'NEMOTRON_TIMEOUT');
    assert.ok(
      !nemotronCeilingErr.userMessage.toLowerCase().includes('gemini'),
      `Nemotron error must not mention Gemini: ${nemotronCeilingErr.userMessage}`
    );

    const nemotron500Cat = classifyFailureCategory(
      new Error('HTTP 500 Internal Server Error'),
      'nvidia_nemotron_mcq_generator',
      'nemotron'
    );
    assert.equal(nemotron500Cat, 'NEMOTRON_API_FAILURE');

    // 3. Live NVIDIA Connectivity Test
    const conn = await NemotronService.testConnection();
    assert.equal(conn.success, true, `NVIDIA connectivity failed: ${conn.message}`);
    assert.equal(conn.status, 'CONNECTED');
    assert.equal(conn.model, 'nvidia/nemotron-3-ultra-550b-a55b');
    assert.ok(conn.requestId, 'Missing NVIDIA requestId');

    // 4. Controlled 5-MCQ Stage 7 Workflow without passing explicit provider (reads AI Private Hub active provider)
    const wf = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        examGroupId: 'group1',
        standard: 6,
        subject: 'General Studies',
        unitId: 1,
        unitTitle: 'Unit 1: General Science',
        lessonTitle: 'Measurements and SI Units',
        language: 'english',
        questionCount: 5,
        difficulty: 'Mixed',
      },
      adminRow.username
    );
    createdWorkflowId = wf.workflowId;

    const settled = await waitForTerminal(wf.workflowId, 240_000);
    assert.equal(
      settled.status,
      'awaiting_approval',
      `Workflow ended with status=${settled.status}: ${settled.rejectionReason || ''}`
    );
    createdQuestionIds = [...(settled.stagedQuestionIds || [])];

    const stage7 = settled.stages.find((s) => s.key === 'gemini_mcq_generator');
    assert.ok(stage7, 'Stage 7 missing from workflow stages');
    assert.equal(geminiCalls, 0, 'Gemini MUST NOT be called when NVIDIA Nemotron is active');
    assert.equal(ollamaCalls, 0, 'Ollama MUST NOT be called when NVIDIA Nemotron is active');
    assert.equal(settled.stagedQuestionIds.length, 5, `Expected 5 staged MCQs, got ${settled.stagedQuestionIds.length}`);
    assert.equal(settled.publishedQuestionIds.length, 0, 'Must stay in staging only — zero auto-publishing');

    const summary = stage7.outputSummary || {};
    assert.equal(summary.selectedProvider, 'nemotron');
    assert.equal(summary.executingProvider, 'nemotron');
    assert.equal(summary.stageExecutionId, 'nvidia_nemotron_mcq_generator');
    assert.equal(summary.model, 'nvidia/nemotron-3-ultra-550b-a55b');
    assert.equal(summary.endpoint, 'https://integrate.api.nvidia.com/v1/chat/completions');
    assert.equal(summary.httpStatus, 200);
    assert.equal(summary.fallbackProvider ?? null, null);

    // 5. Verify PostgreSQL staged rows & generation log
    const dbRowsRes = await pool.query(
      `SELECT id, question_text, option_a, option_b, option_c, option_d,
              correct_answer, explanation, source_reference, status, ai_provider, model_id, language
       FROM questions
       WHERE id = ANY($1::int[])
       ORDER BY id ASC`,
      [settled.stagedQuestionIds]
    );
    assert.equal(dbRowsRes.rows.length, 5, 'All 5 staged rows must exist in PostgreSQL');
    for (const r of dbRowsRes.rows) {
      assert.equal(r.status, 'staging');
      assert.equal(r.ai_provider, 'nemotron');
      assert.equal(r.model_id, 'nvidia/nemotron-3-ultra-550b-a55b');
      assert.equal(r.language, 'english');
      assert.equal(new Set([r.option_a, r.option_b, r.option_c, r.option_d].map((x) => String(x || '').trim().toLowerCase())).size, 4);
      assert.ok(Number.isInteger(r.correct_answer) && r.correct_answer >= 0 && r.correct_answer <= 3);
      assert.ok(String(r.explanation || '').trim().length >= 20, `Question #${r.id} missing explanation`);
      assert.ok(String(r.source_reference || '').trim().length > 0, `Question #${r.id} missing source_reference`);
    }

    const logRes = await pool.query(
      `SELECT id, provider, model, status, items_count, token_usage, created_at
       FROM ai_generation_logs
       WHERE provider = 'nemotron'
       ORDER BY id DESC
       LIMIT 1`
    );

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          activeProviderConfig: {
            provider: activeCfg.provider,
            model: activeCfg.model,
            endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
          },
          errorClassificationChecks: {
            nemotronCeilingErrorType: nemotronCeilingErr.errorType,
            nemotronCeilingMessage: nemotronCeilingErr.userMessage,
            nemotron500Category: nemotron500Cat,
          },
          liveConnectivityTest: conn,
          stage7Telemetry: summary,
          geminiCallsDuringTest: geminiCalls,
          ollamaCallsDuringTest: ollamaCalls,
          latestAiGenerationLog: logRes.rows[0] || null,
          sampleGeneratedMcqs: dbRowsRes.rows.map((r) => ({
            id: r.id,
            status: r.status,
            ai_provider: r.ai_provider,
            model_id: r.model_id,
            source_reference: r.source_reference,
            question_text: r.question_text,
            correct_answer: r.correct_answer,
            explanation_preview: String(r.explanation).slice(0, 120),
          })),
        },
        null,
        2
      )
    );
  } finally {
    GeminiProviderService.prototype.generateTextWithMetadata = origGeminiMethod;
    OllamaProviderService.prototype.generateText = origOllamaChat;
    if (createdQuestionIds.length > 0) {
      await pool.query('DELETE FROM questions WHERE id = ANY($1::int[])', [createdQuestionIds]).catch(() => {});
    }
    if (createdWorkflowId) {
      await pool.query('DELETE FROM ai_workflow_events WHERE workflow_id = $1', [createdWorkflowId]).catch(() => {});
      await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [createdWorkflowId]).catch(() => {});
    }
    if (origActive?.provider) {
      await AIProviderConfigService.updateProviderConfig(origActive.provider, { isActive: true }).catch(() => {});
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[verify-stage7-nemotron-routing FAILED]:', err);
  process.exit(1);
});
