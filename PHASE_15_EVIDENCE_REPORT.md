# Phase 15 — Full Syllabus Automation Evidence Report

Date: 2026-12-14
Scope: TNPSC Study Hub, Stages 7–14 (Full Syllabus Automation)
Production deploy: **not performed** (requires explicit authorization)

## 1. Root causes found

1. **Per-lesson target accepted impossible counts.** The allowed list and batch planner had no hard 100 cap, so 200 MCQs per lesson could be requested/planned. The UI full-syllabus selector also offered counts outside 20/30/50/80/100.
2. **Partial Stage 7 output was reported as COMPLETED.** `completeStage` wrote `COMPLETED` unconditionally, so a 12/20 run showed COMPLETED through Stages 8–11 and looked publishable.
3. **No exact-count approval gate.** `approveAndPublish` published whatever eligible questions existed, even below the configured per-batch target.
4. **Retry left the job stuck in `running`.** `retryFailedLesson` re-opened a terminal job as `running`, but the final job status was only computed by the sequential queue runner. The isolated single-lesson recovery path updated counters/progress and never settled `automation_jobs.status`, so tests/clients waited forever. An unexpected recovery error could also leave the lesson task non-terminal, making the job unsinkable.
5. **UI could not represent PARTIAL.** `AgentExecutionStatus` had no PARTIAL value on either side, so short runs rendered as success.

## 2. Fixes applied

- `ALLOWED_QUESTIONS_PER_LESSON = [20, 30, 50, 80, 100]`; legacy `questionCount` capped at 1..100; `buildBatchCheckpoints` clamps the overall target at 100; validation/error text updated (200 removed).
- Added real `PARTIAL` to backend and frontend `AgentExecutionStatus`.
- Stage 7 sets `ctx.partialGeneration` on a shortfall; `completeStage` maps it to PARTIAL; Stages 8–11 inherit PARTIAL. Stage 7 logs/events emit `PARTIAL_SUCCESS`.
- Approval gate in `approveAndPublish`: an exact-count workflow (`allowPartialStaging = false`) cannot publish below its configured `questionCount`; error starts `Approval blocked: batch …`. Full-syllabus batches (`allowPartialStaging = true`) stay exempt because they intentionally stage partial passes (e.g. 23 + 2 = 25).
- Retry recovery: terminal job is re-opened as `running`; after isolated recovery, `finalizeJobIfSettled` recomputes aggregates and sets `completed` / `completed_with_errors` once no lesson task is non-terminal, without overriding `paused`/`stopped`. Unexpected recovery errors now mark the task `failed`/`partially_completed` so the job can settle.
- Frontend full-syllabus selector is 20/30/50/80/100 with 100 as default/first option; PARTIAL renders with Clock icon and amber card/progress styling.

## 3. Files changed in this phase

| File | Change |
| --- | --- |
| `backend/src/services/fullSyllabusAutomationService.ts` | Allowed counts, 100 clamp, retry/recovery running + terminal status, `finalizeJobIfSettled`, task-terminal fallback on recovery error |
| `backend/src/services/aiWorkflowOrchestratorService.ts` | `PARTIAL` status, partial propagation Stages 7–11, `PARTIAL_SUCCESS`, exact-count approval gate |
| `backend/src/routes/aiWorkflowRoutes.ts` | Full-syllabus count validation (20/30/50/80/100), preview default 100, messages/comments |
| `src/components/admin/AiAgentWorkflowCanvas.tsx` | Selector 20/30/50/80/100 (default 100), PARTIAL rendering/type |
| `src/components/admin/AiAgentWorkflowCanvas.css` | PARTIAL card/icon/progress styling |
| `backend/src/tests/stage7-partial-status-approval-gate.test.ts` | New regression suite: selector contract, PARTIAL Stages 7–11, short batch cannot publish |

All edits remain uncommitted, alongside pre-existing user modifications in the working tree. No unrelated user work was reverted.

## 4. Commands actually run and results

All commands run from the stated directory on 2026-12-14.

### Backend typecheck
```
cd backend
npm run typecheck
```
Result: PASS (`tsc --noEmit`, no output/errors), run again after the final recovery edits.

### Backend build
```
cd backend
npm run build
```
Result: PASS (`tsc`, no errors).

### Full Syllabus acceptance suite (15 scenarios)
```
cd backend
npx tsx src/tests/full-syllabus-automation.test.ts
```
Result: PASS.
- Sequential 6th → 7th → 12th, max concurrency 1.
- 1 simulated failure → `completed_with_errors`, completed lessons preserved.
- Independent retry regenerated only the failed lesson → job settled `completed`, 5/5 lessons.
- 10 generated MCQs in `staging`, 0 auto-published.
- Pause/resume preserved lesson 1, resumed lesson 2.
- Admin-only guard rejected non-admin token (HTTP 401).
- Production question rows untouched: **448 → 448**.

### Stage 7 PARTIAL / approval-gate suite
```
cd backend
npx tsx src/tests/stage7-partial-status-approval-gate.test.ts
```
Result: PASS 3/3.
- Allowed selector is 20/30/50/80/100; 100 plans 4 batches; a 200 request clamps to 100.
- 12/20 run: Stages 7–11 are PARTIAL, never COMPLETED; exactly 12 staged.
- Exact-count run with an ineligible question is blocked with `Approval blocked: batch …`.

### Master 100-MCQ pipeline suite (10 lessons)
```
cd backend
npx tsx src/tests/master-mcq-100-pipeline.test.ts
```
Result: PASS 15/15.
- 10 consecutive lessons, **1,000/1,000** unique, verified, staged MCQs (100 per lesson), 0 duplicates.
- 3-layer duplicate detection and PostgreSQL unique-index enforcement verified.
- Partial recovery preserved 23/25 and generated only the missing 2.
- Batch failure recovery preserved 75/100 and recovered batch 4.
- Server-restart recovery preserved 50 pre-restart IDs and resumed to 100/100.

### Stage 12–14 approval & publishing suite
```
cd backend
npx tsx src/tests/stage12-approval-publishing.test.ts
```
Result: PASS 8/8.
- 15 verified unique MCQs → one-click approval → auto publish → 15/15 live.
- Idempotent retry created 0 duplicates.
- Unrelated batch untouched; 0 unapproved questions visible to students.

### Frontend production build
```
# repository root
npm run build
```
Result: PASS (`tsc -b && vite build`, 2997 modules, built in ~1.0s). Only the pre-existing Vite chunk-size warning (>600 kB) was emitted; no build errors.

## 5. Remaining issues and risks

- **No live AI-provider E2E was executed in this phase.** The suites inject deterministic MCQ generators/textbook readers against the real PostgreSQL database and the real orchestrator. Nemotron/Gemini quota, latency, and real-content behavior are covered only by simulated 429/503/truncated-JSON scenarios, not a live run.
- **Job-level aggregate semantics were preserved.** `partially_completed` and `source_content_missing` lessons are not counted in `failed_lessons`, so a job containing only such lessons can finalize as `completed`; the per-lesson Stage 7–11 statuses are PARTIAL and the shortfall is visible per task, and admin retry is required for the missing count.
- **Approval exemption depends on the flag.** `allowPartialStaging = true` skips the exact-count gate. This is intentional for full-syllabus batches; any future caller enabling it outside that flow loses the strict gate.
- **The single manual workflow count selector still lists 10** (legacy 1..100). Only the Full Syllabus selector is constrained to 20/30/50/80/100.
- All changes are uncommitted and coexist with many pre-existing working-tree modifications. Nothing was deployed to production.
