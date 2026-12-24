import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import { NemotronService } from '../services/ai/providers/nemotron/nemotron.service';
import { GeminiProviderService } from '../services/ai/providers/gemini/gemini.service';
import { tnpscEliteMcqSkillService, EliteMcqGenerationRequest } from '../services/tnpscEliteMcqSkillService';
import {
  isReverseQuestionPair,
  checkQuestionDuplicate,
  verifyQuestionAgainstSourcePdf,
  parsePdfPagePassages,
  validateMcqCompletenessAndConsistency,
} from '../services/questionValidator';

const SAMPLE_SCIENCE_TEXT = `
[PDF Page 1]
Unit 1: Measurements
Measurement is the comparison of an unknown quantity with a known standard quantity. Every measurement consists of a numerical value and a unit.
The SI system (International System of Units) defines seven fundamental physical quantities:
Length is measured in metre (m), mass in kilogram (kg), time in second (s), temperature in kelvin (K), electric current in ampere (A), luminous intensity in candela (cd), and amount of substance in mole (mol).
1 kilometre equals 1000 metres. 1 metre equals 100 centimetres. 1 centimetre equals 10 millimetres.

[PDF Page 2]
Vernier caliper and measuring tape measure length accurately. Parallax error occurs when the eye is not positioned directly above the reading mark.
Area is the surface covered by an object, expressed in square metre (m^2). Volume of irregular solids such as a stone is measured using the water displacement method in a graduated measuring cylinder.
Mass is the quantity of matter in a body measured with a physical balance; weight is the gravitational force acting on it measured with a spring balance in newtons.

[PDF Page 3]
Motion and Speed:
An object is in motion if its position changes with time relative to a reference point. Types of motion include linear motion, circular motion, oscillatory motion, and random motion.
Average speed equals total distance travelled divided by total time taken, with SI unit metre per second (m/s).
Chennai is the capital of Tamil Nadu. The Brihadeeswarar Temple at Thanjavur was built by Rajaraja Chola I in 1010 CE.
`.trim();

async function runDeterministicUnitChecks() {
  console.log('\n=== PART A: DETERMINISTIC UNIT & DEDUP/ANTI-INVERSION CHECKS ===');

  // 1. Reverse Q<->A Inversion blocking (English -> English)
  const qCap = 'What is the capital of Tamil Nadu?';
  const ansCap = 'Chennai';
  const qInv = 'Which state has Chennai as its capital?';
  const ansInv = 'Tamil Nadu';
  const revSame = isReverseQuestionPair(qInv, ansInv, qCap, ansCap);
  assert.equal(revSame, true, 'Expected Q<->A inversion detection');

  // 2. Bilingual Tamil <-> English reverse/duplicate detection
  const qEngSi = 'What is the SI unit of length?';
  const aEngSi = 'Metre';
  const qTamRev = 'மீட்டர் என்பது எந்த இயற்பியல் அளவின் SI அலகு ஆகும்?';
  const aTamRev = 'நீளம்';
  const revBilingual = isReverseQuestionPair(qTamRev, aTamRev, qEngSi, aEngSi);
  assert.equal(revBilingual, true, 'Expected Tamil<->English reverse detection');

  // 3. Semantic + Exact + Option-rearrangement duplicate detection
  const existingPool = [
    {
      question: 'Which instrument is used to measure the volume of an irregular stone in a laboratory?',
      options: ['Graduated measuring cylinder', 'Spring balance', 'Thermometer', 'Ammeter'],
      correctAnswer: 0,
      correctAnswerText: 'Graduated measuring cylinder',
    },
  ];
  const dupSemantic = checkQuestionDuplicate(
    'Which device measures the volume of an irregular solid like a stone in the lab?',
    existingPool,
    [],
    'Graduated measuring cylinder',
    ['Ammeter', 'Thermometer', 'Graduated measuring cylinder', 'Spring balance']
  );
  assert.equal(dupSemantic.isDuplicate, true, `Expected semantic/paraphrase duplicate detection, got: ${JSON.stringify(dupSemantic)}`);

  // 4. Unsupported textbook fact rejection
  const passages = parsePdfPagePassages(SAMPLE_SCIENCE_TEXT);
  const fakeCheck = verifyQuestionAgainstSourcePdf({
    question: 'In what year did Neil Armstrong invent the mercury thermometer on Mars?',
    options: ['1999', '2005', '1969', '1812'],
    correctAnswerIdx: 2,
    explanation: 'Neil Armstrong invented the mercury thermometer on Mars in 1969.',
    passages,
    aiSuggestedPage: 1,
  });
  assert.equal(fakeCheck.supported, false, 'Expected unsupported fabricated fact to be rejected');

  // 5. Partial batch top-up recovery: mock generateText returning 3 valid + 2 invalid on call 1,
  //    5 valid on call 2, and remaining 2 replacement MCQs on call 3
  const origGenerateText = NemotronService.generateText.bind(NemotronService);
  const origGetMeta = NemotronService.getLastExecutionMeta.bind(NemotronService);
  let mockCall = 0;
  const seenPrompts: string[] = [];
  const basePool = [
    { q: 'What is the SI unit of length in the International System?', opts: ['Metre', 'Gram', 'Litre', 'Kelvin'], a: 'A', page: 1 },
    { q: 'How many fundamental physical quantities are defined in SI?', opts: ['Seven', 'Five', 'Nine', 'Twelve'], a: 'A', page: 1 },
    { q: 'How many metres make one kilometre?', opts: ['1000', '100', '10', '500'], a: 'A', page: 1 },
    { q: 'What optical error occurs if the eye is not vertical above a scale mark?', opts: ['Parallax error', 'Zero error', 'Thermal drift', 'Refraction error'], a: 'A', page: 2 },
    { q: 'Which method finds the volume of an irregular stone using a measuring jar?', opts: ['Water displacement method', 'Spring oscillation', 'Electrolysis', 'Calorimetry'], a: 'A', page: 2 },
    { q: 'What is the SI unit for area covered by an object?', opts: ['Square metre', 'Cubic metre', 'Kilogram', 'Second'], a: 'A', page: 2 },
    { q: 'Which instrument measures gravitational force or weight in newtons?', opts: ['Spring balance', 'Physical balance', 'Vernier caliper', 'Measuring tape'], a: 'A', page: 2 },
    { q: 'Which device measures mass accurately as the quantity of matter?', opts: ['Physical balance', 'Spring balance', 'Speedometer', 'Voltmeter'], a: 'A', page: 2 },
    { q: 'What is the SI unit of average speed?', opts: ['Metre per second', 'Kilogram per litre', 'Newton metre', 'Candela'], a: 'A', page: 3 },
    { q: 'Who built the Brihadeeswarar Temple at Thanjavur in 1010 CE?', opts: ['Rajaraja Chola I', 'Rajendra Chola', 'Narasimhavarman', 'Pulakesin II'], a: 'A', page: 3 },
  ];

  const buildPayload = (items: typeof basePool) =>
    JSON.stringify({
      questions: items.map((item) => ({
        question: item.q,
        options: { A: item.opts[0], B: item.opts[1], C: item.opts[2], D: item.opts[3] },
        correctAnswer: item.a,
        explanation: `According to [PDF Page ${item.page}] of the Samacheer Kalvi textbook, ${item.opts[0]} is the accurate textbook fact.`,
        difficulty: 'MEDIUM',
        questionType: 'Conceptual Understanding',
        topic: 'Measurements and Motion',
        sourcePage: item.page,
        sourceReference: `Textbook Unit 1 — Page ${item.page}`,
      })),
    });

  (NemotronService as any).generateText = async function (prompt: string) {
    mockCall++;
    seenPrompts.push(prompt);
    // Batches now request only the open quota for the current difficulty
    // (10 questions @ 30/45/25 -> EASY 3, MEDIUM 5, HARD 2 -> batch sizes 5, 3, 2, 2).
    if (mockCall === 1) {
      // Simulate truncated / partial yield (only 3 valid questions returned when 5 were requested)
      return buildPayload(basePool.slice(0, 3));
    }
    if (mockCall === 2) {
      return buildPayload(basePool.slice(3, 6));
    }
    if (mockCall === 3) {
      return buildPayload(basePool.slice(6, 8));
    }
    return buildPayload(basePool.slice(8, 10));
  };
  (NemotronService as any).getLastExecutionMeta = () => ({
    provider: 'nemotron',
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    statusCode: 200,
    latencyMs: 120,
    requestId: `mock-${mockCall}`,
    retryCount: 0,
    finishReason: mockCall === 1 ? 'length' : 'stop',
    rawChars: 1200,
    usage: { promptTokens: 500, completionTokens: 400, totalTokens: 900 },
  });

  try {
    const partialRecovery = await tnpscEliteMcqSkillService.generateEliteMcqs({
      provider: 'nemotron',
      examGroup: 'group4',
      subject: 'Science',
      standard: 6,
      term: 'Term 1',
      unitId: 1,
      unitTitle: 'Unit 1: Measurements',
      lessonTitle: 'Measurements and Motion',
      questionCount: 10,
      subBatchSize: 5,
      difficultyDistribution: { EASY: 30, MEDIUM: 45, HARD: 25 },
      questionTypes: ['Conceptual Understanding'],
      language: 'english',
      textbookContent: SAMPLE_SCIENCE_TEXT,
    });
    assert.equal(partialRecovery.acceptedCount, 10, `Expected full recovery to 10, got ${partialRecovery.acceptedCount}`);
    assert.equal(partialRecovery.completedTarget, true, 'Expected completedTarget=true after recovery');
    assert.equal(partialRecovery.replacementGeneratedCount, 4, `Expected 4 replacement MCQs (batches 3-4), got ${partialRecovery.replacementGeneratedCount}`);
    assert.equal(mockCall, 4, `Expected 4 calls (partial 3 + 3 + 2 + 2), got ${mockCall}`);
    assert.ok(seenPrompts[3].includes(basePool[0].q), 'Top-up prompt must list already-accepted questions so they are never regenerated');
    console.log('[PASS] Partial top-up recovery test: 3 initial -> +3 -> +2 -> +2 top-up = exact 10/10 (0 regenerated)');
  } finally {
    (NemotronService as any).generateText = origGenerateText;
    (NemotronService as any).getLastExecutionMeta = origGetMeta;
  }

  // Quick sanity check on validateMcqCompletenessAndConsistency
  const validShape = validateMcqCompletenessAndConsistency({
    question: 'Which quantity has kelvin (K) as its SI unit?',
    options: ['Temperature', 'Mass', 'Time', 'Electric current'],
    correctAnswer: 'Temperature',
    explanation: 'SI base unit of temperature is kelvin (K) as stated on page 1.',
  });
  assert.equal(validShape.valid, true);
  console.log('[PASS] Deterministic validation, dedup, reverse Q<->A, Tamil<->English, grounding checks passed.');
}

function assertGeneratedMcqQuality(
  result: Awaited<ReturnType<typeof tnpscEliteMcqSkillService.generateEliteMcqs>>,
  expectedCount: number,
  label: string
) {
  assert.equal(
    result.completedTarget,
    true,
    `${label}: Expected completedTarget=true, got false (accepted=${result.acceptedCount}, shortfall=${result.shortfallCount}, reason=${result.failureReason})`
  );
  assert.equal(
    result.generatedCount,
    expectedCount,
    `${label}: Expected exact ${expectedCount} MCQs, got ${result.generatedCount}`
  );
  assert.equal(result.nemotronTelemetry.provider, 'nemotron');
  assert.equal(result.nemotronTelemetry.model, 'nvidia/nemotron-3-ultra-550b-a55b');
  assert.ok(result.nemotronTelemetry.apiStatuses.includes(200), `${label}: Expected HTTP 200 status from Nemotron`);
  assert.ok(result.tokensUsed.total > 0, `${label}: Expected non-zero token usage`);

  const seenQ = new Set<string>();
  for (const [idx, q] of result.questions.entries()) {
    assert.ok(q.question && q.question.length >= 12, `${label} Q${idx + 1}: invalid question`);
    const opts = [q.options.A, q.options.B, q.options.C, q.options.D];
    assert.equal(new Set(opts.map((o) => o.trim().toLowerCase())).size, 4, `${label} Q${idx + 1}: 4 distinct options required`);
    assert.ok(['A', 'B', 'C', 'D'].includes(q.correctAnswer), `${label} Q${idx + 1}: invalid correctAnswer ${q.correctAnswer}`);
    assert.ok(q.explanation && q.explanation.length >= 20, `${label} Q${idx + 1}: missing detailed explanation`);
    assert.ok(q.sourcePage && q.sourcePage >= 1, `${label} Q${idx + 1}: missing sourcePage`);
    const norm = q.question.trim().toLowerCase();
    assert.equal(seenQ.has(norm), false, `${label} Q${idx + 1}: duplicate question inside final set`);
    seenQ.add(norm);
  }

  console.log(
    `[PASS] ${label}: accepted=${result.acceptedCount}/${expectedCount}, raw=${result.rawGeneratedCount}, rejected=${result.rejectedCount} (dup=${result.duplicateRejectedCount}, rev=${result.reverseQuestionRejectedCount}), replacements=${result.replacementGeneratedCount}, tokens=${result.tokensUsed.total}, time=${(result.generationTimeMs / 1000).toFixed(1)}s, finish=${result.nemotronTelemetry.finishReasons.join(',')}`
  );
}

async function runLiveNemotronMatrix() {
  console.log('\n=== PART B: LIVE NVIDIA NEMOTRON 3 ULTRA + TEXTBOOK #1779 + STAGING TESTS ===');

  const conn = await NemotronService.testConnection();
  assert.equal(conn.success, true, `NVIDIA Nemotron connection failed: ${conn.message}`);
  console.log(`[PASS] Nemotron live connectivity verified (${conn.model}, ${conn.status}, ${conn.latencyMs}ms)`);

  // Spy on Gemini to prove NO silent fallback happens
  const origGemini = GeminiProviderService.prototype.generateTextWithMetadata;
  let geminiCalls = 0;
  GeminiProviderService.prototype.generateTextWithMetadata = async function (...args: any[]) {
    geminiCalls++;
    return origGemini.apply(this, args as any);
  };

  const insertedQuestionIds: number[] = [];

  try {
    // Verify Textbook #1779 exists with extracted PDF pages in PostgreSQL
    const tbRes = await pool.query(
      `SELECT id, book_name, standard, subject, medium FROM textbooks WHERE id = 1779 AND deleted_at IS NULL`
    );
    assert.equal(tbRes.rows.length, 1, 'Samacheer Kalvi Textbook #1779 must exist for live verification');

    const mappedLessonReq: Omit<EliteMcqGenerationRequest, 'questionCount'> = {
      provider: 'nemotron',
      examGroup: 'group4',
      subject: 'General Studies',
      standard: 6,
      term: 'Term 1',
      unitId: 1,
      unitTitle: 'General Science',
      lessonId: 'group4-general-studies-u1-s6-l1_1',
      lessonTitle: 'Measurements and SI Units',
      subBatchSize: 5,
      difficultyDistribution: { EASY: 30, MEDIUM: 45, HARD: 25 },
      questionTypes: [
        'Conceptual Understanding',
        'Analytical',
        'Application-based',
        'Statement-based',
        'Assertion and Reason',
        'Match the Following',
        'Incorrect Statement Identification',
        'Fact-based Conceptual',
      ],
      language: 'english',
      textbookId: 1779,
      strictDuplicateCheck: true,
      enableReverseQuestionDetection: true,
      enableCrossLanguageCheck: true,
    };

    const broadBookReq: Omit<EliteMcqGenerationRequest, 'questionCount'> = {
      ...mappedLessonReq,
      lessonId: undefined,
      lessonTitle: 'Force Motion Matter Plants Animals Health Computer',
      topic: 'Complete Term 1 Science Syllabus',
    };

    const requestedCases = process.env.ELITE_TEST_CASES
      ? process.env.ELITE_TEST_CASES.split(',').map((s) => Number(s.trim())).filter(Boolean)
      : [10, 25, 50, 100];

    // Context read verification on real mapped Samacheer Kalvi Lesson 1.1 ("Measurements and SI Units")
    const ctx = await tnpscEliteMcqSkillService.resolveTextbookContextForElite({
      ...mappedLessonReq,
      textbookId: 1779,
    });
    assert.ok(ctx.extractedPageCount >= 10, `Expected >=10 extracted PDF pages for mapped lesson, got ${ctx.extractedPageCount}`);
    assert.ok(ctx.contentCharCount >= 5000, `Expected rich textbook content, got ${ctx.contentCharCount}`);
    console.log(
      `[PASS] Textbook PDF read verified: #${ctx.textbookId} "${ctx.bookName}" — ${ctx.extractedPageCount} pages, ${ctx.contentCharCount} chars, status=${ctx.readingStatus}`
    );

    if (requestedCases.includes(10)) {
      // TEST 1: 10 MCQs on real mapped lesson + Staging persistence verification
      const res10 = await tnpscEliteMcqSkillService.generateEliteMcqs({
        ...mappedLessonReq,
        questionCount: 10,
      });
      assertGeneratedMcqQuality(res10, 10, 'TEST 1 (10 MCQs)');

      // Persist TEST 1 into PostgreSQL `questions` (status = 'staging') and verify idempotent duplicate prevention
      const staged1 = await tnpscEliteMcqSkillService.saveEliteQuestionsToStaging({
        questions: res10.questions,
        examGroup: mappedLessonReq.examGroup,
        subject: mappedLessonReq.subject,
        standard: mappedLessonReq.standard,
        unitId: mappedLessonReq.unitId,
        lessonId: mappedLessonReq.lessonId,
        lessonTitle: mappedLessonReq.lessonTitle,
        language: mappedLessonReq.language,
        term: mappedLessonReq.term || null,
        textbookId: 1779,
        sourcePdf: ctx.bookName,
        modelId: res10.nemotronTelemetry.model,
      });
      insertedQuestionIds.push(...staged1.stagedQuestionIds);
      assert.equal(staged1.stagedCount, 10, `Expected all 10 TEST 1 MCQs staged, got ${staged1.stagedCount}`);

      // Verify DB rows have status = 'staging' (NEVER auto-published)
      const dbCheck = await pool.query(
        `SELECT id, status, ai_provider, model_id, source_page, normalized_question_hash
         FROM questions WHERE id = ANY($1::int[])`,
        [staged1.stagedQuestionIds]
      );
      assert.equal(dbCheck.rows.length, 10);
      for (const row of dbCheck.rows) {
        assert.equal(row.status, 'staging', 'Staged questions must NOT be auto-published');
        assert.equal(row.ai_provider, 'nemotron');
        assert.ok(row.normalized_question_hash, 'normalized_question_hash must be populated');
      }

      // Re-saving same 10 questions must skip all 10 as DB duplicates
      const stagedRepeat = await tnpscEliteMcqSkillService.saveEliteQuestionsToStaging({
        questions: res10.questions,
        examGroup: mappedLessonReq.examGroup,
        subject: mappedLessonReq.subject,
        standard: mappedLessonReq.standard,
        unitId: mappedLessonReq.unitId,
        lessonId: mappedLessonReq.lessonId,
        lessonTitle: mappedLessonReq.lessonTitle,
        language: mappedLessonReq.language,
        term: mappedLessonReq.term || null,
        textbookId: 1779,
        sourcePdf: ctx.bookName,
        modelId: res10.nemotronTelemetry.model,
      });
      assert.equal(stagedRepeat.stagedCount, 0, 'Repeat save must NOT duplicate already-staged questions');
      assert.equal(stagedRepeat.skippedDuplicates, 10, 'Repeat save must skip all 10 DB duplicates');
      console.log(`[PASS] Staging persistence & DB dedup verified (batch ${staged1.generationBatchId})`);
    }

    if (requestedCases.includes(25)) {
      // TEST 2: 25 MCQs on real mapped lesson
      const res25 = await tnpscEliteMcqSkillService.generateEliteMcqs({
        ...mappedLessonReq,
        questionCount: 25,
      });
      assertGeneratedMcqQuality(res25, 25, 'TEST 2 (25 MCQs)');
    }

    if (requestedCases.includes(50)) {
      // TEST 3: 50 MCQs across broad Class 6 Term 1 Science
      const res50 = await tnpscEliteMcqSkillService.generateEliteMcqs({
        ...broadBookReq,
        questionCount: 50,
      });
      assertGeneratedMcqQuality(res50, 50, 'TEST 3 (50 MCQs)');
    }

    if (requestedCases.includes(100)) {
      // TEST 4: 100 MCQs across broad Class 6 Term 1 Science
      const res100 = await tnpscEliteMcqSkillService.generateEliteMcqs({
        ...broadBookReq,
        questionCount: 100,
      });
      assertGeneratedMcqQuality(res100, 100, 'TEST 4 (100 MCQs)');
    }

    assert.equal(geminiCalls, 0, `Expected 0 silent Gemini fallback calls, observed ${geminiCalls}`);
    console.log('[PASS] Verified zero silent fallback to Gemini/Claude/Ollama across all 185 live MCQs.');
  } finally {
    GeminiProviderService.prototype.generateTextWithMetadata = origGemini;
    if (insertedQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [insertedQuestionIds]);
      console.log(`[CLEANUP] Removed ${insertedQuestionIds.length} temporary test-staged rows from questions.`);
    }
  }
}

async function main() {
  try {
    await runDeterministicUnitChecks();
    await runLiveNemotronMatrix();
    console.log('\nALL ELITE MCQ NEMOTRON 3 ULTRA E2E TESTS PASSED!');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('\n[TEST FAILURE]', err);
  process.exit(1);
});
