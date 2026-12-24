/**
 * recoverFromNeonPitrBranch.ts
 *
 * Safe, Idempotent Point-in-Time Recovery (PITR) Merge Utility for Neon PostgreSQL.
 *
 * Usage:
 *   1. In Neon Console -> Branches -> Create Branch -> Point-in-time: 2026-12-07T20:00:00Z
 *   2. Copy the read-only/isolated recovery branch connection string into RECOVERY_DATABASE_URL
 *   3. Dry run (read-only verification):
 *        $env:RECOVERY_DATABASE_URL="postgresql://..."
 *        npx tsx src/scripts/recoverFromNeonPitrBranch.ts --dry-run
 *   4. Apply safe idempotent merge into Production (preserves all existing rows & keeps status='staging'):
 *        npx tsx src/scripts/recoverFromNeonPitrBranch.ts --apply
 */

import dotenv from 'dotenv';
dotenv.config();
import { Pool } from 'pg';

async function main() {
  const apply = process.argv.includes('--apply');
  const prodUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
  const recoveryUrl = process.env.RECOVERY_DATABASE_URL || '';

  if (!prodUrl) {
    console.error('ERROR: DATABASE_URL is not set.');
    process.exit(1);
  }
  if (!recoveryUrl) {
    console.error(
      'ERROR: RECOVERY_DATABASE_URL is not set.\n' +
        'Create a Neon PITR branch at 2026-12-07T20:00:00Z in Neon Console, set RECOVERY_DATABASE_URL, and re-run.'
    );
    process.exit(1);
  }

  const prodHost = new URL(prodUrl).hostname;
  const recHost = new URL(recoveryUrl).hostname;
  if (prodUrl === recoveryUrl) {
    console.error('SAFETY ABORT: RECOVERY_DATABASE_URL must point to an isolated Neon PITR branch, NOT Production.');
    process.exit(1);
  }

  console.log(`Mode: ${apply ? 'APPLY (IDEMPOTENT MERGE)' : 'DRY-RUN (READ-ONLY)'}`);
  console.log(`Production Host: ${prodHost}`);
  console.log(`Recovery Branch Host: ${recHost}`);

  const prodPool = new Pool({ connectionString: prodUrl });
  const recPool = new Pool({ connectionString: recoveryUrl });

  try {
    // 1. Fetch all Group 1 + General Studies + 6th Standard + Units 1-6 questions from isolated PITR branch
    const recRes = await recPool.query(`
      SELECT *
      FROM questions
      WHERE (LOWER(TRIM(COALESCE(category, ''))) IN ('group1', 'tnpsc group 1')
             OR LOWER(TRIM(COALESCE(exam_group_id, ''))) = 'group1')
        AND (LOWER(TRIM(COALESCE(subject, ''))) ILIKE '%general studies%'
             OR LOWER(TRIM(COALESCE(subject_id, ''))) = 'general-studies')
        AND (COALESCE(standard_id, class_id) = 6)
        AND unit_id BETWEEN 1 AND 6
      ORDER BY unit_id ASC, id ASC
    `);

    const existingIdsRes = await prodPool.query(`SELECT id, normalized_question_hash FROM questions`);
    const existingIds = new Set<number>(existingIdsRes.rows.map((r: any) => Number(r.id)));
    const existingHashes = new Set<string>(
      existingIdsRes.rows.map((r: any) => String(r.normalized_question_hash || '')).filter(Boolean)
    );

    const toRestore: any[] = [];
    let skippedExistingId = 0;
    let skippedDuplicateHash = 0;

    for (const row of recRes.rows) {
      const id = Number(row.id);
      const hash = String(row.normalized_question_hash || '');
      if (existingIds.has(id)) {
        skippedExistingId++;
        continue;
      }
      if (hash && existingHashes.has(hash)) {
        skippedDuplicateHash++;
        continue;
      }
      toRestore.push(row);
      if (hash) existingHashes.add(hash);
    }

    const byUnit: Record<number, number> = {};
    for (const r of toRestore) {
      const u = Number(r.unit_id);
      byUnit[u] = (byUnit[u] || 0) + 1;
    }

    console.log('\n=== RECOVERY PREVIEW ===');
    console.log({
      foundInPitrBranch: recRes.rows.length,
      existingInProduction: existingIds.size,
      skippedExistingId,
      skippedDuplicateHash,
      eligibleToRestore: toRestore.length,
      unitBreakdown: byUnit,
    });

    if (!apply) {
      console.log('\nDry-run complete. Re-run with --apply to merge these missing records into staging.');
      return;
    }

    const client = await prodPool.connect();
    let inserted = 0;
    try {
      await client.query('BEGIN');
      for (const q of toRestore) {
        // Always restore into status = 'staging' (NEVER auto-publish!), preserving original ID & metadata
        const res = await client.query(
          `INSERT INTO questions (
             id, category, unit_id, class_id, subject, lesson_title, topic, difficulty, tag,
             question_text, options, correct_answer, explanation, source_reference, status,
             created_at, updated_at, textbook_id, source_page, verification_status, lesson_id,
             target_system, language, exam_group_id, subject_id, standard_id,
             option_a, option_b, option_c, option_d, term, volume, source_pdf, lesson_number,
             normalized_question_hash, concept_fingerprint, duplicate_check_status,
             generation_batch_id, quality_score, quality_breakdown, question_type,
             model_id, validation_status, ai_provider
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9,
             $10, $11::jsonb, $12, $13, $14, 'staging',
             $15, CURRENT_TIMESTAMP, $16, $17, $18, $19,
             $20, $21, $22, $23, $24,
             $25, $26, $27, $28, $29, $30, $31, $32,
             $33, $34, $35,
             $36, $37, $38::jsonb, $39,
             $40, $41, $42
           )
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [
            q.id,
            q.category || 'group1',
            q.unit_id,
            q.class_id ?? 6,
            q.subject || 'General Studies',
            q.lesson_title,
            q.topic,
            q.difficulty || 'Moderate',
            q.tag,
            q.question_text,
            typeof q.options === 'string' ? q.options : JSON.stringify(q.options || []),
            q.correct_answer,
            q.explanation,
            q.source_reference,
            q.created_at || new Date(),
            q.textbook_id ?? null,
            q.source_page ?? null,
            q.verification_status || 'verified',
            q.lesson_id ?? null,
            q.target_system || 'study_materials',
            q.language || 'english',
            q.exam_group_id || 'group1',
            q.subject_id || 'general-studies',
            q.standard_id ?? 6,
            q.option_a ?? null,
            q.option_b ?? null,
            q.option_c ?? null,
            q.option_d ?? null,
            q.term ?? null,
            q.volume ?? null,
            q.source_pdf ?? null,
            q.lesson_number ?? null,
            q.normalized_question_hash ?? null,
            q.concept_fingerprint ?? null,
            q.duplicate_check_status ?? 'passed',
            q.generation_batch_id ?? null,
            q.quality_score ?? null,
            q.quality_breakdown ? JSON.stringify(q.quality_breakdown) : null,
            q.question_type ?? null,
            q.model_id ?? null,
            q.validation_status ?? 'verified',
            q.ai_provider ?? 'gemini',
          ]
        );
        if ((res.rowCount ?? 0) > 0) inserted++;
      }

      // Advance questions_id_seq safely past MAX(id)
      await client.query(`SELECT setval(pg_get_serial_sequence('questions', 'id'), COALESCE((SELECT MAX(id) FROM questions), 1), true)`);
      await client.query('COMMIT');
      console.log(`\nRECOVERY COMPLETE: Merged ${inserted} missing 6th Std Units 1-6 MCQs into staging (0 existing rows overwritten).`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await prodPool.end();
    await recPool.end();
  }
}

main().catch((err) => {
  console.error('RECOVERY FAILED:', err);
  process.exit(1);
});
