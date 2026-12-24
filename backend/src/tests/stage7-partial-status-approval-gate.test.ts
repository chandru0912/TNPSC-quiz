/**
 * Stage 7 partial-status & approval-gate regression suite:
 * - 20/30/50/80/100 is the only allowed per-lesson selector (max 100).
 * - A short Stage 7 run is reported as PARTIAL, never COMPLETED.
 * - An exact-count workflow (allowPartialStaging=false) cannot be approved short.
 * Runs against real PostgreSQL and cleans up only synthetic test data.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  aiWorkflowOrchestratorService,
  WorkflowStartConfig,
} from '../services/aiWorkflowOrchestratorService';
import {
  ALLOWED_QUESTIONS_PER_LESSON,
  buildBatchCheckpoints,
} from '../services/fullSyllabusAutomationService';
import { GeneratedMcqItem } from '../services/mcqGenerator';

const RUN_TAG = `S7_PARTIAL_${Date.now()}`;
const CREATED_WF_IDS: string[] = [];

const TERMS = [
  'Pallava inscriptions', 'Chola bronzes', 'Pandya trade guilds', 'Chera spice routes',
  'Sangam anthologies', 'Vijayanagara fortifications', 'Nayak irrigation tanks', 'Maratha revenue records',
  'Mauryan edicts', 'Gupta numismatics', 'Harappan seals', 'Vedic corpus',
  'Kushan coinage', 'Satavahana cave temples', 'Chalukya architecture', 'Rashtrakuta grants',
  'Hoysala sculpture', 'Kakatiya reservoirs', 'Bahmani coin mints', 'Kaveri delta agriculture',
];
const STEM_STYLES = [
  'chronological analysis', 'source interpretation', 'comparative evaluation', 'map-based inference',
  'cause-effect reasoning', 'data interpretation', 'inscriptional decoding', 'archival cross-checking',
  'stratigraphic reading', 'epigraphic comparison', 'quantitative appraisal', 'contextual reconstruction',
];
const SUBJECT_PAIRS: Array<[string, string]> = [
  ['copper-plate grants', 'dynastic chronology'],
  ['temple inscriptions', 'religious patronage'],
  ['river-valley surveys', 'settlement patterns'],
  ['land-revenue ledgers', 'agrarian economy'],
  ['numismatic finds', 'trade networks'],
  ['stone edicts', 'administrative reform'],
  ['manuscript folios', 'literary transmission'],
  ['urban excavation strata', 'craft specialisation'],
  ['harbour sediment cores', 'maritime exchange'],
  ['irrigation channel maps', 'water management'],
  ['bronze iconometry', 'ritual practice'],
  ['fortification plans', 'defence strategy'],
  ['granite quarries', 'construction logistics'],
  ['palm-leaf archives', 'record keeping'],
  ['pilgrimage routes', 'cultural diffusion'],
  ['market toll registers', 'commercial taxation'],
  ['census tablets', 'demographic change'],
  ['astronomical almanacs', 'calendar systems'],
  ['medicinal herb lists', 'knowledge transfer'],
  ['weaving loom fragments', 'textile production'],
];

function makeMcq(cfg: WorkflowStartConfig, idx: number, serialBase = 50000): GeneratedMcqItem {
  const term = TERMS[idx % TERMS.length];
  const style = STEM_STYLES[idx % STEM_STYLES.length];
  const [instrument, phenomenon] = SUBJECT_PAIRS[idx % SUBJECT_PAIRS.length];
  const serial = serialBase + idx * 17;
  const code = `P${idx + 1}S${cfg.standard}U${cfg.unitId}`;
  const ans = `${term} calibration ${serial} (${code})`;
  const options = [
    ans,
    `spurious ${phenomenon} drift (${serial + 13} units)`,
    `uncalibrated ${instrument} lag (${serial + 29} units)`,
    `null baseline offset (${serial + 41} units)`,
  ];
  return {
    category: cfg.category,
    standard: cfg.standard,
    subject: cfg.subject,
    unitId: cfg.unitId,
    lessonTitle: cfg.lessonTitle,
    topic: `${cfg.lessonTitle} - ${term}`,
    difficulty: 'Moderate',
    question: `How does ${instrument} quantify ${phenomenon} for ${term} under ${style} (${cfg.lessonTitle}-${serial})?`,
    options,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    correctAnswer: 0,
    correctAnswerText: options[0],
    explanation: `In ${cfg.lessonTitle}, ${term} is a core Samacheer Kalvi concept measured via ${instrument} (${phenomenon}) using ${style}.`,
    language: cfg.language,
    status: 'staging',
    targetSystem: 'study_materials',
    sourcePage: (idx % TERMS.length) + 1,
    questionType: 'Conceptual',
  };
}

function hooks(config: WorkflowStartConfig, count: number, serialBase: number, fixed: boolean) {
  let cursor = 0;
  return {
    textbookReader: async () => ({
      textbookId: null,
      bookName: `Samacheer Std ${config.standard}`,
      content: `[PDF Page 1] Verified Samacheer Kalvi content for ${config.lessonTitle}.`,
      pages: [1],
    }),
    mcqGenerator: async ({
      config: requested,
    }: {
      config: WorkflowStartConfig;
      requestedCount?: number;
      attempt?: number;
    }) => {
      if (fixed) return Array.from({ length: count }, (_, i) => makeMcq(requested, i, serialBase));
      const start = cursor;
      cursor += requested.questionCount;
      return Array.from({ length: requested.questionCount }, (_, i) =>
        makeMcq(requested, start + i, serialBase)
      );
    },
  };
}

async function waitForApproval(workflowId: string, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (snap && ['awaiting_approval', 'failed', 'stopped', 'completed'].includes(snap.status)) return snap;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for workflow ${workflowId}`);
}

async function runTests() {
  console.log(`\n=== Stage 7 PARTIAL status & approval-gate suite (${RUN_TAG}) ===\n`);

  // Selector contract
  assert.deepStrictEqual([...ALLOWED_QUESTIONS_PER_LESSON], [20, 30, 50, 80, 100], 'allowed per-lesson counts must be 20/30/50/80/100');
  assert.strictEqual(buildBatchCheckpoints(100, 25).length, 4, '100 MCQs must plan 4 batches');
  assert.strictEqual(buildBatchCheckpoints(80, 25).length, 4, '80 MCQs must plan 4 batches');
  assert.strictEqual(
    buildBatchCheckpoints(200, 25).reduce((sum, b) => sum + b.targetCount, 0),
    100,
    'per-lesson target must clamp at 100'
  );
  console.log('PASS [1/3]: per-lesson selector is 20/30/50/80/100 and 100 is the max');

  // Partial Stage 7 must be PARTIAL, never COMPLETED
  const partialCfg: WorkflowStartConfig = {
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 6,
    standardId: 6,
    unitId: 1,
    unitTitle: 'Unit 1: Partial Status',
    lessonTitle: `${RUN_TAG}_Partial`,
    language: 'english',
    questionCount: 20,
    difficulty: 'Mixed',
    provider: 'gemini',
    targetSystem: 'study_materials',
    allowPartialStaging: true,
  };
  const partialStart = await aiWorkflowOrchestratorService.startWorkflow(
    partialCfg,
    'test_admin',
    hooks(partialCfg, 12, 50000, true)
  );
  CREATED_WF_IDS.push(partialStart.workflowId);
  const partialSnap = await waitForApproval(partialStart.workflowId);
  assert.strictEqual(partialSnap.status, 'awaiting_approval', `partial run must reach approval (got ${partialSnap.status})`);
  const partialStages = ['gemini_mcq_generator', 'quality_verifier', 'duplicate_detector', 'database_uploader', 'postgresql_staging'];
  for (const key of partialStages) {
    const st = partialSnap.stages.find((s) => s.key === key);
    assert.strictEqual(st?.status, 'PARTIAL', `${key} must be PARTIAL for a 12/20 shortfall (got ${st?.status})`);
  }
  const genStage = partialSnap.stages.find((s) => s.key === 'gemini_mcq_generator');
  assert.strictEqual(genStage?.outputCount, 12, 'partial run must stage exactly the 12 valid MCQs');
  assert.strictEqual(genStage?.outputSummary?.partialSuccess, true, 'partial run must flag partialSuccess');
  assert.ok(
    partialSnap.stagedQuestionIds.length > 0 && partialSnap.stagedQuestionIds.length < 20,
    `partial run must stage only the accepted subset (got ${partialSnap.stagedQuestionIds.length}/20)`
  );
  console.log('PASS [2/3]: short Stage 7 run is PARTIAL through Stage 11 and never COMPLETED');

  // Exact-count workflow cannot be approved short
  const exactCfg: WorkflowStartConfig = {
    ...partialCfg,
    lessonTitle: `${RUN_TAG}_Exact`,
    allowPartialStaging: false,
  };
  const exactStart = await aiWorkflowOrchestratorService.startWorkflow(
    exactCfg,
    'test_admin',
    hooks(exactCfg, 20, 60000, false)
  );
  CREATED_WF_IDS.push(exactStart.workflowId);
  const exactSnap = await waitForApproval(exactStart.workflowId);
  const failedStage = exactSnap.stages.find((s) => s.status === 'FAILED');
  assert.strictEqual(
    exactSnap.status,
    'awaiting_approval',
    `exact run must reach approval (got ${exactSnap.status}: ${failedStage?.key} -> ${failedStage?.errorMessage})`
  );
  assert.ok(exactSnap.stagedQuestionIds.length > 0, 'exact run must stage its accepted MCQs');

  if (exactSnap.stagedQuestionIds.length >= 20) {
    await pool.query(`UPDATE questions SET explanation = '' WHERE id = $1`, [exactSnap.stagedQuestionIds[0]]);
  }
  let blocked = false;
  try {
    await aiWorkflowOrchestratorService.approveAndPublish(exactStart.workflowId, 'test_admin', { autoPublish: false });
  } catch (err: any) {
    blocked = /Approval blocked: batch .*\d+\/20 eligible verified MCQ/.test(String(err?.message || ''));
  }
  assert.strictEqual(blocked, true, 'approval must be blocked when fewer than 20 questions are eligible');
  console.log('PASS [3/3]: approval blocked when the batch is below the 20/20 exact target (partial batches cannot publish)');

  console.log('\nALL STAGE 7 PARTIAL-STATUS & APPROVAL-GATE TESTS PASSED!\n');
}

runTests()
  .catch((err) => {
    console.error('Stage 7 partial-status test failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE $1`, [`${RUN_TAG}%`]).catch(() => {});
    if (CREATED_WF_IDS.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [CREATED_WF_IDS]).catch(() => {});
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [CREATED_WF_IDS]).catch(() => {});
    }
    await pool.end();
  });
