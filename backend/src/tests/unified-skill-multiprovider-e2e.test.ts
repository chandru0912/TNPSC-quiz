import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import {
  tnpscEliteMcqSkillService,
  EliteMcqGenerationRequest,
  UNIFIED_SKILL_NAME,
  UNIFIED_SKILL_VERSION,
} from '../services/tnpscEliteMcqSkillService';
import {
  analyzeLessonIntelligence,
  evaluateMcqQualityWeighted,
  extractBookBackQuestions,
} from '../services/tnpscQuestionIntelligenceService';
import {
  checkQuestionDuplicate,
  isReverseQuestionPair,
} from '../services/questionValidator';
import { AIProviderFactory } from '../services/ai/ai-provider.factory';
import { AIProviderName } from '../services/ai/ai-provider.interface';

async function runUnifiedSkillMultiProviderTests() {
  console.log('========================================================================');
  console.log(`${UNIFIED_SKILL_NAME} (${UNIFIED_SKILL_VERSION}) — E2E VERIFICATION`);
  console.log('========================================================================');

  // 1. Verify Skill Status & Unified Multi-Provider Support
  const status = await tnpscEliteMcqSkillService.getStatus();
  assert.equal(status.skillName, UNIFIED_SKILL_NAME);
  assert.equal(status.skillVersion, UNIFIED_SKILL_VERSION);
  assert.equal(status.enabled, true);
  assert.ok(status.supportedProviders.length >= 5, 'Must list Nemotron, Gemini, OpenAI, Ollama & Claude');
  console.log(
    '[Status] Supported Providers:',
    status.supportedProviders.map((p) => `${p.provider}(cfg=${p.configured},conn=${p.connected},model=${p.model})`).join(', ')
  );

  // 2. Phase 15 Reference Case Textbook Context + Phase 2/3/4 Intelligence Check:
  //    Group 1 | Std 10 | General Studies | Unit 1 | Laws of Motion and Momentum | English
  const ctx = await tnpscEliteMcqSkillService.resolveTextbookContextForElite({
    examGroup: 'group1',
    subject: 'General Studies',
    standard: 10,
    unitId: 1,
    unitTitle: 'General Science',
    lessonTitle: 'Laws of Motion and Momentum',
    language: 'english',
  });
  assert.equal(ctx.textbookId, 1655, `Expected Class 10 Science TB#1655, got #${ctx.textbookId}`);
  assert.ok(ctx.sourcePages.length >= 10, `Expected >= 10 extracted pages, got ${ctx.sourcePages.length}`);
  assert.ok(ctx.intelligenceSummary, 'Textbook context must include intelligenceSummary');
  assert.ok(
    (ctx.intelligenceSummary?.importantConceptCount || 0) >= 8,
    `Expected >= 8 ranked concepts, got ${ctx.intelligenceSummary?.importantConceptCount}`
  );
  assert.ok(
    (ctx.intelligenceSummary?.bookBackQuestionCount || 0) >= 5,
    `Expected >= 5 extracted book-back exercises from TB#1655 p21-22, got ${ctx.intelligenceSummary?.bookBackQuestionCount}`
  );
  console.log(
    `[Intelligence TB#1655] Book="${ctx.bookName}", pages=${ctx.sourcePages[0]}-${ctx.sourcePages[ctx.sourcePages.length - 1]}, concepts=${ctx.intelligenceSummary?.importantConceptCount}, bookBack=${ctx.intelligenceSummary?.bookBackQuestionCount} (pages ${ctx.intelligenceSummary?.bookBackPages.join(',')})`
  );

  // Also test Book-Back extraction & Important Concept analysis directly
  const intel = await analyzeLessonIntelligence({
    textbookContent: ctx.content,
    sourcePages: ctx.sourcePages,
    subject: 'General Studies',
    standard: 10,
    unitTitle: 'General Science',
    lessonTitle: 'Laws of Motion and Momentum',
    examGroup: 'group1',
  });
  console.log('[Importance Breakdown]', intel.importanceCounts);
  assert.ok(intel.bookBackQuestions.length >= 5);
  assert.equal(
    intel.bookBackQuestions.every((b) => typeof b.needsAnswerVerification === 'boolean' && b.sourcePage > 0 && b.bookBackReference.length > 5),
    true
  );

  // 3. Deterministic Reverse Question, Explanation-Flip & Weighted Quality Rubric Checks
  assert.equal(
    isReverseQuestionPair(
      'Which state has Chennai as its capital?',
      'Tamil Nadu',
      'What is the capital of Tamil Nadu?',
      'Chennai'
    ),
    true,
    'Must block classic Q<->A inversion'
  );
  const explanationFlip = checkQuestionDuplicate(
    'Which tendency of a body resists any change in its state of rest or uniform motion?',
    [
      {
        question: 'What property causes a body to resist changes in its state of rest or linear motion?',
        options: ['Inertia', 'Momentum', 'Impulse', 'Torque'],
        correctAnswer: 0,
        correctAnswerText: 'Inertia',
      },
    ],
    [],
    'Inertia'
  );
  assert.equal(explanationFlip.isDuplicate, true, 'Must reject paraphrased/explanation-flipped same fact');

  // Quality rubric >= 85 vs mandatory gate override check
  const highScoreFactualFail = evaluateMcqQualityWeighted({
    question: 'Which physical law defines force as the rate of change of momentum?',
    options: ["Newton's First Law", "Newton's Second Law", "Newton's Third Law", 'Kepler Law'],
    correctAnswerIdx: 1,
    explanation: 'Newton second law defines force as proportional to the rate of change of linear momentum in the direction of force.',
    questionType: 'Analytical',
    topic: 'Laws of Motion',
    lessonTitle: 'Laws of Motion and Momentum',
    sourcePage: 12,
    factualVerified: false, // Mandatory check FAILED
    answerVerified: true,
    duplicateFree: true,
    sourceTraceable: true,
    minimumThreshold: 85,
  });
  assert.equal(highScoreFactualFail.overallPassed, false, 'Failed factual verification must NEVER be overridden');

  const validHighQuality = evaluateMcqQualityWeighted({
    question: 'Why does a passenger standing inside a moving bus fall forward when sudden brakes are applied?',
    options: [
      'Inertia of motion keeps the upper body moving forward while the feet stop with the bus',
      'Inertia of rest pushes the passenger backwards relative to the Earth',
      'Gravitational acceleration decreases instantaneously during braking',
      'Impulse of the engine pushes the floor forward',
    ],
    correctAnswerIdx: 0,
    explanation:
      'According to Newton first law (Inertia of Motion), the lower part of the body stops with the bus while the upper body continues moving forward due to inertia, unlike the other incorrect options.',
    questionType: 'Analytical',
    topic: 'Inertia',
    lessonTitle: 'Laws of Motion and Momentum',
    sourcePage: 10,
    factualVerified: true,
    answerVerified: true,
    duplicateFree: true,
    sourceTraceable: true,
    minimumThreshold: 85,
  });
  assert.ok(validHighQuality.totalScore >= 85, `Expected >= 85 for valid analytical MCQ, got ${validHighQuality.totalScore}`);
  assert.equal(validHighQuality.overallPassed, true);
  console.log(`[Quality Rubric] Verified score=${validHighQuality.totalScore}/100, factualFailBlocked=true`);

  // 4. Phase 15 LIVE Multi-Provider Comparison (Group 1 | Std 10 | GS | Unit 1 | Laws of Motion and Momentum | English | 20 MCQs)
  //    Tests every configured & reachable provider WITHOUT silent fallback and WITHOUT staging pollution (autoStage: false).
  const candidateProviders: AIProviderName[] = ['nemotron', 'gemini', 'ollama', 'openai', 'claude'];
  const comparisonRows: Array<Record<string, any>> = [];

  for (const provName of candidateProviders) {
    const adapter = AIProviderFactory.getProvider(provName);
    const st: any = await adapter.getStatus();
    if (!st.configured || (provName === 'ollama' && !st.connected) || (provName === 'claude' && !st.connected)) {
      console.log(`  [SKIP LIVE] Provider=${provName} (configured=${st.configured}, connected=${st.connected}) — not silently falling back.`);
      comparisonRows.push({
        provider: provName,
        model: st.model,
        executed: false,
        status: st.configured ? `NOT_CONNECTED (${st.status || 'OFFLINE'})` : 'NOT_CONFIGURED',
      });
      continue;
    }

    console.log(`\n  >>> Running LIVE 20-MCQ Skill Test on [${provName.toUpperCase()}] (${st.model})...`);
    const req: EliteMcqGenerationRequest = {
      provider: provName,
      examGroup: 'group1',
      subject: 'General Studies',
      standard: 10,
      unitId: 1,
      unitTitle: 'General Science',
      lessonTitle: 'Laws of Motion and Momentum',
      questionCount: 20,
      subBatchSize: 5,
      difficultyDistribution: { EASY: 25, MEDIUM: 45, HARD: 30 },
      questionTypes: [
        'Conceptual Understanding',
        'Analytical',
        'Application-based',
        'Statement-based',
        'Assertion and Reason',
        'Match the Following',
        'Incorrect Statement Identification',
        'Numerical Problem Solving',
        'Cause and Effect',
        'Comparison-Based',
      ],
      language: 'english',
      textbookId: 1655,
      minQualityScore: 85,
      strictDuplicateCheck: true,
      enableReverseQuestionDetection: true,
      enableCrossLanguageCheck: true,
      autoStage: false,
    };

    try {
      const res = await tnpscEliteMcqSkillService.generateEliteMcqs(req);
      assert.equal(res.provider, provName, 'Executing provider must strictly match requested provider');
      assert.equal(res.questions.length, 20, `${provName} must yield exact 20 valid unique MCQs (got ${res.questions.length}, reason=${res.failureReason})`);
      assert.ok(res.qualityReport.averageScore >= 85, `${provName} avg quality ${res.qualityReport.averageScore} must be >= 85`);
      assert.equal(
        res.questions.every((q) => (q.sourcePage || 0) >= 9 && (q.sourcePage || 0) <= 23),
        true,
        `${provName} every MCQ must trace strictly to TB#1655 pages 9–23`
      );
      assert.equal(
        res.questions.every((q) => q.explanation.length >= 25 && Object.values(q.options).every((o) => o.length > 0)),
        true
      );

      comparisonRows.push({
        provider: res.provider,
        model: res.model,
        executed: true,
        requested: res.requestedCount,
        rawGenerated: res.rawGeneratedCount,
        accepted: res.acceptedCount,
        rejected: res.rejectedCount,
        dupesRejected: res.duplicateRejectedCount,
        reverseRejected: res.reverseQuestionRejectedCount,
        replacements: res.replacementGeneratedCount,
        avgQuality: res.qualityReport.averageScore,
        minQuality: res.qualityReport.minScore,
        bookBackDerived: res.qualityReport.bookBackDerivedCount,
        conceptsFound: res.intelligenceReport.importantConceptCount,
        bookBackFound: res.intelligenceReport.bookBackQuestionCount,
        durationSec: Math.round((res.generationTimeMs / 1000) * 10) / 10,
        status: res.completedTarget ? 'PASS (20/20)' : `PARTIAL (${res.acceptedCount}/20)`,
      });
      console.log(
        `  <<< PASS [${provName.toUpperCase()}]: ${res.acceptedCount}/20 MCQs, raw=${res.rawGeneratedCount}, rej=${res.rejectedCount} (dupes=${res.duplicateRejectedCount}, rev=${res.reverseQuestionRejectedCount}), avgQuality=${res.qualityReport.averageScore}/100, bookBackDerived=${res.qualityReport.bookBackDerivedCount}, ${(res.generationTimeMs / 1000).toFixed(1)}s`
      );
    } catch (err: any) {
      comparisonRows.push({
        provider: provName,
        model: st.model,
        executed: true,
        status: `FAILED: ${err?.message || err}`,
      });
      throw err;
    }
  }

  console.log('\n=== MULTI-PROVIDER COMPARISON REPORT (PHASE 15) ===');
  console.table(comparisonRows);
  console.log('ALL UNIFIED SKILL CHECKS COMPLETED SUCCESSFULLY.');
}

runUnifiedSkillMultiProviderTests()
  .catch((err) => {
    console.error('\n[UNIFIED SKILL TEST FAILED]:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });
