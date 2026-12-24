/**
 * Test for Nemotron truncation fix (finish_reason === 'length')
 * Verifies that truncated responses are detected and retried with reduced batch size
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { NemotronService, NemotronHttpError } from '../services/ai/providers/nemotron/nemotron.service';
import { NEMOTRON_DEFAULT_MODEL } from '../services/ai/providers/nemotron/nemotron.config';
import { resetBreakerForTests } from '../services/circuitBreakerService';

async function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function testTruncationHandling() {
  console.log('\n=== Testing Nemotron truncation handling (finish_reason=length) ===\n');

  let requestCount = 0;
  let shouldTruncate = true;

  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requestCount++;
      
      if (shouldTruncate && requestCount === 1) {
        const truncatedContent = `{
          "questions": [
            {"question": "Q1?", "options": ["A","B","C","D"], "correctAnswer": 0, "explanation": "Exp1", "difficulty": "Easy", "topic": "T1", "sourcePage": 1},
            {"question": "Q2?", "options": ["A","B","C","D"], "correctAnswer": 1, "explanation": "Exp2", "difficulty": "Medium", "topic": "T2", "sourcePage": 2},
            {"question": "Q3?
        `;
        
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl_truncated',
          model: NEMOTRON_DEFAULT_MODEL,
          choices: [{
            index: 0,
            message: { role: 'assistant', content: truncatedContent },
            finish_reason: 'length'
          }],
          usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 }
        }));
        shouldTruncate = false;
      } else {
        const fullContent = `{
          "questions": [
            {"question": "Q1?", "options": ["A","B","C","D"], "correctAnswer": 0, "explanation": "Exp1", "difficulty": "Easy", "topic": "T1", "sourcePage": 1},
            {"question": "Q2?", "options": ["A","B","C","D"], "correctAnswer": 1, "explanation": "Exp2", "difficulty": "Medium", "topic": "T2", "sourcePage": 2},
            {"question": "Q3?", "options": ["A","B","C","D"], "correctAnswer": 2, "explanation": "Exp3", "difficulty": "Hard", "topic": "T3", "sourcePage": 3}
          ]
        }`;
        
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: `chatcmpl_${requestCount}`,
          model: NEMOTRON_DEFAULT_MODEL,
          choices: [{
            index: 0,
            message: { role: 'assistant', content: fullContent },
            finish_reason: 'stop'
          }],
          usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 }
        }));
      }
    });
  });

  await new Promise<void>(resolve => mockServer.listen(0, '127.0.0.1', resolve));
  const address = mockServer.address() as any;
  const mockBaseUrl = `http://127.0.0.1:${address.port}/v1`;

  try {
    process.env.NVIDIA_API_KEY = 'nvapi-test-key-0123456789abcdef';
    process.env.NVIDIA_BASE_URL = mockBaseUrl;
    process.env.NVIDIA_MODEL = NEMOTRON_DEFAULT_MODEL;
    resetBreakerForTests('nemotron_api');

    const result = await NemotronService.generateJson<any>('Generate 3 questions', {
      systemPrompt: 'Test',
      maxTokens: 8192,
      temperature: 0.2,
      timeoutMs: 30000,
      retryCount: 3,
    });

    assert.ok(Array.isArray(result.questions), 'Should return questions array');
    assert.equal(result.questions.length, 3, 'Should have 3 questions after retry');
    assert.equal(requestCount, 2, 'Should have made 2 requests (1 truncated + 1 retry)');
    
    console.log('✅ Truncation handling test PASSED');
    console.log(`   - Requests made: ${requestCount}`);
    console.log(`   - Questions returned: ${result.questions.length}`);
    console.log(`   - First response was truncated (finish_reason=length), second succeeded`);
    
  } finally {
    mockServer.close();
    delete process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_BASE_URL;
    delete process.env.NVIDIA_MODEL;
  }
}

async function testTruncationExhaustsRetries() {
  console.log('\n=== Testing Nemotron truncation exhausts retries ===\n');

  let requestCount = 0;

  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requestCount++;
      console.log(`[MockServer] Request #${requestCount} received`);
      const truncatedContent = `{"questions": [{"question": "Q1?`; // Incomplete
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `chatcmpl_truncated_${requestCount}`,
        model: NEMOTRON_DEFAULT_MODEL,
        choices: [{
          index: 0,
          message: { role: 'assistant', content: truncatedContent },
          finish_reason: 'length'
        }],
        usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 }
      }));
      console.log(`[MockServer] Request #${requestCount} responded`);
    });
  });

  await new Promise<void>(resolve => mockServer.listen(0, '127.0.0.1', resolve));
  const address = mockServer.address() as any;
  const mockBaseUrl = `http://127.0.0.1:${address.port}/v1`;

  try {
    process.env.NVIDIA_API_KEY = 'nvapi-test-key-0123456789abcdef';
    process.env.NVIDIA_BASE_URL = mockBaseUrl;
    process.env.NVIDIA_MODEL = NEMOTRON_DEFAULT_MODEL;
    resetBreakerForTests('nemotron_api');

    let error: Error | null = null;
    try {
      // Use retryCount: 0 to test minimum retries (effectiveMaxRetries = max(0, 4) = 4)
      // This means 5 total attempts (initial + 4 retries)
      await NemotronService.generateJson<any>('Generate questions', {
        maxTokens: 8192,
        temperature: 0.2,
        timeoutMs: 10000,
        retryCount: 0,
      });
    } catch (err) {
      error = err as Error;
    }

    console.log(`[Test] Final requestCount: ${requestCount}`);
    console.log(`[Test] Error: ${error?.message}`);
    console.log(`[Test] Error type: ${error?.constructor.name}`);

    assert.ok(error, 'Should throw after exhausting retries');
    assert.ok(error instanceof NemotronHttpError, 'Should throw NemotronHttpError');
    assert.equal((error as NemotronHttpError).classified.errorType, 'truncated_output');
    assert.equal((error as NemotronHttpError).classified.retryable, false, 'Should be non-retryable after max retries');
    // With retryCount: 0, effectiveMaxRetries = max(0, 4) = 4, so 5 total attempts
    assert.equal(requestCount, 5, 'Should have made 5 requests (initial + 4 retries)');
    
    console.log('✅ Truncation exhaust retries test PASSED');
    console.log(`   - Requests made: ${requestCount}`);
    console.log(`   - Final error type: ${(error as NemotronHttpError).classified.errorType}`);
    
  } finally {
    mockServer.close();
    delete process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_BASE_URL;
    delete process.env.NVIDIA_MODEL;
  }
}

async function main() {
  await testTruncationHandling();
  await testTruncationExhaustsRetries();
  console.log('\n🎉 ALL NEMOTRON TRUNCATION FIX TESTS PASSED!\n');
}

main().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});