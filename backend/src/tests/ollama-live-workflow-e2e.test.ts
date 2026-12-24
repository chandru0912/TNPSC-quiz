import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import pool from '../db';
import { generateAdminToken } from '../middleware/auth';
import aiWorkflowRouter from '../routes/aiWorkflowRoutes';
import aiGenerationRouter from '../routes/aiGeneration';
import geminiRouter from '../routes/geminiRoutes';
import ollamaRouter from '../routes/ollamaRoutes';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';
import { generateTextbookGroundedExplanations } from '../services/explanationGeneratorService';
import { GeminiProviderService } from '../services/ai/providers/gemini/gemini.service';
import { geminiQueueService } from '../services/ai/providers/gemini/geminiQueueService';

const SAMPLE_TAMIL_PASSAGE = `
[PDF Page 1]
பகுதி 1: இன்பத்தமிழ் மற்றும் வளர்தமிழ் (ஆறாம் வகுப்பு தமிழ்)
1. பாரதிதாசன்:
"தமிழுக்கும் அமுதென்று பேர் - அந்தத் தமிழ் இன்பத் தமிழ் எங்கள் உயிருக்கு நேர்" என்று பாடியவர் பாரதிதாசன்.
பாரதிதாசனின் இயற்பெயர் சுப்புரத்தினம். இவர் புதுச்சேரியில் பிறந்தார் (1891–1964). பாரதியார் மீது கொண்ட பற்றினால் 'பாரதிதாசன்' எனத் தம் பெயரை மாற்றிக்கொண்டார்.
இவருக்கு 'பாவேந்தர்' மற்றும் 'புரட்சிக்கவி' என்ற சிறப்புப் பெயர்கள் உள்ளன. இவர் இயற்றிய நூல்களில் பாண்டியன் பரிசு, குடும்ப விளக்கு, அழகின் சிரிப்பு ஆகியவை குறிப்பிடத்தக்கவை.

2. பெருஞ்சித்திரனார் (தமிழ்க்கும்மி):
பெருஞ்சித்திரனாரின் இயற்பெயர் துரை. மாணிக்கம். இவருக்குப் 'பாவலரேறு' என்ற சிறப்புப் பெயர் உண்டு.
இவர் தென்மொழி, தமிழ்ச்சிட்டு, தமிழ்நிலம் ஆகிய இதழ்களை நடத்தினார். கனிச்சாறு, கொய்யாக்கனி, பாவியக்கொத்து, நூறாசிரியம் ஆகிய நூல்களை இயற்றியுள்ளார்.

[PDF Page 2]
3. திருக்குறள்:
திருக்குறளை இயற்றியவர் திருவள்ளுவர். திருக்குறளில் மொத்தம் 133 அதிகாரங்களும் 1330 குறட்பாக்களும் உள்ளன. ஒவ்வொரு அதிகாரத்திலும் 10 குறட்பாக்கள் உள்ளன.
அறத்துப்பால் 38 அதிகாரங்கள், பொருட்பால் 70 அதிகாரங்கள், இன்பத்துப்பால் 25 அதிகாரங்கள் என மூன்று பிரிவுகளைக் கொண்டுள்ளது.
திருக்குறள் 'உலகப் பொதுமறை', 'முப்பால்', 'பொய்யாமொழி' என்றும் போற்றப்படுகிறது.

4. தமிழ் இலக்கணம் மற்றும் செம்மொழிச் சிறப்பு:
தமிழ் இலக்கணம் எழுத்து, சொல், பொருள், யாப்பு, அணி என ஐந்து வகைப்படும்.
"யாதும் ஊரே யாவரும் கேளிர்" என்ற பாடலடியை இயற்றியவர் கணியன் பூங்குன்றனார் (புறநானூறு).
"என்றுமுள தென்தமிழ்" எனக் கம்பர் தமிழின் தொன்மையையும் இளமையையும் போற்றினார்.
தமிழ்நாடு அரசு 2004 ஆம் ஆண்டு அக்டோபர் மாதம் தமிழைச் செம்மொழியாக மத்திய அரசு அறிவித்ததன் மூலம் தமிழ் முதல் செம்மொழி என்ற பெருமையைப் பெற்றது.
தொல்காப்பியம் தமிழில் கிடைத்துள்ள மிகப் பழமையான இலக்கண நூலாகும். இதன் ஆசிரியர் தொல்காப்பியர்.
`.trim();

async function waitForWorkflowTerminal(workflowId: string, timeoutMs = 150_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const wf = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (
      wf &&
      ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(wf.status)
    ) {
      return wf;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out waiting for workflow ${workflowId} to reach terminal status.`);
}

async function main() {
  const origConfigs = (await pool.query('SELECT provider, model, is_active, status, status_message FROM ai_provider_configs')).rows;
  const adminRow = (await pool.query('SELECT username, name, role FROM admin_users ORDER BY id ASC LIMIT 1')).rows[0];
  assert.ok(adminRow?.username, 'Admin user required in PostgreSQL');
  const adminToken = generateAdminToken(adminRow.username, adminRow.name || adminRow.username, adminRow.role || 'super_admin');

  const app = express();
  app.use(express.json());
  app.use('/api/admin/ai-workflow', aiWorkflowRouter);
  app.use('/api/ai', aiGenerationRouter);
  app.use('/api/gemini', geminiRouter);
  app.use('/api/ollama', ollamaRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const createdWorkflowIds: string[] = [];
  const createdQuestionIds: number[] = [];
  const uniqueLesson = `__test_ollama_live_wf_${Date.now()}`;
  const uniqueGeminiLesson = `__test_gemini_live_wf_${Date.now()}`;

  try {
    // 1. Mark Ollama active in AI Private Hub and verify Live Workflow /health synchronizes activeProvider
    const activateOllamaRes = await fetch(`${baseUrl}/api/ai/providers/active`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ provider: 'ollama' }),
    });
    assert.equal(activateOllamaRes.status, 200);

    const healthRes = await fetch(`${baseUrl}/api/admin/ai-workflow/health`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(healthRes.status, 200);
    const healthJson: any = await healthRes.json();
    assert.ok(healthJson.gemini, '/health must preserve Gemini telemetry');
    assert.ok(healthJson.ollama, '/health must expose localhost Ollama status');
    assert.equal(healthJson.activeProvider?.provider, 'ollama', '/health must sync activeProvider from AI Private Hub');
    assert.equal(healthJson.activeProvider?.model, 'qwen3:8b');
    assert.equal(healthJson.activeProvider?.endpoint, 'http://127.0.0.1:11434');
    assert.equal(healthJson.ollama.available, true);
    assert.equal(healthJson.ollama.connected, true);
    assert.equal(healthJson.ollama.endpoint, 'http://127.0.0.1:11434');
    assert.equal(healthJson.ollama.model, 'qwen3:8b');
    console.log(`PASS [1]: Live Workflow /health synced activeProvider=ollama (${healthJson.ollama.model} @ ${healthJson.ollama.endpoint})`);

    // 2. Verify NO silent fallback when Ollama is disabled/unavailable
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      await assert.rejects(
        () =>
          aiWorkflowOrchestratorService.startWorkflow(
            {
              category: 'group4',
              standard: 6,
              subject: 'Tamil',
              unitId: 1,
              lessonTitle: uniqueLesson,
              language: 'tamil',
              questionCount: 5,
              difficulty: 'Mixed',
              provider: 'ollama',
              customText: SAMPLE_TAMIL_PASSAGE,
            },
            adminRow.username
          ),
        /localhost|disabled|unavailable/i
      );
      console.log('PASS [2]: Confirmed zero silent fallback when Ollama unavailable / VERCEL=1');
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }

    // 3. Execute COMPLETE Live AI Workflow OMITTING explicit provider so it must sync from AI Private Hub (ollama),
    // and spy on Gemini to guarantee ZERO Gemini API calls occur during Ollama execution!
    let geminiDirectCallCount = 0;
    const origGeminiGen = GeminiProviderService.prototype.generateTextWithMetadata;
    const geminiTotalBefore = geminiQueueService.getTelemetry().totalRequests;
    GeminiProviderService.prototype.generateTextWithMetadata = async function (...args: any[]) {
      geminiDirectCallCount += 1;
      return origGeminiGen.apply(this, args as any);
    };

    let terminalWf: Awaited<ReturnType<typeof waitForWorkflowTerminal>>;
    try {
      const startedWf = await aiWorkflowOrchestratorService.startWorkflow(
        {
          category: 'group4',
          examGroupId: 'group4',
          standard: 6,
          subject: 'Tamil',
          unitId: 1,
          unitTitle: 'இன்பத்தமிழ்',
          lessonTitle: uniqueLesson,
          language: 'tamil',
          questionCount: 5,
          subBatchSize: 5,
          difficulty: 'Mixed',
          customText: SAMPLE_TAMIL_PASSAGE,
        },
        adminRow.username,
        {
          textbookReader: async () => ({
            textbookId: null,
            bookName: '6th Standard Tamil (Local Test Passage)',
            content: SAMPLE_TAMIL_PASSAGE,
            pages: [1, 2],
          }),
        }
      );
      createdWorkflowIds.push(startedWf.workflowId);
      terminalWf = await waitForWorkflowTerminal(startedWf.workflowId);
    } finally {
      GeminiProviderService.prototype.generateTextWithMetadata = origGeminiGen;
    }

    const geminiTotalAfter = geminiQueueService.getTelemetry().totalRequests;
    assert.equal(geminiDirectCallCount, 0, 'Zero direct Gemini calls allowed during Ollama workflow');
    assert.equal(
      geminiTotalAfter,
      geminiTotalBefore,
      'Gemini queue telemetry must show zero requests during Ollama execution'
    );

    assert.equal(
      terminalWf.status,
      'awaiting_approval',
      `Expected awaiting_approval, got ${terminalWf.status}: ${terminalWf.rejectionReason}`
    );

    const stage7 = terminalWf.stages.find((s) => s.key === 'gemini_mcq_generator');
    const stage8 = terminalWf.stages.find((s) => s.key === 'quality_verifier');
    const stage9 = terminalWf.stages.find((s) => s.key === 'duplicate_detector');
    const stage10 = terminalWf.stages.find((s) => s.key === 'database_uploader');
    const stage11 = terminalWf.stages.find((s) => s.key === 'postgresql_staging');

    assert.equal(stage7?.status, 'COMPLETED');
    assert.equal(stage8?.status, 'COMPLETED');
    assert.equal(stage9?.status, 'COMPLETED');
    assert.equal(stage10?.status, 'COMPLETED');
    assert.equal(stage11?.status, 'COMPLETED');
    assert.equal(stage7?.name, 'Ollama MCQ Generation Agent');
    assert.equal(stage7?.shortName, 'Ollama MCQ Gen');
    assert.equal(stage8?.name, 'Quality Verification Agent (Ollama)');
    assert.equal(stage9?.name, 'Duplicate Detection Agent (Ollama)');
    assert.ok(
      stage7?.logs?.some((l) => /ollama/i.test(l.message)),
      'Stage 7 execution logs must record Ollama invocation'
    );
    assert.ok(
      terminalWf.packets.some((p) => p.destAgent === 'Ollama MCQ Generation Agent' && p.sourceStageKey === 'textbook_reader'),
      'Packets must dynamically name Ollama MCQ Generation Agent'
    );
    assert.equal((stage7?.outputSummary as any)?.provider, 'ollama');
    assert.equal((stage7?.outputSummary as any)?.model, 'qwen3:8b');
    assert.equal((stage8?.outputSummary as any)?.provider, 'ollama');
    assert.equal((stage9?.outputSummary as any)?.provider, 'ollama');
    assert.equal(terminalWf.config.provider, 'ollama');
    assert.equal(terminalWf.stagedQuestionIds.length, 5, 'Expected 5 staged MCQs in PostgreSQL');
    createdQuestionIds.push(...terminalWf.stagedQuestionIds);

    // Inspect staged PostgreSQL rows directly
    const pgRows = (
      await pool.query(
        `SELECT id, status, ai_provider, model_id, question_text, options, correct_answer, explanation
         FROM questions
         WHERE id = ANY($1::int[])
         ORDER BY id ASC`,
        [terminalWf.stagedQuestionIds]
      )
    ).rows;
    assert.equal(pgRows.length, 5);
    for (const row of pgRows) {
      assert.equal(row.status, 'staging', 'Stage 11 must keep questions in staging awaiting human review');
      assert.equal(row.ai_provider, 'ollama', 'Every staged row must record ai_provider=ollama');
      assert.equal(row.model_id, 'qwen3:8b', 'Every staged row must record model_id=qwen3:8b');
      assert.ok(row.explanation && String(row.explanation).trim().length >= 5, 'Every staged MCQ must have an explanation');
    }
    console.log(`PASS [3]: End-to-end 11-stage Live Workflow completed via Ollama (qwen3:8b) with 5 staged Tamil MCQs in PostgreSQL (workflowId=${terminalWf.workflowId})`);

    // 4. Test explanationGeneratorService adapter explicitly routed to Ollama on staged question #1
    const expResults = await generateTextbookGroundedExplanations([pgRows[0].id], {
      applyToDatabase: false,
      provider: 'ollama',
    });
    assert.equal(expResults.length, 1);
    assert.ok(expResults[0].explanationTa && expResults[0].explanationTa.length > 10);
    console.log('PASS [4]: Explanation Generator Service successfully used Ollama provider explicitly');

    // 5. Switch AI Private Hub back to Gemini, confirm /health reflects Gemini, and run independent Gemini Live Workflow
    const activateGeminiRes = await fetch(`${baseUrl}/api/ai/providers/active`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ provider: 'gemini' }),
    });
    assert.equal(activateGeminiRes.status, 200);

    const geminiHealthRes = await fetch(`${baseUrl}/api/admin/ai-workflow/health`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(geminiHealthRes.status, 200);
    const geminiHealthJson: any = await geminiHealthRes.json();
    assert.equal(geminiHealthJson.activeProvider?.provider, 'gemini', '/health must reflect switch back to Gemini');

    const geminiTestRes = await fetch(`${baseUrl}/api/gemini/test`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(geminiTestRes.status, 200);
    const geminiJson: any = await geminiTestRes.json();
    assert.equal(geminiJson.success, true);

    const startedGeminiWf = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group4',
        examGroupId: 'group4',
        standard: 6,
        subject: 'Tamil',
        unitId: 1,
        unitTitle: 'இன்பத்தமிழ்',
        lessonTitle: uniqueGeminiLesson,
        language: 'tamil',
        questionCount: 2,
        subBatchSize: 2,
        difficulty: 'Mixed',
        customText: SAMPLE_TAMIL_PASSAGE,
      },
      adminRow.username,
      {
        textbookReader: async () => ({
          textbookId: null,
          bookName: '6th Standard Tamil (Local Gemini Verification Passage)',
          content: SAMPLE_TAMIL_PASSAGE,
          pages: [1, 2],
        }),
      }
    );
    createdWorkflowIds.push(startedGeminiWf.workflowId);
    const geminiWf = await waitForWorkflowTerminal(startedGeminiWf.workflowId);
    assert.equal(
      geminiWf.status,
      'awaiting_approval',
      `Expected Gemini workflow awaiting_approval, got ${geminiWf.status}: ${geminiWf.rejectionReason}`
    );
    assert.equal(geminiWf.config.provider, 'gemini');
    assert.equal(geminiWf.stages.find((s) => s.key === 'gemini_mcq_generator')?.name, 'Gemini MCQ Generation Agent');
    assert.equal(geminiWf.stages.find((s) => s.key === 'quality_verifier')?.name, 'Quality Verification Agent (Gemini)');
    assert.equal(geminiWf.stages.find((s) => s.key === 'duplicate_detector')?.name, 'Duplicate Detection Agent (Gemini)');
    assert.equal(geminiWf.stagedQuestionIds.length, 2, 'Expected 2 staged Gemini MCQs in PostgreSQL');
    createdQuestionIds.push(...geminiWf.stagedQuestionIds);

    const geminiRows = (
      await pool.query(
        'SELECT id, status, ai_provider, model_id FROM questions WHERE id = ANY($1::int[]) ORDER BY id ASC',
        [geminiWf.stagedQuestionIds]
      )
    ).rows;
    assert.equal(geminiRows.length, 2);
    for (const r of geminiRows) {
      assert.equal(r.status, 'staging');
      assert.equal(r.ai_provider, 'gemini');
      assert.ok(String(r.model_id || '').includes('gemini'), `Expected Gemini model_id, got ${r.model_id}`);
    }
    console.log(`PASS [5]: TEST B switched to Gemini cleanly & verified independent Gemini Live Workflow (${geminiJson.model}, workflowId=${geminiWf.workflowId})`);

    // 6. TEST C: Switch back to Ollama & verify real-time SSE provider.updated event + /health + /active sync
    const sseAbort = new AbortController();
    const sseEvents: Array<{ event: string; payload: any }> = [];
    const sseResp = await fetch(`${baseUrl}/api/admin/ai-workflow/stream`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: sseAbort.signal,
    });
    assert.equal(sseResp.status, 200);
    const reader = sseResp.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';

    const readSseUntil = async (predicate: () => boolean, maxMs = 5000) => {
      const start = Date.now();
      while (!predicate() && Date.now() - start < maxMs) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ done: boolean; value?: Uint8Array }>((r) => setTimeout(() => r({ done: true }), 500)),
        ]);
        if (chunk.value) {
          sseBuf += decoder.decode(chunk.value, { stream: true });
          const frames = sseBuf.split('\n\n');
          sseBuf = frames.pop() || '';
          for (const f of frames) {
            let ev = 'message';
            let data = '';
            for (const line of f.split('\n')) {
              if (line.startsWith('event:')) ev = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (data) {
              try {
                sseEvents.push({ event: ev, payload: JSON.parse(data) });
              } catch {
                // ignore
              }
            }
          }
        }
      }
    };

    await readSseUntil(() => sseEvents.some((e) => e.event === 'snapshot'));
    const switchBackRes = await fetch(`${baseUrl}/api/ai/providers/active`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ provider: 'ollama' }),
    });
    assert.equal(switchBackRes.status, 200);

    await readSseUntil(() => sseEvents.some((e) => e.event === 'provider.updated'));
    sseAbort.abort();

    const provEvt = sseEvents.find((e) => e.event === 'provider.updated');
    assert.ok(provEvt, 'Expected SSE provider.updated event when AI Private Hub switches active provider');
    assert.equal(provEvt.payload?.payload?.provider, 'ollama');
    assert.equal(provEvt.payload?.payload?.model, 'qwen3:8b');
    assert.equal(provEvt.payload?.payload?.agentName, 'Ollama MCQ Generation Agent');

    const backHealthRes = await fetch(`${baseUrl}/api/admin/ai-workflow/health`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(backHealthRes.status, 200);
    assert.match(String(backHealthRes.headers.get('cache-control') || ''), /no-store/i);
    const backHealthJson: any = await backHealthRes.json();
    assert.equal(backHealthJson.activeProvider?.provider, 'ollama');
    assert.equal(backHealthJson.activeProvider?.model, 'qwen3:8b');
    console.log('PASS [6]: TEST C verified bidirectional switch back to Ollama with live SSE provider.updated broadcast (Ollama MCQ Generation Agent)');

    console.log('ALL_OLLAMA_LIVE_WORKFLOW_ACCEPTANCE_TESTS_PASSED');
  } finally {
    if (createdQuestionIds.length > 0) {
      await pool.query('DELETE FROM questions WHERE id = ANY($1::int[])', [createdQuestionIds]).catch(() => {});
    }
    for (const wfId of createdWorkflowIds) {
      await pool.query('DELETE FROM ai_workflow_events WHERE workflow_id = $1', [wfId]).catch(() => {});
      await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [wfId]).catch(() => {});
    }
    await pool.query('DELETE FROM lesson_question_fingerprints WHERE lesson_title IN ($1, $2)', [uniqueLesson, uniqueGeminiLesson]).catch(() => {});
    for (const r of origConfigs) {
      await pool.query(
        `UPDATE ai_provider_configs
         SET model = $1, is_active = $2, status = $3, status_message = $4, updated_at = CURRENT_TIMESTAMP
         WHERE provider = $5`,
        [r.model, r.is_active, r.status, r.status_message, r.provider]
      ).catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error('OLLAMA_WORKFLOW_E2E_FAILED:', err);
  process.exit(1);
});
