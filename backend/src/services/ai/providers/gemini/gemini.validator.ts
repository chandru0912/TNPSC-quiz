/**
 * Google Gemini Response Validator and JSON Sanitizer
 */

/**
 * Google Gemini Response Validator, JSON Sanitizer, and Schema Verification Engine
 */

export class GeminiJsonParseError extends Error {
  readonly line: number;
  readonly column: number;
  readonly position: number;
  readonly rawSnippet: string;

  constructor(message: string, line: number, column: number, position: number, rawSnippet: string) {
    super(`Gemini returned invalid JSON at line ${line}, column ${column} (position ${position}): ${message}`);
    this.name = 'GeminiJsonParseError';
    this.line = line;
    this.column = column;
    this.position = position;
    this.rawSnippet = rawSnippet;
  }
}

export function getLineAndColumn(text: string, position: number): { line: number; column: number } {
  const clampedPos = Math.max(0, Math.min(position, text.length));
  const slice = text.slice(0, clampedPos);
  const lines = slice.split('\n');
  const line = lines.length;
  const column = lines[lines.length - 1].length + 1;
  return { line, column };
}

/**
 * Safely removes trailing commas before '}' or ']' ONLY outside JSON string literals.
 * Never alters commas inside question, option, or explanation text.
 */
function stripTrailingCommasOutsideStrings(input: string): string {
  let out = '';
  let inString = false;
  let escape = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j++;
      if (j < input.length && (input[j] === '}' || input[j] === ']')) {
        continue; // Skip trailing comma outside string
      }
    }

    out += ch;
  }

  return out;
}

/**
 * Escapes raw newlines/tabs inside JSON strings and inserts missing commas between
 * adjacent properties/objects when Gemini omits a separator.
 */
function repairCommonJsonGlitches(input: string): string {
  let escapedStrings = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escape) {
        escapedStrings += ch;
        escape = false;
      } else if (ch === '\\') {
        escapedStrings += ch;
        escape = true;
      } else if (ch === '"') {
        escapedStrings += ch;
        inString = false;
      } else if (ch === '\n') {
        escapedStrings += '\\n';
      } else if (ch === '\r') {
        escapedStrings += '\\r';
      } else if (ch === '\t') {
        escapedStrings += '\\t';
      } else {
        escapedStrings += ch;
      }
      continue;
    }
    if (ch === '"') inString = true;
    escapedStrings += ch;
  }

  return stripTrailingCommasOutsideStrings(
    escapedStrings
      .replace(/\}\s*\{/g, '}, {')
      .replace(/"\s*\n\s*("[^"]+"\s*:)/g, '",\n$1')
      .replace(/\b(true|false|null|\d+)\s*\n\s*("[^"]+"\s*:)/g, '$1,\n$2')
  );
}

export function parseGeminiJsonResponse<T>(raw: string): T {
  if (!raw || !raw.trim()) {
    throw new Error('Received empty content from Google Gemini API.');
  }

  let cleaned = raw.trim();

  // Strip ```json and ``` fences if present
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  }

  // Extract outer JSON object or array if extraneous text/prose surrounds it
  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');

  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    const lastBrace = cleaned.lastIndexOf('}');
    if (lastBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.substring(firstBrace, lastBrace + 1);
    }
  } else if (firstBracket !== -1) {
    const lastBracket = cleaned.lastIndexOf(']');
    if (lastBracket !== -1 && lastBracket > firstBracket) {
      cleaned = cleaned.substring(firstBracket, lastBracket + 1);
    }
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch (parseError: any) {
    // Safe fallback 1: strip only trailing commas outside string literals
    try {
      const safeCleaned = stripTrailingCommasOutsideStrings(cleaned);
      if (safeCleaned !== cleaned) {
        return JSON.parse(safeCleaned) as T;
      }
    } catch {
      // Fall through to structural repair
    }

    // Safe fallback 2: escape literal control chars in strings + repair missing commas
    try {
      const repaired = repairCommonJsonGlitches(cleaned);
      if (repaired !== cleaned) {
        return JSON.parse(repaired) as T;
      }
    } catch {
      // Fall through to structured error reporting with original parseError
    }

    const posMatch = parseError.message.match(/at position (\d+)/i);
    const position = posMatch ? parseInt(posMatch[1], 10) : 0;
    const { line, column } = getLineAndColumn(cleaned, position);
    const snippetStart = Math.max(0, position - 40);
    const snippetEnd = Math.min(cleaned.length, position + 60);
    const rawSnippet = cleaned.substring(snippetStart, snippetEnd);

    console.error(
      `[GeminiValidator] JSON Parse Error at line ${line}, col ${column} (pos ${position}): ${parseError.message}\nSnippet context: ...${rawSnippet}...`
    );

    throw new GeminiJsonParseError(parseError.message, line, column, position, rawSnippet);
  }
}

export interface ValidatedSyllabusUnit {
  unit_number: number;
  unit_code: string;
  title: string;
  description?: string;
  syllabus_topics: string[];
}

export interface ValidatedSyllabusResponse {
  units: ValidatedSyllabusUnit[];
}

/**
 * Strict schema validator for TNPSC Syllabus structured output.
 * Validates required properties, data types, and unit numbers, and removes duplicates.
 */
export function validateSyllabusUnitsJson(data: any): ValidatedSyllabusResponse {
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid JSON structure: Output must be a non-null JSON object.');
  }

  // Support root object `{ units: [...] }` or bare array `[...]`
  let rawUnits: any[] | null = null;
  if (Array.isArray(data.units)) {
    rawUnits = data.units;
  } else if (Array.isArray(data)) {
    rawUnits = data;
  }

  if (!rawUnits || rawUnits.length === 0) {
    throw new Error('Invalid syllabus schema: "units" array is missing or empty.');
  }

  const validatedUnits: ValidatedSyllabusUnit[] = [];

  for (let idx = 0; idx < rawUnits.length; idx++) {
    const u = rawUnits[idx];
    if (!u || typeof u !== 'object') {
      throw new Error(`Invalid unit at index ${idx}: Must be a JSON object.`);
    }

    // 1. Validate unit_number
    const num = Number(u.unit_number);
    if (!Number.isInteger(num) || num <= 0) {
      throw new Error(`Invalid unit at index ${idx}: "unit_number" must be a positive integer.`);
    }

    // 2. Validate unit_code
    const code = String(u.unit_code || `Unit ${num}`).trim();
    if (!code) {
      throw new Error(`Invalid unit ${num}: "unit_code" cannot be empty.`);
    }

    // 3. Validate title
    const title = String(u.title || '').trim();
    if (!title) {
      throw new Error(`Invalid unit ${num}: "title" is required and cannot be empty.`);
    }

    // 4. Validate syllabus_topics array
    if (!Array.isArray(u.syllabus_topics)) {
      throw new Error(`Invalid unit ${num} ("${title}"): "syllabus_topics" must be an array of strings.`);
    }

    const cleanTopics: string[] = [];
    const seenTopics = new Set<string>();

    for (let tIdx = 0; tIdx < u.syllabus_topics.length; tIdx++) {
      const topic = String(u.syllabus_topics[tIdx] || '').trim();
      if (!topic) continue; // Skip empty topic strings

      const normalized = topic.toLowerCase();
      if (!seenTopics.has(normalized)) {
        seenTopics.add(normalized);
        cleanTopics.push(topic); // Preserve exact original wording, casing, and characters
      }
    }

    if (cleanTopics.length === 0) {
      throw new Error(`Invalid unit ${num} ("${title}"): "syllabus_topics" contains no valid topics.`);
    }

    validatedUnits.push({
      unit_number: num,
      unit_code: code,
      title,
      description: u.description ? String(u.description).trim() : '',
      syllabus_topics: cleanTopics,
    });
  }

  // Sort units strictly by unit_number ascending
  validatedUnits.sort((a, b) => a.unit_number - b.unit_number);

  return { units: validatedUnits };
}

export interface ClassifiedGeminiError {
  message: string;
  statusCode: number;
  errorType:
    | 'service_unavailable'
    | 'rate_limit'
    | 'quota_exceeded'
    | 'timeout'
    | 'missing_api_key'
    | 'invalid_api_key'
    | 'model_not_found'
    | 'invalid_response'
    | 'network_error'
    | 'unknown_error';
  retryable: boolean;
  retryAfterSeconds?: number;
}

export function classifyGeminiError(error: any): ClassifiedGeminiError {
  const rawMessage = String(error?.message || '').trim();
  const errMsg = rawMessage.toLowerCase();

  // Extract explicit HTTP status WITHOUT defaulting unknown errors to 500
  let explicitStatus: number | null = null;
  const rawStatus = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
  if (Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600) {
    explicitStatus = rawStatus;
  } else {
    const codeMatch = errMsg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
    if (codeMatch) {
      explicitStatus = parseInt(codeMatch[1], 10);
    }
  }

  // 0. Internal Circuit Breaker Open (never mislabel as Gemini 503 overload)
  if (error?.code === 'SERVICE_CIRCUIT_OPEN' || error?.name === 'CircuitOpenError') {
    return {
      message: rawMessage || 'Gemini circuit breaker is temporarily open after repeated failures. Retrying shortly.',
      statusCode: 503,
      errorType: 'service_unavailable',
      retryable: true,
      retryAfterSeconds: 10,
    };
  }

  // 0b. Typed GeminiResponseError or GeminiJsonParseError from response/JSON handler
  if (error?.name === 'GeminiResponseError' || error?.name === 'GeminiJsonParseError') {
    const isSafety = error?.category === 'safety_blocked' || error?.errorType === 'safety_blocked';
    return {
      message: rawMessage
        ? `Invalid AI response: ${rawMessage}`
        : 'Invalid AI response: Gemini returned empty or malformed output.',
      statusCode: error?.statusCode || (isSafety ? 400 : 502),
      errorType: 'invalid_response',
      retryable: error?.name === 'GeminiJsonParseError' ? true : Boolean(error?.retryable) && !isSafety,
    };
  }

  // Extract Retry-After header (seconds or HTTP-date) or message hint
  let retryAfterSeconds: number | undefined;
  const retryHeader =
    error?.headers?.get?.('retry-after') ??
    error?.headers?.['retry-after'] ??
    error?.response?.headers?.get?.('retry-after') ??
    error?.response?.headers?.['retry-after'] ??
    error?.retryAfterSeconds;
  if (retryHeader !== undefined && retryHeader !== null && String(retryHeader).trim() !== '') {
    const numeric = Number(String(retryHeader).trim());
    if (Number.isFinite(numeric) && numeric > 0) {
      retryAfterSeconds = Math.min(60, Math.ceil(numeric));
    } else {
      const dateMs = Date.parse(String(retryHeader));
      if (!Number.isNaN(dateMs)) {
        const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
        if (diffSec > 0) retryAfterSeconds = Math.min(60, diffSec);
      }
    }
  } else {
    const match = errMsg.match(/retry.*?(?:after|in)\s+(\d+(?:\.\d+)?)\s*s/i);
    if (match && match[1]) {
      retryAfterSeconds = Math.min(60, Math.ceil(Number(match[1])));
    }
  }

  // =========================================================================
  // PERMANENT / NON-RETRYABLE ERRORS FIRST (never shadowed by default 500)
  // =========================================================================

  // 1. Missing API Key
  if (errMsg.includes('missing') && errMsg.includes('api key')) {
    return {
      message: 'API key missing. Configure GEMINI_API_KEY in Admin Panel → AI Private Hub.',
      statusCode: 401,
      errorType: 'missing_api_key',
      retryable: false,
    };
  }

  // 2. Invalid API Key / Authentication / Permission Denied (401, 403)
  if (
    errMsg.includes('api_key_invalid') ||
    errMsg.includes('invalid api key') ||
    errMsg.includes('api key not valid') ||
    errMsg.includes('permission_denied') ||
    errMsg.includes('unregistered project') ||
    explicitStatus === 401 ||
    (explicitStatus === 403 && !errMsg.includes('billing')) ||
    (explicitStatus === 400 && errMsg.includes('key'))
  ) {
    return {
      message: 'API key invalid or unauthorized. Verify GEMINI_API_KEY in Google AI Studio or Admin Panel → AI Private Hub.',
      statusCode: explicitStatus === 403 ? 403 : 401,
      errorType: 'invalid_api_key',
      retryable: false,
    };
  }

  // 3. Billing / Free Tier Disabled (403)
  if (
    errMsg.includes('free tier is not available') ||
    errMsg.includes('set up billing') ||
    (explicitStatus === 403 && errMsg.includes('billing'))
  ) {
    return {
      message: 'API quota exceeded or billing not enabled for this Gemini project. Enable billing in Google AI Studio.',
      statusCode: 403,
      errorType: 'quota_exceeded',
      retryable: false,
    };
  }

  // 4. Model Not Found / Deprecated (404)
  if (
    explicitStatus === 404 ||
    errMsg.includes('is not found') ||
    errMsg.includes('model not found') ||
    errMsg.includes('unsupported model') ||
    errMsg.includes('no longer available')
  ) {
    return {
      message: 'Selected Gemini model is unavailable or deprecated (HTTP 404). Switching to verified supported model.',
      statusCode: 404,
      errorType: 'model_not_found',
      retryable: false,
    };
  }

  // 5. Safety Filter Blocked
  if (
    errMsg.includes('safety') ||
    errMsg.includes('prohibited_content') ||
    errMsg.includes('candidate was blocked') ||
    errMsg.includes('blocked by safety')
  ) {
    return {
      message: 'Invalid AI response: Gemini blocked output due to safety filter. Review the source lesson text.',
      statusCode: 400,
      errorType: 'invalid_response',
      retryable: false,
    };
  }

  // 6. Malformed Request / Invalid Argument (400)
  if (explicitStatus === 400 || errMsg.includes('invalid_argument') || errMsg.includes('bad request')) {
    return {
      message: `Invalid Gemini API request (HTTP 400): ${rawMessage || 'Malformed request payload.'}`,
      statusCode: 400,
      errorType: 'invalid_response',
      retryable: false,
    };
  }

  // =========================================================================
  // TEMPORARY / RETRYABLE ERRORS (429, 500, 502, 503, 504, timeout, network)
  // =========================================================================

  // 7. Rate Limit & Quota Exhaustion (429)
  if (
    explicitStatus === 429 ||
    errMsg.includes('resource_exhausted') ||
    errMsg.includes('quota exceeded') ||
    errMsg.includes('rate limit') ||
    errMsg.includes('too many requests')
  ) {
    const isHardDailyQuota =
      errMsg.includes('per day limit') ||
      errMsg.includes('daily quota') ||
      errMsg.includes('exceeded your current quota');
    return {
      message: isHardDailyQuota
        ? 'API quota exceeded for the current Gemini model (HTTP 429).'
        : 'API quota exceeded or rate limit reached (HTTP 429). Retrying with smart backoff.',
      statusCode: 429,
      errorType: isHardDailyQuota ? 'quota_exceeded' : 'rate_limit',
      retryable: !isHardDailyQuota,
      retryAfterSeconds,
    };
  }

  // 8. Service Overloaded / Unavailable (503)
  if (
    explicitStatus === 503 ||
    errMsg.includes('overloaded') ||
    errMsg.includes('high demand') ||
    errMsg.includes('service unavailable') ||
    errMsg.includes('temporarily unavailable')
  ) {
    return {
      message: 'Gemini API temporarily overloaded (HTTP 503). Retrying automatically with backoff.',
      statusCode: 503,
      errorType: 'service_unavailable',
      retryable: true,
      retryAfterSeconds,
    };
  }

  // 9. Internal Server Error / Bad Gateway (500, 502)
  if (
    explicitStatus === 500 ||
    explicitStatus === 502 ||
    errMsg.includes('internal server error') ||
    errMsg.includes('internal error') ||
    errMsg.includes('bad gateway') ||
    errMsg.includes('backend error')
  ) {
    return {
      message: `Gemini API temporary server error (HTTP ${explicitStatus || 500}). Retrying automatically.`,
      statusCode: explicitStatus === 502 ? 502 : 500,
      errorType: 'service_unavailable',
      retryable: true,
      retryAfterSeconds,
    };
  }

  // 10. Gateway Timeout / Network / Socket Errors (504, 408)
  if (
    explicitStatus === 504 ||
    explicitStatus === 408 ||
    errMsg.includes('gateway timeout') ||
    errMsg.includes('deadline exceeded') ||
    errMsg.includes('timeout') ||
    errMsg.includes('timed out') ||
    errMsg.includes('econnreset') ||
    errMsg.includes('etimedout') ||
    errMsg.includes('fetch failed') ||
    errMsg.includes('network')
  ) {
    return {
      message: 'Gemini API request timed out or network connection interrupted (HTTP 504). Retrying automatically.',
      statusCode: 504,
      errorType: 'timeout',
      retryable: true,
      retryAfterSeconds,
    };
  }

  // 11. Default / Unknown
  return {
    message: rawMessage || 'Unknown Google Gemini API error occurred.',
    statusCode: explicitStatus ?? 500,
    errorType: 'unknown_error',
    retryable: explicitStatus === null ? true : explicitStatus >= 500,
  };
}

