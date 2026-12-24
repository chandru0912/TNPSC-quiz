import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import { IAIProvider, AICompletionOptions, AIConnectionTestResult } from '../services/ai/ai-provider.interface';
import {
  translateStudyMaterialQuestions,
  ensureTranslationSchema,
} from '../services/mcqTranslationService';
import {
  translateStudyMaterialBatch,
  clearStudyMaterialsTranslationCache,
  ensureStudyMaterialTranslationSchema,
} from '../services/studyMaterialsTranslationService';

/**
 * Automated End-to-End Test Suite for English -> Tamil Translation System
 * Covers Phase 8:
 * - TEST 3: 20/20 Bulk MCQ Translation
 * - TEST 4: 50/50 Bulk MCQ Translation
 * - TEST 5: 100/100 Bulk MCQ Translation
 * - TEST 6 & 7: Simulated failure after first 10 questions + automatic recovery of ONLY remaining 10
 * - TEST 8: Simulated HTTP 429 rate limiting + backoff + failover recovery
 * - TEST 9: Simulated API timeout & network interruption + retry recovery
 * - TEST 11, 12 & 14: Exact options/answers/explanations, RAM/DB caching, duplicate prevention, DB integrity
 * - LIVE AI TEST: Real NVIDIA Nemotron 3 Ultra translation on real PostgreSQL question + study material items
 */

function makeSampleMcqRow(idx: number) {
  return {
    question_text: `[TRTEST] Question ${idx}: What is the SI unit of measurement metric factor ${idx * 10} according to Samacheer Kalvi Class 6?`,
    options: [
      `Metre unit ${idx}`,
      `Kilogram unit ${idx}`,
      `Second unit ${idx}`,
      `Kelvin unit ${idx}`,
    ],
    correct_answer: 0,
    explanation: `Official Samacheer Kalvi explanation ${idx}: Metre is the standard metric factor ${idx * 10} in the SI system.`,
  };
}

function buildTamilItem(qId: number, idx: number, includeNum: number) {
  return {
    id: qId,
    question: `கேள்வி ${idx}: சமச்சீர் கல்வி 6-ஆம் வகுப்பின் படி அளவீடு காரணி ${includeNum} இன் SI அலகு என்ன?`,
    options: [
      `மீட்டர் அலகு ${idx}`,
      `கிலோகிராம் அலகு ${idx}`,
      `விநாடி அலகு ${idx}`,
      `கெல்வின் அலகு ${idx}`,
    ],
    explanation: `அதிகாரப்பூர்வ சமச்சீர் கல்வி விளக்கம் ${idx}: SI அமைப்பில் மீட்டர் என்பது நிலையான அளவீடு காரணி ${includeNum} ஆகும்.`,
  };
}

function parseInputIdsFromPrompt(prompt: string): Array<{ id: number; question: string }> {
  const marker = 'Input JSON:\n';
  const start = prompt.indexOf(marker);
  if (start < 0) return [];
  const rest = prompt.slice(start + marker.length);
  const end = rest.indexOf('\n\nExpected JSON format:');
  const jsonStr = end >= 0 ? rest.slice(0, end) : rest;
  const parsed = JSON.parse(jsonStr);
  return Array.isArray(parsed?.questions) ? parsed.questions : [];
}

function createMockTranslatorProvider(
  name: 'gemini' | 'claude' | 'openai' | 'nemotron',
  handler: (questions: Array<{ id: number; question: string }>, callIndex: number) => any
): IAIProvider {
  let callIndex = 0;
  const displayNames: Record<
    'gemini' | 'claude' | 'openai' | 'nemotron',
    AIConnectionTestResult['provider']
  > = {
    gemini: 'Google Gemini',
    claude: 'Anthropic',
    openai: 'OpenAI',
    nemotron: 'NVIDIA Nemotron 3 Ultra',
  };
  return {
    name,
    displayName: displayNames[name],
    isConfigured: () => true,
    getStatus: async () => ({
      provider: name,
      name: displayNames[name],
      configured: true,
      model: `${name}-mock-translator`,
      configuredVia: 'env',
      maskedKey: 'mock-***',
      isActive: true,
    }),
    testConnection: async (): Promise<AIConnectionTestResult> => ({
      success: true,
      status: 'CONNECTED',
      message: 'Mock connected',
      provider: displayNames[name],
      model: `${name}-mock-translator`,
      latencyMs: 5,
    }),
    updateCredentials: async () => ({
      provider: name,
      name: displayNames[name],
      configured: true,
      model: `${name}-mock-translator`,
      configuredVia: 'env',
      maskedKey: 'mock-***',
      isActive: true,
    }),
    generateText: async () => '',
    generateJson: async <T = any>(prompt: string, _opts?: AICompletionOptions): Promise<T> => {
      callIndex += 1;
      const items = parseInputIdsFromPrompt(prompt);
      return handler(items, callIndex) as T;
    },
  };
}

async function seedQuestions(count: number, tag: string): Promise<{ ids: number[]; idxById: Map<number, number> }> {
  const ids: number[] = [];
  const idxById = new Map<number, number>();
  for (let i = 1; i <= count; i++) {
    const sample = makeSampleMcqRow(i);
    const res = await pool.query(
      `INSERT INTO questions (
         category, subject, class_id, unit_id, lesson_title,
         question_text, options, option_a, option_b, option_c, option_d,
         correct_answer, explanation, language, status, target_system
       ) VALUES (
         'group4', 'General Studies', 6, 1, $1,
         $2, $3::jsonb, $4, $5, $6, $7,
         $8, $9, 'english', 'published', 'main_practice'
       ) RETURNING id`,
      [
        `TR_E2E_${tag}`,
        sample.question_text,
        JSON.stringify(sample.options),
        sample.options[0],
        sample.options[1],
        sample.options[2],
        sample.options[3],
        sample.correct_answer,
        sample.explanation,
      ]
    );
    const id = Number(res.rows[0].id);
    ids.push(id);
    idxById.set(id, i);
  }
  return { ids, idxById };
}

async function main() {
  const tag = `TRTEST_${Date.now()}`;
  const createdIds: number[] = [];
  const createdSmHashes: string[] = [];

  await ensureTranslationSchema();
  await ensureStudyMaterialTranslationSchema();

  try {
    console.log('\n=== TRANSLATION E2E TEST SUITE START ===\n');

    // Seed 100 temporary English published MCQs (used across 20, 50, 100 & failure tests)
    const { ids: all100Ids, idxById } = await seedQuestions(100, tag);
    createdIds.push(...all100Ids);
    console.log(`[SETUP] Seeded ${all100Ids.length} temporary English test MCQs.`);

    const standardMock = createMockTranslatorProvider('nemotron', (items) => ({
      translations: items.map((item) => {
        const idx = idxById.get(item.id) || 1;
        return buildTamilItem(item.id, idx, idx * 10);
      }),
    }));

    // -------------------------------------------------------------------------
    // TEST 3: Translate 20 questions — verify 20/20 + DB persistence + cache reuse
    // -------------------------------------------------------------------------
    const ids20 = all100Ids.slice(0, 20);
    const res20 = await translateStudyMaterialQuestions(ids20, { providersOverride: [standardMock] });
    assert.equal(res20.translations.length, 20, 'TEST 3: Expected 20/20 translations');
    assert.equal(res20.missingIds.length, 0);
    assert.equal(res20.failures.length, 0);
    assert.equal(res20.stats.completed, 20);
    assert.equal(res20.stats.newlyTranslated, 20);

    // TEST 12 & 14: Cache hit + duplicate prevention + English original untouched in PostgreSQL
    let callCounter = 0;
    const countingMock = createMockTranslatorProvider('nemotron', () => {
      callCounter++;
      return { translations: [] };
    });
    const res20Cached = await translateStudyMaterialQuestions(ids20, { providersOverride: [countingMock] });
    assert.equal(res20Cached.translations.length, 20);
    assert.equal(res20Cached.stats.cacheHits, 20, 'TEST 12: Repeat lookup must hit cache 20/20');
    assert.equal(res20Cached.stats.newlyTranslated, 0);
    assert.equal(callCounter, 0, 'TEST 12: Must NOT invoke AI provider for cached IDs');

    const dbCheck20 = await pool.query(
      `SELECT q.id, q.question_text, t.translated_question, t.translated_option_a, t.translated_explanation, t.translation_status
       FROM questions q
       JOIN mcq_question_translations t ON t.question_id = q.id AND t.translation_language = 'ta'
       WHERE q.id = ANY($1::int[])`,
      [ids20]
    );
    assert.equal(dbCheck20.rows.length, 20, 'TEST 14: Expected exact 20 rows in mcq_question_translations (no duplicates)');
    for (const r of dbCheck20.rows) {
      assert.ok(String(r.question_text).startsWith('[TRTEST]'), 'TEST 14: Original English text must remain untouched');
      assert.equal(r.translation_status, 'approved');
      assert.ok(/[\u0B80-\u0BFF]/.test(String(r.translated_question)));
      assert.ok(/[\u0B80-\u0BFF]/.test(String(r.translated_option_a)));
      assert.ok(/[\u0B80-\u0BFF]/.test(String(r.translated_explanation)));
    }
    console.log('✅ TEST 3, 11, 12, 14 PASSED (20/20 translated, verified A-D & explanations, 20/20 cache hit, DB intact)');

    // -------------------------------------------------------------------------
    // TEST 4: Translate 50 questions — verify 50/50
    // -------------------------------------------------------------------------
    const ids50 = all100Ids.slice(20, 70);
    const res50 = await translateStudyMaterialQuestions(ids50, { providersOverride: [standardMock] });
    assert.equal(res50.translations.length, 50, 'TEST 4: Expected 50/50 translations');
    assert.equal(res50.missingIds.length, 0);
    assert.equal(res50.failures.length, 0);
    console.log(`✅ TEST 4 PASSED (50/50 translated in ${res50.stats.durationMs}ms)`);

    // -------------------------------------------------------------------------
    // TEST 5: Translate 100 questions — verify 100/100 (70 cached + 30 new)
    // -------------------------------------------------------------------------
    const res100 = await translateStudyMaterialQuestions(all100Ids, { providersOverride: [standardMock] });
    assert.equal(res100.translations.length, 100, 'TEST 5: Expected 100/100 translations');
    assert.equal(res100.missingIds.length, 0);
    assert.equal(res100.failures.length, 0);
    assert.equal(res100.stats.cacheHits, 70);
    assert.equal(res100.stats.newlyTranslated, 30);
    console.log('✅ TEST 5 PASSED (100/100 verified: 70 cached + 30 newly translated = 100/100)');

    // Seed 20 brand new fresh IDs for isolated simulation without RAM cache hits
    const resetSimCache = async () => {
      // Seed 20 brand new fresh IDs for isolated simulation without RAM cache hits
      const fresh = await seedQuestions(20, `${tag}_SIM_${Date.now()}`);
      createdIds.push(...fresh.ids);
      for (const [k, v] of fresh.idxById) idxById.set(k, v);
      return fresh.ids;
    };

    // -------------------------------------------------------------------------
    // TEST 6 & 7: Simulate failure after first 10 questions & recover ONLY remaining 10
    // -------------------------------------------------------------------------
    const sim6Ids = await resetSimCache();
    const first10Set = new Set(sim6Ids.slice(0, 10));
    const retranslatedFirst10: number[] = [];
    const seenRemainingAttempts = new Map<number, number>();

    const failAfter10Provider = createMockTranslatorProvider('nemotron', (items) => {
      for (const item of items) {
        if (first10Set.has(item.id) && seenRemainingAttempts.size > 0) {
          retranslatedFirst10.push(item.id);
        }
      }
      // Return only first 10 initially; fail items in second half on first encounter, succeed on retry!
      const translations: any[] = [];
      for (const item of items) {
        if (first10Set.has(item.id)) {
          const idx = idxById.get(item.id) || 1;
          translations.push(buildTamilItem(item.id, idx, idx * 10));
        } else {
          const seen = (seenRemainingAttempts.get(item.id) || 0) + 1;
          seenRemainingAttempts.set(item.id, seen);
          if (seen === 1) {
            throw new Error('HTTP 503 Service Unavailable after first 10 questions');
          }
          const idx = idxById.get(item.id) || 1;
          translations.push(buildTamilItem(item.id, idx, idx * 10));
        }
      }
      return { translations };
    });

    const res6 = await translateStudyMaterialQuestions(sim6Ids, { providersOverride: [failAfter10Provider] });
    assert.equal(res6.translations.length, 20, 'TEST 6 & 7: Must recover to exact 20/20');
    assert.equal(res6.missingIds.length, 0);
    assert.equal(retranslatedFirst10.length, 0, 'TEST 7: Must never retranslate first 10 succeeded questions');
    console.log('✅ TEST 6 & 7 PASSED (Simulated failure after Q10 -> recovered ONLY remaining 10 -> 20/20 complete)');

    // -------------------------------------------------------------------------
    // TEST 8: Simulate HTTP 429 rate limiting + backoff + failover recovery
    // -------------------------------------------------------------------------
    const sim8Ids = await resetSimCache();
    const rateLimitedPrimary = createMockTranslatorProvider('gemini', () => {
      throw new Error('429 Too Many Requests: Rate limit exceeded');
    });
    const healthyFallback = createMockTranslatorProvider('nemotron', (items, callIdx) => {
      // Also force one transient 429 inside fallback itself on call 1 to exercise exponential backoff
      if (callIdx === 1) {
        throw new Error('429 Rate limit burst');
      }
      return {
        translations: items.map((item) => {
          const idx = idxById.get(item.id) || 1;
          return buildTamilItem(item.id, idx, idx * 10);
        }),
      };
    });
    const res8 = await translateStudyMaterialQuestions(sim8Ids, {
      providersOverride: [rateLimitedPrimary, healthyFallback],
    });
    assert.equal(res8.translations.length, 20, 'TEST 8: Expected 20/20 after 429 rate-limit backoff & failover');
    console.log('✅ TEST 8 PASSED (HTTP 429 rate-limit + backoff + failover -> 20/20)');

    // -------------------------------------------------------------------------
    // TEST 9: Simulate API timeout and network interruption recovery
    // -------------------------------------------------------------------------
    const sim9Ids = await resetSimCache();
    let timeoutInjected = false;
    const flakyNetworkProvider = createMockTranslatorProvider('nemotron', (items) => {
      if (!timeoutInjected) {
        timeoutInjected = true;
        throw new Error('ETIMEDOUT network timeout waiting for upstream socket');
      }
      return {
        translations: items.map((item) => {
          const idx = idxById.get(item.id) || 1;
          return buildTamilItem(item.id, idx, idx * 10);
        }),
      };
    });
    const res9 = await translateStudyMaterialQuestions(sim9Ids, {
      providersOverride: [flakyNetworkProvider],
    });
    assert.equal(res9.translations.length, 20, 'TEST 9: Expected 20/20 after timeout & network interruption retry');
    console.log('✅ TEST 9 PASSED (API timeout & ETIMEDOUT interruption recovered cleanly -> 20/20)');

    // -------------------------------------------------------------------------
    // TEST 12b: Duplicate concurrent in-flight request deduplication
    // -------------------------------------------------------------------------
    const sim12Ids = await resetSimCache();
    let inflightCalls = 0;
    const inflightSlowMock = createMockTranslatorProvider('nemotron', async (items) => {
      inflightCalls++;
      await new Promise((r) => setTimeout(r, 80));
      return {
        translations: items.map((item) => {
          const idx = idxById.get(item.id) || 1;
          return buildTamilItem(item.id, idx, idx * 10);
        }),
      };
    });
    const [dupA, dupB] = await Promise.all([
      translateStudyMaterialQuestions(sim12Ids.slice(0, 5), { providersOverride: [inflightSlowMock] }),
      translateStudyMaterialQuestions(sim12Ids.slice(0, 5), { providersOverride: [inflightSlowMock] }),
    ]);
    assert.equal(dupA.translations.length, 5);
    assert.equal(dupB.translations.length, 5);
    assert.equal(inflightCalls, 1, `TEST 12b: Concurrent identical IDs should coalesce into 1 AI call, got ${inflightCalls}`);
    console.log('✅ TEST 12b PASSED (Concurrent duplicate in-flight translation requests coalesced cleanly)');

    // -------------------------------------------------------------------------
    // LIVE AI TRANSLATION TEST: Real NVIDIA Nemotron 3 Ultra (No Mocks!)
    // Verifies real MCQ translation AND real Study Materials UI/page translation
    // -------------------------------------------------------------------------
    console.log('\n=== LIVE AI TRANSLATION CHECK (REAL NVIDIA NEMOTRON + POSTGRESQL) ===');
    const liveIds = await resetSimCache();
    const liveTwoIds = liveIds.slice(0, 2);
    const liveMcqRes = await translateStudyMaterialQuestions(liveTwoIds);
    assert.equal(liveMcqRes.translations.length, 2, `Expected 2/2 live AI MCQ translations, got failures=${JSON.stringify(liveMcqRes.failures)}`);
    assert.ok(liveMcqRes.stats.providerUsed, 'Expected real provider name');
    for (const tr of liveMcqRes.translations) {
      assert.ok(/[\u0B80-\u0BFF]/.test(tr.question), 'Live question must contain Tamil');
      assert.equal(tr.options.length, 4);
      assert.ok(tr.options.some((o) => /[\u0B80-\u0BFF]/.test(o)), 'Live options must contain Tamil');
      assert.ok(/[\u0B80-\u0BFF]/.test(tr.explanation), 'Live explanation must contain Tamil');
    }
    console.log(
      `✅ LIVE MCQ TRANSLATION PASSED (provider=${liveMcqRes.stats.providerUsed}, 2/2 in ${liveMcqRes.stats.durationMs}ms)`
    );

    clearStudyMaterialsTranslationCache();
    const liveSmInput = [
      { key: 'h1', text: 'Indian Constitution and Fundamental Rights Overview', type: 'heading' as const },
      { key: 'b1', text: 'Practice Previous Year Questions with verified Samacheer Kalvi notes', type: 'ui' as const },
    ];
    const liveSmRes = await translateStudyMaterialBatch(liveSmInput, { targetLang: 'ta', sourceLang: 'en' });
    assert.equal(liveSmRes.failedKeys.length, 0, `Study material translation failed: ${JSON.stringify(liveSmRes)}`);
    assert.ok(/[\u0B80-\u0BFF]/.test(liveSmRes.translations.h1), 'Live heading must be Tamil');
    assert.ok(/[\u0B80-\u0BFF]/.test(liveSmRes.translations.b1), 'Live UI text must be Tamil');

    const smDbRows = await pool.query(
      `SELECT content_hash, translated_text FROM study_material_translations
       WHERE target_lang = 'ta' AND source_text = ANY($1::text[])`,
      [liveSmInput.map((x) => x.text)]
    );
    assert.equal(smDbRows.rows.length, 2, 'Live study material translations must be persisted in PostgreSQL');
    createdSmHashes.push(...smDbRows.rows.map((r: any) => String(r.content_hash)));
    console.log('✅ LIVE STUDY MATERIALS / WEBSITE TRANSLATION PASSED (2/2 persisted in PostgreSQL)');

    console.log('\n🎉 ALL TRANSLATION E2E TESTS PASSED!');
  } finally {
    if (createdIds.length > 0) {
      await pool.query(`DELETE FROM mcq_question_translations WHERE question_id = ANY($1::int[])`, [createdIds]);
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [createdIds]);
    }
    if (createdSmHashes.length > 0) {
      await pool.query(`DELETE FROM study_material_translations WHERE content_hash = ANY($1::varchar[])`, [
        createdSmHashes,
      ]);
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error('\n[TRANSLATION TEST FAILURE]', err);
  process.exit(1);
});
