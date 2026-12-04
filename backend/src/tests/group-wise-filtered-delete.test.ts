/**
 * 9-Case Verification Suite: TNPSC Group-Wise Delete All Filtered Questions
 *
 * Tests strict group isolation across Group 1, Group 2A, and Group 4 against real PostgreSQL
 * using ONLY synthetic rows scoped by a unique RUN_TAG lesson prefix (zero existing DB rows touched).
 * Verifies DB counts for all three groups after EVERY single test case.
 */

import assert from 'assert';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import pool from '../db';
import {
  ALL_GROUPS_CONFIRMATION_TOKEN,
  previewSafeFilteredDelete,
  executeSafeFilteredDelete,
} from '../utils/questionFilteredDelete';

const RUN_TAG = `GW_DEL_TEST_${Date.now()}`;

interface SeedRow {
  category: string;
  examGroupId: string;
  subject: string;
  subjectId: string;
  standard: number;
  unitId: number;
  lessonTitle: string;
  targetSystem: 'study_materials' | 'main_practice';
  status?: string;
  difficulty?: string;
}

async function seedSyntheticQuestions(rows: SeedRow[]): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const res = await pool.query(
      `INSERT INTO questions (
         category, exam_group_id, subject, subject_id, class_id, standard_id, unit_id,
         lesson_title, topic, difficulty, tag, question_text, options,
         option_a, option_b, option_c, option_d, correct_answer, explanation,
         status, target_system, language
       )
       VALUES (
         $1, $2, $3, $4, $5, $5, $6,
         $7, $7, $8, $9, $10, $11::jsonb,
         'Opt A', 'Opt B', 'Opt C', 'Opt D', 0, 'Synthetic test explanation.',
         $12, $13, 'english'
       )
       RETURNING id`,
      [
        r.category,
        r.examGroupId,
        r.subject,
        r.subjectId,
        r.standard,
        r.unitId,
        r.lessonTitle,
        r.difficulty || 'Medium',
        `${r.category.toUpperCase()} Test`,
        `[${RUN_TAG} #${i + 1}] Synthetic ${r.category} ${r.subject} Std ${r.standard} Unit ${r.unitId} question?`,
        JSON.stringify(['Opt A', 'Opt B', 'Opt C', 'Opt D']),
        r.status || 'staging',
        r.targetSystem,
      ]
    );
    ids.push(Number(res.rows[0].id));
  }
  return ids;
}

async function getSyntheticGroupCounts(lessonPrefix: string, targetSystem: 'study_materials' | 'main_practice') {
  const targetCond =
    targetSystem === 'study_materials'
      ? `target_system = 'study_materials'`
      : `(target_system = 'main_practice' OR target_system IS NULL)`;
  const res = await pool.query(
    `SELECT LOWER(TRIM(COALESCE(category, ''))) AS cat, COUNT(*)::int AS cnt
     FROM questions
     WHERE lesson_title LIKE $1 AND ${targetCond}
     GROUP BY 1`,
    [`${lessonPrefix}%`]
  );
  const counts = { group1: 0, group2a: 0, group4: 0 };
  for (const r of res.rows) {
    const cat = String(r.cat);
    const cnt = Number(r.cnt);
    if (cat === 'group1') counts.group1 += cnt;
    else if (cat === 'group2' || cat === 'group2a' || cat === 'group2_2a') counts.group2a += cnt;
    else if (cat === 'group4' || cat === 'vao' || cat === 'group4_vao') counts.group4 += cnt;
  }
  return counts;
}

async function runTests() {
  console.log(`\n=== Running 9-Case Group-Wise Filtered Delete Verification (${RUN_TAG}) ===\n`);

  // Record existing production row count before tests to prove 0 production rows are ever touched
  const prodBeforeRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`, [
    `${RUN_TAG}%`,
  ]);
  const prodCountBefore = Number(prodBeforeRes.rows[0].cnt);

  const client = await pool.connect();
  try {
    // -------------------------------------------------------------------------
    // TEST 1: Select Group 1 -> Delete filtered questions -> ONLY Group 1 deleted
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T1`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group1', examGroupId: 'group1', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2', examGroupId: 'group2', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
      ]);

      const preview = await previewSafeFilteredDelete(client, 'study_materials', {
        category: 'group1',
        lessonTitle: lesson,
      });
      assert.strictEqual(preview.ok, true);
      if (preview.ok) {
        assert.strictEqual(preview.matchingCount, 2);
        assert.strictEqual(preview.groupLabel, 'TNPSC Group 1');
      }

      const del = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'group1',
        lessonTitle: lesson,
      });
      assert.strictEqual(del.ok, true);
      if (del.ok) assert.strictEqual(del.deletedCount, 2);

      const after = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(after, { group1: 0, group2a: 2, group4: 3 });
      console.log('PASS [Test 1]: Group 1 delete -> deleted 2 Group 1; preserved Group 2A (2) and Group 4 (3).');
    }

    // -------------------------------------------------------------------------
    // TEST 2: Select Group 2A -> Delete filtered questions -> ONLY Group 2A deleted
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T2`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'General Studies', subjectId: 'general-studies', standard: 7, unitId: 2, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'General Studies', subjectId: 'general-studies', standard: 7, unitId: 2, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2', examGroupId: 'group2', subject: 'General Studies', subjectId: 'general-studies', standard: 7, unitId: 2, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Studies', subjectId: 'general-studies', standard: 7, unitId: 2, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Studies', subjectId: 'general-studies', standard: 7, unitId: 2, lessonTitle: lesson, targetSystem: 'study_materials' },
      ]);

      const del = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'group2a',
        lessonTitle: lesson,
      });
      assert.strictEqual(del.ok, true);
      if (del.ok) assert.strictEqual(del.deletedCount, 2);

      const after = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(after, { group1: 1, group2a: 0, group4: 2 });
      console.log('PASS [Test 2]: Group 2A delete -> deleted 2 Group 2A; preserved Group 1 (1) and Group 4 (2).');
    }

    // -------------------------------------------------------------------------
    // TEST 3: Select Group 4 -> Delete filtered questions -> ONLY Group 4 deleted
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T3`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'General Tamil', subjectId: 'general-tamil', standard: 8, unitId: 3, lessonTitle: lesson, targetSystem: 'main_practice' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'General Tamil', subjectId: 'general-tamil', standard: 8, unitId: 3, lessonTitle: lesson, targetSystem: 'main_practice' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Tamil', subjectId: 'general-tamil', standard: 8, unitId: 3, lessonTitle: lesson, targetSystem: 'main_practice' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Tamil', subjectId: 'general-tamil', standard: 8, unitId: 3, lessonTitle: lesson, targetSystem: 'main_practice' },
      ]);

      const del = await executeSafeFilteredDelete(client, 'main_practice', {
        category: 'group4',
        lessonTitle: lesson,
      });
      assert.strictEqual(del.ok, true);
      if (del.ok) assert.strictEqual(del.deletedCount, 2);

      const after = await getSyntheticGroupCounts(lesson, 'main_practice');
      assert.deepStrictEqual(after, { group1: 1, group2a: 1, group4: 0 });
      console.log('PASS [Test 3]: Group 4 delete -> deleted 2 Group 4; preserved Group 1 (1) and Group 2A (1).');
    }

    // -------------------------------------------------------------------------
    // TEST 4: Select Group 1 + General Studies -> ONLY Group 1 General Studies deleted
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T4`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group1', examGroupId: 'group1', subject: 'General Tamil', subjectId: 'general-tamil', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'General Studies', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
      ]);

      const del = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'group1',
        subject: 'General Studies',
        lessonTitle: lesson,
      });
      assert.strictEqual(del.ok, true);
      if (del.ok) assert.strictEqual(del.deletedCount, 1);

      const after = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(after, { group1: 1, group2a: 1, group4: 1 });
      console.log('PASS [Test 4]: Group 1 + General Studies -> deleted 1; preserved Group 1 Tamil (1), Group 2A GS (1), Group 4 GS (1).');
    }

    // -------------------------------------------------------------------------
    // TEST 5: Select Group 1 + 6th Standard + Unit 1 -> ONLY matching Group 1 deleted
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T5`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group1', examGroupId: 'group1', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 2, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group1', examGroupId: 'group1', subject: 'Science', subjectId: 'general-studies', standard: 7, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
      ]);

      const del = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'group1',
        classId: '6',
        unitId: '1',
        lessonTitle: lesson,
      });
      assert.strictEqual(del.ok, true);
      if (del.ok) assert.strictEqual(del.deletedCount, 1);

      const after = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(after, { group1: 2, group2a: 1, group4: 1 });
      console.log('PASS [Test 5]: Group 1 + Std 6 + Unit 1 -> deleted 1; preserved other Group 1 (2), Group 2A (1), Group 4 (1).');
    }

    // -------------------------------------------------------------------------
    // TEST 6, 7, 8: Missing / Empty / Invalid Group -> Backend REJECTS (HTTP 400, 0 deleted)
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T678`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'Science', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
      ]);

      // Test 6: Empty group string
      const t6 = await executeSafeFilteredDelete(client, 'study_materials', {
        category: '',
        lessonTitle: lesson,
      });
      assert.strictEqual(t6.ok, false);
      if (!t6.ok) assert.strictEqual(t6.statusCode, 400);

      // Test 7: Invalid / manipulated group value
      const t7a = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'group99',
        lessonTitle: lesson,
      });
      assert.strictEqual(t7a.ok, false);
      if (!t7a.ok) assert.strictEqual(t7a.statusCode, 400);

      const t7b = await executeSafeFilteredDelete(client, 'study_materials', {
        category: "group1' OR '1'='1",
        lessonTitle: lesson,
      });
      assert.strictEqual(t7b.ok, false);
      if (!t7b.ok) assert.strictEqual(t7b.statusCode, 400);

      // Test 8: Missing group parameter completely
      const t8 = await executeSafeFilteredDelete(client, 'study_materials', {
        lessonTitle: lesson,
      });
      assert.strictEqual(t8.ok, false);
      if (!t8.ok) assert.strictEqual(t8.statusCode, 400);

      const after = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(after, { group1: 1, group2a: 1, group4: 1 });
      console.log('PASS [Tests 6, 7, 8]: Empty, invalid, SQL-injected, and missing group parameters all rejected (400) with 0 deletions.');
    }

    // -------------------------------------------------------------------------
    // TEST 9: Select All TNPSC Groups -> Requires explicit all-groups confirmation
    // -------------------------------------------------------------------------
    {
      const lesson = `${RUN_TAG}_T9`;
      await seedSyntheticQuestions([
        { category: 'group1', examGroupId: 'group1', subject: 'History', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group2a', examGroupId: 'group2a', subject: 'History', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
        { category: 'group4', examGroupId: 'group4', subject: 'History', subjectId: 'general-studies', standard: 6, unitId: 1, lessonTitle: lesson, targetSystem: 'study_materials' },
      ]);

      // Without explicit confirmAllGroups -> blocked
      const blockedNoFlag = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'all',
        lessonTitle: lesson,
      });
      assert.strictEqual(blockedNoFlag.ok, false);
      if (!blockedNoFlag.ok) assert.strictEqual(blockedNoFlag.statusCode, 400);

      // With confirmAllGroups=true but missing token -> blocked on execute
      const blockedNoToken = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'all',
        lessonTitle: lesson,
        confirmAllGroups: true,
      });
      assert.strictEqual(blockedNoToken.ok, false);
      if (!blockedNoToken.ok) assert.strictEqual(blockedNoToken.statusCode, 400);

      // Verify 0 deleted so far
      const mid = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(mid, { group1: 1, group2a: 1, group4: 1 });

      // Preview with confirmAllGroups=true returns per-group breakdown
      const preview = await previewSafeFilteredDelete(client, 'study_materials', {
        category: 'all',
        lessonTitle: lesson,
        confirmAllGroups: true,
      });
      assert.strictEqual(preview.ok, true);
      if (preview.ok) {
        assert.strictEqual(preview.mode, 'all_groups');
        assert.strictEqual(preview.matchingCount, 3);
        assert.strictEqual(preview.groupBreakdown.group1, 1);
        assert.strictEqual(preview.groupBreakdown.group2a, 1);
        assert.strictEqual(preview.groupBreakdown.group4, 1);
      }

      // Execute with explicit confirmAllGroups + token -> deletes all 3 matching synthetic rows
      const execAll = await executeSafeFilteredDelete(client, 'study_materials', {
        category: 'all',
        lessonTitle: lesson,
        confirmAllGroups: true,
        confirmationToken: ALL_GROUPS_CONFIRMATION_TOKEN,
      });
      assert.strictEqual(execAll.ok, true);
      if (execAll.ok) assert.strictEqual(execAll.deletedCount, 3);

      const after = await getSyntheticGroupCounts(lesson, 'study_materials');
      assert.deepStrictEqual(after, { group1: 0, group2a: 0, group4: 0 });
      console.log('PASS [Test 9]: All TNPSC Groups blocked without explicit confirmation; preview breakdown + confirmed delete succeeded.');
    }

    // Verify ZERO existing production rows were touched!
    const prodAfterRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title NOT LIKE $1`, [
      `${RUN_TAG}%`,
    ]);
    const prodCountAfter = Number(prodAfterRes.rows[0].cnt);
    assert.strictEqual(
      prodCountAfter,
      prodCountBefore,
      `CRITICAL: Production question count changed (${prodCountBefore} -> ${prodCountAfter})!`
    );
    console.log(`\nVERIFIED: Production database row count untouched (${prodCountBefore} -> ${prodCountAfter}).`);
    console.log('\nALL 9 GROUP-WISE FILTERED DELETE TEST CASES PASSED SUCCESSFULLY!\n');
  } finally {
    client.release();
    // Clean up ONLY synthetic test rows created by this test run
    await pool.query(`DELETE FROM questions WHERE lesson_title LIKE $1`, [`${RUN_TAG}%`]).catch(() => {});
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});
