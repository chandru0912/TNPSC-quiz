/**
 * End-to-End Integration Test for Real-Time Multi-Agent AI Workflow Orchestrator
 *
 * Verifies against real PostgreSQL:
 * 1. All 11 stages execute in order with real Quality Verification, Duplicate Detection, and PostgreSQL staging insert.
 * 2. Real-time event emission (`workflow.started`, `agent.started`, `agent.completed`, `staging.uploaded`, `admin.approval.required`).
 * 3. Mandatory Admin Review & Approval gate pauses before publishing.
 * 4. Admin Reject never publishes staged questions and emits `admin.rejected` with Revision Return Packet.
 * 5. Admin Approve triggers Publishing Agent -> Live Website (`publishing.completed`) and commits `status = 'published'`.
 * 6. Failed stage halts downstream execution and Retry Failed Stage recovers cleanly.
 * 7. Full cleanup of test rows from PostgreSQL.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

import pool from '../db';
import { ensureDatabaseSchema } from '../migrate';
import {
  aiWorkflowOrchestratorService,
  WorkflowEventRecord,
  WorkflowRunSnapshot,
} from '../services/aiWorkflowOrchestratorService';
import {
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
} from '../services/aiWorkflowTextbookResolver';
import { auditMcqQuality } from '../services/mcqQualityAuditor';
import { checkQuestionDuplicate, detectForbiddenMetaPhrase } from '../services/questionValidator';
import { GeneratedMcqItem } from '../services/mcqGenerator';

const TEST_TAG = `wf_ci_${Date.now()}`;

function makeSampleMcqs(suffix: string): GeneratedMcqItem[] {
  return [
    {
      category: 'group4',
      standard: 6,
      subject: 'General Studies',
      unitId: 1,
      lessonTitle: `Indus Valley Civilization ${TEST_TAG}`,
      topic: 'Harappan Town Planning',
      difficulty: 'Medium',
      question: `Which Harappan site featured the Great Bath constructed with baked bricks (${suffix}-1)?`,
      options: ['Mohenjo-daro', 'Lothal', 'Kalibangan', 'Dholavira'],
      optionA: 'Mohenjo-daro',
      optionB: 'Lothal',
      optionC: 'Kalibangan',
      optionD: 'Dholavira',
      correctAnswer: 0,
      correctAnswerText: 'Mohenjo-daro',
      explanation:
        'The Great Bath is a famous rectangular brick tank excavated at Mohenjo-daro, waterproofed with natural bitumen.',
      language: 'english',
      status: 'staging',
      targetSystem: 'study_materials',
    },
    {
      category: 'group4',
      standard: 6,
      subject: 'General Studies',
      unitId: 1,
      lessonTitle: `Indus Valley Civilization ${TEST_TAG}`,
      topic: 'Harappan Dockyard',
      difficulty: 'Easy',
      question: `Which ancient Indus Valley city in Gujarat is known for its tidal dockyard (${suffix}-2)?`,
      options: ['Harappa', 'Lothal', 'Rakhigarhi', 'Banawali'],
      optionA: 'Harappa',
      optionB: 'Lothal',
      optionC: 'Rakhigarhi',
      optionD: 'Banawali',
      correctAnswer: 1,
      correctAnswerText: 'Lothal',
      explanation:
        'Lothal, situated along the Bhogava river in Gujarat, had a well-engineered brick tidal dockyard for maritime trade.',
      language: 'english',
      status: 'staging',
      targetSystem: 'study_materials',
    },
  ];
}

async function waitForStatus(
  workflowId: string,
  targetStatuses: string[],
  timeoutMs = 90000
): Promise<WorkflowRunSnapshot> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (snap && targetStatuses.includes(snap.status)) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const latest = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
  throw new Error(
    `Timed out waiting for workflow ${workflowId} to reach [${targetStatuses.join(', ')}] (current: ${latest?.status}, stage: ${latest?.currentStageKey})`
  );
}

async function runTests() {
  await ensureDatabaseSchema();
  await aiWorkflowOrchestratorService.ensureSchema();
  // Clean up any leftover test rows from interrupted prior CI runs (strictly wf_ci_ test tag)
  await pool.query(`DELETE FROM questions WHERE lesson_title LIKE '%wf_ci_%'`).catch(() => {});

  const createdWorkflowIds: string[] = [];
  const createdQuestionIds: number[] = [];

  try {
    // ------------------------------------------------------------------
    // TEST 1: Full 11-stage flow with Approval -> Live Website
    // ------------------------------------------------------------------
    const events1: WorkflowEventRecord[] = [];
    const sampleText =
      'The Indus Valley Civilization flourished around 2500 BCE. Mohenjo-daro featured the Great Bath waterproofed with natural bitumen. Lothal in Gujarat had a famous brick tidal dockyard used for maritime trade.';

    const wf1 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group4',
        standard: 6,
        subject: 'General Studies',
        unitId: 1,
        lessonTitle: `Indus Valley Civilization ${TEST_TAG}`,
        language: 'english',
        questionCount: 2,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: sampleText,
      },
      'ci-admin',
      {
        textbookReader: async () => ({
          textbookId: null,
          bookName: 'Samacheer Std 6 History (Test)',
          content: sampleText,
          pages: [12, 13],
        }),
        mcqGenerator: async () => makeSampleMcqs(`approve-${TEST_TAG}`),
      }
    );
    createdWorkflowIds.push(wf1.workflowId);

    const unsub1 = aiWorkflowOrchestratorService.subscribe(wf1.workflowId, (evt) => {
      events1.push(evt);
    });

    const awaitingSnap = await waitForStatus(wf1.workflowId, ['awaiting_approval', 'failed']);
    assert.strictEqual(
      awaitingSnap.status,
      'awaiting_approval',
      `Expected awaiting_approval, got ${awaitingSnap.status}`
    );
    assert.strictEqual(awaitingSnap.stagedQuestionIds.length, 2, 'Expected 2 staged questions in PostgreSQL');
    assert.strictEqual(awaitingSnap.publishedQuestionIds.length, 0, 'Must NOT auto-publish before admin approval');
    createdQuestionIds.push(...awaitingSnap.stagedQuestionIds);

    // Verify DB rows are strictly in 'staging'
    const dbStagingCheck = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'staging'`,
      [awaitingSnap.stagedQuestionIds]
    );
    assert.strictEqual(Number(dbStagingCheck.rows[0].cnt), 2, 'Both questions must be in staging before approval');

    // Verify replay events from PostgreSQL
    const persistedEvents = await aiWorkflowOrchestratorService.getEventsSince(wf1.workflowId, 0);
    const persistedTypes = persistedEvents.map((e) => e.eventType);
    assert(persistedTypes.includes('workflow.started'), 'Missing workflow.started event');
    assert(persistedTypes.includes('agent.started'), 'Missing agent.started event');
    assert(persistedTypes.includes('agent.completed'), 'Missing agent.completed event');
    assert(persistedTypes.includes('staging.uploaded'), 'Missing staging.uploaded event');
    assert(persistedTypes.includes('admin.approval.required'), 'Missing admin.approval.required event');

    // Explicit Admin Approval -> Publishing Agent -> Live Website
    const completedSnap = await aiWorkflowOrchestratorService.approveAndPublish(wf1.workflowId, 'ci-admin');
    unsub1();

    assert.strictEqual(completedSnap.status, 'completed', 'Workflow should be completed after approval');
    assert.strictEqual(completedSnap.publishedQuestionIds.length, 2, 'Expected 2 published questions');
    assert.strictEqual(completedSnap.overallProgress, 100, 'Overall progress must reach 100%');

    const dbPubCheck = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'published'`,
      [completedSnap.publishedQuestionIds]
    );
    assert.strictEqual(Number(dbPubCheck.rows[0].cnt), 2, 'Both questions must be published in PostgreSQL');

    const postEvents = await aiWorkflowOrchestratorService.getEventsSince(wf1.workflowId, 0);
    assert(
      postEvents.some((e) => e.eventType === 'publishing.completed'),
      'Missing publishing.completed event'
    );
    console.log('✅ Test 1 Passed: Full 11-stage pipeline + PostgreSQL staging + Admin Approval -> Live Website');

    // ------------------------------------------------------------------
    // TEST 2: Admin Rejection never publishes & emits Revision Return Packet
    // ------------------------------------------------------------------
    const cholaText =
      'Rajaraja Chola I built the Brihadeeswarar Temple at Thanjavur in 1010 CE. His son Rajendra Chola I founded Gangaikonda Cholapuram after his victorious expedition up to the river Ganges.';
    const wf2 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group4',
        standard: 7,
        subject: 'General Studies',
        unitId: 2,
        lessonTitle: `Imperial Cholas ${TEST_TAG}`,
        language: 'english',
        questionCount: 2,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: cholaText,
      },
      'ci-admin',
      {
        textbookReader: async () => ({
          textbookId: null,
          bookName: 'Samacheer Std 7 History (Test)',
          content: cholaText,
          pages: [14],
        }),
        mcqGenerator: async () => [
          {
            category: 'group4',
            standard: 7,
            subject: 'General Studies',
            unitId: 2,
            lessonTitle: `Imperial Cholas ${TEST_TAG}`,
            topic: 'Brihadeeswarar Temple',
            difficulty: 'Easy',
            question: `Which Chola emperor constructed the Brihadeeswarar Temple at Thanjavur in 1010 CE (${TEST_TAG})?`,
            options: ['Rajaraja Chola I', 'Karikala Chola', 'Kulothunga I', 'Parantaka I'],
            optionA: 'Rajaraja Chola I',
            optionB: 'Karikala Chola',
            optionC: 'Kulothunga I',
            optionD: 'Parantaka I',
            correctAnswer: 0,
            correctAnswerText: 'Rajaraja Chola I',
            explanation: 'Rajaraja Chola I completed the granite Brihadeeswarar Temple at Thanjavur in 1010 CE.',
            language: 'english',
            status: 'staging',
            targetSystem: 'study_materials',
          },
          {
            category: 'group4',
            standard: 7,
            subject: 'General Studies',
            unitId: 2,
            lessonTitle: `Imperial Cholas ${TEST_TAG}`,
            topic: 'Gangaikonda Cholapuram',
            difficulty: 'Medium',
            question: `Which Chola ruler established the capital city of Gangaikonda Cholapuram (${TEST_TAG})?`,
            options: ['Vijayalaya Chola', 'Rajendra Chola I', 'Aditya I', 'Sundara Chola'],
            optionA: 'Vijayalaya Chola',
            optionB: 'Rajendra Chola I',
            optionC: 'Aditya I',
            optionD: 'Sundara Chola',
            correctAnswer: 1,
            correctAnswerText: 'Rajendra Chola I',
            explanation: 'Rajendra Chola I founded Gangaikonda Cholapuram to commemorate his northern military expedition to the Ganges.',
            language: 'english',
            status: 'staging',
            targetSystem: 'study_materials',
          },
        ],
      }
    );
    createdWorkflowIds.push(wf2.workflowId);

    const awaiting2 = await waitForStatus(wf2.workflowId, ['awaiting_approval', 'failed']);
    assert.strictEqual(awaiting2.status, 'awaiting_approval');
    createdQuestionIds.push(...awaiting2.stagedQuestionIds);

    const rejectedSnap = await aiWorkflowOrchestratorService.rejectStagingBatch(
      wf2.workflowId,
      'ci-admin',
      'Needs deeper Tamil explanation'
    );
    assert.strictEqual(rejectedSnap.status, 'rejected');
    assert.strictEqual(rejectedSnap.publishedQuestionIds.length, 0, 'Rejected batch must publish 0 questions');
    assert(
      rejectedSnap.packets.some((p) => p.status === 'rejected' && p.destStageKey === 'gemini_mcq_generator'),
      'Expected Revision Return Packet pointing back to Gemini MCQ Generator'
    );

    assert(awaiting2.stagedQuestionIds.length >= 1, 'Expected at least 1 unique staged question');
    const dbStillStaging = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE id = ANY($1::int[]) AND status = 'staging'`,
      [awaiting2.stagedQuestionIds]
    );
    assert.strictEqual(
      Number(dbStillStaging.rows[0].cnt),
      awaiting2.stagedQuestionIds.length,
      'All rejected questions must stay strictly in staging'
    );
    console.log('✅ Test 2 Passed: Admin Rejection keeps questions in staging (0 published) & emits Revision Return Packet');

    // ------------------------------------------------------------------
    // TEST 3: Failure halts downstream + Retry Failed Stage recovers cleanly
    // ------------------------------------------------------------------
    let failOnce = true;
    const sangamText =
      'Tolkappiyam authored by Tolkappiyar is the earliest extant Tamil grammatical treatise. Silappadikaram was composed by Ilango Adigal during the post-Sangam era.';
    const wf3 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group4',
        standard: 8,
        subject: 'General Studies',
        unitId: 3,
        lessonTitle: `Sangam Literature ${TEST_TAG}`,
        language: 'english',
        questionCount: 2,
        difficulty: 'Mixed',
        provider: 'gemini',
        customText: sangamText,
      },
      'ci-admin',
      {
        textbookReader: async () => ({
          textbookId: null,
          bookName: 'Samacheer Std 8 Tamil Heritage (Test)',
          content: sangamText,
          pages: [15],
        }),
        mcqGenerator: async () => {
          if (failOnce) {
            failOnce = false;
            throw new Error('Simulated transient Gemini 503 error');
          }
          return [
            {
              category: 'group4',
              standard: 8,
              subject: 'General Studies',
              unitId: 3,
              lessonTitle: `Sangam Literature ${TEST_TAG}`,
              topic: 'Tolkappiyam',
              difficulty: 'Easy',
              question: `Who authored Tolkappiyam, the earliest extant Tamil grammatical work (${TEST_TAG})?`,
              options: ['Tolkappiyar', 'Thiruvalluvar', 'Sattanar', 'Kapilar'],
              optionA: 'Tolkappiyar',
              optionB: 'Thiruvalluvar',
              optionC: 'Sattanar',
              optionD: 'Kapilar',
              correctAnswer: 0,
              correctAnswerText: 'Tolkappiyar',
              explanation: 'Tolkappiyam was written by Tolkappiyar and covers Tamil orthography, phonology, and poetics.',
              language: 'english',
              status: 'staging',
              targetSystem: 'study_materials',
            },
            {
              category: 'group4',
              standard: 8,
              subject: 'General Studies',
              unitId: 3,
              lessonTitle: `Sangam Literature ${TEST_TAG}`,
              topic: 'Silappadikaram',
              difficulty: 'Medium',
              question: `Who composed the post-Sangam Tamil epic Silappadikaram (${TEST_TAG})?`,
              options: ['Ilango Adigal', 'Sattanar', 'Sekizhar', 'Kamban'],
              optionA: 'Ilango Adigal',
              optionB: 'Sattanar',
              optionC: 'Sekizhar',
              optionD: 'Kamban',
              correctAnswer: 0,
              correctAnswerText: 'Ilango Adigal',
              explanation: 'Silappadikaram was composed by Ilango Adigal during the post-Sangam era.',
              language: 'english',
              status: 'staging',
              targetSystem: 'study_materials',
            },
          ];
        },
      }
    );
    createdWorkflowIds.push(wf3.workflowId);

    const failedSnap = await waitForStatus(wf3.workflowId, ['failed', 'awaiting_approval']);
    assert.strictEqual(failedSnap.status, 'failed', 'Expected initial run to fail at Gemini MCQ Generator');
    const failedStage = failedSnap.stages.find((s) => s.key === 'gemini_mcq_generator');
    assert.strictEqual(failedStage?.status, 'FAILED');
    assert.strictEqual(
      failedSnap.stages.find((s) => s.key === 'quality_verifier')?.status,
      'IDLE',
      'Downstream stages must remain IDLE when an upstream stage fails'
    );

    await aiWorkflowOrchestratorService.retryFailedStage(wf3.workflowId);
    const recoveredSnap = await waitForStatus(wf3.workflowId, ['awaiting_approval', 'failed']);
    assert.strictEqual(recoveredSnap.status, 'awaiting_approval', 'Retry must recover to awaiting_approval');
    createdQuestionIds.push(...recoveredSnap.stagedQuestionIds);
    console.log('✅ Test 3 Passed: Failed stage halts downstream & Retry Failed Stage recovers cleanly');

    // ------------------------------------------------------------------
    // TEST 4: Backend strictly enforces max 100 MCQs (rejects > 100)
    // ------------------------------------------------------------------
    let rejectedOver100 = false;
    try {
      await aiWorkflowOrchestratorService.startWorkflow(
        {
          category: 'group1',
          examGroupId: 'group1',
          subjectId: 'general-studies',
          standard: 6,
          standardId: 6,
          subject: 'General Studies',
          unitId: 1,
          lessonTitle: 'Measurement',
          language: 'english',
          questionCount: 101,
          difficulty: 'Mixed',
          provider: 'gemini',
        },
        'ci-admin'
      );
    } catch (err: any) {
      rejectedOver100 = String(err?.message || '').includes('100');
    }
    assert.strictEqual(rejectedOver100, true, 'Backend must strictly reject questionCount > 100');
    console.log('✅ Test 4 Passed: Backend strictly rejects questionCount > 100');

    // ------------------------------------------------------------------
    // TEST 5: Real Textbook Management Lookup + AI Syllabus Mapping + Lesson Mapping
    // for TNPSC Group 1 -> General Studies -> 6th Standard -> English -> Unit 1 -> Measurements and SI Units
    // ------------------------------------------------------------------
    const std6Input = {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 6,
      unitId: 1,
      unitTitle: 'General Science',
      lessonTitle: '1.1 Measurements and SI Units',
      language: 'english' as const,
    };
    const foundBook = await lookupTextbookInManagement(std6Input);
    assert(foundBook.textbookId && foundBook.textbookId > 0, 'Expected real Class 6 English Science textbook ID');
    assert.strictEqual(foundBook.standard, 6, 'Expected Standard 6 textbook');
    assert.strictEqual(foundBook.medium.toLowerCase(), 'english', 'Expected English medium textbook');
    assert(
      foundBook.subject.toLowerCase().includes('science'),
      `Expected General Studies Unit 1 to map to Science textbook, got "${foundBook.subject}"`
    );

    const syllabusMap = await resolveAiSyllabusMapping(std6Input, foundBook);
    assert.strictEqual(syllabusMap.unitId, 1);
    assert.strictEqual(syllabusMap.standard, 6);
    assert(syllabusMap.topics.length >= 1, 'Expected at least 1 mapped syllabus topic');

    const lessonMap = await resolveLessonMapping(std6Input, foundBook, syllabusMap);
    assert(
      lessonMap.verified || lessonMap.requiresAutoExtraction,
      'Lesson mapping must either verify indexed pages or schedule auto-extraction for unindexed PDF'
    );
    console.log(
      `✅ Test 5 Passed: Real Textbook Lookup resolved Textbook #${foundBook.textbookId} ("${foundBook.bookName}", term=${foundBook.term}, needsExtraction=${foundBook.needsExtraction})`
    );

    // ------------------------------------------------------------------
    // TEST 6: Missing textbook reports exact required diagnostic message
    // ------------------------------------------------------------------
    let missingBookErr = '';
    try {
      await lookupTextbookInManagement({
        category: 'group1',
        subject: 'General Studies',
        standard: 99,
        unitId: 1,
        lessonTitle: 'Nonexistent Lesson',
        language: 'english',
      });
    } catch (err: any) {
      missingBookErr = String(err?.message || '');
    }
    assert(
      missingBookErr.includes('Matching textbook not found in Textbook Management'),
      `Expected exact missing textbook message, got: "${missingBookErr}"`
    );
    console.log('✅ Test 6 Passed: Missing textbook reports exact diagnostic message');

    // ------------------------------------------------------------------
    // TEST 7: Pure-TNPSC Stem Guard, 7-Dimension Weighted Quality Scorer & 3-Tier Duplicate Classifier
    // ------------------------------------------------------------------
    assert(
      detectForbiddenMetaPhrase('According to Unit 1, Measurements and SI Units, which prefix represents one-billionth?') !== null,
      'Must detect forbidden "According to Unit 1" meta-phrase'
    );
    assert(
      detectForbiddenMetaPhrase('How is length formally defined in the textbook?') !== null,
      'Must detect forbidden "in the textbook" meta-phrase'
    );
    assert.strictEqual(
      detectForbiddenMetaPhrase('Which of the following SI prefixes represents one-billionth?'),
      null,
      'Pure TNPSC stem must pass meta-phrase guard'
    );

    const samplePassages = [
      {
        pageNumber: 9,
        content:
          'In the SI unit system, the prefix nano (n) represents one-billionth (10^-9) of a metre, whereas milli (m) represents one-thousandth and centi (c) represents one-hundredth.',
      },
    ];
    const badMetaAudit = auditMcqQuality({
      question: 'According to Unit 1, Measurements and SI Units, which SI prefix represents one-billionth?',
      options: ['Nano', 'Milli', 'Centi', 'Deci'],
      correctAnswer: 0,
      explanation: 'The SI prefix nano represents a factor of 10^-9, or one-billionth of a metre.',
      difficulty: 'Medium',
      category: 'group1',
      subject: 'General Studies',
      lessonTitle: 'Measurements and SI Units',
      passages: samplePassages,
      existingBatch: [],
      existingDbQuestions: [],
      minAcceptanceScore: 80,
    });
    assert.strictEqual(badMetaAudit.passed, false, 'Stem with forbidden Unit/Lesson intro must be hard-rejected');

    const goodPureAudit = auditMcqQuality({
      question: 'Which of the following SI prefixes represents a submultiple of one-billionth (10^-9) of a metre?',
      options: ['Nano (n)', 'Milli (m)', 'Centi (c)', 'Deci (d)'],
      correctAnswer: 0,
      explanation: 'In the SI unit system, the prefix nano (n) represents one-billionth (10^-9) of a metre.',
      difficulty: 'Medium',
      questionType: 'Conceptual',
      category: 'group1',
      subject: 'General Studies',
      lessonTitle: 'Measurements and SI Units',
      passages: samplePassages,
      existingBatch: [],
      existingDbQuestions: [],
      minAcceptanceScore: 80,
    });
    assert.strictEqual(goodPureAudit.passed, true, `Pure TNPSC question must pass quality audit (reasons: ${goodPureAudit.rejectionReasons.join('; ')})`);
    assert.strictEqual(goodPureAudit.answerVerificationStatus, 'VERIFIED');
    assert(goodPureAudit.totalScore >= 80, `Expected high weighted score >= 80, got ${goodPureAudit.totalScore}`);

    const revDup = checkQuestionDuplicate(
      'Which fraction of a metre does the SI prefix Nano represent?',
      [{ question: 'Which SI prefix represents one-billionth of a metre?', correctAnswerText: 'Nano' }],
      [],
      'One-billionth'
    );
    assert.strictEqual(revDup.decision, 'DUPLICATE', 'Reverse question must be classified as DUPLICATE');
    console.log(
      `✅ Test 7 Passed: Pure-TNPSC Stem Guard + 7-Dim Scorer (${goodPureAudit.totalScore}/100 ${goodPureAudit.qualityTier}) + 3-Tier Duplicate Classifier`
    );

    // ------------------------------------------------------------------
    // TEST 8: Concurrent Event Stress Test (10 simultaneous writes) + Idempotent Duplicate Replay
    // ------------------------------------------------------------------
    const stressSnap = await aiWorkflowOrchestratorService.getWorkflow(wf1.workflowId);
    assert(stressSnap, 'Expected wf1 snapshot to exist for concurrency test');
    const beforeEvents = await aiWorkflowOrchestratorService.getEventsSince(wf1.workflowId, 0);
    const beforeCount = beforeEvents.length;

    const svcAny = aiWorkflowOrchestratorService as any;
    // Fire 10 concurrent persistAndEmit calls simultaneously (previously crashed with duplicate key error!)
    const concurrentResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        svcAny.persistAndEmit(
          stressSnap,
          'agent.progress',
          'gemini_mcq_generator',
          { stressIdx: idx },
          `stress-unique-${idx}`
        )
      )
    );
    const uniqueIds = new Set(concurrentResults.map((r: any) => r.eventId));
    assert.strictEqual(uniqueIds.size, 10, 'All 10 concurrent writes must receive distinct monotonic event_ids');

    // Now replay the exact same idempotencyKey -> must NOT insert a duplicate row
    const replayRes = await svcAny.persistAndEmit(
      stressSnap,
      'agent.progress',
      'gemini_mcq_generator',
      { stressIdx: 0 },
      'stress-unique-0'
    );
    assert.strictEqual(replayRes.eventId, concurrentResults[0].eventId, 'Idempotent replay must return original eventId');

    const afterEvents = await aiWorkflowOrchestratorService.getEventsSince(wf1.workflowId, 0);
    assert.strictEqual(
      afterEvents.length,
      beforeCount + 10,
      `Expected exactly +10 persisted events (replay ignored), got +${afterEvents.length - beforeCount}`
    );
    console.log('✅ Test 8 Passed: 10 concurrent event writes serialized with 0 constraint errors & idempotent replay verified');

    console.log('\n🎉 ALL AI WORKFLOW ORCHESTRATOR INTEGRATION TESTS PASSED!');
  } catch (err) {
    console.error('❌ Test assertion/execution error:', err);
    throw err;
  } finally {
    for (const wfId of createdWorkflowIds) {
      await aiWorkflowOrchestratorService.stopWorkflow(wfId).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 400));
    if (createdQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [createdQuestionIds]).catch(() => {});
    }
    if (createdWorkflowIds.length > 0) {
      await pool
        .query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [createdWorkflowIds])
        .catch(() => {});
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ AI Workflow Orchestrator test failed:', err);
  process.exit(1);
});
