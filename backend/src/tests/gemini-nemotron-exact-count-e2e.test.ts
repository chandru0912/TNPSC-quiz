/**
 * Comprehensive Exact-Count & Failure-Recovery Test Suite
 * Tests Google Gemini and NVIDIA Nemotron 3 Ultra independently:
 *   Part A: Deterministic unit & PostgreSQL recovery/rollback tests (always run)
 *   Part B: Live API independent verification for 10, 20, 50, 80, 100 MCQs (Gemini & Nemotron)
 *
 * Usage:
 *   npx tsx src/tests/gemini-nemotron-exact-count-e2e.test.ts                 # Part A + Part B (all counts)
 *   npx tsx src/tests/gemini-nemotron-exact-count-e2e.test.ts --unit-only     # Part A only
 *   npx tsx src/tests/gemini-nemotron-exact-count-e2e.test.ts --provider=gemini --counts=10,20,50,80,100
 *   npx tsx src/tests/gemini-nemotron-exact-count-e2e.test.ts --provider=nemotron --counts=10,20,50,80,100
 */

import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import { generateMcqs, GeneratedMcqItem, McqBatchProgressInfo } from '../services/mcqGenerator';
import { GeminiProviderService, GeminiService } from '../services/ai/providers/gemini/gemini.service';
import { NemotronService, parseNemotronJsonResponse } from '../services/ai/providers/nemotron/nemotron.service';
import { AIProviderFactory } from '../services/ai/ai-provider.factory';
import {
  aiWorkflowOrchestratorService,
  WorkflowRunSnapshot,
} from '../services/aiWorkflowOrchestratorService';
import {
  checkQuestionDuplicate,
  computeNormalizedQuestionHash,
  isReverseQuestionPair,
} from '../services/questionValidator';

const TEST_TAG = `exact_ci_${Date.now().toString(36).replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;

const PHYSICS_FACT_BANK = [
  {
    page: 1,
    topic: 'Linear Momentum and Inertia',
    q: 'Which physical quantity is defined as the product of mass and velocity of a moving body?',
    opts: ['Linear momentum', 'Impulse', 'Torque', 'Angular acceleration'],
    exp: 'Linear momentum (p = mv) is the product of mass and velocity of a body.',
  },
  {
    page: 1,
    topic: 'Newton First Law',
    q: 'Which law of motion defines force qualitatively through the concept of inertia?',
    opts: ["Newton's first law", "Newton's second law", "Newton's third law", 'Law of gravitation'],
    exp: "Newton's first law states that a body remains in rest or uniform motion unless acted upon by an external unbalanced force.",
  },
  {
    page: 2,
    topic: 'SI Unit of Force',
    q: 'What is the SI unit equivalent of one newton in fundamental base units?',
    opts: ['1 kg m s^-2', '1 kg m^2 s^-2', '1 g cm s^-2', '1 kg m s^-1'],
    exp: 'By F = ma, 1 N = 1 kg * 1 m s^-2 in SI base units.',
  },
  {
    page: 2,
    topic: 'CGS Unit of Force',
    q: 'How many dynes are equivalent to a force of one newton?',
    opts: ['10^5 dynes', '10^3 dynes', '10^7 dynes', '10^2 dynes'],
    exp: '1 N equals 10^5 dynes because 1 kg = 10^3 g and 1 m = 10^2 cm.',
  },
  {
    page: 3,
    topic: 'Torque and Couple',
    q: 'Which term describes two equal and parallel forces acting in opposite directions at different points of a body?',
    opts: ['Couple', 'Balanced force', 'Impulse', 'Centripetal force'],
    exp: 'Two equal and opposite parallel forces acting along different lines form a couple that produces pure rotation.',
  },
  {
    page: 3,
    topic: 'Principle of Moments',
    q: 'When a rigid body is in rotational equilibrium under multiple coplanar forces, what holds true?',
    opts: [
      'Sum of clockwise moments equals sum of anticlockwise moments',
      'Net linear momentum is infinite',
      'All forces act through the centre of gravity',
      'Angular velocity must increase uniformly',
    ],
    exp: 'By the principle of moments, rotational equilibrium occurs when total clockwise moment equals total anticlockwise moment.',
  },
  {
    page: 4,
    topic: 'Impulse of Force',
    q: 'A large force acting for a very short interval of time produces what physical quantity equal to change in momentum?',
    opts: ['Impulse', 'Power', 'Pressure', 'Moment of inertia'],
    exp: 'Impulse J = F * t equals the change in linear momentum (mv - mu).',
  },
  {
    page: 4,
    topic: 'Rocket Propulsion',
    q: 'Rocket propulsion operates directly on which pair of conservation and motion principles?',
    opts: [
      "Conservation of linear momentum and Newton's third law",
      'Pascal law and Archimedes principle',
      'Boyle law and Ohm law',
      'Hooke law and Kepler first law',
    ],
    exp: "Exhaust gases expelled downward push the rocket upward via Newton's third law while conserving total momentum.",
  },
  {
    page: 5,
    topic: 'Universal Law of Gravitation',
    q: 'According to the universal law of gravitation, how does gravitational force vary when the distance between two masses doubles?',
    opts: ['Becomes one-fourth', 'Doubles', 'Becomes half', 'Becomes four times'],
    exp: 'Gravitational force is inversely proportional to the square of separation distance (F ~ 1/r^2), so doubling r reduces F to 1/4.',
  },
  {
    page: 5,
    topic: 'Gravitational Constant',
    q: 'What is the accepted numerical value of the universal gravitational constant G in SI units?',
    opts: ['6.674 x 10^-11 N m^2 kg^-2', '9.81 m s^-2', '3.0 x 10^8 m s^-1', '1.6 x 10^-19 C'],
    exp: 'The universal gravitational constant G has value 6.674 x 10^-11 N m^2 kg^-2.',
  },
  {
    page: 6,
    topic: 'Acceleration Due to Gravity',
    q: 'How does acceleration due to gravity g vary on Earth as one moves from the equator toward the poles?',
    opts: ['Increases from equator to poles', 'Decreases from equator to poles', 'Becomes zero at the poles', 'Remains strictly constant everywhere'],
    exp: 'Because Earth is bulged at the equator (larger radius R), g = GM/R^2 is smaller at the equator and maximum at the poles.',
  },
  {
    page: 6,
    topic: 'Mass of the Earth',
    q: 'Which expression gives the mass of the Earth in terms of acceleration due to gravity g, Earth radius R, and constant G?',
    opts: ['gR^2 / G', 'G / (gR^2)', 'g / (G R^2)', 'R^2 / g'],
    exp: 'From g = GM / R^2, rearranging gives M = gR^2 / G.',
  },
  {
    page: 7,
    topic: 'Apparent Weight in Lift',
    q: 'What is the apparent weight of a person standing inside an elevator falling freely under gravity with acceleration g?',
    opts: ['Zero', 'Twice their true weight', 'Half their true weight', 'Equal to their true mass in kilograms'],
    exp: 'In free fall, downward acceleration a = g gives apparent weight R = m(g - a) = 0 (weightlessness).',
  },
  {
    page: 7,
    topic: 'Refractive Index and Snell Law',
    q: 'According to Snell law of refraction, which ratio remains constant for a given pair of media and colour of light?',
    opts: ['sin i / sin r', 'cos i / cos r', 'sin i * sin r', 'tan i + tan r'],
    exp: 'Snell law states that sin i / sin r = n2 / n1 is a constant for a given pair of media.',
  },
  {
    page: 8,
    topic: 'Dispersion of Light',
    q: 'Which colour of visible light undergoes the minimum angle of deviation when passing through a glass prism?',
    opts: ['Red', 'Violet', 'Indigo', 'Blue'],
    exp: 'Red light has the longest wavelength and lowest refractive index in glass, so it bends the least.',
  },
  {
    page: 8,
    topic: 'Rayleigh Scattering',
    q: 'Why does the clear daytime sky appear blue according to Rayleigh scattering law?',
    opts: [
      'Scattering intensity is inversely proportional to fourth power of wavelength',
      'Red light is completely absorbed by ozone before entering the atmosphere',
      'Nitrogen emits blue photons by nuclear decay',
      'Longer wavelengths scatter strongly in dust particles',
    ],
    exp: 'By Rayleigh law, scattering ~ 1 / lambda^4, so shorter blue wavelengths scatter far more strongly than red.',
  },
  {
    page: 9,
    topic: 'Convex Lens Image Formation',
    q: 'Where must an object be placed in front of a convex lens to obtain a real, inverted image of the same size?',
    opts: ['At 2F1', 'At focus F1', 'Between F1 and optical centre O', 'At infinity'],
    exp: 'An object placed at 2F1 produces a real, inverted image of equal size at 2F2 on the opposite side.',
  },
  {
    page: 9,
    topic: 'Power of a Lens',
    q: 'What is the power of a convex lens whose focal length is +0.25 metre?',
    opts: ['+4 D', '+0.25 D', '-4 D', '+2.5 D'],
    exp: 'Power P = 1 / f(in metres) = 1 / 0.25 = +4 dioptre.',
  },
  {
    page: 10,
    topic: 'Myopia Correction',
    q: 'Which type of corrective lens is prescribed to treat myopia (short-sightedness)?',
    opts: ['Concave lens', 'Convex lens', 'Cylindrical lens', 'Plane glass'],
    exp: 'Myopia causes distant images to focus in front of the retina; a diverging concave lens shifts focus back onto the retina.',
  },
  {
    page: 10,
    topic: 'Hypermetropia Correction',
    q: 'Which defect of vision prevents a person from seeing nearby objects clearly and is corrected with a convex lens?',
    opts: ['Hypermetropia', 'Myopia', 'Astigmatism', 'Colour blindness'],
    exp: 'Hypermetropia (long-sightedness) focuses near objects behind the retina and requires a converging convex lens.',
  },
];

const SAMPLE_PHYSICS_TEXTBOOK = PHYSICS_FACT_BANK.map(
  (f) => `[PDF Page ${f.page}]\nTopic: ${f.topic}\n${f.q.replace(/\?$/, '')}: ${f.opts[0]}. ${f.exp}`
).join('\n\n');

function assertValidMcqSet(
  questions: GeneratedMcqItem[],
  expectedCount: number,
  expectedProvider: string,
  label: string
) {
  assert.strictEqual(
    questions.length,
    expectedCount,
    `${label}: expected exact count ${expectedCount}, got ${questions.length}`
  );

  const seenQHashes = new Set<string>();
  const seenIds = new Set<string>();
  const metaPhraseRegex =
    /(according to unit|from lesson|in this textbook|based on the textbook|as per the textbook|in this lesson|from the passage)/i;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    assert.strictEqual(
      q.questionNumber,
      i + 1,
      `${label}: questionNumber must be sequential (${i + 1}), got ${q.questionNumber}`
    );
    assert.ok(q.uniqueQuestionId && q.uniqueQuestionId.length > 8, `${label}: missing uniqueQuestionId at #${i + 1}`);
    assert.ok(!seenIds.has(q.uniqueQuestionId!), `${label}: duplicate uniqueQuestionId ${q.uniqueQuestionId}`);
    seenIds.add(q.uniqueQuestionId!);

    assert.ok(q.question && q.question.trim().length >= 15, `${label}: invalid question stem at #${i + 1}`);
    assert.ok(!metaPhraseRegex.test(q.question), `${label}: forbidden textbook meta-phrase in stem #${i + 1}: ${q.question}`);

    assert.ok(Array.isArray(q.options) && q.options.length === 4, `${label}: must have 4 options at #${i + 1}`);
    const optSet = new Set(q.options.map((o) => o.trim().toLowerCase()));
    assert.strictEqual(optSet.size, 4, `${label}: options must be 4 distinct strings at #${i + 1}`);

    assert.ok(
      Number.isInteger(q.correctAnswer) && q.correctAnswer >= 0 && q.correctAnswer <= 3,
      `${label}: invalid correctAnswer ${q.correctAnswer} at #${i + 1}`
    );
    assert.ok(q.explanation && q.explanation.trim().length >= 20, `${label}: missing detailed explanation at #${i + 1}`);
    assert.ok(q.sourceReference && q.sourceReference.trim().length >= 5, `${label}: missing sourceReference at #${i + 1}`);

    const qHash = computeNormalizedQuestionHash(q.question);
    assert.ok(!seenQHashes.has(qHash), `${label}: duplicate normalized question at #${i + 1}`);
    seenQHashes.add(qHash);

    for (let j = 0; j < i; j++) {
      const rev = isReverseQuestionPair(q.question, q.correctAnswerText, questions[j].question, questions[j].correctAnswerText);
      assert.strictEqual(rev, false, `${label}: reverse question pair detected between #${j + 1} and #${i + 1}`);
      const dup = checkQuestionDuplicate(q.question, [questions[j]], [], q.correctAnswerText, q.options);
      assert.strictEqual(dup.isDuplicate, false, `${label}: duplicate (${dup.reason}) between #${j + 1} and #${i + 1}`);
    }

    if (expectedProvider) {
      assert.strictEqual(
        q.aiProvider,
        expectedProvider,
        `${label}: strict provider isolation failed (expected ${expectedProvider}, got ${q.aiProvider})`
      );
    }
  }
}

function buildMockJson(slice: typeof PHYSICS_FACT_BANK) {
  return JSON.stringify({
    questions: slice.map((item) => ({
      question: `${item.q.replace(/\?$/, '')} (${TEST_TAG})?`,
      options: [...item.opts],
      correctAnswer: 0,
      explanation: item.exp,
      incorrectOptionReasons: {
        B: `${item.opts[1]} is incorrect for ${item.topic}.`,
        C: `${item.opts[2]} does not match ${item.topic}.`,
        D: `${item.opts[3]} is unrelated to ${item.topic}.`,
      },
      syllabusReference: `Std 10 Science • Unit 1 • ${item.topic}`,
      topic: item.topic,
      sourcePage: item.page,
      difficulty: 'Moderate',
      questionType: 'Conceptual',
    })),
  });
}

async function runPartADeterministicTests() {
  console.log('\n====================================================================');
  console.log('PART A: DETERMINISTIC RECOVERY, CHECKPOINT & ISOLATION TESTS');
  console.log('====================================================================');

  const geminiInstance = AIProviderFactory.getProvider('gemini') as GeminiProviderService;
  const origGeminiMeta = geminiInstance.generateTextWithMetadata.bind(geminiInstance);
  const origServiceMeta = GeminiService.generateTextWithMetadata.bind(GeminiService);
  const origNemotronJson = NemotronService.generateJson.bind(NemotronService);
  const origNemotronMeta = NemotronService.getLastExecutionMeta.bind(NemotronService);

  // Track cross-provider calls to assert 100% provider isolation
  let geminiCallCounter = 0;
  let nemotronCallCounter = 0;

  try {
    // ------------------------------------------------------------------
    // A1. Gemini: Timeout + Invalid JSON + Halving Batch Size -> Exact 20
    // ------------------------------------------------------------------
    let gemStage = 0;
    const gemProgressEvents: McqBatchProgressInfo[] = [];
    const gemCheckpoints: number[] = [];

    const mockGemTimeoutAndRepair = async (_prompt: string) => {
      geminiCallCounter++;
      gemStage++;
      if (gemStage === 1) {
        // Simulate 504 timeout on 20-MCQ batch -> must halve batchSize to 10 and retry!
        const err: any = new Error('Google Gemini API request timed out after 90000ms on model "gemini-3.5-flash"');
        err.statusCode = 504;
        err.errorType = 'GEMINI_TIMEOUT';
        throw err;
      }
      if (gemStage === 2) {
        // Return first 10 valid MCQs -> triggers Batch 1 checkpoint
        return {
          text: buildMockJson(PHYSICS_FACT_BANK.slice(0, 10)),
          metadata: {
            modelName: 'gemini-3.5-flash',
            httpStatus: 200,
            finishReason: 'STOP',
            blockReason: null,
            candidateCount: 1,
            tokenUsage: null,
            durationMs: 1200,
            rawLength: 1000,
          },
        };
      }
      if (gemStage === 3) {
        // Simulate invalid JSON response on Batch 2 -> must recover without losing Batch 1!
        return {
          text: '{ "questions": [ { "question": broken_unquoted_json',
          metadata: {
            modelName: 'gemini-3.5-flash',
            httpStatus: 200,
            finishReason: 'STOP',
            blockReason: null,
            candidateCount: 1,
            tokenUsage: null,
            durationMs: 600,
            rawLength: 40,
          },
        };
      }
      if (gemStage === 4) {
        // Return 5 MCQs after batchSize halved from 10 -> 5 (preserves Batch 1 10!)
        return {
          text: buildMockJson(PHYSICS_FACT_BANK.slice(10, 15)),
          metadata: {
            modelName: 'gemini-3.5-flash',
            httpStatus: 200,
            finishReason: 'STOP',
            blockReason: null,
            candidateCount: 1,
            tokenUsage: null,
            durationMs: 900,
            rawLength: 800,
          },
        };
      }
      // Return remaining 5 MCQs -> 20/20 complete!
      return {
        text: buildMockJson(PHYSICS_FACT_BANK.slice(15, 20)),
        metadata: {
          modelName: 'gemini-3.5-flash',
          httpStatus: 200,
          finishReason: 'STOP',
          blockReason: null,
          candidateCount: 1,
          tokenUsage: null,
          durationMs: 900,
          rawLength: 800,
        },
      };
    };

    (geminiInstance as any).generateTextWithMetadata = mockGemTimeoutAndRepair;
    (GeminiService as any).generateTextWithMetadata = mockGemTimeoutAndRepair;
    (NemotronService as any).generateJson = async () => {
      nemotronCallCounter++;
      throw new Error('ISOLATION BREACH: Nemotron called during Gemini execution');
    };

    const gemRes = await generateMcqs(
      {
        provider: 'gemini',
        category: 'group1',
        standard: 10,
        subject: 'Science',
        unitId: 1,
        lessonTitle: `Laws of Motion ${TEST_TAG}`,
        language: 'english',
        count: 20,
        subBatchSize: 20,
        difficulty: 'Mixed',
        textbookContent: SAMPLE_PHYSICS_TEXTBOOK,
      },
      undefined,
      {
        onBatchProgress: (info) => gemProgressEvents.push(info),
        onBatchCheckpoint: (items) => gemCheckpoints.push(items.length),
      }
    );

    assertValidMcqSet(gemRes.questions, 20, 'gemini', 'A1 Gemini Timeout+JSON Recovery');
    assert.strictEqual(nemotronCallCounter, 0, 'Nemotron must NEVER be called during Gemini run');
    assert.deepStrictEqual(gemCheckpoints, [10, 15, 20], 'Checkpoints must monotonically preserve completed batches (10 -> 15 -> 20)');
    assert.ok(gemProgressEvents.some((p) => p.apiStatus === 'retrying'), 'Progress events must report retrying state');
    console.log('✅ A1 PASSED: Gemini timeout + invalid JSON recovery reached exact 20/20 without losing checkpoints (0 Nemotron calls)');

    // ------------------------------------------------------------------
    // A2. Nemotron: Truncated Response Salvage + Partial Batch + Exact 10
    // ------------------------------------------------------------------
    geminiCallCounter = 0;
    nemotronCallCounter = 0;
    let nemStage = 0;

    // Reset Gemini mock to detect isolation breach
    const trapGemini = async () => {
      geminiCallCounter++;
      throw new Error('ISOLATION BREACH: Gemini called during Nemotron execution');
    };
    (geminiInstance as any).generateTextWithMetadata = trapGemini;
    (GeminiService as any).generateTextWithMetadata = trapGemini;

    (NemotronService as any).getLastExecutionMeta = () => ({
      provider: 'nemotron',
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
      requestId: 'req_nem_test',
      statusCode: 200,
      finishReason: 'stop',
      rawChars: 2400,
      latencyMs: 1100,
      retryCount: 0,
      usage: { promptTokens: 400, completionTokens: 600, totalTokens: 1000 },
      timestamp: new Date().toISOString(),
    });

    (NemotronService as any).generateJson = async () => {
      nemotronCallCounter++;
      nemStage++;
      if (nemStage === 1) {
        // Simulate partial yield + duplicate candidate + invalid candidate
        return {
          questions: [
            ...JSON.parse(buildMockJson(PHYSICS_FACT_BANK.slice(0, 6))).questions,
            // Intentional exact duplicate of item #1 (must be rejected)
            ...JSON.parse(buildMockJson(PHYSICS_FACT_BANK.slice(0, 1))).questions,
          ],
        };
      }
      if (nemStage === 2) {
        // Simulate transient rate limit 429 on missing 4
        const err: any = new Error('NVIDIA Nemotron rate limit reached (HTTP 429).');
        err.statusCode = 429;
        err.errorType = 'rate_limit';
        throw err;
      }
      // Call 3: deliver remaining 4 fresh items
      return JSON.parse(buildMockJson(PHYSICS_FACT_BANK.slice(6, 10)));
    };

    const nemCheckpoints: number[] = [];
    const nemRes = await generateMcqs(
      {
        provider: 'nemotron',
        category: 'group1',
        standard: 10,
        subject: 'Science',
        unitId: 1,
        lessonTitle: `Laws of Motion Nem ${TEST_TAG}`,
        language: 'english',
        count: 10,
        subBatchSize: 10,
        difficulty: 'Mixed',
        textbookContent: SAMPLE_PHYSICS_TEXTBOOK,
      },
      undefined,
      {
        onBatchCheckpoint: (items) => nemCheckpoints.push(items.length),
      }
    );

    assertValidMcqSet(nemRes.questions, 10, 'nemotron', 'A2 Nemotron Partial+429+Dedup Recovery');
    assert.strictEqual(geminiCallCounter, 0, 'Gemini must NEVER be called during Nemotron run');
    assert.ok(nemRes.duplicateCount >= 1, 'Intentional duplicate must be caught and counted');
    assert.deepStrictEqual(nemCheckpoints, [6, 10], 'Nemotron checkpoint must preserve first 6 and top up only 4 -> 10');
    console.log('✅ A2 PASSED: Nemotron partial batch + duplicate rejection + 429 retry reached exact 10/10 (0 Gemini calls)');

    // ------------------------------------------------------------------
    // A3. Nemotron Truncated-Output JSON Salvage Parser Verification
    // ------------------------------------------------------------------
    const validTwo = buildMockJson(PHYSICS_FACT_BANK.slice(0, 2));
    const truncatedRaw = '<think>Thinking about physics...</think>\n' + validTwo.slice(0, -2) + ', {"question": "Incomplete truncated';
    const salvaged = parseNemotronJsonResponse<any>(truncatedRaw);
    assert.ok(Array.isArray(salvaged) && salvaged.length === 2, `Expected truncated Nemotron array to salvage 2 complete objects, got ${JSON.stringify(salvaged)}`);
    console.log('✅ A3 PASSED: Nemotron <think> stripping + truncated array JSON salvage recovered 2 complete MCQs');

    // ------------------------------------------------------------------
    // A4. Checkpoint Resume & Atomic DB Rollback via Orchestrator
    // ------------------------------------------------------------------
    const preDbCountRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions`);
    const preDbCount = Number(preDbCountRes.rows[0].cnt);

    // 4a: Test DB failure rollback in Stage 10 -> 0 rows staged
    let rollbackHookCalled = false;
    const wfRollback = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        standard: 10,
        subject: 'Science',
        unitId: 1,
        lessonTitle: `Rollback Test ${TEST_TAG}`,
        language: 'english',
        questionCount: 4,
        difficulty: 'Mixed',
        provider: 'nemotron',
        customText: SAMPLE_PHYSICS_TEXTBOOK,
      },
      'ci-admin',
      {
        textbookReader: async () => ({
          textbookId: null,
          bookName: 'Samacheer Std 10 Science',
          content: SAMPLE_PHYSICS_TEXTBOOK,
          pages: [1, 2, 3, 4],
        }),
        mcqGenerator: async () =>
          JSON.parse(buildMockJson(PHYSICS_FACT_BANK.slice(0, 4))).questions.map((q: any, idx: number) => ({
            ...q,
            category: 'group1',
            standard: 10,
            subject: 'Science',
            unitId: 1,
            lessonTitle: `Rollback Test ${TEST_TAG}`,
            optionA: q.options[0],
            optionB: q.options[1],
            optionC: q.options[2],
            optionD: q.options[3],
            correctAnswerText: q.options[q.correctAnswer],
            language: 'english' as const,
            status: 'staging' as const,
            targetSystem: 'study_materials' as const,
            sourcePage: idx + 1,
          })),
        onBeforeStageInsert: async (idx) => {
          if (idx === 2) {
            rollbackHookCalled = true;
            throw new Error('Simulated PostgreSQL write failure on 3rd row');
          }
        },
      }
    );

    let rollbackSnap: WorkflowRunSnapshot | null = null;
    for (let t = 0; t < 40; t++) {
      await new Promise((r) => setTimeout(r, 200));
      rollbackSnap = await aiWorkflowOrchestratorService.getWorkflow(wfRollback.workflowId);
      if (rollbackSnap && ['failed', 'awaiting_approval'].includes(rollbackSnap.status)) break;
    }
    assert.strictEqual(rollbackHookCalled, true, 'DB failure hook must trigger');
    assert.strictEqual(rollbackSnap?.status, 'failed', 'Workflow must fail cleanly when DB insert fails');
    const postDbCountRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions`);
    assert.strictEqual(Number(postDbCountRes.rows[0].cnt), preDbCount, 'Atomic rollback must guarantee 0 partial rows inserted on DB failure');
    await pool.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = $1`, [wfRollback.workflowId]).catch(() => {});
    console.log('✅ A4 PASSED: Atomic DB transaction rollback committed 0 partial rows on simulated PostgreSQL failure');

    // 4b: Checkpoint Resume — start with initialAcceptedQuestions=2, generate only remaining 2 -> 4/4
    const initial2 = gemRes.questions.slice(0, 2);
    let resumeBatchRequestedCount = 0;
    (NemotronService as any).generateJson = async (prompt: string) => {
      const m = prompt.match(/Requested Question Count for this batch:\s*(\d+)/i);
      resumeBatchRequestedCount = m ? Number(m[1]) : 0;
      return JSON.parse(buildMockJson(PHYSICS_FACT_BANK.slice(10, 14)));
    };
    const resumed = await generateMcqs(
      {
        provider: 'nemotron',
        category: 'group1',
        standard: 10,
        subject: 'Science',
        unitId: 1,
        lessonTitle: `Resume Check ${TEST_TAG}`,
        language: 'english',
        count: 4,
        difficulty: 'Mixed',
        textbookContent: SAMPLE_PHYSICS_TEXTBOOK,
      },
      undefined,
      { initialAcceptedQuestions: initial2 }
    );
    assert.strictEqual(resumed.questions.length, 4, 'Resumed generation must complete exact 4/4');
    assert.strictEqual(resumeBatchRequestedCount, 2, 'Resumed generation must only request remaining 2 MCQs, never regenerating completed 2');
    assert.strictEqual(resumed.questions[0].question, initial2[0].question, 'First checkpointed question must be preserved');
    assert.strictEqual(resumed.questions[1].question, initial2[1].question, 'Second checkpointed question must be preserved');
    console.log('✅ A5 PASSED: Resume from checkpoint preserved completed 2 MCQs and generated only the remaining 2 -> 4/4');

    // 4c: Max 100 rejection check
    let rejected101 = false;
    try {
      await aiWorkflowOrchestratorService.startWorkflow(
        {
          category: 'group1',
          standard: 10,
          subject: 'Science',
          unitId: 1,
          lessonTitle: 'Over 100',
          language: 'english',
          questionCount: 101,
          difficulty: 'Mixed',
          provider: 'nemotron',
        },
        'ci-admin'
      );
    } catch (e: any) {
      rejected101 = String(e?.message || '').includes('100');
    }
    assert.strictEqual(rejected101, true, 'Must reject > 100 MCQs per request');
    console.log('✅ A6 PASSED: Maximum 100 MCQs per generation request strictly enforced');
  } finally {
    (geminiInstance as any).generateTextWithMetadata = origGeminiMeta;
    (GeminiService as any).generateTextWithMetadata = origServiceMeta;
    (NemotronService as any).generateJson = origNemotronJson;
    (NemotronService as any).getLastExecutionMeta = origNemotronMeta;
  }
}

async function loadRealTextbookContentSlice(): Promise<{ textbookId: number; textbookName: string; content: string; pages: number[] }> {
  // Fetch rich pages (pages 5..45) from Class 10 Science English TB#1655 (Physics + Optics + Thermal Physics)
  // so 100 distinct textbook facts are genuinely available in source content.
  const res = await pool.query(
    `SELECT tc.textbook_id, t.book_name, tc.page_number, tc.content
     FROM textbook_content tc
     JOIN textbooks t ON t.id = tc.textbook_id
     WHERE tc.textbook_id = 1655
       AND tc.page_number BETWEEN 5 AND 45
       AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 120
     ORDER BY tc.page_number ASC`
  );
  assert.ok(res.rows.length >= 20, `Expected >= 20 indexed pages in TB#1655, got ${res.rows.length}`);
  const pages = res.rows.map((r: any) => Number(r.page_number));
  const content = res.rows.map((r: any) => `[PDF Page ${r.page_number}]\n${String(r.content || '').trim()}`).join('\n\n');
  return {
    textbookId: 1655,
    textbookName: String(res.rows[0].book_name || 'Class 10 Science'),
    content,
    pages,
  };
}

async function runLiveMatrix(providers: Array<'gemini' | 'nemotron'>, counts: number[]) {
  console.log('\n====================================================================');
  console.log(`PART B: LIVE INDEPENDENT VERIFICATION (${providers.join(', ')} | counts=${counts.join(',')})`);
  console.log('====================================================================');

  const tb = await loadRealTextbookContentSlice();
  console.log(`Loaded live indexed textbook TB#${tb.textbookId} ("${tb.textbookName}"): ${tb.pages.length} pages, ${tb.content.length.toLocaleString()} chars`);

  const resultsTable: Array<{
    provider: string;
    requested: number;
    generated: number;
    valid: number;
    unique: number;
    attempts: number;
    duplicatesRejected: number;
    durationSec: string;
    status: string;
  }> = [];

  for (const prov of providers) {
    console.log(`\n--- Testing Provider Independently: ${prov.toUpperCase()} ---`);
    for (const count of counts) {
      const start = Date.now();
      const lessonTag = `Class 10 Physics ${prov} ${count}Q ${TEST_TAG}`;
      console.log(`\n[${prov.toUpperCase()}] Starting live generation: ${count} MCQs...`);

      const res = await generateMcqs(
        {
          provider: prov,
          category: 'group1',
          standard: 10,
          subject: 'Science',
          unitId: 1,
          unitTitle: 'Laws of Motion and Optics',
          lessonTitle: lessonTag,
          topic: 'Laws of Motion, Gravitation, Optics, and Thermal Physics',
          language: 'english',
          count,
          difficulty: 'Mixed',
          textbookId: tb.textbookId,
          textbookName: tb.textbookName,
          sourcePages: tb.pages,
          textbookContent: tb.content,
        },
        undefined,
        {
          onBatchProgress: (p) => {
            if (p.apiStatus === 'received' || p.apiStatus === 'failed' || p.apiStatus === 'retrying') {
              console.log(
                `  [${prov.toUpperCase()} ${count}Q] ${p.milestone} | model=${p.modelUsed || '-'} | batches=${p.completedBatches ?? 0}/${p.totalBatches}`
              );
            }
          },
        }
      );

      assertValidMcqSet(res.questions, count, prov, `LIVE ${prov.toUpperCase()} ${count}Q`);
      assert.strictEqual(res.shortfallCount, 0, `${prov.toUpperCase()} ${count}Q shortfall must be 0`);
      assert.strictEqual(res.completedTarget, true, `${prov.toUpperCase()} ${count}Q completedTarget must be true`);

      const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
      resultsTable.push({
        provider: prov,
        requested: count,
        generated: res.generatedCount,
        valid: res.questions.length,
        unique: res.questions.length,
        attempts: res.attemptsUsed || 0,
        duplicatesRejected: res.duplicateCount,
        durationSec: `${elapsedSec}s`,
        status: 'PASS',
      });
      console.log(
        `✅ [${prov.toUpperCase()} ${count}Q] PASSED: ${res.questions.length}/${count} valid unique sequential MCQs in ${elapsedSec}s (attempts=${res.attemptsUsed}, dupRejected=${res.duplicateCount}, avgScore=${res.qualityReport.averageScore})`
      );
    }
  }

  console.log('\n=== LIVE MATRIX SUMMARY ===');
  console.table(resultsTable);
}

async function main() {
  const args = process.argv.slice(2);
  const unitOnly = args.includes('--unit-only');
  const provArg = args.find((a) => a.startsWith('--provider='))?.split('=')[1];
  const countsArg = args.find((a) => a.startsWith('--counts='))?.split('=')[1];

  const providers: Array<'gemini' | 'nemotron'> =
    provArg === 'gemini' || provArg === 'nemotron' ? [provArg] : ['gemini', 'nemotron'];
  const counts = countsArg
    ? countsArg.split(',').map((n) => Number(n.trim())).filter((n) => Number.isInteger(n) && n > 0 && n <= 100)
    : [10, 20, 50, 80, 100];

  try {
    await runPartADeterministicTests();
    if (!unitOnly) {
      await runLiveMatrix(providers, counts);
    }
    console.log('\n🎉 ALL EXACT-COUNT & RECOVERY TESTS PASSED!');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
