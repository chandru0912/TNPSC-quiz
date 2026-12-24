/**
 * mock-test-question-bank-sync.test.ts
 *
 * Verifies that the Mock Test MCQ Generator uses the Question Bank as its single
 * source of truth: only active (not soft-deleted), published, verified questions
 * are counted/selected, and the generator counts match the reconciliation report.
 *
 * Read-only: does not insert, update or delete any rows.
 */

import assert from 'assert';
import 'dotenv/config';
import dbMod from '../db';
import {
  getGeneratorPoolAvailability,
  getGeneratorQuestionBankList,
  generateMockTestQuestionPool,
  getQuestionBankReconciliationReport,
  validateSelectedMockTestQuestions,
} from '../services/mockTestService';

const pool = (dbMod as any).default || dbMod;

async function main() {
  const db = (
    await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS active_all,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL AND status = 'published'
            AND COALESCE(verification_status, 'verified') <> 'rejected'
            AND correct_answer BETWEEN 0 AND 3
        )::int AS eligible,
        COUNT(*) FILTER (
          WHERE status = 'published'
            AND COALESCE(verification_status, 'verified') <> 'rejected'
            AND correct_answer BETWEEN 0 AND 3
        )::int AS published_incl_deleted,
        COUNT(*) FILTER (
          WHERE deleted_at IS NOT NULL AND status = 'published'
            AND COALESCE(verification_status, 'verified') <> 'rejected'
            AND correct_answer BETWEEN 0 AND 3
        )::int AS deleted_published
      FROM questions
    `)
  ).rows[0];
  console.log('PostgreSQL ground truth:', db);

  // 1. Reconciliation report (Question Bank side) uses the eligible predicate.
  const report = await getQuestionBankReconciliationReport();
  assert.strictEqual(report.mockTestEligibleQuestions, db.eligible, 'report eligible count matches DB');
  assert.strictEqual(report.totalQuestionBankQuestions, db.active_all, 'report active total matches DB');
  assert.strictEqual(report.historicalMockTestAttempts > 0, true, 'historical mock test attempts preserved');

  // 2. Generator availability == Question Bank eligible count (never soft-deleted rows).
  const availability = await getGeneratorPoolAvailability({ mode: 'full_length' });
  assert.strictEqual(availability.totalAvailable, db.eligible, 'generator availability matches approved count');
  if (db.published_incl_deleted !== db.eligible) {
    assert.notStrictEqual(
      availability.totalAvailable,
      db.published_incl_deleted,
      `soft-deleted published rows (${db.deleted_published}) must not leak into generator availability`
    );
  }

  // 3. Embedded generator question bank table reports the same total.
  const list = await getGeneratorQuestionBankList({ mode: 'full_length', limit: 100 });
  assert.strictEqual(list.total, db.eligible, 'generator bank table total matches approved count');

  // 4. Group filters (Group 1 / Group 2 / Group 2A) stay within eligible rows.
  for (const group of ['Group 1', 'Group 2', 'Group 2A']) {
    const g = await getGeneratorPoolAvailability({ mode: 'full_length', group });
    assert.ok(g.totalAvailable <= db.eligible, `${group} count cannot exceed eligible total`);
    assert.ok(g.totalAvailable >= 0, `${group} count is non-negative`);
  }

  // 5. Tamil / English filters stay within eligible rows.
  for (const language of ['english', 'tamil']) {
    const l = await getGeneratorPoolAvailability({ mode: 'full_length', language });
    assert.ok(l.totalAvailable <= db.eligible, `${language} count cannot exceed eligible total`);
  }

  // 6. Standard/Unit narrowing uses the same eligibility rules.
  const firstScope = (
    await pool.query(`
      SELECT COALESCE(standard_id, class_id)::int AS std, unit_id::int AS unit
      FROM questions
      WHERE deleted_at IS NULL AND status = 'published'
        AND COALESCE(verification_status, 'verified') <> 'rejected'
        AND correct_answer BETWEEN 0 AND 3
        AND COALESCE(standard_id, class_id) IS NOT NULL AND unit_id IS NOT NULL
      ORDER BY std, unit LIMIT 1
    `)
  ).rows[0];
  if (firstScope) {
    const scoped = await getGeneratorPoolAvailability({
      mode: 'full_length',
      standards: [firstScope.std],
      units: [firstScope.unit],
    });
    const expected = Number(
      (
        await pool.query(
          `SELECT COUNT(*)::int AS c FROM questions
           WHERE deleted_at IS NULL AND status = 'published'
             AND COALESCE(verification_status, 'verified') <> 'rejected'
             AND correct_answer BETWEEN 0 AND 3
             AND COALESCE(standard_id, class_id) = $1 AND unit_id = $2`,
          [firstScope.std, firstScope.unit]
        )
      ).rows[0].c
    );
    assert.strictEqual(scoped.totalAvailable, expected, 'standard/unit scoped count matches DB');
  }

  // 7. Generated pool: no duplicates, only eligible IDs.
  const eligibleIds = new Set(
    (
      await pool.query(`
        SELECT id FROM questions
        WHERE deleted_at IS NULL AND status = 'published'
          AND COALESCE(verification_status, 'verified') <> 'rejected'
          AND correct_answer BETWEEN 0 AND 3
      `)
    ).rows.map((r: any) => Number(r.id))
  );
  if (db.eligible > 0) {
    const generated = await generateMockTestQuestionPool({
      mode: 'full_length',
      totalQuestions: Math.min(db.eligible, 10),
    });
    const ids = generated.questions.map((q) => q.id);
    assert.strictEqual(new Set(ids).size, ids.length, 'generated test contains no duplicate question IDs');
    assert.ok(ids.every((id) => eligibleIds.has(id)), 'every generated question is an active approved Question Bank row');
  }

  // 8. Requesting more than available fails with the eligible count (no fake questions).
  if (db.eligible < 200) {
    let error: any = null;
    try {
      await generateMockTestQuestionPool({ mode: 'full_length', totalQuestions: db.eligible + 1 });
    } catch (e) {
      error = e;
    }
    assert.ok(error, 'over-request must reject');
    assert.strictEqual(error.statusCode, 400, 'over-request returns 400');
    assert.strictEqual(error.eligibleCount, db.eligible, 'over-request reports actual available count');
  }

  // 9. Soft-deleted question IDs are rejected by manual selection validation.
  const deletedId = (
    await pool.query(
      `SELECT id FROM questions WHERE deleted_at IS NOT NULL AND status = 'published' LIMIT 1`
    )
  ).rows[0]?.id;
  if (deletedId) {
    const v = await validateSelectedMockTestQuestions([Number(deletedId)]);
    assert.strictEqual(v.valid, false, 'soft-deleted question cannot be selected');
    assert.ok(
      v.missingIds.includes(Number(deletedId)) || v.invalidIds.includes(Number(deletedId)),
      'soft-deleted question is reported missing/invalid'
    );
  }

  // 10. Historical attempts untouched by the read-only checks above.
  const attemptsAfter = Number((await pool.query(`SELECT COUNT(*)::int AS c FROM mock_test_attempts`)).rows[0].c);
  assert.strictEqual(attemptsAfter, report.historicalMockTestAttempts, 'attempt count unchanged');

  console.log('✓ Question Bank / Mock Test generator synchronization verified');
}

main()
  .catch((err) => {
    console.error('✗ Sync verification failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
