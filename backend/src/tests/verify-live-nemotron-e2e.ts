import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { GeminiProviderService } from '../services/ai/providers/gemini/gemini.service';
import { NemotronService } from '../services/ai/providers/nemotron/nemotron.service';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';

const SAMACHEER_CLASS6_MEASUREMENTS = `
[PDF Page 1]
Samacheer Kalvi Class 6 Science - Term 1 - Unit 1: Measurements and SI Units
Measurement is the comparison of an unknown quantity with some known standard quantity of the same kind.
A physical quantity has two parts: a numerical value and a unit.
SI System (International System of Units):
The seven fundamental quantities and their SI base units are:
1. Length - metre (m)
2. Mass - kilogram (kg)
3. Time - second (s)
4. Temperature - kelvin (K)
5. Electric current - ampere (A)
6. Luminous intensity - candela (cd)
7. Amount of substance - mole (mol)
Multiples and submultiples of length: 1 kilometre = 1000 metres; 1 metre = 100 centimetres; 1 centimetre = 10 millimetres; 1 decimetre = 10 centimetres.
Astronomical unit (AU) is the average distance between Earth and the Sun. A light-year is the distance travelled by light in one year in vacuum.

[PDF Page 2]
Area and Volume:
Area is the surface enclosed within a boundary; its SI unit is square metre (m^2).
Volume is the three-dimensional space occupied by an object; its SI unit is cubic metre (m^3).
Liquid volumes are commonly expressed in litres (1 litre = 1000 millilitres, and 1 cm^3 = 1 ml). Graduated cylinders, pipettes, and burettes measure liquid volumes accurately in laboratories.
The water displacement method in a measuring jar is used to find the volume of irregular solids like a stone.
Density = Mass / Volume, with SI unit kg/m^3.
Mass vs Weight:
Mass is the amount of matter contained in a body and remains constant everywhere in the universe. Mass is measured using a physical balance or electronic balance.
Weight is the gravitational pull acting on a body (measured in newton using a spring balance) and varies from place to place (for example, weight on the Moon is one-sixth of weight on Earth).
Parallax error occurs when the eye is not positioned vertically above the scale mark while taking readings.
Atomic clocks provide highly accurate timekeeping, while stopwatches measure short intervals. An odometer measures distance travelled by a vehicle, and a speedometer measures instantaneous speed.
`.trim();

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
  let geminiCalls = 0;
  GeminiProviderService.prototype.generateTextWithMetadata = async function (...args: any[]) {
    geminiCalls++;
    return origGeminiMethod.apply(this, args as any);
  };

  try {
    // 1. Live Connection Test
    const connTest = await AIProviderConfigService.testProviderConnection('nemotron');
    assert.equal(connTest.success, true, `Connection failed: ${connTest.message}`);
    assert.equal(connTest.status, 'CONNECTED');

    // 2. Activate Nemotron in AI Private Hub
    await AIProviderConfigService.updateProviderConfig('nemotron', { isActive: true });

    // 3. Run Real Stage 7 Workflow for 10 English-Medium Samacheer Kalvi MCQs
    const wf = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        standard: 6,
        subject: 'Science',
        unitId: 1,
        unitTitle: 'Unit 1: Measurements and SI Units',
        lessonTitle: 'Measurements and SI Units',
        language: 'english',
        questionCount: 10,
        difficulty: 'Mixed',
        provider: 'nemotron',
        customText: SAMACHEER_CLASS6_MEASUREMENTS,
      },
      adminRow.username
    );

    const settled = await waitForTerminal(wf.workflowId, 240_000);
    assert.equal(
      settled.status,
      'awaiting_approval',
      `Workflow ended with status=${settled.status}: ${settled.rejectionReason || ''}`
    );

    const stage7 = settled.stages.find((s) => s.key === 'gemini_mcq_generator');
    assert.ok(stage7, 'Stage 7 missing');
    assert.ok(stage7.name.includes('NVIDIA Nemotron'), `Unexpected Stage 7 name: ${stage7.name}`);
    assert.equal(settled.stagedQuestionIds.length, 10, `Expected 10 staged MCQs, got ${settled.stagedQuestionIds.length}`);
    assert.equal(settled.publishedQuestionIds.length, 0, 'Must NEVER publish automatically');
    assert.equal(geminiCalls, 0, 'Gemini must NEVER be called when Nemotron is selected');

    const dbRowsRes = await pool.query(
      `SELECT id, question_text, options, option_a, option_b, option_c, option_d,
              correct_answer, explanation, status, source_reference, ai_provider,
              model_id, language, topic, difficulty
       FROM questions
       WHERE id = ANY($1::int[])
       ORDER BY id ASC`,
      [settled.stagedQuestionIds]
    );

    assert.equal(dbRowsRes.rows.length, 10, 'All 10 staged rows must exist in PostgreSQL');
    for (const r of dbRowsRes.rows) {
      assert.equal(r.status, 'staging', `Question #${r.id} must stay in staging`);
      assert.equal(r.ai_provider, 'nemotron', `Question #${r.id} ai_provider mismatch`);
      assert.equal(r.language, 'english', `Question #${r.id} language mismatch`);
      assert.ok(r.option_a && r.option_b && r.option_c && r.option_d, `Question #${r.id} missing option`);
      assert.equal(new Set([r.option_a, r.option_b, r.option_c, r.option_d].map((x) => x.trim().toLowerCase())).size, 4);
      assert.ok(Number.isInteger(r.correct_answer) && r.correct_answer >= 0 && r.correct_answer <= 3);
      assert.ok(String(r.explanation || '').trim().length >= 20, `Question #${r.id} missing explanation`);
      assert.ok(String(r.source_reference || '').trim().length > 0, `Question #${r.id} missing textbook reference`);
    }

    const dedupSet = new Set(dbRowsRes.rows.map((r) => String(r.question_text).trim().toLowerCase()));
    assert.equal(dedupSet.size, 10, 'All 10 questions must be unique');

    const logRow = (
      await pool.query(
        `SELECT provider, model, status, items_count, token_usage
         FROM ai_generation_logs
         WHERE provider = 'nemotron'
         ORDER BY id DESC LIMIT 1`
      )
    ).rows[0];

    const lastMeta = NemotronService.getLastExecutionMeta();

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          connectionTest: {
            success: connTest.success,
            status: connTest.status,
            model: connTest.model,
            reply: connTest.reply,
            latencyMs: connTest.latencyMs,
            usage: (connTest as any).usage || null,
          },
          workflow: {
            workflowId: settled.workflowId,
            status: settled.status,
            stage7Name: stage7.name,
            stage7Summary: stage7.outputSummary,
            stagedCount: settled.stagedQuestionIds.length,
            publishedCount: settled.publishedQuestionIds.length,
            stagedIds: settled.stagedQuestionIds,
          },
          lastNemotronExecution: lastMeta,
          aiGenerationLog: logRow || null,
          geminiApiCallsDuringTest: geminiCalls,
          sampleStagedQuestions: dbRowsRes.rows.slice(0, 2).map((r) => ({
            id: r.id,
            status: r.status,
            ai_provider: r.ai_provider,
            model_id: r.model_id,
            topic: r.topic,
            difficulty: r.difficulty,
            source_reference: r.source_reference,
            question_text: r.question_text,
            correct_answer: r.correct_answer,
            explanation_preview: String(r.explanation).slice(0, 140),
          })),
        },
        null,
        2
      )
    );
  } finally {
    GeminiProviderService.prototype.generateTextWithMetadata = origGeminiMethod;
    if (origActive?.provider && origActive.provider !== 'nemotron') {
      await AIProviderConfigService.updateProviderConfig(origActive.provider, { isActive: true }).catch(() => {});
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[verify-live-nemotron-e2e FAILED]:', err);
  process.exit(1);
});
