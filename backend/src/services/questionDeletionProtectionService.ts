/**
 * questionDeletionProtectionService.ts
 *
 * Permanent Data-Loss Prevention Layer for TNPSC Aspirant Orbit Question Bank:
 * 1. Additive soft-delete columns on `questions` (`deleted_at`, `deleted_by`, `deletion_reason`).
 * 2. Persistent `question_deletion_audit_logs` table storing full JSONB snapshots BEFORE any deletion.
 * 3. Transaction-safe `snapshotAndSoftDeleteQuestions()` replacing irreversible hard deletes.
 * 4. One-click `restoreSoftDeletedQuestions()` recovery support.
 */

import pool from '../db';

let protectionSchemaReady = false;

export async function ensureQuestionProtectionSchema(): Promise<void> {
  if (protectionSchemaReady) return;
  await pool.query(`
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS deleted_by VARCHAR(120);
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS deletion_reason TEXT;

    CREATE INDEX IF NOT EXISTS idx_questions_deleted_at
      ON questions (deleted_at) WHERE deleted_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS question_deletion_audit_logs (
      id BIGSERIAL PRIMARY KEY,
      action_type VARCHAR(60) NOT NULL,
      deleted_by VARCHAR(120) NOT NULL DEFAULT 'admin',
      deletion_reason TEXT,
      affected_count INT NOT NULL DEFAULT 0,
      question_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      restored_at TIMESTAMPTZ,
      restored_by VARCHAR(120),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_qdal_created_at
      ON question_deletion_audit_logs (created_at DESC);
  `);
  protectionSchemaReady = true;
}

export interface SoftDeleteMeta {
  actionType: 'single_delete' | 'bulk_delete' | 'filtered_delete';
  deletedBy?: string;
  reason?: string;
}

/**
 * Snapshots all matching active rows into `question_deletion_audit_logs` and performs a reversible
 * soft-delete (`deleted_at = CURRENT_TIMESTAMP`) inside the caller's transaction/client.
 */
export async function snapshotAndSoftDeleteQuestions(
  executor: { query: (sql: string, params?: any[]) => Promise<any> },
  questionIds: number[],
  meta: SoftDeleteMeta
): Promise<{ deletedCount: number; deletedIds: number[]; auditLogId: number | null }> {
  await ensureQuestionProtectionSchema();
  const validIds = Array.from(new Set(questionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
  if (validIds.length === 0) {
    return { deletedCount: 0, deletedIds: [], auditLogId: null };
  }

  const snapRes = await executor.query(
    `SELECT * FROM questions WHERE id = ANY($1::int[]) AND deleted_at IS NULL ORDER BY id ASC`,
    [validIds]
  );
  if (snapRes.rows.length === 0) {
    return { deletedCount: 0, deletedIds: [], auditLogId: null };
  }

  const foundIds = snapRes.rows.map((r: any) => Number(r.id));
  const actor = String(meta.deletedBy || 'admin').slice(0, 120);
  const reason = String(meta.reason || 'Admin Question Bank delete').slice(0, 500);

  const auditRes = await executor.query(
    `INSERT INTO question_deletion_audit_logs (
       action_type, deleted_by, deletion_reason, affected_count, question_ids_json, snapshot_json
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
     RETURNING id`,
    [
      meta.actionType,
      actor,
      reason,
      foundIds.length,
      JSON.stringify(foundIds),
      JSON.stringify(snapRes.rows),
    ]
  );

  const updRes = await executor.query(
    `UPDATE questions
     SET deleted_at = CURRENT_TIMESTAMP,
         deleted_by = $2,
         deletion_reason = $3,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ANY($1::int[]) AND deleted_at IS NULL
     RETURNING id`,
    [foundIds, actor, reason]
  );

  return {
    deletedCount: updRes.rowCount ?? 0,
    deletedIds: updRes.rows.map((r: any) => Number(r.id)),
    auditLogId: auditRes.rows[0]?.id ? Number(auditRes.rows[0].id) : null,
  };
}

/**
 * Restores soft-deleted questions by explicit question IDs or an audit log ID.
 * Never overwrites active rows or auto-publishes (restores original status safely).
 */
export async function restoreSoftDeletedQuestions(
  options: { questionIds?: number[]; auditLogId?: number; restoredBy?: string }
): Promise<{ restoredCount: number; restoredIds: number[] }> {
  await ensureQuestionProtectionSchema();
  let targetIds: number[] = Array.isArray(options.questionIds)
    ? options.questionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];

  if (options.auditLogId && Number.isInteger(options.auditLogId)) {
    const logRes = await pool.query(
      `SELECT question_ids_json FROM question_deletion_audit_logs WHERE id = $1`,
      [options.auditLogId]
    );
    if (logRes.rows[0]?.question_ids_json && Array.isArray(logRes.rows[0].question_ids_json)) {
      targetIds = Array.from(
        new Set([...targetIds, ...logRes.rows[0].question_ids_json.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)])
      );
    }
  }

  if (targetIds.length === 0) {
    return { restoredCount: 0, restoredIds: [] };
  }

  const res = await pool.query(
    `UPDATE questions
     SET deleted_at = NULL,
         deleted_by = NULL,
         deletion_reason = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ANY($1::int[]) AND deleted_at IS NOT NULL
     RETURNING id`,
    [targetIds]
  );

  if (options.auditLogId && (res.rowCount ?? 0) > 0) {
    await pool
      .query(
        `UPDATE question_deletion_audit_logs
         SET restored_at = CURRENT_TIMESTAMP, restored_by = $2
         WHERE id = $1`,
        [options.auditLogId, String(options.restoredBy || 'admin').slice(0, 120)]
      )
      .catch(() => {});
  }

  return {
    restoredCount: res.rowCount ?? 0,
    restoredIds: res.rows.map((r: any) => Number(r.id)),
  };
}
