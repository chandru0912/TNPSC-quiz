/**
 * ai-auto-publish-agent.test.ts
 *
 * Comprehensive 9-Test Integration Suite for AI AUTO PUBLISH AGENT against real PostgreSQL:
 *   Test 1: Group 1 + General Studies + 6th Std + Unit 1 + Lesson 1 -> only matching eligible published.
 *   Test 2: Group 2A -> Group 1 and Group 4 questions remain completely untouched.
 *   Test 3: Group 4 -> only Group 4 questions are processed.
 *   Test 4: Already published & duplicate staging questions -> zero duplicate publishing.
 *   Test 5: Invalid questions (duplicate options / corrupted) -> rejected by A2, never published.
 *   Test 6: Questions without explanations (or generic explanation) -> rejected by A2, never published.
 *   Test 7: Simulated publishing failure -> failed-only retry succeeds without duplicating prior published rows.
 *   Test 8: Student-facing query verification -> only published questions appear under exact syllabus mapping.
 *   Test 9: Target system isolation (study_materials vs main_practice) -> publishes ONLY to selected target.
 */

import assert from 'assert';
import 'dotenv/config';
import dbMod from '../db';
import { aiAutoPublishAgentService } from '../services/aiAutoPublishAgentService';
import { computeNormalizedQuestionHash } from '../services/questionValidator';

const pool = (dbMod as any).default || dbMod;

interface SeedQuestionOpts {
  category: string;
  subject: string;
  standard: number;
  unitId: number;
  lessonId: string;
  lessonTitle: string;
  language: 'english' | 'tamil';
  difficulty?: string;
  targetSystem: 'study_materials' | 'main_practice';
  status?: 'staging' | 'published';
  verificationStatus?: string;
  questionText: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
}

async function seedQuestion(q: SeedQuestionOpts): Promise<number> {
  const normHash = computeNormalizedQuestionHash(q.questionText);
  const res = await pool.query(
    `INSERT INTO questions (
      category, exam_group_id, subject, subject_id, class_id, standard_id,
      unit_id, lesson_id, lesson_title, topic, difficulty, question_text,
      options, option_a, option_b, option_c, option_d, correct_answer,
      explanation, status, verification_status, language, target_system,
      normalized_question_hash
    ) VALUES (
      $1,$1,$2,$3,$4,$4,
      $5,$6,$7,$7,$8,$9,
      $10::jsonb,$11,$12,$13,$14,$15,
      $16,$17,$18,$19,$20,$21
    ) RETURNING id`,
    [
      q.category,
      q.subject,
      q.subject.toLowerCase().replace(/\s+/g, '-'),
      q.standard,
      q.unitId,
      q.lessonId,
      q.lessonTitle,
      q.difficulty || 'Moderate',
      q.questionText,
      JSON.stringify(q.options),
      q.options[0] ?? '',
      q.options[1] ?? '',
      q.options[2] ?? '',
      q.options[3] ?? '',
      q.correctAnswer,
      q.explanation,
      q.status || 'staging',
      q.verificationStatus || 'verified',
      q.language,
      q.targetSystem,
      normHash,
    ]
  );
  return Number(res.rows[0].id);
}

async function run() {
  console.log('\n=== Running AI AUTO PUBLISH AGENT 9-Test Integration Suite ===\n');
  await aiAutoPublishAgentService.ensureSchema();

  const tag = `AAP_${Date.now()}`;
  const seededIds: number[] = [];
  const executionIds: string[] = [];

  try {
    // ------------------------------------------------------------------
    // Seed test fixtures across Group 1, Group 2A, Group 4, and both target systems
    // ------------------------------------------------------------------
    const g1LessonTitle = `Measurements AutoPub ${tag}`;
    const g1LessonId = `aap-g1-u1-s6-l1-${tag}`;

    // Group 1 valid staging #1 & #2 (Study Materials)
    const g1Valid1 = await seedQuestion({
      category: 'group1',
      subject: 'General Studies',
      standard: 6,
      unitId: 91,
      lessonId: g1LessonId,
      lessonTitle: g1LessonTitle,
      language: 'english',
      targetSystem: 'study_materials',
      questionText: `Which SI base unit defines electric current in circuit analysis (${tag}-G1-1)?`,
      options: ['Ampere', 'Kelvin', 'Candela', 'Mole'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nAmpere is the SI base unit of electric current defined by constant flow of charge.',
    });
    const g1Valid2 = await seedQuestion({
      category: 'group1',
      subject: 'General Studies',
      standard: 6,
      unitId: 91,
      lessonId: g1LessonId,
      lessonTitle: g1LessonTitle,
      language: 'english',
      targetSystem: 'study_materials',
      questionText: `What minimum length can a Vernier caliper accurately resolve (${tag}-G1-2)?`,
      options: ['0.01 cm', '1.00 cm', '10.0 cm', '0.50 m'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nA standard Vernier caliper resolves lengths down to 0.01 cm (0.1 mm).',
    });

    // Group 1 ALREADY PUBLISHED question (Test 4: must skip idempotently, zero duplicate publishing)
    const g1AlreadyPub = await seedQuestion({
      category: 'group1',
      subject: 'General Studies',
      standard: 6,
      unitId: 91,
      lessonId: g1LessonId,
      lessonTitle: g1LessonTitle,
      language: 'english',
      targetSystem: 'study_materials',
      status: 'published',
      questionText: `Which optical error arises when viewing a scale obliquely (${tag}-G1-PUB)?`,
      options: ['Parallax error', 'Zero drift', 'Thermal creep', 'Friction lag'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nParallax error occurs when the observer eye is not aligned vertically above the scale.',
    });

    // Group 1 INVALID question (Test 5: duplicate options)
    const g1Invalid = await seedQuestion({
      category: 'group1',
      subject: 'General Studies',
      standard: 6,
      unitId: 91,
      lessonId: g1LessonId,
      lessonTitle: g1LessonTitle,
      language: 'english',
      targetSystem: 'study_materials',
      questionText: `Which instrument measures atmospheric pressure (${tag}-G1-INV)?`,
      options: ['Barometer', 'Barometer', 'Thermometer', 'Hygrometer'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nBarometer measures atmospheric pressure using a mercury column.',
    });

    // Group 1 NO EXPLANATION question (Test 6: missing explanation)
    const g1NoExp = await seedQuestion({
      category: 'group1',
      subject: 'General Studies',
      standard: 6,
      unitId: 91,
      lessonId: g1LessonId,
      lessonTitle: g1LessonTitle,
      language: 'english',
      targetSystem: 'study_materials',
      questionText: `Which SI base unit quantifies luminous intensity (${tag}-G1-NOEXP)?`,
      options: ['Candela', 'Lumen', 'Lux', 'Watt'],
      correctAnswer: 0,
      explanation: '',
    });

    // Group 1 MAIN PRACTICE question (Test 9: must NOT be published when Study Materials is selected)
    const g1MainPractice = await seedQuestion({
      category: 'group1',
      subject: 'General Studies',
      standard: 6,
      unitId: 91,
      lessonId: g1LessonId,
      lessonTitle: g1LessonTitle,
      language: 'english',
      targetSystem: 'main_practice',
      questionText: `Which device measures wire diameter accurately up to 0.01 mm (${tag}-G1-MP)?`,
      options: ['Screw gauge', 'Meter scale', 'Spring balance', 'Stop watch'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nA screw gauge measures fine diameters accurately up to 0.01 mm.',
    });

    // Group 2A valid staging question (Test 2)
    const g2aValid = await seedQuestion({
      category: 'group2a',
      subject: 'General Tamil',
      standard: 6,
      unitId: 92,
      lessonId: `aap-g2a-l1-${tag}`,
      lessonTitle: `தமிழ் இலக்கணம் ${tag}`,
      language: 'tamil',
      targetSystem: 'study_materials',
      questionText: `தமிழ் எழுத்துகளில் உயிரெழுத்துகளின் எண்ணிக்கை எத்தனை (${tag}-G2A)?`,
      options: ['12', '18', '216', '247'],
      correctAnswer: 0,
      explanation: 'விரிவான விளக்கம்:\nதமிழ் மொழியில் மொத்தம் 12 உயிரெழுத்துகள் உள்ளன.',
    });

    // Group 4 valid staging questions #1 & #2 (Test 3 & Test 7 failure/retry)
    const g4Valid1 = await seedQuestion({
      category: 'group4',
      subject: 'General Studies',
      standard: 8,
      unitId: 93,
      lessonId: `aap-g4-l1-${tag}`,
      lessonTitle: `Force Pressure ${tag}`,
      language: 'english',
      targetSystem: 'study_materials',
      questionText: `What is the SI derived unit of mechanical pressure (${tag}-G4-1)?`,
      options: ['Pascal', 'Joule', 'Newton', 'Watt'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nPascal (N/m^2) is the SI unit of pressure defined as force per unit area.',
    });
    const g4Valid2 = await seedQuestion({
      category: 'group4',
      subject: 'General Studies',
      standard: 8,
      unitId: 93,
      lessonId: `aap-g4-l1-${tag}`,
      lessonTitle: `Force Pressure ${tag}`,
      language: 'english',
      targetSystem: 'study_materials',
      questionText: `Which force opposes relative sliding motion between two contacting surfaces (${tag}-G4-2)?`,
      options: ['Friction', 'Buoyancy', 'Gravitation', 'Tension'],
      correctAnswer: 0,
      explanation: 'Detailed Explanation:\nFriction always acts opposite to the direction of relative motion between surfaces.',
    });

    seededIds.push(
      g1Valid1,
      g1Valid2,
      g1AlreadyPub,
      g1Invalid,
      g1NoExp,
      g1MainPractice,
      g2aValid,
      g4Valid1,
      g4Valid2
    );

    // ------------------------------------------------------------------
    // TEST 1, 4, 5, 6, 8, 9a: Group 1 + General Studies + Std 6 + Unit 91 + Lesson 1 (Study Materials)
    // ------------------------------------------------------------------
    {
      const preview = await aiAutoPublishAgentService.previewAutoPublish({
        targetSystem: 'study_materials',
        tnpscGroup: 'group1',
        subject: 'General Studies',
        standard: 6,
        unitId: 91,
        lessonId: g1LessonId,
        lessonTitle: g1LessonTitle,
        language: 'english',
        difficulty: 'all',
        scope: 'all_matching',
      });

      assert.strictEqual(preview.totalMatching, 5, 'Should match exactly 5 Group 1 Study Materials rows');
      assert.strictEqual(preview.readyToPublishCount, 2, 'Only 2 valid staging rows should be ready to publish');
      assert.strictEqual(preview.alreadyPublishedCount, 1, '1 already published row must be skipped');
      assert.strictEqual(preview.invalidRejectedCount, 2, '2 invalid/no-explanation rows must be rejected');

      const exec = await aiAutoPublishAgentService.executeAutoPublish(
        {
          targetSystem: 'study_materials',
          tnpscGroup: 'group1',
          subject: 'General Studies',
          standard: 6,
          unitId: 91,
          lessonId: g1LessonId,
          lessonTitle: g1LessonTitle,
          language: 'english',
          difficulty: 'all',
          scope: 'all_matching',
          idempotencyKey: `idem_${tag}_g1`,
        },
        'test-admin'
      );
      executionIds.push(exec.executionId);

      assert.strictEqual(exec.status, 'completed');
      assert.strictEqual(exec.publishedCount, 2);
      assert.strictEqual(exec.failedCount, 0);

      // Verify idempotency: re-running with same idempotencyKey returns same execution without re-publishing
      const execAgain = await aiAutoPublishAgentService.executeAutoPublish(
        {
          targetSystem: 'study_materials',
          tnpscGroup: 'group1',
          subject: 'General Studies',
          standard: 6,
          unitId: 91,
          lessonId: g1LessonId,
          lessonTitle: g1LessonTitle,
          language: 'english',
          difficulty: 'all',
          scope: 'all_matching',
          idempotencyKey: `idem_${tag}_g1`,
        },
        'test-admin'
      );
      assert.strictEqual(execAgain.executionId, exec.executionId);

      // Check DB statuses: valid1 & valid2 published; invalid & noExp STILL staging; main_practice STILL staging
      const stRows = (
        await pool.query(`SELECT id, status FROM questions WHERE id = ANY($1::int[])`, [
          [g1Valid1, g1Valid2, g1Invalid, g1NoExp, g1MainPractice, g2aValid, g4Valid1],
        ])
      ).rows;
      const stMap = new Map<number, string>(stRows.map((r: any) => [Number(r.id), String(r.status)]));
      assert.strictEqual(stMap.get(g1Valid1), 'published');
      assert.strictEqual(stMap.get(g1Valid2), 'published');
      assert.strictEqual(stMap.get(g1Invalid), 'staging', 'Invalid question must NOT be published');
      assert.strictEqual(stMap.get(g1NoExp), 'staging', 'No-explanation question must NOT be published');
      assert.strictEqual(stMap.get(g1MainPractice), 'staging', 'Main Practice question must NOT be published during Study Materials run');
      assert.strictEqual(stMap.get(g2aValid), 'staging', 'Group 2A question must remain untouched');
      assert.strictEqual(stMap.get(g4Valid1), 'staging', 'Group 4 question must remain untouched');

      // Test 8: Student-facing query sees ONLY the 3 published Group 1 Study Materials questions (2 new + 1 existing)
      const studentVisible = await pool.query(
        `SELECT id, explanation FROM questions
         WHERE status = 'published' AND target_system = 'study_materials'
           AND category = 'group1' AND unit_id = 91 AND lesson_id = $1`,
        [g1LessonId]
      );
      assert.strictEqual(studentVisible.rows.length, 3);
      for (const r of studentVisible.rows) {
        assert.ok(String(r.explanation || '').length >= 25, 'Every student-visible question must retain detailed explanation');
      }

      console.log('PASS [Tests 1, 4, 5, 6, 8]: Group 1 published only 2 eligible, skipped 1 already-published, rejected invalid & missing-explanation, verified student query');
    }

    // ------------------------------------------------------------------
    // TEST 2: Group 2A -> Group 1 and Group 4 remain completely untouched
    // ------------------------------------------------------------------
    {
      const exec2a = await aiAutoPublishAgentService.executeAutoPublish(
        {
          targetSystem: 'study_materials',
          tnpscGroup: 'group2a',
          subject: 'General Tamil',
          standard: 6,
          unitId: 92,
          language: 'tamil',
          difficulty: 'all',
          scope: 'all_matching',
        },
        'test-admin'
      );
      executionIds.push(exec2a.executionId);
      assert.strictEqual(exec2a.publishedCount, 1);
      assert.deepStrictEqual(exec2a.publishedIds, [g2aValid]);

      const g4Check = (await pool.query(`SELECT status FROM questions WHERE id = $1`, [g4Valid1])).rows[0];
      assert.strictEqual(g4Check.status, 'staging', 'Group 4 must remain untouched when publishing Group 2A');
      console.log('PASS [Test 2]: Group 2A published cleanly while Group 1 & Group 4 remained untouched');
    }

    // ------------------------------------------------------------------
    // TEST 3 & TEST 7: Group 4 + Simulated publishing failure on g4Valid2 + Failed-only retry
    // ------------------------------------------------------------------
    {
      const execG4 = await aiAutoPublishAgentService.executeAutoPublish(
        {
          targetSystem: 'study_materials',
          tnpscGroup: 'group4',
          subject: 'General Studies',
          standard: 8,
          unitId: 93,
          language: 'english',
          difficulty: 'all',
          scope: 'all_matching',
        },
        'test-admin',
        { simulateFailureIds: [g4Valid2] }
      );
      executionIds.push(execG4.executionId);
      assert.strictEqual(execG4.status, 'partial');
      assert.strictEqual(execG4.publishedCount, 1);
      assert.strictEqual(execG4.failedCount, 1);
      assert.deepStrictEqual(execG4.publishedIds, [g4Valid1]);
      assert.deepStrictEqual(execG4.failedIds, [g4Valid2]);

      // Retry ONLY failed questions -> g4Valid2 publishes, g4Valid1 is NOT duplicated
      const retried = await aiAutoPublishAgentService.retryFailedQuestions(execG4.executionId, 'test-admin');
      assert.strictEqual(retried.status, 'completed');
      assert.strictEqual(retried.publishedCount, 2);
      assert.strictEqual(retried.failedCount, 0);
      assert.strictEqual(new Set(retried.publishedIds).size, 2);
      console.log('PASS [Tests 3 & 7]: Group 4 simulated failure recovered via failed-only retry without duplicating already published question');
    }

    // ------------------------------------------------------------------
    // TEST 9b: Switch to Main Practice Question Bank -> publishes ONLY Main Practice row
    // ------------------------------------------------------------------
    {
      const execMp = await aiAutoPublishAgentService.executeAutoPublish(
        {
          targetSystem: 'main_practice',
          tnpscGroup: 'group1',
          subject: 'General Studies',
          standard: 6,
          unitId: 91,
          lessonId: g1LessonId,
          language: 'english',
          difficulty: 'all',
          scope: 'all_matching',
        },
        'test-admin'
      );
      executionIds.push(execMp.executionId);
      assert.strictEqual(execMp.publishedCount, 1);
      assert.deepStrictEqual(execMp.publishedIds, [g1MainPractice]);

      const mpStatus = (await pool.query(`SELECT status FROM questions WHERE id = $1`, [g1MainPractice])).rows[0];
      assert.strictEqual(mpStatus.status, 'published');
      console.log('PASS [Test 9]: Target system isolation verified (Study Materials vs Main Practice Question Bank)');
    }

    console.log('\nALL 9 AI AUTO PUBLISH AGENT INTEGRATION TESTS PASSED!\n');
  } catch (err) {
    console.error('AI AUTO PUBLISH AGENT TEST SUITE FAILED:', err);
    process.exitCode = 1;
  } finally {
    if (seededIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [seededIds]).catch(() => {});
    }
    if (executionIds.length > 0) {
      await pool.query(`DELETE FROM ai_auto_publish_executions WHERE execution_id = ANY($1::text[])`, [executionIds]).catch(() => {});
    }
    await pool.end();
  }
}

run();
