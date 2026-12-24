import assert from 'node:assert/strict';
import pool from '../db';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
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
திருக்குறளை இயற்றியவர் திருவள்ளுவர். திருக்குறளில் மொத்தம் 133 அதிகாரங்களும் 1330 குறட்பாக்களும் உள்ளன.
அறத்துப்பால் 38 அதிகாரங்கள், பொருட்பால் 70 அதிகாரங்கள், இன்பத்துப்பால் 25 அதிகாரங்கள் என மூன்று பிரிவுகளைக் கொண்டுள்ளது.
4. தமிழ் இலக்கணம்:
தமிழ் இலக்கணம் எழுத்து, சொல், பொருள், யாப்பு, அணி என ஐந்து வகைப்படும்.
"யாதும் ஊரே யாவரும் கேளிர்" என்ற பாடலடியை இயற்றியவர் கணியன் பூங்குன்றனார் (புறநானூறு).
தொல்காப்பியம் தமிழில் கிடைத்துள்ள மிகப் பழமையான இலக்கண நூலாகும். இதன் ஆசிரியர் தொல்காப்பியர்.
`.trim();

async function waitForTerminal(workflowId: string, timeoutMs = 150_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const wf = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (wf && ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(wf.status)) {
      return wf;
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error(`Workflow ${workflowId} timed out`);
}

async function main() {
  const origConfigs = (await pool.query('SELECT provider, model, is_active, status, status_message FROM ai_provider_configs')).rows;
  const adminRow = (await pool.query('SELECT username FROM admin_users ORDER BY id ASC LIMIT 1')).rows[0];
  assert.ok(adminRow?.username, 'Admin user required');

  const uniqueLesson = `__test_verify_stage7_${Date.now()}`;
  const createdQuestionIds: number[] = [];
  let createdWorkflowId: string | null = null;

  const tracedNetworkCalls: Array<{ url: string; method: string; model?: string; status: number; ts: string }> = [];
  const capturedBackendLogs: string[] = [];

  const origFetch = globalThis.fetch;
  const origConsoleInfo = console.info;
  const origGeminiMethod = GeminiProviderService.prototype.generateTextWithMetadata;
  let geminiMethodCallCount = 0;

  try {
    // Ensure Ollama is active in AI Private Hub before tracing
    await AIProviderConfigService.updateProviderConfig('ollama', { isActive: true });

    const geminiTelemetryBefore = geminiQueueService.getTelemetry().totalRequests;

    // Intercept network requests & backend structured logs during live Stage 7 execution
    globalThis.fetch = async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      let reqModel: string | undefined;
      if (typeof init?.body === 'string') {
        try {
          const parsedBody = JSON.parse(init.body);
          if (typeof parsedBody?.model === 'string') reqModel = parsedBody.model;
        } catch {
          // ignore non-JSON body
        }
      }
      const res = await origFetch(input, init);
      tracedNetworkCalls.push({
        url,
        method,
        ...(reqModel ? { model: reqModel } : {}),
        status: res.status,
        ts: new Date().toISOString(),
      });
      return res;
    };

    console.info = (...args: any[]) => {
      const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      if (/OllamaExecution|OllamaDiagnostics|Stage 7 Execution/i.test(line)) {
        capturedBackendLogs.push(line);
      }
      origConsoleInfo.apply(console, args);
    };

    GeminiProviderService.prototype.generateTextWithMetadata = async function (...args: any[]) {
      geminiMethodCallCount += 1;
      return origGeminiMethod.apply(this, args as any);
    };

    const started = await aiWorkflowOrchestratorService.startWorkflow(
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
          bookName: '6th Standard Tamil (Stage 7 Trace Passage)',
          content: SAMPLE_TAMIL_PASSAGE,
          pages: [1, 2],
        }),
      }
    );
    createdWorkflowId = started.workflowId;

    const terminalWf = await waitForTerminal(started.workflowId);
    const geminiTelemetryAfter = geminiQueueService.getTelemetry().totalRequests;

    // Stop intercepting once workflow settles
    globalThis.fetch = origFetch;
    console.info = origConsoleInfo;
    GeminiProviderService.prototype.generateTextWithMetadata = origGeminiMethod;

    createdQuestionIds.push(...terminalWf.stagedQuestionIds);

    assert.equal(terminalWf.status, 'awaiting_approval', `Expected awaiting_approval, got ${terminalWf.status}: ${terminalWf.rejectionReason}`);
    assert.equal(terminalWf.config.provider, 'ollama');
    assert.equal(terminalWf.stagedQuestionIds.length, 5, 'Expected 5 MCQs staged');

    // Inspect network trace
    const ollamaChatCalls = tracedNetworkCalls.filter((c) => c.url === 'http://127.0.0.1:11434/api/chat' && c.method === 'POST');
    const ollamaGenerateCalls = tracedNetworkCalls.filter((c) => c.url.includes('/api/generate'));
    const geminiHttpCalls = tracedNetworkCalls.filter((c) => /generativelanguage\.googleapis\.com/i.test(c.url));

    assert.ok(ollamaChatCalls.length >= 1, 'Expected at least 1 POST to http://127.0.0.1:11434/api/chat');
    assert.equal(ollamaGenerateCalls.length, 0, 'Expected 0 calls to /api/generate');
    for (const c of ollamaChatCalls) {
      assert.equal(c.model, 'qwen3:8b', `Expected body.model=qwen3:8b, got ${c.model}`);
      assert.equal(c.status, 200);
    }
    assert.equal(geminiHttpCalls.length, 0, 'Expected 0 HTTP calls to Gemini API');
    assert.equal(geminiMethodCallCount, 0, 'Expected 0 GeminiProviderService calls');
    assert.equal(geminiTelemetryAfter, geminiTelemetryBefore, 'Expected 0 Gemini queue telemetry requests');

    // Inspect Stage 7 metadata logs
    const stage7 = terminalWf.stages.find((s) => s.key === 'gemini_mcq_generator');
    assert.ok(stage7, 'Stage 7 must exist');
    assert.equal(stage7.name, 'Ollama MCQ Generation Agent');

    const logsWithMetadata = (stage7.logs || []).filter((l) => Boolean(l.metadata));
    assert.ok(logsWithMetadata.length >= 2, `Expected >=2 Stage 7 logs with metadata, got ${logsWithMetadata.length}`);
    for (const entry of logsWithMetadata) {
      const m = entry.metadata!;
      assert.equal(m.provider, 'ollama');
      assert.equal(m.agentName, 'Ollama MCQ Generation Agent');
      assert.equal(m.model, 'qwen3:8b');
      assert.equal(m.endpoint, 'http://127.0.0.1:11434/api/chat');
      assert.ok(typeof m.executionTimestamp === 'string' && !Number.isNaN(Date.parse(m.executionTimestamp)), 'Valid executionTimestamp required');
      assert.ok(typeof m.requestId === 'string' && m.requestId.length > 0, 'Non-empty requestId required');
      assert.ok(typeof m.generationStatus === 'string' && m.generationStatus.length > 0, 'generationStatus required');
    }

    assert.ok(capturedBackendLogs.some((l) => l.includes('OllamaExecution') && l.includes('"model":"qwen3:8b"') && l.includes('http://127.0.0.1:11434/api/chat')));
    assert.ok(capturedBackendLogs.some((l) => l.includes('Stage 7 Execution') && l.includes('"provider":"ollama"')));

    // Verify PostgreSQL rows directly
    const pgRows = (
      await pool.query(
        'SELECT id, status, ai_provider, model_id FROM questions WHERE id = ANY($1::int[]) ORDER BY id ASC',
        [terminalWf.stagedQuestionIds]
      )
    ).rows;
    assert.equal(pgRows.length, 5);
    for (const r of pgRows) {
      assert.equal(r.status, 'staging');
      assert.equal(r.ai_provider, 'ollama');
      assert.equal(r.model_id, 'qwen3:8b');
    }

    console.log('\n=== VERIFIED NETWORK TRACE ===');
    console.log(JSON.stringify(tracedNetworkCalls, null, 2));
    console.log('\n=== VERIFIED STAGE 7 LOGS WITH EXECUTION METADATA ===');
    console.log(JSON.stringify(logsWithMetadata, null, 2));
    console.log('\n=== VERIFICATION REPORT ===');
    console.log(
      JSON.stringify(
        {
          provider: 'ollama',
          model: ollamaChatCalls[0].model,
          endpoint: ollamaChatCalls[0].url,
          apiType: '/api/chat',
          ollamaChatRequests: ollamaChatCalls.length,
          ollamaGenerateRequests: ollamaGenerateCalls.length,
          geminiApiCalls: geminiHttpCalls.length + geminiMethodCallCount + (geminiTelemetryAfter - geminiTelemetryBefore),
          stagedQuestionsCount: pgRows.length,
          allRowsGeneratedByOllamaQwen3: pgRows.every((r: any) => r.ai_provider === 'ollama' && r.model_id === 'qwen3:8b' && r.status === 'staging'),
          status: 'PASS',
        },
        null,
        2
      )
    );
  } finally {
    globalThis.fetch = origFetch;
    console.info = origConsoleInfo;
    GeminiProviderService.prototype.generateTextWithMetadata = origGeminiMethod;

    if (createdQuestionIds.length > 0) {
      await pool.query('DELETE FROM questions WHERE id = ANY($1::int[])', [createdQuestionIds]).catch(() => {});
    }
    if (createdWorkflowId) {
      await pool.query('DELETE FROM ai_workflow_events WHERE workflow_id = $1', [createdWorkflowId]).catch(() => {});
      await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [createdWorkflowId]).catch(() => {});
    }
    await pool.query('DELETE FROM lesson_question_fingerprints WHERE lesson_title = $1', [uniqueLesson]).catch(() => {});
    for (const r of origConfigs) {
      await pool.query(
        'UPDATE ai_provider_configs SET model = $1, is_active = $2, status = $3, status_message = $4, updated_at = CURRENT_TIMESTAMP WHERE provider = $5',
        [r.model, r.is_active, r.status, r.status_message, r.provider]
      ).catch(() => {});
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error('STAGE7_OLLAMA_VERIFICATION_FAILED:', err);
  process.exit(1);
});
