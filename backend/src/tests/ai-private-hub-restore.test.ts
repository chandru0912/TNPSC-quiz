import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import dotenv from 'dotenv';
import path from 'node:path';
import pool from '../db';
import { generateAdminToken } from '../middleware/auth';
import aiGenerationRouter from '../routes/aiGeneration';
import ollamaRouter from '../routes/ollamaRoutes';
import nemotronRouter from '../routes/nemotronRoutes';
import { AIAgentRegistryService } from '../services/ai/ai-agent-registry.service';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

async function runTests() {
  console.log('=== AI PRIVATE HUB RESTORE & CENTRAL REGISTRY VERIFICATION ===');

  // Snapshot original provider configs so test leaves DB cleanly restored
  const origConfigs = (
    await pool.query('SELECT provider, model, is_active, status, status_message FROM ai_provider_configs')
  ).rows;

  let origRegistryRows: Array<{ agent_id: string; enabled: boolean }> = [];
  try {
    origRegistryRows = (await pool.query('SELECT agent_id, enabled FROM ai_agent_registry')).rows;
  } catch {
    origRegistryRows = [];
  }

  const app = express();
  app.use(express.json());
  app.use('/api/ai', aiGenerationRouter);
  app.use('/api/ollama', ollamaRouter);
  app.use('/api/nemotron', nemotronRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const adminToken = generateAdminToken('admin', 'Admin', 'admin');

  try {
    // 1. Test Central Registry Sync & Zero-Duplicate Diagnostics
    const agents = await AIAgentRegistryService.getRegisteredAgents();
    const diagnostics = await AIAgentRegistryService.getDiagnostics(agents);

    console.log('1. Registered Agents:', agents.map((a) => `${a.id}:${a.model}:${a.agentStatus}`));
    console.log('1b. Diagnostics:', JSON.stringify(diagnostics));

    assert.equal(diagnostics.healthy, true, 'Diagnostics should report healthy=true');
    assert.equal(diagnostics.expectedCount, 4, 'Should expect 4 Hub agents');
    assert.equal(diagnostics.totalRegistered, 4, 'Should register exact 4 Hub agents without duplicates');
    assert.deepEqual(diagnostics.missingAgents, [], 'No Hub agents should be missing');
    assert.deepEqual(diagnostics.duplicateAgents, [], 'No duplicate Hub agents should exist');

    const ollamaAgent = agents.find((a) => a.id === 'ollama');
    const nemotronAgent = agents.find((a) => a.id === 'nemotron');
    assert.ok(ollamaAgent, 'Ollama Local AI must be restored in registry');
    assert.ok(nemotronAgent, 'NVIDIA Nemotron 3 Ultra must be restored in registry');
    assert.equal(ollamaAgent.name, 'Ollama Local AI');
    assert.equal(nemotronAgent.name, 'NVIDIA Nemotron 3 Ultra');
    assert.equal(ollamaAgent.model, 'qwen3:8b');
    assert.equal(nemotronAgent.model, 'nvidia/nemotron-3-ultra-550b-a55b');

    // 2. HTTP GET /api/ai/agents & /api/ai/providers
    const agentsHttpRes = await fetch(`${baseUrl}/api/ai/agents`);
    assert.equal(agentsHttpRes.status, 200);
    const agentsHttpJson: any = await agentsHttpRes.json();
    assert.equal(agentsHttpJson.status, 'ok');
    assert.equal(agentsHttpJson.agents.length, 4);

    const providersRes = await fetch(`${baseUrl}/api/ai/providers`);
    assert.equal(providersRes.status, 200);
    const providersJson: any = await providersRes.json();
    const returnedProviders = (providersJson.providers || []).map((p: any) => p.provider);
    assert.ok(returnedProviders.includes('ollama'), 'GET /api/ai/providers must include ollama');
    assert.ok(returnedProviders.includes('nemotron'), 'GET /api/ai/providers must include nemotron');
    assert.ok(returnedProviders.includes('claude'), 'GET /api/ai/providers must include claude');
    assert.ok(returnedProviders.includes('gemini'), 'GET /api/ai/providers must include gemini');

    // 3. Test Enable/Disable persistence in PostgreSQL
    const disableRes = await fetch(`${baseUrl}/api/ai/agents/ollama/toggle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    const disableJson: any = await disableRes.json();
    assert.equal(disableJson.agent.enabled, false);
    assert.equal(disableJson.agent.agentStatus, 'DISABLED');

    const refreshedAfterDisable = await AIAgentRegistryService.getRegisteredAgents();
    const ollamaDisabled = refreshedAfterDisable.find((a) => a.id === 'ollama');
    assert.equal(ollamaDisabled?.enabled, false, 'Disabled state must persist across DB read');

    const enableRes = await fetch(`${baseUrl}/api/ai/agents/ollama/toggle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enableRes.status, 200);
    const enableJson: any = await enableRes.json();
    assert.equal(enableJson.agent.enabled, true);

    // 4. Test Independent Prompts API for both restored agents
    for (const p of ['ollama', 'nemotron']) {
      const promptRes = await fetch(`${baseUrl}/api/ai/prompts?provider=${p}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(promptRes.status, 200, `Prompts endpoint must succeed for ${p}`);
      const promptJson: any = await promptRes.json();
      assert.equal(promptJson.provider, p);
      assert.ok(Array.isArray(promptJson.prompts) && promptJson.prompts.length > 0, `Prompts must exist for ${p}`);
    }

    // 5. Real Live Verification Tests against restored endpoints (/api/ollama/test & /api/nemotron/test + /api/ai/agents/:id/test)
    console.log('5. Running live verification on NVIDIA Nemotron 3 Ultra...');
    const nemoTestRes = await fetch(`${baseUrl}/api/ai/agents/nemotron/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
    });
    const nemoTestJson: any = await nemoTestRes.json();
    console.log('   Nemotron test HTTP:', nemoTestRes.status, '| message:', nemoTestJson?.testResult?.message);
    assert.equal(nemoTestRes.status, 200, 'NVIDIA Nemotron live test must succeed (HTTP 200)');
    assert.equal(nemoTestJson.success, true);
    assert.equal(nemoTestJson.agent.connectionStatus, 'CONNECTED');
    assert.equal(nemoTestJson.agent.lastExecutionStatus, 'VERIFIED');

    console.log('6. Running live verification on Ollama Local AI...');
    const ollamaTestRes = await fetch(`${baseUrl}/api/ai/agents/ollama/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
    });
    const ollamaTestJson: any = await ollamaTestRes.json();
    console.log('   Ollama test HTTP:', ollamaTestRes.status, '| message:', ollamaTestJson?.testResult?.message);
    assert.ok(ollamaTestRes.status === 200 || ollamaTestRes.status === 400, 'Ollama test must respond cleanly without 500');
    if (ollamaTestRes.status === 200) {
      assert.equal(ollamaTestJson.agent.connectionStatus, 'CONNECTED');
    }

    // Verify no duplicate rows created in ai_provider_configs or ai_agent_registry
    const countConfigs = await pool.query(
      "SELECT provider, COUNT(*)::int AS cnt FROM ai_provider_configs GROUP BY provider HAVING COUNT(*) > 1"
    );
    assert.equal(countConfigs.rows.length, 0, 'Must not create duplicate provider config rows');

    const activeProv = await AIProviderConfigService.getActiveProvider();
    console.log('Active provider verified:', activeProv.provider, activeProv.model);
    console.log('=== ALL AI PRIVATE HUB RESTORE CHECKS PASSED ===');
  } finally {
    // Restore original DB state cleanly
    for (const row of origConfigs) {
      await pool.query(
        `UPDATE ai_provider_configs
         SET model = $1, is_active = $2, status = $3, status_message = $4, updated_at = CURRENT_TIMESTAMP
         WHERE provider = $5`,
        [row.model, row.is_active, row.status, row.status_message, row.provider]
      ).catch(() => {});
    }
    for (const row of origRegistryRows) {
      await pool.query(
        'UPDATE ai_agent_registry SET enabled = $1 WHERE agent_id = $2',
        [row.enabled, row.agent_id]
      ).catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
