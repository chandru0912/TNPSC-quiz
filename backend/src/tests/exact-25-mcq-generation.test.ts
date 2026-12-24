/**
 * Mandatory 10-Scenario Integration Test Suite:
 * Exact 25 Valid Unique MCQs Per Lesson (Controlled Sub-Batches, Dynamic Top-Up,
 * Malformed/Truncated JSON Recovery, Duplicate & Quality Filtering, Mid-Insert Rollback,
 * Backend Restart & Checkpoint Resume, and PostgreSQL Staging Verification).
 *
 * Cleans up all synthetic test rows after execution so production data is untouched.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  aiWorkflowOrchestratorService,
  WorkflowRunSnapshot,
} from '../services/aiWorkflowOrchestratorService';
import { GeneratedMcqItem } from '../services/mcqGenerator';
import {
  GeminiResponseError,
  parseGeminiMcqPayload,
} from '../services/ai/providers/gemini/geminiResponseHandler';

const TEST_TAG = `EXACT25_${Date.now()}`;

const DISTINCT_CONCEPTS: Array<{
  topic: string;
  question: string;
  options: [string, string, string, string];
  correctAnswer: number;
  explanation: string;
}> = [
  { topic: 'SI Length Unit', question: 'Which SI base unit is universally used to measure physical length in scientific experiments?', options: ['Metre', 'Gram', 'Second', 'Kelvin'], correctAnswer: 0, explanation: 'The metre (m) is the internationally standardized SI base unit of length defined by the distance light travels in vacuum.' },
  { topic: 'SI Mass Unit', question: 'Which SI base unit represents the fundamental quantity of mass in mechanics?', options: ['Newton', 'Kilogram', 'Pascal', 'Joule'], correctAnswer: 1, explanation: 'Kilogram (kg) is the SI base unit of mass, whereas Newton measures force, Pascal measures pressure, and Joule measures energy.' },
  { topic: 'SI Time Unit', question: 'Which SI base unit is defined using caesium-133 atomic transition frequency to measure time?', options: ['Minute', 'Hour', 'Second', 'Millisecond'], correctAnswer: 2, explanation: 'The second (s) is the SI base unit of time defined precisely by 9,192,631,770 cycles of radiation of caesium-133 atoms.' },
  { topic: 'SI Temperature Unit', question: 'Which absolute thermodynamic scale serves as the SI base unit for temperature?', options: ['Celsius', 'Fahrenheit', 'Rankine', 'Kelvin'], correctAnswer: 3, explanation: 'Kelvin (K) is the SI base unit of thermodynamic temperature starting at absolute zero without negative values.' },
  { topic: 'Electric Current Unit', question: 'Which SI base unit measures the rate of flow of electric charge through a conductor?', options: ['Ampere', 'Volt', 'Ohm', 'Watt'], correctAnswer: 0, explanation: 'Ampere (A) is the SI base unit of electric current representing one coulomb of electric charge passing per second.' },
  { topic: 'Luminous Intensity', question: 'Which SI base unit quantifies the luminous intensity emitted by a light source in a given direction?', options: ['Lumen', 'Candela', 'Lux', 'Dioptre'], correctAnswer: 1, explanation: 'Candela (cd) is the SI base unit of luminous intensity; lumen measures luminous flux and lux measures illuminance.' },
  { topic: 'Amount of Substance', question: 'Which SI base unit measures the amount of substance containing Avogadro number of elementary entities?', options: ['Dalton', 'Gram-atom', 'Mole', 'Litre'], correctAnswer: 2, explanation: 'Mole (mol) is the SI base unit for amount of substance, containing exactly 6.02214076 x 10^23 elementary entities.' },
  { topic: 'Nano Prefix', question: 'Which SI decimal prefix denotes a submultiple of one-billionth (10^-9) of a base unit?', options: ['Micro', 'Milli', 'Pico', 'Nano'], correctAnswer: 3, explanation: 'Nano represents 10^-9 (one-billionth), whereas milli is 10^-3, micro is 10^-6, and pico is 10^-12 in the metric system.' },
  { topic: 'Kilo Prefix', question: 'Which SI prefix multiplies a base measurement unit by a factor of one thousand (10^3)?', options: ['Kilo', 'Hecto', 'Deca', 'Mega'], correctAnswer: 0, explanation: 'Kilo multiplies a base unit by 10^3 (1,000), while deca is 10^1, hecto is 10^2, and mega is 10^6.' },
  { topic: 'Parallax Error', question: 'What type of measurement error occurs when a scale reading is viewed obliquely instead of perpendicularly?', options: ['Zero error', 'Parallax error', 'Random drift', 'Calibration lag'], correctAnswer: 1, explanation: 'Parallax error arises from viewing a measuring scale at an angle rather than positioning the eye vertically above the mark.' },
  { topic: 'Vernier Caliper', question: 'Which precision instrument is commonly used in laboratories to measure internal and external diameters accurately?', options: ['Metre scale', 'Spring balance', 'Vernier caliper', 'Barometer'], correctAnswer: 2, explanation: 'A Vernier caliper uses main and vernier scales to measure lengths, depths, and internal or external diameters to 0.01 cm.' },
  { topic: 'Screw Gauge', question: 'Which laboratory instrument relies on the pitch of a micrometer screw to measure thin wire thickness?', options: ['Ammeter', 'Hydrometer', 'Anemometer', 'Screw gauge'], correctAnswer: 3, explanation: 'A screw gauge measures very small thicknesses such as metal wire diameters to a least count of 0.01 mm.' },
  { topic: 'Mass vs Weight', question: 'Which physical property of an object remains invariant whether measured on Earth or on the Moon?', options: ['Mass', 'Weight', 'Gravitational pull', 'Apparent buoyancy'], correctAnswer: 0, explanation: 'Mass is the intrinsic quantity of matter in a body and stays constant everywhere, unlike weight which varies with gravity.' },
  { topic: 'Spring Balance', question: 'Which instrument measures the gravitational force (weight) acting on a suspended body using Hooke law?', options: ['Beam balance', 'Spring balance', 'Electronic stopwatch', 'Thermocouple'], correctAnswer: 1, explanation: 'A spring balance measures weight because spring extension is proportional to the downward gravitational force on the object.' },
  { topic: 'Beam Balance', question: 'Which device determines unknown mass by comparing it directly against standard reference masses?', options: ['Manometer', 'Calorimeter', 'Beam balance', 'Voltmeter'], correctAnswer: 2, explanation: 'A beam balance compares the gravitational torque of an unknown mass against known standard weights to measure mass.' },
  { topic: 'Astronomical Unit', question: 'Which unit defines the mean distance between the centre of the Earth and the centre of the Sun?', options: ['Parsec', 'Light year', 'Kilometre', 'Astronomical unit'], correctAnswer: 3, explanation: 'One Astronomical Unit (AU) equals approximately 1.496 x 10^11 metres, the average Earth-Sun orbital distance.' },
  { topic: 'Light Year', question: 'Which physical quantity is measured by a light year in observational astronomy?', options: ['Distance', 'Time', 'Velocity', 'Luminosity'], correctAnswer: 0, explanation: 'A light year is the distance light travels in vacuum during one Julian year (approximately 9.46 x 10^15 metres).' },
  { topic: 'Parsec Unit', question: 'Which astronomical distance unit is approximately equal to 3.26 light years?', options: ['Angstrom', 'Parsec', 'Fermi', 'Nautical mile'], correctAnswer: 1, explanation: 'One parsec corresponds to the distance at which one astronomical unit subtends an angle of one arcsecond, about 3.26 light years.' },
  { topic: 'Density Formula', question: 'How is the physical quantity density mathematically expressed in terms of mass and volume?', options: ['Mass multiplied by volume', 'Volume divided by mass', 'Mass divided by volume', 'Mass plus volume'], correctAnswer: 2, explanation: 'Density equals mass per unit volume (rho = m / V), with the SI derived unit kilogram per cubic metre (kg/m^3).' },
  { topic: 'Derived Area Unit', question: 'Which SI derived unit represents the surface area of a two-dimensional plane region?', options: ['Cubic metre', 'Metre per second', 'Newton metre', 'Square metre'], correctAnswer: 3, explanation: 'Area is the product of two orthogonal lengths, giving the SI derived unit square metre (m^2).' },
  { topic: 'Liquid Volume Unit', question: 'Which laboratory apparatus is specifically graduated to measure liquid volume directly in millilitres?', options: ['Measuring cylinder', 'Tuning fork', 'Prism', 'Galvanometer'], correctAnswer: 0, explanation: 'A graduated measuring cylinder allows direct reading of liquid volume in millilitres or cubic centimetres at the meniscus.' },
  { topic: 'Odometer Function', question: 'Which dashboard instrument in an automobile records the cumulative distance travelled by the vehicle?', options: ['Speedometer', 'Odometer', 'Tachometer', 'Altimeter'], correctAnswer: 1, explanation: 'An odometer records total distance covered by a vehicle, whereas a speedometer indicates instantaneous speed.' },
  { topic: 'Speedometer Function', question: 'Which vehicle instrument indicates the instantaneous speed of travel at a given moment?', options: ['Barometer', 'Hygrometer', 'Speedometer', 'Seismograph'], correctAnswer: 2, explanation: 'A speedometer displays instantaneous vehicle speed, typically calibrated in kilometres per hour (km/h).' },
  { topic: 'Least Count', question: 'What term describes the smallest value that can be measured accurately by a measuring instrument?', options: ['Upper limit', 'Zero drift', 'Absolute error', 'Least count'], correctAnswer: 3, explanation: 'Least count is the smallest division or increment that a measuring instrument can resolve reliably.' },
  { topic: 'Pendulum Period', question: 'Which factor primarily determines the time period of a simple pendulum executing small oscillations?', options: ['Length of pendulum', 'Mass of bob', 'Colour of string', 'Material of bob'], correctAnswer: 0, explanation: 'For small angles, T = 2*pi*sqrt(L/g), so the period depends on pendulum length L and local gravity g, not bob mass.' },
  { topic: 'Angstrom Scale', question: 'Which non-SI unit equal to 10^-10 metre is traditionally used to express atomic radii and wavelengths?', options: ['Micron', 'Angstrom', 'Furlong', 'Fathom'], correctAnswer: 1, explanation: 'One Angstrom equals 10^-10 metres (0.1 nanometre), widely used in crystallography and atomic spectroscopy.' },
  { topic: 'Metric Tonne', question: 'How many kilograms are equivalent to one metric tonne in standard industrial measurements?', options: ['100 kg', '500 kg', '1000 kg', '10000 kg'], correctAnswer: 2, explanation: 'One metric tonne equals 1,000 kilograms (10^3 kg), commonly used for large cargo and agricultural mass.' },
  { topic: 'Centigrade Boiling', question: 'At standard atmospheric pressure, at what temperature does pure water boil on the Celsius scale?', options: ['0 degrees C', '37 degrees C', '98 degrees C', '100 degrees C'], correctAnswer: 3, explanation: 'Pure water boils at 100 degrees Celsius (373.15 K) under standard sea-level atmospheric pressure of 1 atm.' },
  { topic: 'Clinical Thermometer', question: 'Why does a mercury clinical thermometer contain a narrow kink or constriction near the bulb?', options: ['Prevents mercury backflow', 'Increases glass strength', 'Speeds up boiling', 'Changes scale to Kelvin'], correctAnswer: 0, explanation: 'The constriction prevents the mercury column from falling back immediately after removal so body temperature can be read accurately.' },
  { topic: 'Stopclock Usage', question: 'Which instrument is preferred in school physics labs to measure short time intervals during pendulum trials?', options: ['Sundial', 'Stopwatch', 'Calendar', 'Compass'], correctAnswer: 1, explanation: 'A stopwatch provides start, stop, and reset controls with fractional-second resolution ideal for timing laboratory oscillations.' },
  { topic: 'Force SI Unit', question: 'Which SI derived unit measures mechanical force equal to one kilogram-metre per second squared?', options: ['Joule', 'Watt', 'Newton', 'Hertz'], correctAnswer: 2, explanation: 'One Newton (N) is the force required to accelerate a 1 kg mass at 1 m/s^2 according to Newton second law.' },
  { topic: 'Frequency Unit', question: 'Which SI derived unit represents one complete oscillation or cycle per second?', options: ['Decibel', 'Tesla', 'Coulomb', 'Hertz'], correctAnswer: 3, explanation: 'Hertz (Hz) is the SI unit of frequency equal to one cycle per second (s^-1).' },
  { topic: 'Pressure Unit', question: 'Which SI derived unit equals one Newton of force distributed uniformly over one square metre?', options: ['Pascal', 'Joule', 'Weber', 'Henry'], correctAnswer: 0, explanation: 'Pascal (Pa) is the SI unit of pressure, defined as 1 N/m^2.' },
  { topic: 'Energy SI Unit', question: 'Which SI derived unit quantifies mechanical work done when one Newton moves a body by one metre?', options: ['Watt', 'Joule', 'Newton', 'Ampere'], correctAnswer: 1, explanation: 'Joule (J) is the SI unit of work and energy, defined as 1 N*m.' },
  { topic: 'Power SI Unit', question: 'Which SI derived unit represents the rate of doing one Joule of work per second?', options: ['Volt', 'Ohm', 'Watt', 'Farad'], correctAnswer: 2, explanation: 'Watt (W) is the SI unit of power, defined as 1 Joule per second (J/s).' },
];

const TEXTBOOK_EXCERPT =
  '[PDF Page 1]\n' +
  DISTINCT_CONCEPTS.map((c) => `${c.topic}: ${c.explanation}`).join('\n');

function makeMcq(idx: number, lessonTitle: string, suffix = '', unitId = 901): GeneratedMcqItem {
  const c = DISTINCT_CONCEPTS[idx % DISTINCT_CONCEPTS.length];
  return {
    category: 'group1',
    standard: 6,
    subject: 'General Studies',
    unitId,
    lessonTitle,
    topic: c.topic,
    difficulty: 'Moderate',
    question: `${c.question}${suffix ? ` [${suffix}]` : ''}`,
    options: [...c.options],
    optionA: c.options[0],
    optionB: c.options[1],
    optionC: c.options[2],
    optionD: c.options[3],
    correctAnswer: c.correctAnswer,
    correctAnswerText: c.options[c.correctAnswer],
    explanation: `${c.explanation} Verified Samacheer Kalvi Std 6 General Studies reference (${TEST_TAG}).`,
    language: 'english',
    status: 'staging',
    targetSystem: 'study_materials',
    aiProvider: 'gemini',
    modelId: 'gemini-2.5-flash',
    questionType: 'Conceptual',
    sourcePage: 1,
    validationStatus: 'verified',
  };
}

async function waitForTerminal(workflowId: string, timeoutMs = 90000): Promise<WorkflowRunSnapshot> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (snap && ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(snap.status)) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for workflow ${workflowId}`);
}

async function runTests() {
  console.log(`\n=== Running Mandatory 10-Scenario Exact-25 MCQ Generation Suite (${TEST_TAG}) ===\n`);
  const createdWorkflowIds: string[] = [];
  const createdLessons: string[] = [];

  // Clean up any leftover synthetic EXACT25_* rows from previous interrupted runs
  await pool.query(`DELETE FROM questions WHERE lesson_title LIKE 'EXACT25_%'`);
  await pool.query(`DELETE FROM ai_lesson_question_fingerprints WHERE lesson_title LIKE 'EXACT25_%'`).catch(() => {});
  await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id IN (SELECT workflow_id FROM ai_workflow_runs WHERE config->>'lessonTitle' LIKE 'EXACT25_%')`).catch(() => {});
  await pool.query(`DELETE FROM ai_workflow_runs WHERE config->>'lessonTitle' LIKE 'EXACT25_%'`).catch(() => {});

  const beforeRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions`);
  const prodCountBefore = Number(beforeRes.rows[0].cnt);
  let testPassed = false;

  try {
    // -----------------------------------------------------------------------
    // TEST 1: Gemini returns exactly 25 questions (5 sub-batches x 5)
    // -----------------------------------------------------------------------
    const lesson1 = `${TEST_TAG}_T1_Exact25`;
    createdLessons.push(lesson1);
    let t1SubBatches = 0;
    let t1Cursor = 0;
    const wf1 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 901,
        lessonTitle: lesson1,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ requestedCount }) => {
          t1SubBatches += 1;
          const n = requestedCount || 5;
          if (t1SubBatches <= 5) {
            assert.strictEqual(n, 5, 'TEST 1: each of the 5 planned sub-batches must request exactly 5 questions');
          }
          const out: GeneratedMcqItem[] = [];
          for (let i = 0; i < n; i++) out.push(makeMcq(t1Cursor++, lesson1, `T1_${t1Cursor}`));
          return out;
        },
      }
    );
    createdWorkflowIds.push(wf1.workflowId);
    const snap1 = await waitForTerminal(wf1.workflowId);
    assert.strictEqual(snap1.status, 'awaiting_approval', `TEST 1 failed (${snap1.status}): ${snap1.stages.find((s) => s.status === 'FAILED')?.errorMessage}`);
    assert.ok(t1SubBatches >= 5, `TEST 1: must execute at least 5 controlled sub-batches of 5 (got ${t1SubBatches})`);
    assert.strictEqual(snap1.stagedQuestionIds.length, 25, 'TEST 1: exactly 25 questions must reach staging');
    console.log(`✅ TEST 1 PASSED (${t1SubBatches} sub-batches -> exactly 25 valid unique MCQs staged)`);

    // -----------------------------------------------------------------------
    // TEST 2: Gemini returns only 9 questions initially -> preserves 9, tops up 16 -> 25
    //         AND verifies Stage 7 NEVER falsely marks COMPLETED when short of 25
    // -----------------------------------------------------------------------
    const lesson2 = `${TEST_TAG}_T2_Partial9ThenTopUp`;
    createdLessons.push(lesson2);
    let t2Cursor = 0;
    const wf2 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 902,
        lessonTitle: lesson2,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ attempt, requestedCount }) => {
          // Simulate initial partial yield: batch 1 returns 5, batch 2 returns 4 (= 9 total),
          // batch 3 returns 0 (transient shortfall), then subsequent sub-batches top up the missing 16!
          const count = attempt === 1 ? 5 : attempt === 2 ? 4 : attempt === 3 ? 0 : Math.min(5, requestedCount || 5);
          const out: GeneratedMcqItem[] = [];
          for (let i = 0; i < count; i++) out.push(makeMcq(t2Cursor++, lesson2, `T2_${t2Cursor}`));
          return out;
        },
      }
    );
    createdWorkflowIds.push(wf2.workflowId);
    const snap2 = await waitForTerminal(wf2.workflowId);
    assert.strictEqual(snap2.status, 'awaiting_approval', `TEST 2: partial 9 must dynamically top up to 25 (err=${snap2.stages.find((s) => s.status === 'FAILED')?.errorMessage})`);
    assert.strictEqual(snap2.stagedQuestionIds.length, 25, 'TEST 2: exactly 25 staged after preserving 9 + generating 16');

    // Also prove Stage 7 FAILS (never marks COMPLETED) if Gemini permanently stalls at 9/25
    const lesson2b = `${TEST_TAG}_T2b_StalledAt9NeverCompletes`;
    createdLessons.push(lesson2b);
    let t2bCursor = 0;
    const wf2b = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 903,
        lessonTitle: lesson2b,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ attempt }) => {
          if (attempt === 1) return [0, 1, 2, 3, 4].map(() => makeMcq(t2bCursor++, lesson2b, `T2b_${t2bCursor}`));
          if (attempt === 2) return [0, 1, 2, 3].map(() => makeMcq(t2bCursor++, lesson2b, `T2b_${t2bCursor}`));
          return [];
        },
      }
    );
    createdWorkflowIds.push(wf2b.workflowId);
    const snap2b = await waitForTerminal(wf2b.workflowId);
    const stage7b = snap2b.stages.find((s) => s.key === 'gemini_mcq_generator');
    assert.strictEqual(snap2b.status, 'failed', 'TEST 2b: stalled 9/25 workflow must FAIL, never succeed');
    assert.strictEqual(stage7b?.status, 'FAILED', 'TEST 2b: Stage 7 must NEVER show COMPLETED with 9/25');
    assert.strictEqual(stage7b?.outputCount, 9, 'TEST 2b: Stage 7 must preserve actual count (9)');
    console.log('✅ TEST 2 PASSED (9 partial preserved + 16 dynamically topped up to 25; permanently stalled 9/25 fails Stage 7 instead of false COMPLETED)');

    // -----------------------------------------------------------------------
    // TEST 3: Gemini returns malformed JSON -> typed retryable error detected
    // -----------------------------------------------------------------------
    let malformedCaught = false;
    try {
      parseGeminiMcqPayload('{"questions": [{"question": "Broken JSON without closing', 'STOP');
    } catch (err: any) {
      malformedCaught = err instanceof GeminiResponseError && err.retryable === true;
    }
    assert.strictEqual(malformedCaught, true, 'TEST 3: malformed JSON must throw retryable GeminiResponseError');
    console.log('✅ TEST 3 PASSED (Malformed JSON cleanly rejected with retryable GeminiResponseError)');

    // -----------------------------------------------------------------------
    // TEST 4: Gemini response is truncated (MAX_TOKENS) -> salvages complete objects
    // -----------------------------------------------------------------------
    const truncatedJson = `{"questions":[
      {"question":"Which SI unit measures length?","options":["Metre","Gram","Second","Kelvin"],"correctAnswer":0,"explanation":"Metre is the SI unit of length."},
      {"question":"Which SI unit measures mass?","options":["Newton","Kilogram","Pascal","Joule"],"correctAnswer":1,"explanation":"Kilogram is the SI unit of mass."},
      {"question":"Truncated third item without closing`;
    const salvaged = parseGeminiMcqPayload(truncatedJson, 'MAX_TOKENS');
    assert.strictEqual(salvaged.salvagedFromTruncation, true, 'TEST 4: must flag salvagedFromTruncation=true');
    assert.strictEqual(salvaged.items.length, 2, 'TEST 4: must salvage 2 complete MCQs from truncated MAX_TOKENS response');
    console.log('✅ TEST 4 PASSED (MAX_TOKENS truncated JSON salvaged 2 complete MCQs cleanly without losing valid items)');

    // -----------------------------------------------------------------------
    // TEST 5: Gemini returns duplicate questions -> duplicates rejected & topped up to 25 unique
    // -----------------------------------------------------------------------
    const lesson5 = `${TEST_TAG}_T5_Duplicates`;
    createdLessons.push(lesson5);
    let t5Cursor = 0;
    const wf5 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 905,
        lessonTitle: lesson5,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ attempt, requestedCount }) => {
          const n = requestedCount || 5;
          if (attempt === 2) {
            // Return 3 exact duplicates of question 0 + 2 brand-new unique questions
            const dup = makeMcq(0, lesson5, `T5_1`);
            return [dup, dup, dup, makeMcq(t5Cursor++, lesson5, `T5_${t5Cursor}`), makeMcq(t5Cursor++, lesson5, `T5_${t5Cursor}`)];
          }
          const out: GeneratedMcqItem[] = [];
          for (let i = 0; i < n; i++) out.push(makeMcq(t5Cursor++, lesson5, `T5_${t5Cursor}`));
          return out;
        },
      }
    );
    createdWorkflowIds.push(wf5.workflowId);
    const snap5 = await waitForTerminal(wf5.workflowId);
    assert.strictEqual(snap5.status, 'awaiting_approval', 'TEST 5: duplicates must be replaced until 25 unique');
    assert.strictEqual(snap5.stagedQuestionIds.length, 25, 'TEST 5: exactly 25 unique MCQs staged');
    console.log('✅ TEST 5 PASSED (Duplicate MCQs rejected, never counted toward 25, topped up to 25 unique)');

    // -----------------------------------------------------------------------
    // TEST 6: Quality Verification (Stage 8) rejects invalid questions -> retains valid & tops up to 25
    // -----------------------------------------------------------------------
    const lesson6 = `${TEST_TAG}_T6_QualityRejects`;
    createdLessons.push(lesson6);
    let t6Cursor = 0;
    const wf6 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 906,
        lessonTitle: lesson6,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ attempt, requestedCount }) => {
          const n = requestedCount || 5;
          const out: GeneratedMcqItem[] = [];
          for (let i = 0; i < n; i++) {
            const q = makeMcq(t6Cursor++, lesson6, `T6_${t6Cursor}`);
            // Inject 3 bad-explanation items in batch 1 so Stage 8 rejects them & tops up only missing 3
            if (attempt === 1 && i < 3) {
              q.explanation = 'Option A is correct.';
            }
            out.push(q);
          }
          return out;
        },
      }
    );
    createdWorkflowIds.push(wf6.workflowId);
    const snap6 = await waitForTerminal(wf6.workflowId);
    const stage8_6 = snap6.stages.find((s) => s.key === 'quality_verifier');
    assert.strictEqual(snap6.status, 'awaiting_approval', 'TEST 6: Stage 8 must top up rejected questions to 25');
    assert.strictEqual(Number(stage8_6?.outputSummary?.rejectedCount || 0), 3, 'TEST 6: Stage 8 must report 3 rejected');
    assert.strictEqual(snap6.stagedQuestionIds.length, 25, 'TEST 6: exactly 25 verified MCQs staged');
    console.log('✅ TEST 6 PASSED (Stage 8 rejected 3 invalid MCQs, preserved 22 valid, topped up missing 3 -> 25 staged)');

    // -----------------------------------------------------------------------
    // TEST 7: Database insertion fails midway -> rollback 0 partial rows -> retry stages 25 cleanly
    // -----------------------------------------------------------------------
    const lesson7 = `${TEST_TAG}_T7_MidInsertRollback`;
    createdLessons.push(lesson7);
    let t7Cursor = 0;
    const wf7 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 907,
        lessonTitle: lesson7,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ requestedCount }) => {
          const out: GeneratedMcqItem[] = [];
          for (let i = 0; i < (requestedCount || 5); i++) out.push(makeMcq(t7Cursor++, lesson7, `T7_${t7Cursor}`));
          return out;
        },
        onBeforeStageInsert: async (index) => {
          if (index === 12) {
            throw new Error('Simulated PostgreSQL connection reset at row 12/25');
          }
        },
      }
    );
    createdWorkflowIds.push(wf7.workflowId);
    const snap7Failed = await waitForTerminal(wf7.workflowId);
    assert.strictEqual(snap7Failed.status, 'failed', 'TEST 7: midway DB error must fail Stage 10');
    const partialRowsRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title = $1`,
      [lesson7]
    );
    assert.strictEqual(Number(partialRowsRes.rows[0].cnt), 0, 'TEST 7: transactional rollback must leave 0 partial rows in PostgreSQL');

    // Retry Stage 10 without simulated failure -> commits all 25 idempotently!
    await aiWorkflowOrchestratorService.retryFailedStage(wf7.workflowId, {
      textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
    });
    const snap7Recovered = await waitForTerminal(wf7.workflowId);
    assert.strictEqual(snap7Recovered.status, 'awaiting_approval', 'TEST 7: retry after rollback must reach Stage 12');
    assert.strictEqual(snap7Recovered.stagedQuestionIds.length, 25, 'TEST 7: retry must stage exactly 25 rows');
    console.log('✅ TEST 7 PASSED (Midway DB failure rolled back 0 partial rows; retry committed all 25 idempotently)');

    // -----------------------------------------------------------------------
    // TEST 8 & TEST 9: Backend restarts during sub-batch generation -> resume from saved checkpoint
    // -----------------------------------------------------------------------
    const lesson8 = `${TEST_TAG}_T8_T9_RestartCheckpoint`;
    createdLessons.push(lesson8);
    let t8Cursor = 0;
    const wf8 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 908,
        lessonTitle: lesson8,
        language: 'english',
        questionCount: 25,
        subBatchSize: 5,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: TEXTBOOK_EXCERPT,
      },
      'test_admin',
      {
        textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
        mcqGenerator: async ({ attempt }) => {
          // Batch 1 (5) and Batch 2 (5) succeed and checkpoint 10 MCQs; Batch 3 simulates sudden crash/restart!
          if (attempt === 1 || attempt === 2) {
            return [0, 1, 2, 3, 4].map(() => makeMcq(t8Cursor++, lesson8, `T8_${t8Cursor}`));
          }
          throw new Error('Simulated backend process restart during sub-batch 3');
        },
      }
    );
    createdWorkflowIds.push(wf8.workflowId);
    const snap8Crashed = await waitForTerminal(wf8.workflowId);
    assert.strictEqual(snap8Crashed.status, 'failed', 'TEST 8: crash mid-generation must fail Stage 7');

    // Verify 10 MCQs were checkpointed in PostgreSQL before crash
    const ckRes = await pool.query(
      `SELECT jsonb_array_length(checkpoint_mcqs)::int AS cnt FROM ai_workflow_runs WHERE workflow_id = $1`,
      [wf8.workflowId]
    );
    assert.strictEqual(Number(ckRes.rows[0]?.cnt || 0), 10, 'TEST 8: 10 MCQs must be persisted in checkpoint_mcqs');

    // Clear in-memory runtime completely (simulates fresh Node.js process after restart!)
    aiWorkflowOrchestratorService.dropRuntimeCache(wf8.workflowId);

    // TEST 9: Resume from saved checkpoint -> must generate ONLY remaining 15 (3 sub-batches x 5), preserving first 10!
    let resumedCalls = 0;
    await aiWorkflowOrchestratorService.retryFailedStage(wf8.workflowId, {
      textbookReader: async () => ({ textbookId: null, bookName: 'Std 6 Science', content: TEXTBOOK_EXCERPT, pages: [1] }),
      mcqGenerator: async ({ requestedCount }) => {
        resumedCalls += 1;
        const out: GeneratedMcqItem[] = [];
        for (let i = 0; i < (requestedCount || 5); i++) out.push(makeMcq(t8Cursor++, lesson8, `T8_${t8Cursor}`));
        return out;
      },
    });
    const snap9Resumed = await waitForTerminal(wf8.workflowId);
    assert.strictEqual(snap9Resumed.status, 'awaiting_approval', 'TEST 9: checkpoint resume must complete to Stage 12');
    assert.strictEqual(resumedCalls, 3, 'TEST 9: must generate ONLY remaining 15 MCQs in 3 sub-batches (not re-generate first 10)');
    assert.strictEqual(snap9Resumed.stagedQuestionIds.length, 25, 'TEST 9: total staged after resume must equal 25');
    console.log('✅ TEST 8 & 9 PASSED (Backend restart preserved 10 checkpointed MCQs; resume generated only remaining 15 -> 25 staged)');

    // -----------------------------------------------------------------------
    // TEST 10: Direct PostgreSQL Verification of Exact 25 Valid Unique Staged Rows
    // -----------------------------------------------------------------------
    for (const checkLesson of [lesson1, lesson2, lesson5, lesson6, lesson7, lesson8]) {
      const dbCheck = await pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(DISTINCT normalized_question_hash)::int AS unique_hashes
         FROM questions
         WHERE lesson_title = $1 AND status = 'staging'`,
        [checkLesson]
      );
      assert.strictEqual(Number(dbCheck.rows[0].total), 25, `TEST 10: ${checkLesson} must have exactly 25 staged rows in PostgreSQL`);
      assert.strictEqual(Number(dbCheck.rows[0].unique_hashes), 25, `TEST 10: ${checkLesson} must have 25 distinct unique hashes`);
    }
    console.log('✅ TEST 10 PASSED (Direct PostgreSQL verification: 25/25 valid unique staged rows for every completed lesson, 0 duplicates)\n');
    console.log('🎉 ALL 10 MANDATORY EXACT-25 MCQ GENERATION TESTS PASSED!\n');
    testPassed = true;
  } finally {
    // Clean up all synthetic test rows so production DB is untouched
    for (const wfId of createdWorkflowIds) {
      aiWorkflowOrchestratorService.markWorkflowDeleted(wfId);
    }
    await new Promise((r) => setTimeout(r, 300));
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE 'EXACT25_%'`);
    await pool.query(`DELETE FROM ai_lesson_question_fingerprints WHERE lesson_title LIKE 'EXACT25_%'`).catch(() => {});
    if (createdWorkflowIds.length > 0) {
      await pool.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [createdWorkflowIds]);
      await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [createdWorkflowIds]);
    }
    const afterRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions`);
    const prodCountAfter = Number(afterRes.rows[0].cnt);
    await pool.end();
    if (testPassed) {
      assert.strictEqual(prodCountAfter, prodCountBefore, 'Production question count must remain completely unchanged');
    }
  }
}

runTests().catch((err) => {
  console.error('❌ EXACT-25 MCQ TEST SUITE FAILED:', err);
  process.exit(1);
});
