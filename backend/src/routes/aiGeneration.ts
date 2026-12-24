/**
 * AI Generation & Multi-Provider Architecture Routes
 * Supports independent Claude AI & Google Gemini AI:
 * - Provider management & active provider toggle
 * - Independent prompt management & version history
 * - Independent generation logs / history
 * - Unified generation pipeline with SSE streaming
 */

import { Router, Request, Response } from 'express';
import { requireAdminAuth } from '../middleware/auth';
import { aiGenerationLimiter } from '../middleware/rateLimiter';
import { CloudContentOrchestrator, UnifiedGenerationRequest } from '../services/cloudContentOrchestrator';
import { CloudAIService } from '../services/cloudAi/cloudAiService';
import { AIProviderFactory } from '../services/ai/ai-provider.factory';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { AIPromptsService } from '../services/ai/ai-prompts.service';
import { AILogsService } from '../services/ai/ai-logs.service';
import { AIProviderName, AIPromptType } from '../services/ai/ai-provider.interface';
import { AIAgentRegistryService } from '../services/ai/ai-agent-registry.service';
import { AISkillRegistryService } from '../services/ai/ai-skill-registry.service';
import { getOllamaBaseUrl } from '../services/ai/providers/ollama/ollama.config';
import { getNvidiaBaseUrl } from '../services/ai/providers/nemotron/nemotron.config';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';

const router = Router();

/**
 * GET /api/ai
 * Informational endpoint returning available AI Generation endpoints.
 */
router.get('/', (_req: Request, res: Response) => {
  return res.status(200).json({
    status: 'online',
    service: 'TNPSC Aspirant Orbit AI Generation Engine',
    providers: ['claude', 'gemini', 'openai', 'ollama', 'nemotron'],
    endpoints: {
      providers: 'GET /api/ai/providers',
      setActiveProvider: 'POST /api/ai/providers/active',
      prompts: 'GET /api/ai/prompts',
      savePrompt: 'POST /api/ai/prompts',
      restorePrompt: 'POST /api/ai/prompts/restore',
      history: 'GET /api/ai/history',
      status: 'GET /api/ai/status',
      config: 'POST /api/ai/config',
      testConnection: 'POST /api/ai/test-connection',
      generate: 'POST /api/ai/generate',
    },
  });
});

/**
 * GET /api/ai/providers
 * Returns status, model, and active flag for both Claude AI and Gemini AI.
 * Accessible with or without token; masked credentials protect secrets.
 */
router.get('/providers', async (_req: Request, res: Response) => {
  try {
    const statuses = await AIProviderConfigService.getAllStatuses();
    const activeProvider = await AIProviderConfigService.getActiveProvider();
    return res.status(200).json({
      status: 'ok',
      activeProvider: activeProvider.provider,
      providers: statuses,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/providers/active (Protected)
 * Sets the default active AI provider ('claude' or 'gemini').
 */
router.post('/providers/active', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { provider } = req.body || {};
    if (
      !provider ||
      (provider !== 'claude' &&
        provider !== 'gemini' &&
        provider !== 'openai' &&
        provider !== 'ollama' &&
        provider !== 'nemotron')
    ) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid provider. Must be one of "claude", "gemini", "openai", "ollama", or "nemotron".',
      });
    }

    const updated = await AIProviderConfigService.updateProviderConfig(provider as AIProviderName, { isActive: true });
    await AIAgentRegistryService.setAgentEnabled(updated.provider, true).catch(() => {});
    const statusInfo = await AIProviderConfigService.getProviderStatus(updated.provider).catch(() => null);
    aiWorkflowOrchestratorService.broadcastActiveProviderChanged({
      provider: updated.provider,
      name: updated.name,
      model: updated.model,
      endpoint:
        updated.provider === 'ollama'
          ? statusInfo?.endpoint || getOllamaBaseUrl()
          : updated.provider === 'nemotron'
          ? statusInfo?.endpoint || `${getNvidiaBaseUrl()}/chat/completions`
          : undefined,
      connected: Boolean(statusInfo?.connected),
    });
    return res.status(200).json({
      status: 'ok',
      message: `Active AI provider switched to ${updated.name}.`,
      activeProvider: updated.provider,
      config: updated,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/ai/agents
 * Returns all registered AI Private Hub agents with health, workflow status, and registry diagnostics.
 */
router.get('/agents', async (_req: Request, res: Response) => {
  try {
    const agents = await AIAgentRegistryService.getRegisteredAgents();
    const diagnostics = await AIAgentRegistryService.getDiagnostics(agents);
    const activeProvider = await AIProviderConfigService.getActiveProvider();
    return res.status(200).json({
      status: 'ok',
      activeProvider: activeProvider.provider,
      agents,
      diagnostics,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/ai/agents/diagnostics
 * Audits registered AI agents for missing, duplicate, disabled, or misconfigured entries.
 */
router.get('/agents/diagnostics', async (_req: Request, res: Response) => {
  try {
    const diagnostics = await AIAgentRegistryService.getDiagnostics();
    return res.status(200).json({
      status: 'ok',
      diagnostics,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/agents/:agentId/toggle (Protected)
 * Enables or disables a registered AI agent in PostgreSQL without erasing configuration.
 */
router.post('/agents/:agentId/toggle', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { agentId } = req.params;
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ status: 'error', message: 'enabled boolean is required.' });
    }
    const agent = await AIAgentRegistryService.setAgentEnabled(agentId, enabled);
    const diagnostics = await AIAgentRegistryService.getDiagnostics();
    return res.status(200).json({
      status: 'ok',
      message: `${agent.name} ${enabled ? 'enabled' : 'disabled'}.`,
      agent,
      diagnostics,
    });
  } catch (error: any) {
    return res.status(400).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/agents/:agentId/test (Protected)
 * Runs live connection & readiness verification for a registered AI agent.
 */
router.post('/agents/:agentId/test', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { agentId } = req.params;
    const { agent, testResult } = await AIAgentRegistryService.testAgent(agentId);
    const diagnostics = await AIAgentRegistryService.getDiagnostics();
    return res.status(testResult.success ? 200 : 400).json({
      status: testResult.success ? 'ok' : 'error',
      success: testResult.success,
      agent,
      testResult,
      diagnostics,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', success: false, message: error.message });
  }
});

/**
 * GET /api/ai/skills
 * Returns all permanent AI Private Hub Skills Library entries with live readiness indicators.
 */
router.get('/skills', async (_req: Request, res: Response) => {
  try {
    const skills = await AISkillRegistryService.getRegisteredSkills();
    const diagnostics = await AISkillRegistryService.getDiagnostics(skills);
    return res.status(200).json({
      status: 'ok',
      skills,
      diagnostics,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/ai/skills/:skillId
 * Returns detailed status for a single skill in the AI Private Hub Skills Library.
 */
router.get('/skills/:skillId', async (req: Request, res: Response) => {
  try {
    const skill = await AISkillRegistryService.getSkillById(String(req.params.skillId));
    if (!skill) {
      return res.status(404).json({ status: 'error', message: `Skill "${req.params.skillId}" not found.` });
    }
    return res.status(200).json({ status: 'ok', skill });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/skills/:skillId/toggle (Protected)
 * Persists skill Active/Disabled state inside AI Private Hub Skills Library.
 */
router.post('/skills/:skillId/toggle', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const skillId = String(req.params.skillId);
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ status: 'error', message: 'enabled boolean is required.' });
    }
    const skill = await AISkillRegistryService.setSkillEnabled(skillId, enabled);
    const diagnostics = await AISkillRegistryService.getDiagnostics();
    return res.status(200).json({
      status: 'ok',
      message: `${skill.skillName} ${enabled ? 'activated' : 'disabled'}.`,
      skill,
      diagnostics,
    });
  } catch (error: any) {
    return res.status(400).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/ai/prompts (Protected)
 * Retrieves prompts for a specific provider.
 * Query params: ?provider=claude|gemini&promptType=...&history=true
 */
router.get('/prompts', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const rawProvider = String(req.query.provider || 'claude').toLowerCase();
    const provider = (
      rawProvider === 'gemini'
        ? 'gemini'
        : rawProvider === 'openai'
        ? 'openai'
        : rawProvider === 'ollama'
        ? 'ollama'
        : rawProvider === 'nemotron'
        ? 'nemotron'
        : 'claude'
    ) as AIProviderName;
    const promptType = req.query.promptType as AIPromptType | undefined;
    const history = req.query.history === 'true';

    if (history && promptType) {
      const versions = await AIPromptsService.getVersionHistory(provider, promptType);
      return res.status(200).json({ status: 'ok', provider, promptType, versions });
    }

    const prompts = await AIPromptsService.getCurrentPrompts(provider);
    return res.status(200).json({ status: 'ok', provider, prompts });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/prompts (Protected)
 * Saves a new version of a prompt for an independent provider.
 */
router.post('/prompts', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { provider, promptType, title, content } = req.body || {};

    if (
      !provider ||
      (provider !== 'claude' &&
        provider !== 'gemini' &&
        provider !== 'openai' &&
        provider !== 'ollama' &&
        provider !== 'nemotron')
    ) {
      return res.status(400).json({ status: 'error', message: 'provider must be "claude", "gemini", "openai", "ollama", or "nemotron".' });
    }
    if (!promptType || typeof promptType !== 'string') {
      return res.status(400).json({ status: 'error', message: 'promptType is required.' });
    }
    if (!content || typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ status: 'error', message: 'content cannot be empty.' });
    }

    const saved = await AIPromptsService.savePrompt(
      provider as AIProviderName,
      promptType as AIPromptType,
      title || promptType,
      content
    );

    return res.status(200).json({
      status: 'ok',
      message: `Prompt saved as version ${saved.version} for ${provider}.`,
      prompt: saved,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/prompts/restore (Protected)
 * Restores an earlier prompt version.
 */
router.post('/prompts/restore', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { provider, promptType, version } = req.body || {};

    if (
      !provider ||
      (provider !== 'claude' &&
        provider !== 'gemini' &&
        provider !== 'openai' &&
        provider !== 'ollama' &&
        provider !== 'nemotron')
    ) {
      return res.status(400).json({ status: 'error', message: 'provider must be "claude", "gemini", "openai", "ollama", or "nemotron".' });
    }
    if (!promptType || !version) {
      return res.status(400).json({ status: 'error', message: 'promptType and version are required.' });
    }

    const restored = await AIPromptsService.restoreVersion(
      provider as AIProviderName,
      promptType as AIPromptType,
      Number(version)
    );

    return res.status(200).json({
      status: 'ok',
      message: `Restored version ${restored.version} for ${provider}/${promptType}.`,
      prompt: restored,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/ai/history (Protected)
 * Retrieves generation logs and token tracking.
 * Query params: ?provider=claude|gemini|all&limit=50
 */
router.get('/history', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const provider = req.query.provider as string | undefined;
    const limit = Number(req.query.limit) || 50;

    const logs = await AILogsService.getLogs(provider, limit);
    return res.status(200).json({ status: 'ok', logs });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * GET /api/ai/status (Protected)
 * Returns status of requested or active AI provider.
 */
router.get('/status', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const reqProvider = (req.query.provider as string) || (await AIProviderConfigService.getActiveProvider()).provider;
    const providerStatus = await AIProviderConfigService.getProviderStatus(reqProvider as AIProviderName);
    return res.status(200).json({
      success: true,
      ...providerStatus,
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: error.message });
  }
});

/**
 * POST /api/ai/config (Protected)
 * Saves or updates AI API Key and model for specified provider.
 */
router.post('/config', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { provider = 'claude', apiKey, model, temperature, maxTokens } = req.body || {};

    if (apiKey !== undefined && typeof apiKey !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid API key format.' });
    }
    if (model !== undefined && typeof model !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid model format.' });
    }

    const updated = await AIProviderConfigService.updateProviderConfig(provider as AIProviderName, {
      apiKey,
      model,
      temperature,
      maxTokens,
    });
    return res.status(200).json({
      success: true,
      message: `${updated.name} configuration saved securely.`,
      ...updated,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to update AI configuration',
    });
  }
});

/**
 * GET & POST /api/ai/test-connection (Protected)
 * Tests connection to active or specified AI provider.
 */
router.get('/test-connection', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const reqProvider = (req.query.provider as string) || (await AIProviderConfigService.getActiveProvider()).provider;
    const result = await AIProviderConfigService.testProviderConnection(reqProvider as AIProviderName);
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      message: error?.message || 'Connection test failed',
    });
  }
});

router.post('/test-connection', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { provider = 'claude', apiKey, model } = req.body || {};
    const result = await AIProviderConfigService.testProviderConnection(provider as AIProviderName, {
      apiKey,
      model,
    });
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      status: 'FAILED',
      message: error?.message || 'Connection test failed',
    });
  }
});

/**
 * POST /api/ai/generate (Protected)
 * Unified AI Generator for Study Notes, MCQs, or Both using selected provider.
 * Supports Server-Sent Events (SSE) streaming when ?stream=true.
 */
router.post('/generate', requireAdminAuth, aiGenerationLimiter, async (req: Request, res: Response) => {
  const isStream = req.query.stream === 'true' || req.headers.accept?.includes('text/event-stream');

  if (isStream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
  }

  const sendStreamEvent = (data: any) => {
    if (isStream && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    }
  };

  const {
    provider,
    category = 'group4',
    standard = 6,
    subject = 'General Studies',
    term,
    volume,
    unitId = 1,
    unitTitle,
    lessonTitle,
    lessonId,
    lessonNumber,
    topic,
    selectedTopics,
    language = 'tamil',
    mode = 'notes',
    notesFormat = 'short',
    questionCount = 20,
    difficulty = 'Mixed',
    difficultyDistribution,
    minQualityScore,
    textbookMode = 'auto',
    textbookId,
    gdriveFileId,
    gdriveMaterialId,
    customText,
    autoSaveToStaging = true,
  } = req.body || {};

  try {
    if (!lessonTitle || typeof lessonTitle !== 'string' || !lessonTitle.trim()) {
      if (isStream) {
        sendStreamEvent({ status: 'error', error: 'lessonTitle is required for generation.' });
        return res.end();
      }
      return res.status(400).json({ status: 'error', message: 'lessonTitle is required for generation.' });
    }

    if (mode === 'mcq') {
      const qCount = Number(questionCount);
      if (!Number.isFinite(qCount) || !Number.isInteger(qCount) || qCount < 1 || qCount > 100) {
        const message = 'questionCount must be an integer between 1 and 100 for MCQ generation.';
        if (isStream) {
          sendStreamEvent({ status: 'error', error: message });
          return res.end();
        }
        return res.status(400).json({ status: 'error', message });
      }
      if (!textbookId && !gdriveMaterialId && !gdriveFileId) {
        const message = 'Select a processed textbook or Google Drive PDF before generating MCQs.';
        if (isStream) {
          sendStreamEvent({ status: 'error', error: message });
          return res.end();
        }
        return res.status(400).json({ status: 'error', message });
      }
    }

    const payload: UnifiedGenerationRequest = {
      provider:
        provider === 'gemini'
          ? 'gemini'
          : provider === 'claude'
          ? 'claude'
          : provider === 'openai'
          ? 'openai'
          : provider === 'ollama'
          ? 'ollama'
          : provider === 'nemotron'
          ? 'nemotron'
          : undefined,
      category: String(category).toLowerCase(),
      standard: Number(standard) || 6,
      subject: String(subject),
      term: term ? String(term) : undefined,
      volume: volume ? String(volume) : undefined,
      unitId: Number(unitId) || 1,
      unitTitle: unitTitle ? String(unitTitle) : undefined,
      lessonTitle: String(lessonTitle).trim(),
      lessonId: lessonId ? String(lessonId).trim() : undefined,
      lessonNumber: lessonNumber ? String(lessonNumber).trim() : undefined,
      topic: topic ? String(topic).trim() : undefined,
      selectedTopics: Array.isArray(selectedTopics) ? selectedTopics.map(String) : undefined,
      language: String(language).toLowerCase() === 'english' ? 'english' : 'tamil',
      mode: (mode === 'mcq' || mode === 'both') ? mode : 'notes',
      notesFormat: ['short', 'full', 'both'].includes(notesFormat) ? notesFormat : 'short',
      questionCount: Number(questionCount) || 20,
      difficulty: ['Easy', 'Medium', 'Moderate', 'Hard', 'Difficult', 'Advanced', 'Mixed'].includes(difficulty) ? difficulty : 'Mixed',
      difficultyDistribution: difficultyDistribution && typeof difficultyDistribution === 'object' ? difficultyDistribution : undefined,
      minQualityScore: minQualityScore != null ? Number(minQualityScore) : undefined,
      textbookMode: textbookMode === 'gdrive' ? 'gdrive' : (textbookMode === 'specific' ? 'specific' : (textbookMode === 'custom_text' ? 'custom_text' : 'auto')),
      textbookId: textbookId ? Number(textbookId) : undefined,
      gdriveFileId: gdriveFileId ? String(gdriveFileId).trim() : undefined,
      gdriveMaterialId: gdriveMaterialId ? Number(gdriveMaterialId) : undefined,
      customText: customText ? String(customText) : undefined,
      autoSaveToStaging: Boolean(autoSaveToStaging),
    };

    const result = await CloudContentOrchestrator.execute(payload, (progress) => {
      sendStreamEvent({
        type: 'progress',
        ...progress,
      });
    });

    if (isStream) {
      sendStreamEvent({
        type: 'complete',
        ...result,
      });
      return res.end();
    }

    return res.status(200).json(result);
  } catch (error: any) {
    console.error('[AI Generation Route] Execution Error:', {
      message: error?.message,
      code: error?.code,
    });

    let clientMessage = error.message || 'Generation failed';

    // Log the failed attempt independently
    await AILogsService.logGeneration({
      provider:
        provider === 'gemini'
          ? 'gemini'
          : provider === 'openai'
          ? 'openai'
          : provider === 'ollama'
          ? 'ollama'
          : provider === 'nemotron'
          ? 'nemotron'
          : 'claude',
      model: 'unknown',
      generationType: mode,
      groupId: category,
      standard: Number(standard) || 6,
      subject: String(subject),
      unitId: Number(unitId) || 1,
      lessonTitle: String(lessonTitle),
      language: String(language),
      status: 'failed',
      errorMessage: clientMessage,
    });

    if (isStream) {
      sendStreamEvent({
        type: 'error',
        status: 'error',
        error: clientMessage,
      });
      return res.end();
    }
    return res.status(400).json({
      status: 'error',
      message: clientMessage,
    });
  }
});

export default router;
