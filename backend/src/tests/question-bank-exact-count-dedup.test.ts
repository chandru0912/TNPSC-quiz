/**
 * Comprehensive 9-Case Verification Suite:
 * Question Bank Agent – Exact Question Count + Zero Duplicate Questions
 *
 * Tests all 9 mandatory scenarios against real PostgreSQL staging + real A1–A5 orchestrator + Orbit service:
 * 1. Requested Count = 15 -> exactly 15 valid unique staged MCQs
 * 2. Requested Count = 50 (with duplicates + invalids in initial batch) -> auto-regenerates missing shortfall -> exactly 50 staged
 * 3. Requested Count = 100 (via Orbit service) -> proves 50-cap is removed -> exactly 100 staged
 * 4. Same syllabus topic run twice -> existing staged DB questions rejected as duplicates & replaced with new unique questions
 * 5. Identical questions with different punctuation/spacing/casing -> rejected & replaced
 * 6. Semantically identical reworded questions -> rejected & replaced
 * 7. Incomplete questions, duplicate options, empty options, answer-explanation mismatch -> rejected & replaced
 * 8. Tamil <-> English cross-language duplicate detection (catches translated duplicates, allows distinct facts)
 * 9. Insufficient valid questions after retries -> fails safely with 0 questions staged & exact error stats
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import { aiWorkflowOrchestratorService, WorkflowStartConfig } from '../services/aiWorkflowOrchestratorService';
import { aiOrbitService } from '../services/aiOrbitService';
import { GeneratedMcqItem } from '../services/mcqGenerator';
import {
  checkQuestionDuplicate,
  validateMcqCompletenessAndConsistency,
} from '../services/questionValidator';

const RUN_TAG = `QB_EXACT_DEDUP_${Date.now()}`;
const CREATED_WORKFLOW_IDS: string[] = [];
const CREATED_TASK_IDS: string[] = [];
const CREATED_QUESTION_IDS: number[] = [];

// Rich synthetic textbook content covering 140+ distinct scientific/polity/history facts
const FACT_TOPICS = [
  { term: 'Metre', domain: 'length', unit: 'm', fact: 'Metre is the standard SI base unit used to measure length and distance.', distractors: ['Kilogram', 'Second', 'Kelvin'] },
  { term: 'Kilogram', domain: 'mass', unit: 'kg', fact: 'Kilogram is the standard SI base unit used to measure mass of matter.', distractors: ['Metre', 'Ampere', 'Candela'] },
  { term: 'Second', domain: 'time', unit: 's', fact: 'Second is the standard SI base unit used to measure duration of time.', distractors: ['Kelvin', 'Mole', 'Metre'] },
  { term: 'Kelvin', domain: 'temperature', unit: 'K', fact: 'Kelvin is the standard SI base unit used to measure thermodynamic temperature.', distractors: ['Celsius', 'Joule', 'Pascal'] },
  { term: 'Ampere', domain: 'electric current', unit: 'A', fact: 'Ampere is the standard SI base unit used to measure electric current.', distractors: ['Volt', 'Ohm', 'Watt'] },
  { term: 'Candela', domain: 'luminous intensity', unit: 'cd', fact: 'Candela is the standard SI base unit used to measure luminous intensity.', distractors: ['Lumen', 'Lux', 'Hertz'] },
  { term: 'Mole', domain: 'amount of substance', unit: 'mol', fact: 'Mole is the standard SI base unit used to measure amount of substance.', distractors: ['Gram', 'Litre', 'Dalton'] },
  { term: 'Newton', domain: 'force', unit: 'N', fact: 'Newton is the derived SI unit used to measure mechanical force.', distractors: ['Joule', 'Pascal', 'Watt'] },
  { term: 'Pascal', domain: 'pressure', unit: 'Pa', fact: 'Pascal is the derived SI unit used to measure pressure per unit area.', distractors: ['Bar', 'Newton', 'Tesla'] },
  { term: 'Joule', domain: 'work and energy', unit: 'J', fact: 'Joule is the derived SI unit used to measure work and energy.', distractors: ['Watt', 'Newton', 'Coulomb'] },
  { term: 'Watt', domain: 'mechanical power', unit: 'W', fact: 'Watt is the derived SI unit used to measure rate of energy transfer or power.', distractors: ['Joule', 'Volt', 'Henry'] },
  { term: 'Hertz', domain: 'wave frequency', unit: 'Hz', fact: 'Hertz is the derived SI unit used to measure frequency of oscillations.', distractors: ['Decibel', 'Second', 'Radian'] },
  { term: 'Coulomb', domain: 'electric charge', unit: 'C', fact: 'Coulomb is the derived SI unit used to measure electric charge.', distractors: ['Ampere', 'Farad', 'Weber'] },
  { term: 'Volt', domain: 'electric potential', unit: 'V', fact: 'Volt is the derived SI unit used to measure electric potential difference.', distractors: ['Ohm', 'Watt', 'Siemens'] },
  { term: 'Ohm', domain: 'electrical resistance', unit: 'ohm', fact: 'Ohm is the derived SI unit used to measure electrical resistance in circuits.', distractors: ['Volt', 'Farad', 'Tesla'] },
];

const UNIQUE_ENTITIES = [
  'Hydrogen', 'Helium', 'Lithium', 'Beryllium', 'Boron', 'Carbon', 'Nitrogen', 'Oxygen', 'Fluorine', 'Neon',
  'Sodium', 'Magnesium', 'Aluminium', 'Silicon', 'Phosphorus', 'Sulfur', 'Chlorine', 'Argon', 'Potassium', 'Calcium',
  'Scandium', 'Titanium', 'Vanadium', 'Chromium', 'Manganese', 'Iron', 'Cobalt', 'Nickel', 'Copper', 'Zinc',
  'Gallium', 'Germanium', 'Arsenic', 'Selenium', 'Bromine', 'Krypton', 'Rubidium', 'Strontium', 'Yttrium', 'Zirconium',
  'Niobium', 'Molybdenum', 'Technetium', 'Ruthenium', 'Rhodium', 'Palladium', 'Silver', 'Cadmium', 'Indium', 'Tin',
  'Antimony', 'Tellurium', 'Iodine', 'Xenon', 'Cesium', 'Barium', 'Lanthanum', 'Cerium', 'Praseodymium', 'Neodymium',
  'Promethium', 'Samarium', 'Europium', 'Gadolinium', 'Terbium', 'Dysprosium', 'Holmium', 'Erbium', 'Thulium', 'Ytterbium',
  'Lutetium', 'Hafnium', 'Tantalum', 'Tungsten', 'Rhenium', 'Osmium', 'Iridium', 'Platinum', 'Gold', 'Mercury',
  'Thallium', 'Lead', 'Bismuth', 'Polonium', 'Astatine', 'Radon', 'Francium', 'Radium', 'Actinium', 'Thorium',
  'Protactinium', 'Uranium', 'Neptunium', 'Plutonium', 'Americium', 'Curium', 'Berkelium', 'Californium', 'Einsteinium', 'Fermium',
  'Mendelevium', 'Nobelium', 'Lawrencium', 'Rutherfordium', 'Dubnium', 'Seaborgium', 'Bohrium', 'Hassium', 'Meitnerium', 'Darmstadtium',
  'Roentgenium', 'Copernicium', 'Nihonium', 'Flerovium', 'Moscovium', 'Livermorium', 'Tennessine', 'Oganesson', 'Quartz', 'Feldspar',
  'Mica', 'Calcite', 'Dolomite', 'Gypsum', 'Halite', 'Pyrite', 'Hematite', 'Magnetite', 'Bauxite', 'Galena',
  'Cinnabar', 'Sphalerite', 'Chalcopyrite', 'Cassiterite', 'Chromite', 'Ilmenite', 'Monazite', 'Zircon', 'Graphite', 'Diamond',
];

const DOMAIN_VERBS = [
  'spectrometry', 'metallurgy', 'titration', 'diffraction', 'chromatography',
  'electrolysis', 'calorimetry', 'polarimetry', 'radiometry', 'gravimetry',
  'distillation', 'crystallization', 'sublimation', 'filtration', 'centrifugation',
  'polymerization', 'fermentation', 'oxidation', 'hydrogenation', 'calcination',
];
const DOMAIN_CONTEXTS = [
  'geological', 'botanical', 'astronomical', 'oceanographic', 'atmospheric',
  'paleontological', 'mineralogical', 'biochemical', 'thermodynamic', 'electrostatic',
  'acoustical', 'optical', 'magnetic', 'nuclear', 'hydraulic',
  'pneumatic', 'seismic', 'volcanic', 'glacial', 'tectonic',
];

const SYNTHETIC_TEXTBOOK_CONTENT = [
  '[PDF Page 1] Samacheer Kalvi Science Reference Compendium.',
  ...FACT_TOPICS.map((f, i) => `[PDF Page ${i + 2}] ${f.fact} Symbol: ${f.unit}.`),
  ...UNIQUE_ENTITIES.map(
    (el, i) =>
      `[PDF Page ${i + 20}] ${el} (${200 + i}, P${i + 1}) ${DOMAIN_VERBS[i % DOMAIN_VERBS.length]} ${DOMAIN_CONTEXTS[Math.floor(i / 7) % DOMAIN_CONTEXTS.length]} archive specimen.`
  ),
].join('\n');

const SENTENCE_FRAMES = [
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `During ${ctx} ${verb} investigations, which element carries reference code ${code} at level ${num}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `What pure material observed in ${ctx} ${verb} exhibits index ${num} alongside trait ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `Identify the ${ctx} substance recorded in ${verb} logs under serial ${num} with flag ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `Which purified compound from ${ctx} ${verb} studies maps directly to folio ${num} and tag ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `Among ${ctx} samples tested via ${verb}, which one corresponds to benchmark ${num} and marker ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `For ${ctx} ${verb} analysis, which crystalline candidate displays parameter ${code} at rank ${num}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `In standard ${ctx} ${verb} handbooks, which ore or element is listed at slot ${num} with label ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `Which laboratory reagent in ${ctx} ${verb} experiments registers value ${num} and profile ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `Select the ${ctx} mineral verified by ${verb} that aligns with catalog ${num} and key ${code}?`,
  (ctx: string, verb: string, el: string, num: number, code: string) =>
    `Which inorganic constituent in ${ctx} ${verb} audits holds record ${num} and property ${code}?`,
];

function buildUniqueMcq(index: number, cfg: WorkflowStartConfig): GeneratedMcqItem {
  const el = UNIQUE_ENTITIES[index % UNIQUE_ENTITIES.length];
  const alt1 = UNIQUE_ENTITIES[(index + 17) % UNIQUE_ENTITIES.length];
  const alt2 = UNIQUE_ENTITIES[(index + 37) % UNIQUE_ENTITIES.length];
  const alt3 = UNIQUE_ENTITIES[(index + 59) % UNIQUE_ENTITIES.length];
  const catalogNum = 200 + index + cfg.unitId * 1000;
  const propCode = `U${cfg.unitId}P${index + 1}`;
  const verb = DOMAIN_VERBS[index % DOMAIN_VERBS.length];
  const ctxWord = DOMAIN_CONTEXTS[(index * 3 + Math.floor(index / 7)) % DOMAIN_CONTEXTS.length];
  const frame = SENTENCE_FRAMES[(index * 7 + Math.floor(index / 11)) % SENTENCE_FRAMES.length];
  const uniqueTag = `${el.toLowerCase()}${catalogNum}${alt1.slice(0, 4).toLowerCase()}${alt2.slice(0, 4).toLowerCase()}`;
  const options = [
    `${el} (${propCode})`,
    `${alt1} (X${index + 1})`,
    `${alt2} (Y${index + 1})`,
    `${alt3} (Z${index + 1})`,
  ];
  return {
    category: cfg.category,
    standard: cfg.standard,
    subject: cfg.subject,
    unitId: cfg.unitId,
    lessonTitle: cfg.lessonTitle,
    topic: `${cfg.lessonTitle} — ${el}`,
    difficulty: 'Moderate',
    question: `${frame(ctxWord, verb, el, catalogNum, `${propCode} ${uniqueTag} ${alt3.toLowerCase()}`)}`,
    options,
    optionA: options[0],
    optionB: options[1],
    optionC: options[2],
    optionD: options[3],
    correctAnswer: 0,
    correctAnswerText: options[0],
    explanation: `Material ${el} holds entry ${catalogNum} and exhibits ${ctxWord} ${verb} signature ${propCode} (${uniqueTag}) in the compendium.`,
    language: cfg.language,
    status: 'staging',
    targetSystem: 'study_materials',
    sourcePage: (index % UNIQUE_ENTITIES.length) + 20,
    questionType: 'Conceptual',
  };
}

async function waitForWorkflowTerminal(workflowId: string, timeoutMs = 120_000) {
  const start = Date.now();
  let lastStage = '';
  while (Date.now() - start < timeoutMs) {
    const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (snap && snap.currentStageKey !== lastStage) {
      lastStage = snap.currentStageKey;
      console.log(`  [${workflowId}] stage=${snap.currentStageKey} status=${snap.status}`);
    }
    if (snap && ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(snap.status)) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const finalSnap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
  throw new Error(
    `Timed out waiting for workflow ${workflowId} (lastStage=${finalSnap?.currentStageKey}, status=${finalSnap?.status})`
  );
}

async function waitForOrbitTaskTerminal(taskId: string, timeoutMs = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await pool.query(`SELECT status, result_summary, error_message, linked_workflow_id FROM ai_orbit_tasks WHERE task_id = $1`, [taskId]);
    const row = res.rows[0];
    if (row && ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(row.status)) {
      return row;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Orbit task ${taskId}`);
}

const makeTextbookReaderHook = (cfg: WorkflowStartConfig) => async () => ({
  textbookId: null,
  bookName: `Synthetic Samacheer ${cfg.subject} Std ${cfg.standard}`,
  content: SYNTHETIC_TEXTBOOK_CONTENT,
  pages: [1, 2, 3, 20, 21, 22],
});

async function runTests() {
  console.log(`\n=== Running 9-Case Question Bank Exact Count & Zero-Duplicate Verification (${RUN_TAG}) ===\n`);

  try {
    // -------------------------------------------------------------------------
    // TEST CASE 1: Requested Count = 15 -> Exactly 15 valid unique staged MCQs
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_TC1_Count15`;
      let cursor = 0;
      const wf = await aiWorkflowOrchestratorService.startWorkflow(
        {
          category: 'group4',
          subject: 'Science',
          standard: 6,
          unitId: 91,
          lessonTitle: lesson,
          difficulty: 'Mixed',
          language: 'english',
          questionCount: 15,
        },
        'test_admin',
        {
          textbookReader: makeTextbookReaderHook({
            category: 'group4',
            subject: 'Science',
            standard: 6,
            unitId: 91,
            lessonTitle: lesson,
            difficulty: 'Mixed',
            language: 'english',
            questionCount: 15,
          }),
          mcqGenerator: async ({ config, requestedCount }) => {
            const n = requestedCount || config.questionCount;
            const out: GeneratedMcqItem[] = [];
            for (let i = 0; i < n; i++) out.push(buildUniqueMcq(cursor++, config));
            return out;
          },
        }
      );
      CREATED_WORKFLOW_IDS.push(wf.workflowId);
      const snap = await waitForWorkflowTerminal(wf.workflowId);
      CREATED_QUESTION_IDS.push(...snap.stagedQuestionIds);

      const failedStage = snap.stages.find((s) => s.status === 'FAILED');
      assert.strictEqual(
        snap.status,
        'awaiting_approval',
        `TC1 expected awaiting_approval, got ${snap.status} (${failedStage?.key}: ${failedStage?.errorMessage})`
      );
      assert.strictEqual(snap.stagedQuestionIds.length, 15, `TC1 expected 15 staged, got ${snap.stagedQuestionIds.length}`);
      const pgStage = snap.stages.find((s) => s.key === 'postgresql_staging');
      assert.strictEqual(pgStage?.outputSummary?.requestedCount, 15);
      assert.strictEqual(pgStage?.outputSummary?.finalUniqueCount, 15);
      assert.strictEqual(pgStage?.outputSummary?.stagedCount, 15);
      console.log('PASS [TC1]: Requested 15 -> staged exactly 15 unique valid MCQs.');
    }

    // -------------------------------------------------------------------------
    // TEST CASE 2: Requested Count = 50 (with duplicates + invalids in initial batch)
    //              -> Auto-regenerates missing shortfall -> Exactly 50 staged
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_TC2_Count50_Shortfall`;
      let cursor = 0;
      let calls = 0;
      const wf = await aiWorkflowOrchestratorService.startWorkflow(
        {
          category: 'group2',
          subject: 'Science',
          standard: 8,
          unitId: 92,
          lessonTitle: lesson,
          difficulty: 'Mixed',
          language: 'english',
          questionCount: 50,
        },
        'test_admin',
        {
          textbookReader: makeTextbookReaderHook({
            category: 'group2',
            subject: 'Science',
            standard: 8,
            unitId: 92,
            lessonTitle: lesson,
            difficulty: 'Mixed',
            language: 'english',
            questionCount: 50,
          }),
          mcqGenerator: async ({ config, requestedCount }) => {
            calls++;
            const n = requestedCount || config.questionCount;
            if (calls === 1) {
              // Return 43 unique + 4 exact duplicates + 3 invalid (empty option / duplicate options / mismatch)
              const batch: GeneratedMcqItem[] = [];
              for (let i = 0; i < 43; i++) batch.push(buildUniqueMcq(cursor++, config));
              // 4 duplicates of earlier items
              batch.push({ ...batch[0] });
              batch.push({ ...batch[1] });
              batch.push({ ...batch[2] });
              batch.push({ ...batch[3] });
              // 3 invalids
              batch.push({ ...buildUniqueMcq(cursor++, config), options: ['A', 'A', 'C', 'D'] });
              batch.push({ ...buildUniqueMcq(cursor++, config), options: ['A', '', 'C', 'D'] });
              batch.push({ ...buildUniqueMcq(cursor++, config), explanation: 'Option D is correct because of mismatch.' });
              return batch;
            }
            // Regeneration rounds return exact missing unique MCQs
            const out: GeneratedMcqItem[] = [];
            for (let i = 0; i < n; i++) out.push(buildUniqueMcq(cursor++, config));
            return out;
          },
        }
      );
      CREATED_WORKFLOW_IDS.push(wf.workflowId);
      const snap = await waitForWorkflowTerminal(wf.workflowId);
      CREATED_QUESTION_IDS.push(...snap.stagedQuestionIds);

      const tc2Failed = snap.stages.find((s) => s.status === 'FAILED');
      assert.strictEqual(
        snap.status,
        'awaiting_approval',
        `TC2 expected awaiting_approval, got ${snap.status} (${tc2Failed?.key}: ${tc2Failed?.errorMessage})`
      );
      assert.strictEqual(snap.stagedQuestionIds.length, 50, `TC2 expected 50 staged, got ${snap.stagedQuestionIds.length}`);
      const pgStage = snap.stages.find((s) => s.key === 'postgresql_staging');
      assert.ok(Number(pgStage?.outputSummary?.additionalGeneratedCount) >= 7, 'TC2 expected >= 7 regenerated replacements');
      assert.ok(Number(pgStage?.outputSummary?.duplicateRejectedCount) >= 4, 'TC2 expected >= 4 duplicates rejected');
      assert.ok(Number(pgStage?.outputSummary?.invalidRejectedCount) >= 3, 'TC2 expected >= 3 invalids rejected');
      console.log(
        `PASS [TC2]: Requested 50 -> staged exactly 50 (regenerated=${pgStage?.outputSummary?.additionalGeneratedCount}, dupesRejected=${pgStage?.outputSummary?.duplicateRejectedCount}, invalidRejected=${pgStage?.outputSummary?.invalidRejectedCount}).`
      );
    }

    // -------------------------------------------------------------------------
    // TEST CASE 3: Requested Count = 100 via AI Orbit Service (proves 50-cap removed)
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_TC3_Count100_Orbit`;
      let cursor = 0;
      const task = await aiOrbitService.dispatchTask({
        taskType: 'question_bank_workflow',
        title: `Exact 100 Count Test (${lesson})`,
        adminUser: 'test_admin',
        payload: {
          category: 'group1',
          subject: 'Science',
          standard: 10,
          unit: 93,
          lesson,
          language: 'english',
          difficulty: 'Mixed',
          questionCount: 100,
        },
        workflowHooks: {
          textbookReader: makeTextbookReaderHook({
            category: 'group1',
            subject: 'Science',
            standard: 10,
            unitId: 93,
            lessonTitle: lesson,
            difficulty: 'Mixed',
            language: 'english',
            questionCount: 100,
          }),
          mcqGenerator: async ({ config, requestedCount }) => {
            const n = requestedCount || config.questionCount;
            const out: GeneratedMcqItem[] = [];
            for (let i = 0; i < n; i++) out.push(buildUniqueMcq(cursor++, config));
            return out;
          },
        },
      });
      CREATED_TASK_IDS.push(task.taskId);
      const row = await waitForOrbitTaskTerminal(task.taskId, 180_000);
      if (row.linked_workflow_id) CREATED_WORKFLOW_IDS.push(row.linked_workflow_id);
      const summary = typeof row.result_summary === 'string' ? JSON.parse(row.result_summary) : row.result_summary;
      if (row.linked_workflow_id) {
        const wfSnap = await aiWorkflowOrchestratorService.getWorkflow(row.linked_workflow_id);
        if (wfSnap) CREATED_QUESTION_IDS.push(...wfSnap.stagedQuestionIds);
      }

      assert.strictEqual(row.status, 'COMPLETED', `TC3 expected COMPLETED, got ${row.status}: ${row.error_message}`);
      assert.strictEqual(summary?.requestedCount, 100, `TC3 expected requestedCount=100, got ${summary?.requestedCount}`);
      assert.strictEqual(summary?.finalUniqueCount, 100, `TC3 expected finalUniqueCount=100, got ${summary?.finalUniqueCount}`);
      assert.strictEqual(summary?.stagedCount, 100, `TC3 expected stagedCount=100, got ${summary?.stagedCount}`);
      console.log('PASS [TC3]: Requested 100 via Orbit -> staged exactly 100 unique valid MCQs (50-cap fixed).');
    }

    // -------------------------------------------------------------------------
    // TEST CASE 4: Same syllabus topic run twice -> DB duplicates rejected & replaced
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_TC4_SameTopicTwice`;
      const baseCfg: WorkflowStartConfig = {
        category: 'group4',
        subject: 'Science',
        standard: 7,
        unitId: 94,
        lessonTitle: lesson,
        difficulty: 'Mixed',
        language: 'english',
        questionCount: 15,
      };
      // Run 1: indices 0..14
      const wf1 = await aiWorkflowOrchestratorService.startWorkflow(baseCfg, 'test_admin', {
        textbookReader: makeTextbookReaderHook(baseCfg),
        mcqGenerator: async ({ config }) => Array.from({ length: 15 }, (_, i) => buildUniqueMcq(i, config)),
      });
      CREATED_WORKFLOW_IDS.push(wf1.workflowId);
      const snap1 = await waitForWorkflowTerminal(wf1.workflowId);
      CREATED_QUESTION_IDS.push(...snap1.stagedQuestionIds);
      assert.strictEqual(snap1.stagedQuestionIds.length, 15);

      // Run 2: attempt 1 returns the exact same 15 questions (0..14) already in DB;
      // regeneration round returns 15 brand-new unique questions (20..34)
      let run2Attempt = 0;
      const wf2 = await aiWorkflowOrchestratorService.startWorkflow(baseCfg, 'test_admin', {
        textbookReader: makeTextbookReaderHook(baseCfg),
        mcqGenerator: async ({ config, requestedCount }) => {
          run2Attempt++;
          const n = requestedCount || config.questionCount;
          if (run2Attempt === 1) {
            return Array.from({ length: 15 }, (_, i) => buildUniqueMcq(i, config));
          }
          return Array.from({ length: n }, (_, i) => buildUniqueMcq(20 + i, config));
        },
      });
      CREATED_WORKFLOW_IDS.push(wf2.workflowId);
      const snap2 = await waitForWorkflowTerminal(wf2.workflowId);
      CREATED_QUESTION_IDS.push(...snap2.stagedQuestionIds);

      assert.strictEqual(snap2.status, 'awaiting_approval', `TC4 Run 2 failed: ${snap2.status}`);
      assert.strictEqual(snap2.stagedQuestionIds.length, 15);
      const dedupStage = snap2.stages.find((s) => s.key === 'duplicate_detector');
      assert.strictEqual(dedupStage?.outputSummary?.duplicateRejectedCount, 15);
      assert.strictEqual(dedupStage?.outputSummary?.additionalGeneratedCount, 15);
      console.log('PASS [TC4]: Same syllabus topic run twice -> 15 DB duplicates rejected & replaced with 15 brand-new unique MCQs.');
    }

    // -------------------------------------------------------------------------
    // TEST CASE 5: Identical questions with different punctuation / spacing / casing
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_TC5_PunctuationSpacing`;
      const baseCfg: WorkflowStartConfig = {
        category: 'group4',
        subject: 'Science',
        standard: 6,
        unitId: 95,
        lessonTitle: lesson,
        difficulty: 'Mixed',
        language: 'english',
        questionCount: 15,
      };
      let cursor = 0;
      let calls = 0;
      const wf = await aiWorkflowOrchestratorService.startWorkflow(baseCfg, 'test_admin', {
        textbookReader: makeTextbookReaderHook(baseCfg),
        mcqGenerator: async ({ config, requestedCount }) => {
          calls++;
          const n = requestedCount || config.questionCount;
          if (calls === 1) {
            const batch = Array.from({ length: 13 }, () => buildUniqueMcq(cursor++, config));
            // Add 2 punctuation/spacing/casing variants of batch[0] & batch[1]
            batch.push({
              ...batch[0],
              question: `  ${batch[0].question.toUpperCase().replace(/\?/g, '  ???  ')}  `,
            });
            batch.push({
              ...batch[1],
              question: batch[1].question.replace(/\s+/g, '   ').replace(/catalog/i, 'CATALOG,'),
            });
            return batch;
          }
          return Array.from({ length: n }, () => buildUniqueMcq(cursor++, config));
        },
      });
      CREATED_WORKFLOW_IDS.push(wf.workflowId);
      const snap = await waitForWorkflowTerminal(wf.workflowId);
      CREATED_QUESTION_IDS.push(...snap.stagedQuestionIds);

      assert.strictEqual(snap.status, 'awaiting_approval');
      assert.strictEqual(snap.stagedQuestionIds.length, 15);
      const dedupStage = snap.stages.find((s) => s.key === 'duplicate_detector');
      assert.ok(Number(dedupStage?.outputSummary?.duplicateRejectedCount) >= 2);
      console.log('PASS [TC5]: Punctuation/spacing/casing duplicates rejected & replaced -> exactly 15 unique staged.');
    }

    // -------------------------------------------------------------------------
    // TEST CASE 6: Semantically identical reworded questions -> rejected & replaced
    // -------------------------------------------------------------------------
    {
      const q1 = 'Which chemical substance is assigned catalog number 200 with distinctive laboratory property P1 in classification?';
      const q1Reworded = 'In chemical classification, which substance has distinctive laboratory property P1 and catalog number 200?';
      const dupCheck = checkQuestionDuplicate(
        q1Reworded,
        [{ question: q1, correctAnswerText: 'Hydrogen (P1)' }],
        [],
        'Hydrogen (P1)'
      );
      assert.strictEqual(dupCheck.isDuplicate, true, 'TC6 expected reworded question to be flagged as duplicate');
      console.log(`PASS [TC6]: Semantic reworded duplicate detected (reason=${dupCheck.reason}, score=${dupCheck.similarityScore?.toFixed(2)}).`);
    }

    // -------------------------------------------------------------------------
    // TEST CASE 7: Incomplete, duplicate options, empty options, answer/explanation mismatch
    // -------------------------------------------------------------------------
    {
      const badIncomplete = validateMcqCompletenessAndConsistency({
        question: 'Short?',
        options: ['A', 'B', 'C', 'D'],
        correctAnswer: 0,
        explanation: 'Valid explanation text here.',
      });
      assert.strictEqual(badIncomplete.valid, false, 'TC7a expected short/incomplete question rejected');

      const badDupOpts = validateMcqCompletenessAndConsistency({
        question: 'Which physical quantity is measured in metres according to standard SI conventions?',
        options: ['Length', 'length', 'Mass', 'Time'],
        correctAnswer: 0,
        explanation: 'Length is measured in metres in the SI system.',
      });
      assert.strictEqual(badDupOpts.valid, false, 'TC7b expected duplicate options rejected');

      const badEmptyOpt = validateMcqCompletenessAndConsistency({
        question: 'Which physical quantity is measured in metres according to standard SI conventions?',
        options: ['Length', '', 'Mass', 'Time'],
        correctAnswer: 0,
        explanation: 'Length is measured in metres in the SI system.',
      });
      assert.strictEqual(badEmptyOpt.valid, false, 'TC7c expected empty option rejected');

      const badMismatch = validateMcqCompletenessAndConsistency({
        question: 'Which physical quantity is measured in metres according to standard SI conventions?',
        options: ['Length', 'Mass', 'Time', 'Temperature'],
        correctAnswer: 0,
        explanation: 'Option C is correct because time is measured in seconds.',
      });
      assert.strictEqual(badMismatch.valid, false, 'TC7d expected answer-explanation mismatch rejected');
      assert.ok(badMismatch.reasons.some((r) => /mismatch/i.test(r)));

      console.log('PASS [TC7]: Incomplete questions, duplicate options, empty options, and answer-explanation mismatch all rejected.');
    }

    // -------------------------------------------------------------------------
    // TEST CASE 8: Tamil <-> English cross-language duplicate detection
    // -------------------------------------------------------------------------
    {
      const engQ = 'What is the SI unit of length?';
      const engAns = 'Metre';
      const tamilDupQ = 'நீளத்தின் பன்னாட்டு அலகு (SI) என்ன?';
      const tamilDupAns = 'மீட்டர்';

      const crossDup = checkQuestionDuplicate(
        tamilDupQ,
        [{ question: engQ, correctAnswerText: engAns }],
        [],
        tamilDupAns
      );
      assert.strictEqual(crossDup.isDuplicate, true, 'TC8a expected Tamil translation of English question to be flagged as duplicate');
      assert.strictEqual(crossDup.reason, 'CROSS_LANGUAGE_DUPLICATE', `TC8a expected CROSS_LANGUAGE_DUPLICATE, got ${crossDup.reason}`);

      // Distinct fact on the same topic (mass/kilogram vs length/metre) MUST NOT be false-positived
      const tamilDistinctQ = 'நிறையின் பன்னாட்டு அலகு (SI) என்ன?';
      const tamilDistinctAns = 'கிலோகிராம்';
      const crossDistinct = checkQuestionDuplicate(
        tamilDistinctQ,
        [{ question: engQ, correctAnswerText: engAns }],
        [],
        tamilDistinctAns
      );
      assert.strictEqual(crossDistinct.isDuplicate, false, 'TC8b expected distinct Tamil question on same topic to pass');
      console.log('PASS [TC8]: Tamil <-> English cross-language duplicate detected, distinct fact on same topic allowed.');
    }

    // -------------------------------------------------------------------------
    // TEST CASE 9: Insufficient valid questions after retries -> Fails safely with 0 staged
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_TC9_InsufficientFailSafe`;
      const baseCfg: WorkflowStartConfig = {
        category: 'group4',
        subject: 'Science',
        standard: 6,
        unitId: 99,
        lessonTitle: lesson,
        difficulty: 'Mixed',
        language: 'english',
        questionCount: 15,
      };
      const fixedItem = buildUniqueMcq(0, baseCfg);
      const wf = await aiWorkflowOrchestratorService.startWorkflow(baseCfg, 'test_admin', {
        textbookReader: makeTextbookReaderHook(baseCfg),
        mcqGenerator: async () => {
          // Always returns the exact same single question (cannot ever reach 15 unique)
          return Array.from({ length: 5 }, () => ({ ...fixedItem }));
        },
      });
      CREATED_WORKFLOW_IDS.push(wf.workflowId);
      const snap = await waitForWorkflowTerminal(wf.workflowId);

      assert.strictEqual(snap.status, 'failed', `TC9 expected failed status, got ${snap.status}`);
      assert.strictEqual(snap.stagedQuestionIds.length, 0, `TC9 expected 0 staged questions, got ${snap.stagedQuestionIds.length}`);

      const dbCheck = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title = $1`, [lesson]);
      assert.strictEqual(Number(dbCheck.rows[0].cnt), 0, 'TC9 expected 0 rows committed to PostgreSQL');
      console.log('PASS [TC9]: Insufficient valid unique questions failed safely (status=failed, staged=0 in PostgreSQL).');
    }

    console.log('\nALL 9 TEST CASES PASSED SUCCESSFULLY!\n');
  } catch (err) {
    console.error('\nTEST CASE ERROR:', err);
    throw err;
  } finally {
    // Clean up all synthetic test rows from PostgreSQL
    if (CREATED_QUESTION_IDS.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [CREATED_QUESTION_IDS]).catch(() => {});
    }
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE $1`, [`${RUN_TAG}%`]).catch(() => {});
    if (CREATED_WORKFLOW_IDS.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [CREATED_WORKFLOW_IDS]).catch(() => {});
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [CREATED_WORKFLOW_IDS]).catch(() => {});
    }
    if (CREATED_TASK_IDS.length > 0) {
      await pool.query(`DELETE FROM ai_orbit_activity_logs WHERE task_id = ANY($1::text[])`, [CREATED_TASK_IDS]).catch(() => {});
      await pool.query(`DELETE FROM ai_orbit_tasks WHERE task_id = ANY($1::text[])`, [CREATED_TASK_IDS]).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 300));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});
