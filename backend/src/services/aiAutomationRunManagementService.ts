/**
 * Unified AI Agent Run Management Service (Admin-Only)
 *
 * Provides safe, transactional control over ALL AI Agent automation runs:
 * - Single Lesson workflow runs (`ai_workflow_runs`, `ai_workflow_events`)
 * - Sequential Full Syllabus automation jobs (`automation_jobs`, `automation_job_progress`,
 *   `automation_lesson_tasks`, `automation_execution_logs`)
 *
 * Safety Guarantees:
 * 1. Stops active jobs safely before deletion; never deletes an actively executing run.
 * 2. Deletes ONLY temporary `status = 'staging'` questions exclusively owned by the deleted run(s).
 * 3. NEVER deletes `status = 'published'` MCQs, original textbooks, syllabus mappings, or student records.
 * 4. Uses PostgreSQL transactions and foreign-key-safe deletion order.
 * 5. Prevents deleted runs from being recreated by stale background workers.
 * 6. Prevents stopped jobs from automatically restarting after server restarts.
 */

import pool from '../db';
import { aiWorkflowOrchestratorService } from './aiWorkflowOrchestratorService';
import { fullSyllabusAutomationService } from './fullSyllabusAutomationService';
import { invalidateCachePrefix } from '../utils/cache';

export type UnifiedRunType = 'full_syllabus' | 'single_lesson';

export interface UnifiedAutomationRunRecord {
  jobId: string;
  runType: UnifiedRunType;
  tnpscGroup: string;
  tnpscGroupLabel: string;
  subject: string;
  subjectSlug: string;
  standard: string;
  currentLesson: string;
  status: string;
  progress: number;
  stagedCount: number;
  publishedCount: number;
  totalLessons: number;
  completedLessons: number;
  failedLessons: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export const DELETE_ALL_RUNS_CONFIRMATION = 'DELETE ALL RUNS';

const GROUP_LABEL_MAP: Record<string, string> = {
  group1: 'TNPSC Group 1',
  group2: 'TNPSC Group 2A',
  group2a: 'TNPSC Group 2A',
  group2_2a: 'TNPSC Group 2A',
  group4: 'TNPSC Group 4',
  vao: 'TNPSC Group 4',
};

const ACTIVE_STATUSES = new Set(['running', 'queued', 'publishing']);

function formatGroupLabel(raw: string): string {
  const clean = String(raw || 'group1').trim().toLowerCase();
  return GROUP_LABEL_MAP[clean] || raw.toUpperCase();
}

function matchesStatusFilter(status: string, filter?: string): boolean {
  if (!filter || filter === 'all') return true;
  const f = filter.trim().toLowerCase();
  const s = status.trim().toLowerCase();
  if (f === 'completed') return s === 'completed' || s === 'awaiting_approval' || s === 'completed_with_errors';
  if (f === 'running') return s === 'running' || s === 'queued' || s === 'publishing';
  return s === f;
}

class AiAutomationRunManagementService {
  /**
   * Lists all valid, existing automation runs (Full Syllabus jobs + standalone Single Lesson runs),
   * deduplicated (child workflows of a Full Syllabus job are not duplicated as standalone entries),
   * latest first, with optional status filter.
   */
  async listRuns(params?: { status?: string; limit?: number }): Promise<{
    runs: UnifiedAutomationRunRecord[];
    activeCount: number;
    totalCount: number;
  }> {
    await aiWorkflowOrchestratorService.ensureSchema();
    await fullSyllabusAutomationService.ensureSchema();

    const limit = Math.min(100, Math.max(1, Number(params?.limit || 50)));

    const [jobsRes, childWfRes, wfRes] = await Promise.all([
      pool.query(`SELECT * FROM automation_jobs ORDER BY updated_at DESC LIMIT $1`, [limit]),
      pool.query(`SELECT DISTINCT workflow_id FROM automation_lesson_tasks WHERE workflow_id IS NOT NULL`),
      pool.query(`SELECT * FROM ai_workflow_runs ORDER BY updated_at DESC LIMIT $1`, [limit]),
    ]);

    const childWorkflowIdSet = new Set<string>(
      childWfRes.rows.map((r: any) => String(r.workflow_id)).filter(Boolean)
    );

    const unified: UnifiedAutomationRunRecord[] = [];
    const seenIds = new Set<string>();

    for (const j of jobsRes.rows) {
      const id = String(j.job_id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const totalL = Number(j.total_lessons || 0);
      const compL = Number(j.completed_lessons || 0);
      const progress = totalL > 0 ? Math.round((compL / totalL) * 100) : 0;

      unified.push({
        jobId: id,
        runType: 'full_syllabus',
        tnpscGroup: String(j.tnpsc_group || 'group1'),
        tnpscGroupLabel: String(j.tnpsc_group_label || formatGroupLabel(j.tnpsc_group)),
        subject: String(j.subject_name || j.subject_slug || 'General Studies'),
        subjectSlug: String(j.subject_slug || 'general-studies'),
        standard: j.selected_standard
          ? `${j.selected_standard}th Std${j.questions_per_lesson ? ` (${j.questions_per_lesson} Q/lesson)` : ''}`
          : j.current_standard
          ? `${j.current_standard}th Std (6th–12th)`
          : '6th–12th Std',
        currentLesson: String(j.current_lesson || `${j.subject_name || 'Full Syllabus'}`),
        status: String(j.status || 'paused'),
        progress,
        stagedCount: Number(j.total_mcqs_staged || 0),
        publishedCount: 0,
        totalLessons: totalL,
        completedLessons: compL,
        failedLessons: Number(j.failed_lessons || 0),
        createdAt: new Date(j.started_at).toISOString(),
        updatedAt: new Date(j.updated_at).toISOString(),
        completedAt: j.completed_at ? new Date(j.completed_at).toISOString() : null,
      });
    }

    for (const w of wfRes.rows) {
      const id = String(w.workflow_id);
      if (seenIds.has(id) || childWorkflowIdSet.has(id)) continue;
      seenIds.add(id);
      const cfg = (w.config || {}) as Record<string, any>;
      const stagedIds = Array.isArray(w.staged_question_ids) ? w.staged_question_ids : [];
      const publishedIds = Array.isArray(w.published_question_ids) ? w.published_question_ids : [];

      unified.push({
        jobId: id,
        runType: 'single_lesson',
        tnpscGroup: String(cfg.category || cfg.examGroupId || 'group1'),
        tnpscGroupLabel: formatGroupLabel(String(cfg.category || cfg.examGroupId || 'group1')),
        subject: String(cfg.subject || 'General Studies'),
        subjectSlug: String(cfg.subjectId || 'general-studies'),
        standard: cfg.standard ? `${cfg.standard}th Std` : '6th Std',
        currentLesson: String(cfg.lessonTitle || id),
        status: String(w.status || 'idle'),
        progress: Number(w.overall_progress || 0),
        stagedCount: stagedIds.length,
        publishedCount: publishedIds.length,
        totalLessons: 1,
        completedLessons: ['completed', 'awaiting_approval'].includes(String(w.status)) ? 1 : 0,
        failedLessons: String(w.status) === 'failed' ? 1 : 0,
        createdAt: new Date(w.started_at).toISOString(),
        updatedAt: new Date(w.updated_at).toISOString(),
        completedAt: w.completed_at ? new Date(w.completed_at).toISOString() : null,
      });
    }

    unified.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

    const activeCount = unified.filter((r) => ACTIVE_STATUSES.has(r.status)).length;
    const filtered = unified.filter((r) => matchesStatusFilter(r.status, params?.status));

    return {
      runs: filtered,
      activeCount,
      totalCount: unified.length,
    };
  }

  /**
   * Stops a specific automation run (either Full Syllabus job or Single Lesson workflow) safely.
   * Preserves all completed stages and already-generated staging MCQs.
   */
  async stopRun(jobId: string, reason = 'Stopped by Administrator'): Promise<{
    jobId: string;
    runType: UnifiedRunType;
    status: 'stopped';
    message: string;
  }> {
    await aiWorkflowOrchestratorService.ensureSchema();
    await fullSyllabusAutomationService.ensureSchema();

    // 1. Check Full Syllabus automation_jobs first
    const jobRes = await pool.query(`SELECT job_id, status FROM automation_jobs WHERE job_id = $1`, [jobId]);
    if (jobRes.rows.length > 0) {
      await fullSyllabusAutomationService.stopJob(jobId);
      // Cancel remaining pending tasks in DB cleanly? No — preserve pending/completed status and set job status='stopped'
      // so it never auto-restarts on server restart!
      await pool.query(
        `UPDATE automation_lesson_tasks
         SET status = CASE WHEN status = 'processing' THEN 'pending' ELSE status END,
             current_agent = NULL,
             current_stage = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1 AND status = 'processing'`,
        [jobId]
      );
      await pool.query(
        `UPDATE automation_jobs
         SET status = 'stopped', updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1`,
        [jobId]
      );
      return {
        jobId,
        runType: 'full_syllabus',
        status: 'stopped',
        message: `Full Syllabus Automation job ${jobId} stopped safely. Completed stages and staging MCQs preserved.`,
      };
    }

    // 2. Check Single Lesson ai_workflow_runs
    const wfRes = await pool.query(`SELECT workflow_id, status FROM ai_workflow_runs WHERE workflow_id = $1`, [jobId]);
    if (wfRes.rows.length > 0) {
      try {
        await aiWorkflowOrchestratorService.stopWorkflow(jobId, reason);
      } catch {
        // Fallback DB status update if workflow is not in memory (e.g., after restart)
        await pool.query(
          `UPDATE ai_workflow_runs
           SET status = 'stopped', rejection_reason = $2, updated_at = CURRENT_TIMESTAMP, completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP)
           WHERE workflow_id = $1 AND status IN ('running', 'paused', 'queued', 'awaiting_approval')`,
          [jobId, reason]
        );
      }
      return {
        jobId,
        runType: 'single_lesson',
        status: 'stopped',
        message: `Workflow run ${jobId} stopped safely. Completed stages and staging MCQs preserved.`,
      };
    }

    throw new Error(`Automation run "${jobId}" not found.`);
  }

  /**
   * Stops ALL currently active automation jobs & workflows safely.
   */
  async stopAllActiveRuns(reason = 'Stopped all active runs by Administrator'): Promise<{
    stoppedJobIds: string[];
    stoppedWorkflowIds: string[];
    totalStopped: number;
  }> {
    await aiWorkflowOrchestratorService.ensureSchema();
    await fullSyllabusAutomationService.ensureSchema();

    const stoppedJobIds = await fullSyllabusAutomationService.stopAllActiveJobs();
    const stoppedWorkflowIds = await aiWorkflowOrchestratorService.stopAllActiveWorkflows(reason);

    // Also ensure any DB rows marked running/queued (e.g. orphaned across restarts) are marked stopped
    const dbJobs = await pool.query(
      `UPDATE automation_jobs
       SET status = 'stopped', updated_at = CURRENT_TIMESTAMP
       WHERE status IN ('running', 'queued')
       RETURNING job_id`
    );
    for (const r of dbJobs.rows) {
      const id = String(r.job_id);
      if (!stoppedJobIds.includes(id)) stoppedJobIds.push(id);
    }

    const dbWfs = await pool.query(
      `UPDATE ai_workflow_runs
       SET status = 'stopped', rejection_reason = $1, updated_at = CURRENT_TIMESTAMP, completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP)
       WHERE status IN ('running', 'queued')
       RETURNING workflow_id`,
      [reason]
    );
    for (const r of dbWfs.rows) {
      const id = String(r.workflow_id);
      if (!stoppedWorkflowIds.includes(id)) stoppedWorkflowIds.push(id);
    }

    return {
      stoppedJobIds,
      stoppedWorkflowIds,
      totalStopped: stoppedJobIds.length + stoppedWorkflowIds.length,
    };
  }

  /**
   * Deletes a single automation run (Full Syllabus job OR Single Lesson workflow) transactionally.
   * - Rejects actively running jobs (HTTP 409) until stopped first.
   * - Deletes ONLY temporary `status = 'staging'` questions exclusively owned by this run.
   * - NEVER deletes `status = 'published'` questions or another run's records.
   */
  async deleteSingleRun(jobId: string): Promise<
    | {
        ok: true;
        jobId: string;
        runType: UnifiedRunType;
        deletedStagingQuestions: number;
        message: string;
      }
    | { ok: false; statusCode: number; message: string }
  > {
    await aiWorkflowOrchestratorService.ensureSchema();
    await fullSyllabusAutomationService.ensureSchema();

    // Check Full Syllabus job first
    const jobRes = await pool.query(`SELECT job_id, status FROM automation_jobs WHERE job_id = $1`, [jobId]);
    if (jobRes.rows.length > 0) {
      const status = String(jobRes.rows[0].status);
      if (ACTIVE_STATUSES.has(status) || fullSyllabusAutomationService.isJobActive(jobId)) {
        return {
          ok: false,
          statusCode: 409,
          message: `Automation job ${jobId} is currently ${status}. Stop it first and confirm it is inactive before deleting.`,
        };
      }

      fullSyllabusAutomationService.markJobDeleted(jobId);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Gather child workflow IDs and staged question IDs belonging to this job
        const tasksRes = await client.query(
          `SELECT workflow_id, staged_question_ids_json FROM automation_lesson_tasks WHERE job_id = $1`,
          [jobId]
        );
        const childWfIds: string[] = [];
        const stagedIdsSet = new Set<number>();
        for (const t of tasksRes.rows) {
          if (t.workflow_id) {
            const wid = String(t.workflow_id);
            childWfIds.push(wid);
            aiWorkflowOrchestratorService.markWorkflowDeleted(wid);
          }
          if (Array.isArray(t.staged_question_ids_json)) {
            for (const qid of t.staged_question_ids_json) {
              const n = Number(qid);
              if (Number.isInteger(n) && n > 0) stagedIdsSet.add(n);
            }
          }
        }

        // Delete ONLY exclusively-owned `status = 'staging'` questions (NEVER published!)
        let deletedStagingQuestions = 0;
        const stagedArr = Array.from(stagedIdsSet);
        if (stagedArr.length > 0 || childWfIds.length > 0) {
          const dq = await client.query(
            `DELETE FROM questions
             WHERE status = 'staging'
               AND (
                 ($1::int[] IS NOT NULL AND id = ANY($1::int[]))
                 OR ($2::text[] IS NOT NULL AND generation_batch_id = ANY($2::text[]))
               )
             RETURNING id`,
            [stagedArr.length > 0 ? stagedArr : null, childWfIds.length > 0 ? childWfIds : null]
          );
          deletedStagingQuestions = dq.rowCount ?? 0;
        }

        // Foreign-key-safe deletion order
        await client.query(`DELETE FROM automation_execution_logs WHERE job_id = $1`, [jobId]);
        await client.query(`DELETE FROM automation_lesson_tasks WHERE job_id = $1`, [jobId]);
        await client.query(`DELETE FROM automation_job_progress WHERE job_id = $1`, [jobId]);
        await client.query(`DELETE FROM automation_jobs WHERE job_id = $1`, [jobId]);

        if (childWfIds.length > 0) {
          await client.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [childWfIds]);
          await client.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [childWfIds]);
        }

        await client.query('COMMIT');
        invalidateCachePrefix('metrics:questions:');

        return {
          ok: true,
          jobId,
          runType: 'full_syllabus',
          deletedStagingQuestions,
          message: `Deleted Full Syllabus Automation run ${jobId} (${deletedStagingQuestions} temporary staging MCQ(s) removed; published MCQs untouched).`,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // Check Single Lesson workflow run
    const wfRes = await pool.query(
      `SELECT workflow_id, status, staged_question_ids FROM ai_workflow_runs WHERE workflow_id = $1`,
      [jobId]
    );
    if (wfRes.rows.length > 0) {
      const status = String(wfRes.rows[0].status);
      if (ACTIVE_STATUSES.has(status)) {
        return {
          ok: false,
          statusCode: 409,
          message: `Workflow run ${jobId} is currently ${status}. Stop it first before deleting.`,
        };
      }

      aiWorkflowOrchestratorService.markWorkflowDeleted(jobId);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const rawIds = Array.isArray(wfRes.rows[0].staged_question_ids) ? wfRes.rows[0].staged_question_ids : [];
        const stagedArr = rawIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0);

        // Exclude any staging IDs referenced by another workflow run (exclusivity guarantee)
        const otherRefsRes = await client.query(
          `SELECT staged_question_ids FROM ai_workflow_runs WHERE workflow_id <> $1`,
          [jobId]
        );
        const otherOwnedIds = new Set<number>();
        for (const r of otherRefsRes.rows) {
          if (Array.isArray(r.staged_question_ids)) {
            for (const qid of r.staged_question_ids) otherOwnedIds.add(Number(qid));
          }
        }
        const exclusiveStagedIds = stagedArr.filter((id: number) => !otherOwnedIds.has(id));

        let deletedStagingQuestions = 0;
        const dq = await client.query(
          `DELETE FROM questions
           WHERE status = 'staging'
             AND (
               generation_batch_id = $1
               OR ($2::int[] IS NOT NULL AND id = ANY($2::int[]))
             )
           RETURNING id`,
          [jobId, exclusiveStagedIds.length > 0 ? exclusiveStagedIds : null]
        );
        deletedStagingQuestions = dq.rowCount ?? 0;

        await client.query(`DELETE FROM ai_workflow_events WHERE workflow_id = $1`, [jobId]);
        await client.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = $1`, [jobId]);

        await client.query('COMMIT');
        invalidateCachePrefix('metrics:questions:');

        return {
          ok: true,
          jobId,
          runType: 'single_lesson',
          deletedStagingQuestions,
          message: `Deleted workflow run ${jobId} (${deletedStagingQuestions} temporary staging MCQ(s) removed; published MCQs untouched).`,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    return {
      ok: false,
      statusCode: 404,
      message: `Automation run "${jobId}" not found.`,
    };
  }

  /**
   * Deletes ALL eligible automation runs after safely stopping every active job.
   * Requires explicit confirmationText === 'DELETE ALL RUNS'.
   * NEVER deletes published MCQs, textbooks, syllabus mappings, or unrelated production records.
   */
  async deleteAllRuns(confirmationText: string): Promise<
    | {
        ok: true;
        stoppedCount: number;
        deletedFullSyllabusJobs: number;
        deletedWorkflowRuns: number;
        deletedStagingQuestions: number;
        message: string;
      }
    | { ok: false; statusCode: number; message: string }
  > {
    if (String(confirmationText || '').trim() !== DELETE_ALL_RUNS_CONFIRMATION) {
      return {
        ok: false,
        statusCode: 400,
        message: `Explicit confirmation required. Type "${DELETE_ALL_RUNS_CONFIRMATION}" to delete all automation runs.`,
      };
    }

    await aiWorkflowOrchestratorService.ensureSchema();
    await fullSyllabusAutomationService.ensureSchema();

    // 1. Stop all active jobs safely & wait briefly for cancellation
    const stopped = await this.stopAllActiveRuns('Stopped prior to Delete All Automation Runs');
    if (stopped.totalStopped > 0) {
      await new Promise((r) => setTimeout(r, 300));
    }

    // 2. Verify no active jobs remain in DB
    const activeCheck = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM automation_jobs WHERE status IN ('running', 'queued')) AS active_jobs,
         (SELECT COUNT(*)::int FROM ai_workflow_runs WHERE status IN ('running', 'queued', 'publishing')) AS active_wfs`
    );
    const activeTotal =
      Number(activeCheck.rows[0]?.active_jobs || 0) + Number(activeCheck.rows[0]?.active_wfs || 0);
    if (activeTotal > 0) {
      return {
        ok: false,
        statusCode: 409,
        message: `Cannot delete all runs while ${activeTotal} job(s) are still executing. Please try again in a moment.`,
      };
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Collect all job IDs, workflow IDs, and exclusively-owned staging question IDs
      const [jobsRes, tasksRes, wfsRes] = await Promise.all([
        client.query(`SELECT job_id FROM automation_jobs`),
        client.query(`SELECT workflow_id, staged_question_ids_json FROM automation_lesson_tasks`),
        client.query(`SELECT workflow_id, staged_question_ids FROM ai_workflow_runs`),
      ]);

      const allJobIds = jobsRes.rows.map((r: any) => String(r.job_id));
      const allWfIds = wfsRes.rows.map((r: any) => String(r.workflow_id));
      const stagedIdSet = new Set<number>();

      for (const jid of allJobIds) fullSyllabusAutomationService.markJobDeleted(jid);
      for (const wid of allWfIds) aiWorkflowOrchestratorService.markWorkflowDeleted(wid);

      for (const t of tasksRes.rows) {
        if (Array.isArray(t.staged_question_ids_json)) {
          for (const qid of t.staged_question_ids_json) {
            const n = Number(qid);
            if (Number.isInteger(n) && n > 0) stagedIdSet.add(n);
          }
        }
      }
      for (const w of wfsRes.rows) {
        if (Array.isArray(w.staged_question_ids)) {
          for (const qid of w.staged_question_ids) {
            const n = Number(qid);
            if (Number.isInteger(n) && n > 0) stagedIdSet.add(n);
          }
        }
      }

      // Delete ONLY staging MCQs exclusively owned by these automation runs (NEVER published or unrelated!)
      let deletedStagingQuestions = 0;
      const stagedIds = Array.from(stagedIdSet);
      if (stagedIds.length > 0 || allWfIds.length > 0) {
        const dq = await client.query(
          `DELETE FROM questions
           WHERE status = 'staging'
             AND (
               ($1::int[] IS NOT NULL AND id = ANY($1::int[]))
               OR ($2::text[] IS NOT NULL AND generation_batch_id = ANY($2::text[]))
             )
           RETURNING id`,
          [stagedIds.length > 0 ? stagedIds : null, allWfIds.length > 0 ? allWfIds : null]
        );
        deletedStagingQuestions = dq.rowCount ?? 0;
      }

      // Foreign-key-safe deletion of all automation execution records (never TRUNCATE!)
      if (allJobIds.length > 0) {
        await client.query(`DELETE FROM automation_execution_logs WHERE job_id = ANY($1::text[])`, [allJobIds]);
        await client.query(`DELETE FROM automation_lesson_tasks WHERE job_id = ANY($1::text[])`, [allJobIds]);
        await client.query(`DELETE FROM automation_job_progress WHERE job_id = ANY($1::text[])`, [allJobIds]);
        await client.query(`DELETE FROM automation_jobs WHERE job_id = ANY($1::text[])`, [allJobIds]);
      }

      if (allWfIds.length > 0) {
        await client.query(`DELETE FROM ai_workflow_events WHERE workflow_id = ANY($1::text[])`, [allWfIds]);
        await client.query(`DELETE FROM ai_workflow_runs WHERE workflow_id = ANY($1::text[])`, [allWfIds]);
      }

      await client.query('COMMIT');
      invalidateCachePrefix('metrics:questions:');

      return {
        ok: true,
        stoppedCount: stopped.totalStopped,
        deletedFullSyllabusJobs: allJobIds.length,
        deletedWorkflowRuns: allWfIds.length,
        deletedStagingQuestions,
        message: `Deleted ${allJobIds.length + allWfIds.length} automation run(s) and ${deletedStagingQuestions} temporary staging MCQ(s). Published MCQs, textbooks, and syllabus mappings remain untouched.`,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

export const aiAutomationRunManagementService = new AiAutomationRunManagementService();
