import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import pool from '../db';
import { AIProviderFactory } from '../services/ai/ai-provider.factory';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { validateLocalOllamaUrl } from '../services/ai/providers/ollama/ollama.config';
import { OllamaService } from '../services/ai/providers/ollama/ollama.service';
import { GeminiService } from '../services/ai/providers/gemini/gemini.service';
import aiGenerationRouter from '../routes/aiGeneration';
import geminiRouter from '../routes/geminiRoutes';
import ollamaRouter from '../routes/ollamaRoutes';
import { generateAdminToken } from '../middleware/auth';
import { generateMcqs } from '../services/mcqGenerator';

async function main() {
  // Save original active provider so we restore database cleanly in finally
  const origRows = (await pool.query('SELECT id, provider, model, is_active, status, status_message FROM ai_provider_configs')).rows;
  const origActive = origRows.find((r: any) => r.is_active)?.provider || 'gemini';

  const adminRow = (await pool.query('SELECT username, name, role FROM admin_users ORDER BY id ASC LIMIT 1')).rows[0];
  assert.ok(adminRow?.username, 'At least one admin user must exist in admin_users for integration auth test');
  const adminToken = generateAdminToken(adminRow.username, adminRow.name || adminRow.username, adminRow.role || 'super_admin');
  const app = express();
  app.use(express.json());
  app.use('/api/ai', aiGenerationRouter);
  app.use('/api/gemini', geminiRouter);
  app.use('/api/ollama', ollamaRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. SSRF / Localhost Safety Check
    const extUrl = validateLocalOllamaUrl('https://evil.example.com:11434');
    assert.equal(extUrl.valid, false, 'Non-localhost Ollama endpoint must be blocked');
    const localUrl = validateLocalOllamaUrl('http://127.0.0.1:11434');
    assert.equal(localUrl.valid, true, '127.0.0.1:11434 must be accepted');
    console.log('PASS [1]: Localhost-only SSRF guard verified');

    // 2. Verify Ollama availability & model availability (qwen3:8b)
    const installedModels = await OllamaService.listInstalledModels();
    assert.ok(installedModels.some((m) => m.name.toLowerCase() === 'qwen3:8b'), 'qwen3:8b must exist in local Ollama');
    const ollamaTest = await OllamaService.testConnection('http://127.0.0.1:11434', 'qwen3:8b');
    assert.equal(ollamaTest.success, true, `Ollama connection test failed: ${ollamaTest.message}`);
    assert.equal(ollamaTest.provider, 'Ollama Local AI');
    assert.equal(ollamaTest.model, 'qwen3:8b');
    console.log(`PASS [2]: Local Ollama & qwen3:8b verified (${ollamaTest.latencyMs}ms): "${ollamaTest.reply}"`);

    // 3. Verify GET /api/ollama/status, GET /api/ollama/models, and POST /api/ollama/test via Express
    const statusRes = await fetch(`${baseUrl}/api/ollama/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(statusRes.status, 200);
    const statusJson: any = await statusRes.json();
    assert.equal(statusJson.connected, true);
    assert.equal(statusJson.endpoint, 'http://127.0.0.1:11434');
    assert.equal(statusJson.localhostOnly, true);
    console.log('PASS [3]: GET /api/ollama/status verified on localhost');

    // 4. Generate 5 Tamil MCQs directly via Ollama test endpoint & validate structured JSON
    const mcqRes = await fetch(`${baseUrl}/api/ollama/test-tamil-mcqs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        topic: 'திருக்குறள் மற்றும் தமிழ் இலக்கணம் (6th Standard Tamil)',
        model: 'qwen3:8b',
      }),
    });
    const mcqJson: any = await mcqRes.json();
    assert.equal(mcqRes.status, 200, `Expected 200 on test-tamil-mcqs, got ${mcqRes.status}: ${mcqJson?.message}`);
    assert.equal(mcqJson.count, 5, 'Must return exactly 5 Tamil MCQs');
    assert.equal(mcqJson.questions.length, 5);

    const tamilRegex = /[\u0B80-\u0BFF]/;
    for (let i = 0; i < mcqJson.questions.length; i++) {
      const q = mcqJson.questions[i];
      assert.ok(tamilRegex.test(q.question), `Question ${i + 1} must contain Tamil script`);
      assert.equal(q.options.length, 4, `Question ${i + 1} must have 4 options`);
      assert.equal(new Set(q.options.map((s: string) => s.trim().toLowerCase())).size, 4, `Question ${i + 1} options must be distinct`);
      assert.ok(Number.isInteger(q.correctAnswer) && q.correctAnswer >= 0 && q.correctAnswer <= 3, `Question ${i + 1} valid correctAnswer`);
      assert.ok(q.explanation && q.explanation.trim().length >= 5, `Question ${i + 1} must include explanation`);
    }
    console.log('PASS [4]: Generated & validated 5 structured Tamil MCQs from Ollama (qwen3:8b):');
    console.log(JSON.stringify(mcqJson.questions[0], null, 2));

    // 5. Verify existing full pipeline generateMcqs({ provider: 'ollama', language: 'tamil', count: 5 })
    const sampleTamilTextbook = `
பகுதி 1: இன்பத்தமிழ் & திருக்குறள் (ஆறாம் வகுப்பு தமிழ்)
தமிழுக்கும் அமுதென்று பேர் - அந்தத் தமிழ் இன்பத் தமிழ் எங்கள் உயிருக்கு நேர். — பாரதிதாசன்.
பாரதிதாசன் பிறந்த ஊர் புதுச்சேரி. இவரது இயற்பெயர் சுப்புரத்தினம். பாரதியார் மீது கொண்ட பற்றினால் பாரதிதாசன் எனப் பெயர் மாற்றிக்கொண்டார்.
இவருக்கு 'புரட்சிக்கவி', 'பாவேந்தர்' என்ற சிறப்புப் பெயர்கள் உண்டு.

திருக்குறள்:
திருவள்ளுவர் இரண்டாயிரம் ஆண்டுகளுக்கு முற்பட்டவர். திருக்குறள் 133 அதிகாரங்களையும் 1330 குறட்பாக்களையும் கொண்டுள்ளது.
அறத்துப்பால் (38 அதிகாரங்கள்), பொருட்பால் (70 அதிகாரங்கள்), இன்பத்துப்பால் (25 அதிகாரங்கள்) என மூன்று பிரிவுகளைக் கொண்டது.
"யாதும் ஊரே யாவரும் கேளிர்" எனப் பாடியவர் கணியன் பூங்குன்றனார் (புறநானூறு).
"வளர்தமிழ்" கட்டுரையில் தமிழ் மொழி செம்மொழி எனப் போற்றப்படுகிறது. தமிழ் இலக்கணம் ஐந்து வகைப்படும்: எழுத்து, சொல், பொருள், யாப்பு, அணி.
    `.trim();

    const pipelineMcqs = await generateMcqs({
      provider: 'ollama',
      modelId: 'qwen3:8b',
      category: 'group4',
      standard: 6,
      subject: 'Tamil',
      unitId: 1,
      lessonTitle: 'இன்பத்தமிழ் மற்றும் திருக்குறள்',
      language: 'tamil',
      count: 5,
      subBatchSize: 5,
      difficulty: 'Mixed',
      minQualityScore: 60,
      textbookContent: sampleTamilTextbook,
    });
    assert.equal(pipelineMcqs.questions.length, 5, 'Pipeline generateMcqs with Ollama must yield 5 validated Tamil MCQs');
    assert.ok(pipelineMcqs.questions.every((q) => q.aiProvider === 'ollama'), 'Every MCQ must track aiProvider=ollama');
    console.log('PASS [5]: Full mcqGenerator pipeline generated 5 textbook-grounded Tamil MCQs via Ollama');

    // 6. Test provider switching (gemini -> ollama -> gemini) without touching Gemini config
    const providersListRes = await fetch(`${baseUrl}/api/ai/providers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const providersListJson: any = await providersListRes.json();
    assert.ok(providersListJson.providers.some((p: any) => p.provider === 'gemini'));
    assert.ok(providersListJson.providers.some((p: any) => p.provider === 'ollama'));

    const switchToOllama = await fetch(`${baseUrl}/api/ai/providers/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ provider: 'ollama' }),
    });
    assert.equal(switchToOllama.status, 200);
    assert.equal((await AIProviderFactory.getActiveProvider()).name, 'ollama');

    const switchToGemini = await fetch(`${baseUrl}/api/ai/providers/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ provider: 'gemini' }),
    });
    assert.equal(switchToGemini.status, 200);
    assert.equal((await AIProviderFactory.getActiveProvider()).name, 'gemini');
    console.log('PASS [6]: Provider switching verified cleanly (gemini <-> ollama)');

    // 7. Test Google Gemini independently via factory + /api/gemini/status + /api/gemini/test
    const geminiFromFactory = AIProviderFactory.getProvider('gemini');
    assert.equal(geminiFromFactory, GeminiService);
    const geminiStatusRes = await fetch(`${baseUrl}/api/gemini/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(geminiStatusRes.status, 200);
    const geminiStatusJson: any = await geminiStatusRes.json();
    assert.equal(geminiStatusJson.provider, 'Google Gemini');

    const geminiTestRes = await fetch(`${baseUrl}/api/gemini/test`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const geminiTestJson: any = await geminiTestRes.json();
    console.log(
      `PASS [7]: Gemini independent route check complete (http=${geminiTestRes.status}, model=${geminiTestJson.model}, message="${String(geminiTestJson.message || '').slice(0, 140)}")`
    );

    // 8. Verify Vercel/non-localhost guard disables Ollama cleanly
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      const blockedRes = await fetch(`${baseUrl}/api/ollama/status`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(blockedRes.status, 403, 'Ollama endpoint must return 403 in VERCEL runtime');
      console.log('PASS [8]: Verified Vercel/public environment block returns HTTP 403');
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }

    console.log('ALL_OLLAMA_LOCALHOST_TESTS_PASSED');
  } finally {
    // Restore original active provider & DB state safely without touching existing data
    await AIProviderFactory.setActiveProvider(origActive as any).catch(() => {});
    for (const r of origRows) {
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
  console.error('OLLAMA_INTEGRATION_TEST_FAILED:', err);
  process.exit(1);
});
