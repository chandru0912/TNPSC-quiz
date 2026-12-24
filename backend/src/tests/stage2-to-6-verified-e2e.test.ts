import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import path from 'path';
import pool from '../db';
import {
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
  extractAndReadTextbookLesson,
  type ResolverInput,
} from '../services/aiWorkflowTextbookResolver';
import { indexTextbookPages } from '../services/textbookIndexingService';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

async function runVerifiedStage2To6E2E() {
  console.log('====================================================================');
  console.log('TNPSC STUDY HUB — STAGE 2 TO STAGE 6 REAL END-TO-END VERIFICATION');
  console.log('====================================================================');

  // ------------------------------------------------------------------
  // TEST A: STAGE 2 — SYLLABUS PARSER & POSTGRESQL SYLLABUS INTEGRITY
  // ------------------------------------------------------------------
  console.log('\n[TEST A] Stage 2 — TNPSC Group 1, 2, 2A, 4 Syllabus Integrity & Parser');
  for (const examId of ['group1', 'group2', 'group2a', 'group4']) {
    const unitMismatch = await pool.query(
      `SELECT id, subject_id, unit_number, title FROM syllabus_units
       WHERE exam_id = $1
         AND (
           (subject_id IN ('general-studies', $1 || '-general-studies') AND unit_number = 1 AND LOWER(title) ~ '(aptitude|grammar)')
           OR (subject_id IN ('general-studies', $1 || '-general-studies') AND unit_number = 2 AND LOWER(title) ~ '(reasoning|vocabulary)')
         )`,
      [examId]
    );
    assert.equal(
      unitMismatch.rows.length,
      0,
      `${examId} must have zero corrupted unit titles: found ${JSON.stringify(unitMismatch.rows)}`
    );

    const dupes = await pool.query(
      `SELECT subject_id, standard_number, LOWER(TRIM(title)) AS norm_title, COUNT(*)::int AS cnt
       FROM syllabus_lessons WHERE exam_id = $1 AND COALESCE(is_active, true) = true
       GROUP BY subject_id, standard_number, LOWER(TRIM(title)) HAVING COUNT(*) > 1`,
      [examId]
    );
    assert.equal(dupes.rows.length, 0, `${examId} must have 0 duplicate active lessons`);

    const badTamil = await pool.query(
      `SELECT id, subject_name FROM syllabus_units WHERE exam_id = $1 AND subject_name ~ 'பமொழி|பொல்ல|கலல|பதொ|ொி'`,
      [examId]
    );
    assert.equal(badTamil.rows.length, 0, `${examId} must have 0 corrupted Tamil CMap unit names`);

    const counts = await pool.query(
      `SELECT COUNT(DISTINCT unit_id)::int AS units, COUNT(*)::int AS lessons FROM syllabus_lessons WHERE exam_id = $1 AND COALESCE(is_active, true) = true`,
      [examId]
    );
    console.log(`  PASS [${examId.toUpperCase()}]: active_units=${counts.rows[0].units}, active_lessons=${counts.rows[0].lessons}, mismatches=0, dupes=0`);
  }

  // Test Stage 2 gate inside orchestrator: real lesson vs fabricated nonexistent lesson
  const fakeRunId = `test_s2_fail_${Date.now()}`;
  const orchAny = aiWorkflowOrchestratorService as any;
  const makeRuntime = () => ({
    paused: false,
    stopped: false,
    abortController: new AbortController(),
    resumeWaiters: [],
    parsedTopics: [],
    resolvedTextbook: null,
    resolvedSyllabusMap: null,
    resolvedLessonMap: null,
    textbookId: null,
    textbookName: null,
    textbookPages: [],
    textbookContent: '',
    extractedChunkCount: 0,
    generatedMcqs: [],
    verifiedMcqs: [],
    deduplicatedMcqs: [],
  });
  const fakeSnapshot = {
    workflowId: fakeRunId,
    adminUser: 'test-audit',
    config: {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 10,
      unitId: 1,
      lessonTitle: 'Completely Nonexistent Fake Quantum Dragon Lesson 999',
      questionCount: 5,
      language: 'english',
      difficulty: 'Mixed',
      provider: 'nemotron',
    },
    status: 'running',
    currentStageKey: 'syllabus_parser',
    overallProgress: 0,
    estimatedRemainingMs: null,
    stages: orchAny.createInitialStages('nemotron'),
    packets: [],
    stagedQuestionIds: [],
    publishedQuestionIds: [],
    rejectionReason: null,
    lastEventId: 0,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
  };
  orchAny.runtimes.set(fakeRunId, makeRuntime());
  await pool.query(
    `INSERT INTO ai_workflow_runs (workflow_id, admin_user, status, current_stage_key, overall_progress, config, stages_state, packets, staged_question_ids, published_question_ids, last_event_id, started_at, updated_at)
     VALUES ($1, 'test-audit', 'running', 'syllabus_parser', 0, $2::jsonb, $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 0, NOW(), NOW())
     ON CONFLICT (workflow_id) DO NOTHING`,
    [fakeRunId, JSON.stringify(fakeSnapshot.config), JSON.stringify(fakeSnapshot.stages)]
  );

  let stage2RejectedFake = false;
  try {
    await orchAny.executeStage(fakeSnapshot, 'syllabus_parser');
  } catch (err: any) {
    stage2RejectedFake = /Stage 2 Syllabus Verification Failed/i.test(err.message);
    console.log(`  PASS [Stage 2 Gate]: Nonexistent lesson properly rejected -> "${err.message}"`);
  } finally {
    await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [fakeRunId]).catch(() => {});
  }
  assert.equal(stage2RejectedFake, true, 'Stage 2 must reject nonexistent syllabus lessons instead of fabricating topics');

  // Verify real Stage 2 parsing across Group 1, Group 2, Group 2A, Group 4
  const realStage2Checks = [
    { exam: 'group1', subject: 'General Studies', std: 10, unit: 1, lesson: 'Law of Motion and Movement', expectedUnit: /General Science/i },
    { exam: 'group2', subject: 'General Studies', std: 10, unit: 1, lesson: 'Laws of Motion and Momentum', expectedUnit: /General Science/i },
    { exam: 'group2a', subject: 'General Studies', std: 6, unit: 1, lesson: 'Measurements and SI Units', expectedUnit: /General Science/i },
    { exam: 'group4', subject: 'General Studies', std: 6, unit: 1, lesson: 'Measurements and SI Units', expectedUnit: /General Science/i },
  ];
  for (const sc of realStage2Checks) {
    const snap = {
      ...fakeSnapshot,
      workflowId: `test_s2_${sc.exam}_${Date.now()}`,
      config: {
        ...fakeSnapshot.config,
        category: sc.exam,
        examGroupId: sc.exam,
        subject: sc.subject,
        standard: sc.std,
        unitId: sc.unit,
        lessonTitle: sc.lesson,
      },
      stages: orchAny.createInitialStages('nemotron'),
      packets: [],
    };
    orchAny.runtimes.set(snap.workflowId, makeRuntime());
    await pool.query(
      `INSERT INTO ai_workflow_runs (workflow_id, admin_user, status, current_stage_key, overall_progress, config, stages_state, packets, staged_question_ids, published_question_ids, last_event_id, started_at, updated_at)
       VALUES ($1, 'test-audit', 'running', 'syllabus_parser', 0, $2::jsonb, $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 0, NOW(), NOW())
       ON CONFLICT (workflow_id) DO NOTHING`,
      [snap.workflowId, JSON.stringify(snap.config), JSON.stringify(snap.stages)]
    );
    await orchAny.executeStage(snap, 'syllabus_parser');
    const st2 = snap.stages.find((s: any) => s.key === 'syllabus_parser');
    assert.equal(st2.status, 'COMPLETED');
    assert.ok(st2.outputSummary.dbLessonMatched, `Stage 2 must match DB syllabus lesson for ${sc.exam} "${sc.lesson}"`);
    assert.match(String(st2.outputSummary.unitTitle || ''), sc.expectedUnit, `Unit title mismatch for ${sc.exam}`);
    console.log(
      `  PASS [Stage 2 ${sc.exam.toUpperCase()}]: "${sc.lesson}" -> unit="${st2.outputSummary.unitTitle}", dbLesson="${st2.outputSummary.lessonId}", topics=${st2.outputCount}`
    );
    await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [snap.workflowId]).catch(() => {});
  }

  // ------------------------------------------------------------------
  // TEST B & C: STAGE 3 — SCIENCE vs SOCIAL SCIENCE vs TAMIL LOOKUP
  // ------------------------------------------------------------------
  console.log('\n[TEST B & C] Stage 3 — Textbook Management Lookup Verification');

  const caseLawMotionGS: ResolverInput = {
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 10,
    unitId: 1,
    lessonTitle: 'Law of Motion and Movement',
    language: 'english',
  };
  const tbMotionGS = await lookupTextbookInManagement(caseLawMotionGS);
  assert.equal(tbMotionGS.textbookId, 1655, `Expected TB#1655 Class 10 Science, got #${tbMotionGS.textbookId} (${tbMotionGS.bookName})`);
  assert.equal(tbMotionGS.subject, 'Science');
  console.log(`  PASS [TC1 Law of Motion - GS]: Selected TB#${tbMotionGS.textbookId} "${tbMotionGS.bookName}" (subj=${tbMotionGS.subject}, std=${tbMotionGS.standard}, medium=${tbMotionGS.medium})`);

  const tbMotionScience = await lookupTextbookInManagement({
    ...caseLawMotionGS,
    subject: 'Science',
  });
  assert.equal(tbMotionScience.textbookId, 1655);
  assert.equal(tbMotionScience.subject, 'Science');
  console.log(`  PASS [TC1b Law of Motion - Science]: Selected TB#${tbMotionScience.textbookId} "${tbMotionScience.bookName}"`);

  const tbOptics = await lookupTextbookInManagement({
    ...caseLawMotionGS,
    unitId: 1,
    lessonTitle: 'Optics and Thermal Physics',
  });
  assert.equal(tbOptics.textbookId, 1655);
  console.log(`  PASS [TC1c Optics & Thermal Physics]: Selected TB#${tbOptics.textbookId} "${tbOptics.bookName}"`);

  const tbSocial10 = await lookupTextbookInManagement({
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 10,
    unitId: 2,
    lessonTitle: 'India: Location, Relief and Drainage',
    language: 'english',
  });
  assert.equal(tbSocial10.textbookId, 1656);
  assert.equal(tbSocial10.subject, 'Social Science');
  console.log(`  PASS [TC2 Social Science Std 10]: Selected TB#${tbSocial10.textbookId} "${tbSocial10.bookName}"`);

  const tbSocial6 = await lookupTextbookInManagement({
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 6,
    unitId: 2,
    lessonTitle: 'Land and Oceans',
    language: 'english',
  });
  assert.equal(tbSocial6.subject, 'Social Science');
  console.log(`  PASS [TC2b Social Science Std 6 "Land and Oceans"]: Selected TB#${tbSocial6.textbookId} "${tbSocial6.bookName}" (NOT Science TB#1779)`);

  const caseMeas6: ResolverInput = {
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 6,
    unitId: 1,
    lessonTitle: 'Measurements and SI Units',
    language: 'english',
  };
  const tbMeas6 = await lookupTextbookInManagement(caseMeas6);
  assert.equal(tbMeas6.textbookId, 1779);
  assert.equal(tbMeas6.subject, 'Science');
  console.log(`  PASS [TC3 Measurements & SI Units Std 6]: Selected TB#${tbMeas6.textbookId} "${tbMeas6.bookName}"`);

  const caseMeas6Tamil: ResolverInput = {
    ...caseMeas6,
    language: 'tamil',
  };
  const tbMeas6Tamil = await lookupTextbookInManagement(caseMeas6Tamil);
  assert.equal(tbMeas6Tamil.textbookId, 1774);
  assert.equal(tbMeas6Tamil.medium, 'Tamil');
  assert.equal(tbMeas6Tamil.subject, 'Science');
  console.log(`  PASS [TC4 Tamil Std 6 Science]: Selected TB#${tbMeas6Tamil.textbookId} "${tbMeas6Tamil.bookName}" (medium=${tbMeas6Tamil.medium})`);

  const tbSci7Tamil = await lookupTextbookInManagement({
    ...caseMeas6,
    standard: 7,
    lessonTitle: 'Measurement and Area Calculation',
    language: 'tamil',
  });
  assert.equal(tbSci7Tamil.textbookId, 1754);
  assert.equal(tbSci7Tamil.medium, 'Tamil');
  console.log(`  PASS [TC4b Repaired Medium Std 7 Science Tamil]: Selected TB#${tbSci7Tamil.textbookId} "${tbSci7Tamil.bookName}"`);

  // Cross-subject explicit rejection gate in Stage 3
  let stage3BlockedCrossSubject = false;
  try {
    await lookupTextbookInManagement({ ...caseLawMotionGS, textbookId: 1656 });
  } catch (err: any) {
    stage3BlockedCrossSubject = /subject mismatch/i.test(err.message);
    console.log(`  PASS [Stage 3 Cross-Subject Gate]: Explicit TB#1656 (Social Science) rejected for "Law of Motion"`);
  }
  assert.equal(stage3BlockedCrossSubject, true, 'Stage 3 must reject explicit Social Science TB#1656 for Law of Motion');

  // ------------------------------------------------------------------
  // TEST D: STAGE 4 — AI SYLLABUS MAPPING + CONSISTENCY VALIDATION
  // ------------------------------------------------------------------
  console.log('\n[TEST D] Stage 4 — AI Syllabus Mapping Agent Verification');
  const sylMapMotion = await resolveAiSyllabusMapping(caseLawMotionGS, tbMotionGS);
  assert.equal(sylMapMotion.validationChecks?.subjectConsistent, true);
  assert.equal(sylMapMotion.validationChecks?.standardConsistent, true);
  assert.equal(sylMapMotion.validationChecks?.textbookIdValid, true);
  assert.equal(sylMapMotion.mappedTextbookId, 1655);
  assert.match(sylMapMotion.unitTitle, /General Science/i);
  console.log(
    `  PASS [Stage 4 Motion Std 10]: unit="${sylMapMotion.unitTitle}", lessonId="${sylMapMotion.lessonId}", mappedTB=#${sylMapMotion.mappedTextbookId}, confidence=${sylMapMotion.validationChecks?.confidenceScore}`
  );

  // Stage 4 Cross-subject gate
  let stage4BlockedCross = false;
  try {
    await resolveAiSyllabusMapping(caseLawMotionGS, tbSocial10);
  } catch (err: any) {
    stage4BlockedCross = /Subject Consistency Validation Failed/i.test(err.message);
    console.log(`  PASS [Stage 4 Subject Gate]: Blocked Social Science TB#1656 for Physics topic`);
  }
  assert.equal(stage4BlockedCross, true);

  // ------------------------------------------------------------------
  // TEST E, F, G, H, I: STAGE 5 & STAGE 6 END-TO-END EXTRACTION
  // ------------------------------------------------------------------
  console.log('\n[TEST E, F, G, H, I] Stage 5 & Stage 6 — Real PDF Reading, Mapping & Bilingual Extraction');

  // 1. Class 6 Science English — Forces and Motion (was wrongly mapped to Computer p100-106!)
  const caseForce6: ResolverInput = {
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 6,
    unitId: 1,
    lessonTitle: 'Forces and Motion',
    language: 'english',
  };
  const sylForce6 = await resolveAiSyllabusMapping(caseForce6, tbMeas6);
  const lesForce6 = await resolveLessonMapping(caseForce6, tbMeas6, sylForce6);
  assert.equal(lesForce6.textbookId, 1779);
  assert.equal(lesForce6.verified, true);
  assert.ok(lesForce6.matchedPageNumbers[0] >= 18 && lesForce6.matchedPageNumbers[lesForce6.matchedPageNumbers.length - 1] <= 37,
    `Forces & Motion must map to pages 18-37, got ${JSON.stringify(lesForce6.matchedPageNumbers)}`);
  const extForce6 = await extractAndReadTextbookLesson(caseForce6, tbMeas6, sylForce6, lesForce6);
  assert.equal(extForce6.pages.length, 20, `Forces and Motion must extract all 20 pages (18-37), got ${extForce6.pages.length}`);
  assert.ok(/force|motion|speed/i.test(extForce6.content) && !/Abacus.*Computer/i.test(extForce6.content));
  console.log(
    `  PASS [Std 6 Science EN "Forces and Motion"]: TB#1779, pages=${extForce6.pages[0]}–${extForce6.pages[extForce6.pages.length - 1]} (${extForce6.chunkCount} chunks), headings=${extForce6.headingsFound?.length}, bookBackPages=${JSON.stringify(extForce6.bookBackPages)}, missing=${JSON.stringify(extForce6.missingPageNumbers)}`
  );

  // 2. Class 6 Science English — Measurements and SI Units (p5-17)
  const sylMeas6 = await resolveAiSyllabusMapping(caseMeas6, tbMeas6);
  const lesMeas6 = await resolveLessonMapping(caseMeas6, tbMeas6, sylMeas6);
  const extMeas6 = await extractAndReadTextbookLesson(caseMeas6, tbMeas6, sylMeas6, lesMeas6);
  assert.equal(extMeas6.textbookId, 1779);
  assert.deepEqual(extMeas6.pages, [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.ok(/metre|kilogram|second|si units/i.test(extMeas6.content));
  console.log(
    `  PASS [Std 6 Science EN "Measurements and SI Units"]: TB#1779, pages=5–17 (13/13 pages), defs=${extMeas6.definitionsCount}, bookBackQs=${extMeas6.bookBackQuestionsCount}`
  );

  // 3. Class 10 Social Science English — India: Location, Relief and Drainage (p135-149)
  const caseSocGeo10: ResolverInput = {
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 10,
    unitId: 2,
    lessonTitle: 'India: Location, Relief and Drainage',
    language: 'english',
  };
  const sylSocGeo10 = await resolveAiSyllabusMapping(caseSocGeo10, tbSocial10);
  const lesSocGeo10 = await resolveLessonMapping(caseSocGeo10, tbSocial10, sylSocGeo10);
  const extSocGeo10 = await extractAndReadTextbookLesson(caseSocGeo10, tbSocial10, sylSocGeo10, lesSocGeo10);
  assert.equal(extSocGeo10.textbookId, 1656);
  assert.ok(extSocGeo10.pages.includes(135) && /himalaya|northern plains|peninsular/i.test(extSocGeo10.content));
  console.log(
    `  PASS [Std 10 Social Science EN "India: Location, Relief & Drainage"]: TB#1656, pages=${extSocGeo10.pages[0]}–${extSocGeo10.pages[extSocGeo10.pages.length - 1]} (${extSocGeo10.chunkCount} chunks)`
  );

  // 3b. Class 6 Social Science English — Land and Oceans (Std 6 Social Science End-to-End Stage 4-6)
  await indexTextbookPages(1778);
  const caseSoc6: ResolverInput = {
    category: 'group1',
    examGroupId: 'group1',
    subjectId: 'general-studies',
    subject: 'General Studies',
    standard: 6,
    unitId: 2,
    lessonTitle: 'Land and Oceans',
    language: 'english',
  };
  const sylSoc6 = await resolveAiSyllabusMapping(caseSoc6, tbSocial6);
  const lesSoc6 = await resolveLessonMapping(caseSoc6, tbSocial6, sylSoc6);
  assert.equal(lesSoc6.textbookId, tbSocial6.textbookId);
  const extSoc6 = await extractAndReadTextbookLesson(caseSoc6, tbSocial6, sylSoc6, lesSoc6);
  assert.equal(extSoc6.textbookId, tbSocial6.textbookId);
  assert.ok(extSoc6.pages.length >= 10, `Expected full chapter extraction for Land and Oceans, got ${extSoc6.pages.length}`);
  assert.ok(extSoc6.pages[0] >= 70, `Land and Oceans (Geography Unit 2) must not include Geography Unit 1 (p58-72), got ${extSoc6.pages[0]}-${extSoc6.pages[extSoc6.pages.length - 1]}`);
  assert.ok(/continent|ocean|pacific|atlantic/i.test(extSoc6.content));
  console.log(
    `  PASS [Std 6 Social Science EN "Land and Oceans"]: TB#${extSoc6.textbookId}, pages=${extSoc6.pages[0]}–${extSoc6.pages[extSoc6.pages.length - 1]} (${extSoc6.chunkCount} chunks), bookBackPages=${JSON.stringify(extSoc6.bookBackPages)}`
  );

  // 4. REAL GOOGLE DRIVE EXTRACTION — Class 10 Science English TB#1655 ("Law of Motion and Movement")
  console.log('  Running real Stage 6 Drive extraction on TB#1655 (Class 10 Science English, 360 pages)...');
  const lesMotion10Before = await resolveLessonMapping(caseLawMotionGS, tbMotionGS, sylMapMotion);
  const extMotion10 = await extractAndReadTextbookLesson(caseLawMotionGS, tbMotionGS, sylMapMotion, lesMotion10Before);
  assert.equal(extMotion10.textbookId, 1655, 'Extracted content must come strictly from TB#1655 Class 10 Science');
  assert.ok(extMotion10.pages.length >= 6, `Laws of Motion chapter must have multiple pages, got ${extMotion10.pages.length}`);
  assert.ok(
    /newton|inertia|momentum|law of motion/i.test(extMotion10.content),
    'Extracted Class 10 Science content must genuinely contain Laws of Motion / Newton / Inertia / Momentum'
  );
  assert.equal(extMotion10.encodingValid, true);
  console.log(
    `  PASS [Std 10 Science EN REAL DRIVE "Law of Motion and Movement"]: TB#1655, pages=${extMotion10.pages[0]}–${extMotion10.pages[extMotion10.pages.length - 1]} (${extMotion10.chunkCount} chunks, ${extMotion10.content.length} chars), native=${extMotion10.nativePagesCount}, ocr=${extMotion10.ocrPagesCount}, defs=${extMotion10.definitionsCount}, examples=${extMotion10.examplesCount}, bookBackPages=${JSON.stringify(extMotion10.bookBackPages)}`
  );

  // Re-verify Stage 5 directly now that TB#1655 is extracted
  const tb1655Refreshed = await lookupTextbookInManagement(caseLawMotionGS);
  const lesMotion10After = await resolveLessonMapping(caseLawMotionGS, tb1655Refreshed, sylMapMotion);
  assert.equal(lesMotion10After.verified, true);
  assert.equal(lesMotion10After.textbookId, 1655);
  assert.ok(lesMotion10After.matchedPageNumbers.length >= 6);
  console.log(
    `  PASS [Stage 5 Post-Extraction Motion Std 10]: TB#1655 verified=true, method=${lesMotion10After.verificationMethod}, pages=${lesMotion10After.matchedPageNumbers[0]}–${lesMotion10After.matchedPageNumbers[lesMotion10After.matchedPageNumbers.length - 1]}`
  );

  // 5. REAL GOOGLE DRIVE EXTRACTION — Class 6 Science Tamil TB#1774 ("Measurements and SI Units" Tamil medium)
  console.log('  Re-indexing TB#1774 (Class 6 Science Tamil) and verifying full Unit 1 range (pages 5–17)...');
  await indexTextbookPages(1774);
  const sylMeas6Tamil = await resolveAiSyllabusMapping(caseMeas6Tamil, tbMeas6Tamil);
  const lesMeas6TamilBefore = await resolveLessonMapping(caseMeas6Tamil, tbMeas6Tamil, sylMeas6Tamil);
  const extMeas6Tamil = await extractAndReadTextbookLesson(caseMeas6Tamil, tbMeas6Tamil, sylMeas6Tamil, lesMeas6TamilBefore);
  assert.equal(extMeas6Tamil.textbookId, 1774);
  assert.equal(extMeas6Tamil.medium, 'Tamil');
  assert.equal(extMeas6Tamil.encodingValid, true, 'Tamil extraction encodingValid must be true');
  assert.ok((extMeas6Tamil.tamilCharCount || 0) >= 200, `Expected genuine Tamil characters, got ${extMeas6Tamil.tamilCharCount}`);
  assert.ok(
    extMeas6Tamil.pages.length >= 10,
    `Expected full Tamil Measurements chapter (>=10 pages, p5-17), got ${extMeas6Tamil.pages.length} (${JSON.stringify(extMeas6Tamil.pages)})`
  );
  assert.deepEqual(extMeas6Tamil.missingPageNumbers || [], []);
  assert.ok((extMeas6Tamil.bookBackPages?.length || 0) > 0, `Expected bookBackPages on p14-16 for Tamil Unit 1`);
  assert.ok(
    /அளவீடு|அளவீடுகள்|நிறை|நீளம்|பன்னாட்டு/.test(extMeas6Tamil.content),
    'Extracted Std 6 Tamil Science content must contain authentic Tamil measurement terms'
  );
  console.log(
    `  PASS [Std 6 Science TA REAL DRIVE "Measurements and SI Units"]: TB#1774, pages=${extMeas6Tamil.pages[0]}–${extMeas6Tamil.pages[extMeas6Tamil.pages.length - 1]} (${extMeas6Tamil.chunkCount} chunks), tamilChars=${extMeas6Tamil.tamilCharCount}, native=${extMeas6Tamil.nativePagesCount}, ocr=${extMeas6Tamil.ocrPagesCount}, bookBackPages=${JSON.stringify(extMeas6Tamil.bookBackPages)}, missing=${JSON.stringify(extMeas6Tamil.missingPageNumbers)}, encodingValid=${extMeas6Tamil.encodingValid}`
  );

  // Cross-check DB poison prevention: verify no Social Science link on Std 10 Laws of Motion & no Computer link on Std 6 Forces & Motion
  const poisonCheck = await pool.query(`
    SELECT id, title, textbook_id, source_page_start, source_page_end
    FROM syllabus_lessons
    WHERE id IN (
      'group1-group1-general-studies-u1-s10-l1.1-laws-of-motion-and-momentum',
      'group1-group1-general-studies-u1-s6-l1.2-forces-and-motion'
    )
    ORDER BY standard_number
  `);
  console.log('  DB State Verification:', poisonCheck.rows);
  for (const row of poisonCheck.rows) {
    if (row.id.includes('s10')) {
      assert.equal(row.textbook_id, 1655, 'Std 10 Laws of Motion in DB must link to TB#1655 Science, never TB#1656');
    } else if (row.id.includes('s6')) {
      assert.equal(row.textbook_id, 1779);
      assert.equal(row.source_page_start, 18);
      assert.equal(row.source_page_end, 37);
    }
  }

  // ------------------------------------------------------------------
  // TEST J: ORCHESTRATOR PIPELINE GATE — STAGE 3 FAILURE HALTS STAGE 4-6
  // ------------------------------------------------------------------
  console.log('\n[TEST J] Orchestrator Gate — Stage 3 mismatch halts Stage 4–6');
  const gateRunId = `test_s3_halt_${Date.now()}`;
  const gateSnap = {
    ...fakeSnapshot,
    workflowId: gateRunId,
    config: {
      ...caseLawMotionGS,
      textbookId: 1656, // Social Science TB deliberately injected for Science lesson
      questionCount: 5,
      difficulty: 'Mixed',
      provider: 'nemotron',
    },
    stages: orchAny.createInitialStages('nemotron'),
    packets: [],
  };
  orchAny.runtimes.set(gateRunId, makeRuntime());
  await pool.query(
    `INSERT INTO ai_workflow_runs (workflow_id, admin_user, status, current_stage_key, overall_progress, config, stages_state, packets, staged_question_ids, published_question_ids, last_event_id, started_at, updated_at)
     VALUES ($1, 'test-audit', 'running', 'syllabus_parser', 0, $2::jsonb, $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 0, NOW(), NOW())
     ON CONFLICT (workflow_id) DO NOTHING`,
    [gateRunId, JSON.stringify(gateSnap.config), JSON.stringify(gateSnap.stages)]
  );

  let stage3Halted = false;
  try {
    await orchAny.executeStage(gateSnap, 'syllabus_parser');
    await orchAny.executeStage(gateSnap, 'textbook_lookup');
  } catch (err: any) {
    stage3Halted = /subject mismatch|Textbook/i.test(err.message);
    console.log(`  PASS [Stage 3 Orchestrator Gate]: Halted pipeline before Stage 4–6 -> "${err.message}"`);
  } finally {
    await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [gateRunId]).catch(() => {});
  }
  assert.equal(stage3Halted, true, 'Stage 3 failure must throw and prevent downstream Stage 4–6 execution');
  for (const downstream of ['ai_syllabus_mapping', 'lesson_mapping', 'textbook_reader']) {
    const st = gateSnap.stages.find((s: any) => s.key === downstream);
    assert.notEqual(st?.status, 'COMPLETED', `${downstream} must never complete when Stage 3 fails`);
  }

  console.log('\n====================================================================');
  console.log('ALL STAGE 2 TO STAGE 6 E2E VERIFICATION GATES PASSED SUCCESSFULLY');
  console.log('====================================================================');
}

runVerifiedStage2To6E2E()
  .catch((err) => {
    console.error('\n[E2E VERIFICATION FAILED]:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });
