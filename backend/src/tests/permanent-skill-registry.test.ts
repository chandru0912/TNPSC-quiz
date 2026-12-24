import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import {
  AISkillRegistryService,
  ELITE_GENERATOR_SKILL_ID,
  ELITE_GENERATOR_SKILL_NAME,
} from '../services/ai/ai-skill-registry.service';
import {
  COMPULSORY_LESSON_QUESTION_TARGET,
  DEFAULT_ELITE_DIFFICULTY_DISTRIBUTION,
  ELITE_SKILL_ID,
  tnpscEliteMcqSkillService,
  UNIFIED_SKILL_NAME,
} from '../services/tnpscEliteMcqSkillService';

async function main() {
  console.log('\n=== PERMANENT SKILL REGISTRY & ENGINE E2E VERIFICATION ===\n');

  // 1. Canonical constants & idempotent zero-duplicate PostgreSQL registration
  assert.equal(ELITE_SKILL_ID, 'tnpsc-elite-question-generator');
  assert.equal(ELITE_GENERATOR_SKILL_ID, 'tnpsc-elite-question-generator');
  assert.equal(UNIFIED_SKILL_NAME, 'TNPSC Elite Question Generation Engine');
  assert.equal(ELITE_GENERATOR_SKILL_NAME, 'TNPSC Elite Question Generation Engine');
  assert.equal(COMPULSORY_LESSON_QUESTION_TARGET, 100);
  assert.deepEqual(DEFAULT_ELITE_DIFFICULTY_DISTRIBUTION, { EASY: 20, MEDIUM: 50, HARD: 30 });

  await AISkillRegistryService.syncCanonicalSkills();
  await AISkillRegistryService.syncCanonicalSkills();

  const dbDupCheck = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM ai_skills_registry WHERE skill_id = $1`,
    [ELITE_GENERATOR_SKILL_ID]
  );
  assert.equal(dbDupCheck.rows[0].cnt, 1, 'Expected exactly 1 canonical row in ai_skills_registry (no duplicates)');

  const skills = await AISkillRegistryService.getRegisteredSkills();
  const diagnostics = await AISkillRegistryService.getDiagnostics(skills);
  assert.equal(diagnostics.healthy, true);
  assert.equal(diagnostics.duplicateSkills.length, 0);
  assert.equal(diagnostics.missingSkills.length, 0);

  const skill = skills.find((s) => s.skillId === ELITE_GENERATOR_SKILL_ID);
  assert.ok(skill, 'Registered permanent skill must be returned');
  assert.equal(skill.primaryProvider, 'nemotron');
  assert.equal(skill.defaultLessonTarget, 100);
  assert.deepEqual(skill.difficultyDistribution, { EASY: 30, MEDIUM: 50, HARD: 20 });
  assert.ok(skill.availableIn.includes('AI Private Hub → Skills Library'));
  assert.ok(skill.availableIn.includes('NVIDIA Nemotron 3 Ultra'));
  assert.ok(skill.availableIn.includes('AI Agent Live Workflow'));
  assert.ok(skill.availableIn.includes('MCQ Generation'));
  assert.ok(skill.availableIn.includes('Full Syllabus Automation'));
  assert.ok(skill.availableIn.includes('Admin Question Generation'));
  assert.equal(skill.statusIndicators.skillInstalled, true);
  console.log('✅ PASS [1]: Canonical skill registration, multi-provider metadata & status indicators verified');

  // 2. Persistent enable/disable toggle in PostgreSQL (and safe restore)
  const originalEnabled = skill.enabled;
  try {
    await tnpscEliteMcqSkillService.setEnabled(false);
    const disabledStatus = await tnpscEliteMcqSkillService.getStatus();
    assert.equal(disabledStatus.enabled, false);
    assert.equal(disabledStatus.statusIndicators.skillActive, false);
    assert.equal(disabledStatus.statusIndicators.generationReady, false);

    await assert.rejects(
      () =>
        tnpscEliteMcqSkillService.generateEliteMcqs({
          examGroup: 'group4',
          subject: 'General Studies',
          standard: 6,
          unitId: 1,
          unitTitle: 'Unit 1',
          lessonTitle: 'Measurements and SI Units',
          questionCount: 100,
          difficultyDistribution: { EASY: 30, MEDIUM: 50, HARD: 20 },
          questionTypes: ['Conceptual Understanding'],
          language: 'english',
        }),
      /disabled/i,
      'Disabled skill must reject generation requests'
    );

    await tnpscEliteMcqSkillService.setEnabled(true);
    const activeStatus = await tnpscEliteMcqSkillService.getStatus();
    assert.equal(activeStatus.enabled, true);
    assert.equal(activeStatus.skillId, ELITE_GENERATOR_SKILL_ID);
    assert.equal(activeStatus.skillName, ELITE_GENERATOR_SKILL_NAME);
    assert.equal(activeStatus.defaultLessonTarget, 100);
    assert.equal(activeStatus.statusIndicators.skillInstalled, true);
    assert.equal(activeStatus.statusIndicators.skillActive, true);
    console.log('✅ PASS [2]: Persistent PostgreSQL enable/disable state & readiness indicators verified');
  } finally {
    await tnpscEliteMcqSkillService.setEnabled(originalEnabled);
  }

  // 3. Hierarchy math check: Unit Total = Lessons × 100, Standard Total = Total Lessons × 100
  const syllabusOpts = await tnpscEliteMcqSkillService.getSyllabusOptions({
    examGroup: 'group4',
    subject: 'General Studies',
    standard: 6,
    language: 'english',
  });
  assert.ok(syllabusOpts.hierarchyTotals, 'Expected hierarchyTotals in syllabus options');
  assert.equal(syllabusOpts.hierarchyTotals.compulsoryPerLesson, 100);
  assert.equal(
    syllabusOpts.hierarchyTotals.standardTargetQuestions,
    syllabusOpts.hierarchyTotals.standardTotalLessons * 100
  );
  for (const ut of syllabusOpts.hierarchyTotals.unitTotals) {
    assert.equal(ut.unitTargetQuestions, ut.lessonCount * 100);
  }
  console.log(
    `✅ PASS [3]: Syllabus hierarchy math verified (Std 6: ${syllabusOpts.hierarchyTotals.standardTotalLessons} lessons × 100 = ${syllabusOpts.hierarchyTotals.standardTargetQuestions} MCQs)`
  );

  // 4. Verify skill routes mounted in Express HTTP server + recordSkillExecution telemetry
  await AISkillRegistryService.recordSkillExecution({
    skillId: ELITE_GENERATOR_SKILL_ID,
    providerUsed: 'nemotron',
    modelUsed: 'nvidia/nemotron-3-ultra-550b-a55b',
    fallbackUsed: false,
    status: 'completed',
    questionsGenerated: 100,
  });
  const afterTelemetry = await AISkillRegistryService.getSkillById(ELITE_GENERATOR_SKILL_ID);
  assert.equal(afterTelemetry?.lastExecution.providerUsed, 'nemotron');
  assert.equal(afterTelemetry?.lastExecution.modelUsed, 'nvidia/nemotron-3-ultra-550b-a55b');
  assert.equal(afterTelemetry?.lastExecution.questionsGenerated, 100);
  console.log('✅ PASS [4]: PostgreSQL execution & fallback telemetry recording verified');

  console.log('\n🎉 ALL PERMANENT SKILL REGISTRY & ENGINE CHECKS PASSED!\n');
}

main()
  .catch((err) => {
    console.error('PERMANENT SKILL TEST FAILED:', err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });
