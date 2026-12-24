/**
 * Centralized Google Gemini Response Handler & Diagnostics Engine
 *
 * Responsibilities:
 * 1. Inspects raw Gemini SDK responses (candidates, finishReason, promptFeedback, usageMetadata).
 * 2. Detects and classifies empty responses, safety blocks, MAX_TOKENS truncation, and malformed JSON.
 * 3. Salvages complete MCQ objects from truncated JSON arrays (MAX_TOKENS recovery) instead of discarding valid items.
 * 4. Validates MCQ items individually so one malformed item never rejects an entire valid batch.
 * 5. Emits structured diagnostic logs (lessonId, batchNumber, attemptNumber, modelName, httpStatus,
 *    finishReason, tokenUsage, rejection summary, durationMs) without ever logging API keys.
 */

import { GeminiJsonParseError, parseGeminiJsonResponse } from './gemini.validator';

export interface GeminiTokenUsage {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
}

export interface GeminiResponseMetadata {
  modelName: string;
  httpStatus: number;
  finishReason: string;
  blockReason: string | null;
  candidateCount: number;
  tokenUsage: GeminiTokenUsage | null;
  durationMs: number;
  rawLength: number;
  isFallback?: boolean;
  attempts?: number;
}

export type GeminiResponseErrorCategory =
  | 'empty_response'
  | 'missing_candidates'
  | 'safety_blocked'
  | 'truncated_json'
  | 'malformed_json'
  | 'unexpected_structure';

export class GeminiResponseError extends Error {
  readonly category: GeminiResponseErrorCategory;
  readonly retryable: boolean;
  readonly statusCode: number;
  readonly errorType: string;
  readonly metadata?: Partial<GeminiResponseMetadata>;

  constructor(
    message: string,
    opts: {
      category: GeminiResponseErrorCategory;
      retryable: boolean;
      statusCode?: number;
      errorType?: string;
      metadata?: Partial<GeminiResponseMetadata>;
    }
  ) {
    super(message);
    this.name = 'GeminiResponseError';
    this.category = opts.category;
    this.retryable = opts.retryable;
    this.statusCode = opts.statusCode ?? (opts.category === 'safety_blocked' ? 400 : 502);
    this.errorType = opts.errorType ?? opts.category;
    this.metadata = opts.metadata;
  }
}

export interface GeminiAttemptDiagnosticLog {
  lessonId?: string;
  lessonTitle?: string;
  batchNumber?: number;
  attemptNumber?: number;
  modelName: string;
  httpStatus: number;
  finishReason: string;
  blockReason?: string | null;
  tokenUsage?: GeminiTokenUsage | null;
  rawItemCount?: number;
  validItemCount?: number;
  rejectedItemCount?: number;
  salvagedFromTruncation?: boolean;
  validationRejectionReason?: string | null;
  durationMs: number;
}

const SAFETY_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'IMAGE_SAFETY',
]);

/**
 * Scrubs any accidental credential substrings before logging.
 */
export function sanitizeDiagnosticText(text?: string | null): string {
  if (!text) return '';
  return String(text)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z._-]{16,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z._-]{16,}/g, '[REDACTED_KEY]')
    .slice(0, 400);
}

/**
 * Emits a structured single-line JSON diagnostic record for every Gemini generation attempt.
 */
export function logGeminiGenerationAttempt(entry: GeminiAttemptDiagnosticLog): void {
  const safePayload = {
    component: 'gemini_mcq_pipeline',
    timestamp: new Date().toISOString(),
    lessonId: entry.lessonId || null,
    lessonTitle: entry.lessonTitle ? entry.lessonTitle.slice(0, 120) : null,
    batchNumber: entry.batchNumber ?? null,
    attemptNumber: entry.attemptNumber ?? null,
    modelName: entry.modelName,
    httpStatus: entry.httpStatus,
    finishReason: entry.finishReason,
    blockReason: entry.blockReason || null,
    tokenUsage: entry.tokenUsage || null,
    rawItemCount: entry.rawItemCount ?? null,
    validItemCount: entry.validItemCount ?? null,
    rejectedItemCount: entry.rejectedItemCount ?? null,
    salvagedFromTruncation: Boolean(entry.salvagedFromTruncation),
    validationRejectionReason: entry.validationRejectionReason
      ? sanitizeDiagnosticText(entry.validationRejectionReason)
      : null,
    durationMs: entry.durationMs,
  };
  console.info(`[GeminiDiagnostics] ${JSON.stringify(safePayload)}`);
}

/**
 * Extracts text and complete diagnostic metadata from a Google Generative AI SDK result.
 * Throws typed GeminiResponseError on safety blocks, missing candidates, or empty content.
 */
export function extractGeminiSdkResponse(
  sdkResult: any,
  modelName: string,
  durationMs: number
): { text: string; metadata: GeminiResponseMetadata } {
  const response = sdkResult?.response;
  const candidates = Array.isArray(response?.candidates) ? response.candidates : [];
  const firstCandidate = candidates[0] || null;
  const finishReason = String(firstCandidate?.finishReason || 'UNKNOWN').toUpperCase();
  const blockReason = response?.promptFeedback?.blockReason
    ? String(response.promptFeedback.blockReason).toUpperCase()
    : null;

  const usageRaw = response?.usageMetadata;
  const tokenUsage: GeminiTokenUsage | null = usageRaw
    ? {
        promptTokenCount: Number(usageRaw.promptTokenCount || 0),
        candidatesTokenCount: Number(usageRaw.candidatesTokenCount || 0),
        totalTokenCount: Number(usageRaw.totalTokenCount || 0),
      }
    : null;

  // 1. Prompt-level safety block
  if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
    const metadata: GeminiResponseMetadata = {
      modelName,
      httpStatus: 400,
      finishReason: 'SAFETY',
      blockReason,
      candidateCount: candidates.length,
      tokenUsage,
      durationMs,
      rawLength: 0,
    };
    throw new GeminiResponseError(
      `Gemini blocked the prompt due to safety/policy filter (blockReason=${blockReason}).`,
      {
        category: 'safety_blocked',
        retryable: false,
        statusCode: 400,
        errorType: 'safety_blocked',
        metadata,
      }
    );
  }

  // 2. Missing candidates
  if (candidates.length === 0) {
    const metadata: GeminiResponseMetadata = {
      modelName,
      httpStatus: 502,
      finishReason: 'NO_CANDIDATES',
      blockReason,
      candidateCount: 0,
      tokenUsage,
      durationMs,
      rawLength: 0,
    };
    throw new GeminiResponseError(
      `Gemini returned 0 candidates on model "${modelName}" (duration=${durationMs}ms).`,
      {
        category: 'missing_candidates',
        retryable: true,
        statusCode: 502,
        errorType: 'empty_response',
        metadata,
      }
    );
  }

  // 3. Candidate-level safety/recitation block
  if (SAFETY_FINISH_REASONS.has(finishReason)) {
    const metadata: GeminiResponseMetadata = {
      modelName,
      httpStatus: 400,
      finishReason,
      blockReason,
      candidateCount: candidates.length,
      tokenUsage,
      durationMs,
      rawLength: 0,
    };
    throw new GeminiResponseError(
      `Gemini blocked response generation (finishReason=${finishReason}) on model "${modelName}".`,
      {
        category: 'safety_blocked',
        retryable: false,
        statusCode: 400,
        errorType: 'safety_blocked',
        metadata,
      }
    );
  }

  // 4. Extract text safely (response.text() can throw if parts are empty)
  let text = '';
  try {
    if (typeof response?.text === 'function') {
      text = String(response.text() || '').trim();
    } else if (Array.isArray(firstCandidate?.content?.parts)) {
      text = firstCandidate.content.parts
        .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();
    }
  } catch (textErr: any) {
    const metadata: GeminiResponseMetadata = {
      modelName,
      httpStatus: 502,
      finishReason,
      blockReason,
      candidateCount: candidates.length,
      tokenUsage,
      durationMs,
      rawLength: 0,
    };
    throw new GeminiResponseError(
      `Failed to read Gemini response text (finishReason=${finishReason}): ${textErr?.message || textErr}`,
      {
        category: 'empty_response',
        retryable: !SAFETY_FINISH_REASONS.has(finishReason),
        statusCode: 502,
        errorType: 'empty_response',
        metadata,
      }
    );
  }

  const metadata: GeminiResponseMetadata = {
    modelName,
    httpStatus: 200,
    finishReason,
    blockReason,
    candidateCount: candidates.length,
    tokenUsage,
    durationMs,
    rawLength: text.length,
  };

  if (!text) {
    throw new GeminiResponseError(
      `Received empty content from Google Gemini API (model="${modelName}", finishReason=${finishReason}).`,
      {
        category: 'empty_response',
        retryable: true,
        statusCode: 502,
        errorType: 'empty_response',
        metadata,
      }
    );
  }

  return { text, metadata };
}

/**
 * Strips markdown code fences (```json ... ```) and trims whitespace.
 */
export function stripMarkdownCodeFences(raw: string): string {
  let cleaned = String(raw || '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1] && fenceMatch[1].trim().length > 0) {
    return fenceMatch[1].trim();
  }
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  }
  return cleaned;
}

/**
 * Salvages every complete JSON object inside a truncated JSON array (e.g. from MAX_TOKENS).
 * Walks character-by-character respecting string literals and escapes, extracting each
 * balanced `{ ... }` element inside `"questions": [ ...` or a top-level `[ ...`.
 */
export function salvageTruncatedMcqArray(raw: string): any[] {
  const cleaned = stripMarkdownCodeFences(raw);
  if (!cleaned) return [];

  // Locate the opening '[' of the questions array (or root array)
  let arrayStart = -1;
  const qKeyMatch = cleaned.match(/"questions"\s*:\s*\[/i);
  if (qKeyMatch && qKeyMatch.index !== undefined) {
    arrayStart = qKeyMatch.index + qKeyMatch[0].length - 1;
  } else {
    arrayStart = cleaned.indexOf('[');
  }
  if (arrayStart === -1) return [];

  const salvaged: any[] = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let objStart = -1;

  for (let i = arrayStart + 1; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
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
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        objStart = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart !== -1) {
          const candidateStr = cleaned.slice(objStart, i + 1);
          try {
            const parsed = JSON.parse(candidateStr);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              salvaged.push(parsed);
            }
          } catch {
            try {
              const repaired = parseGeminiJsonResponse<any>(candidateStr);
              if (repaired && typeof repaired === 'object' && !Array.isArray(repaired)) {
                salvaged.push(repaired);
              }
            } catch {
              // Skip genuinely unrecoverable individual object, keep scanning
            }
          }
          objStart = -1;
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }

  return salvaged;
}

export interface ParsedMcqPayloadResult {
  items: any[];
  salvagedFromTruncation: boolean;
  parseStrategy: 'strict_json' | 'salvaged_truncated_array';
  parseWarning?: string;
}

/**
 * Parses a raw Gemini response string into an array of candidate MCQ objects.
 * Supports:
 * - Standard `{ "questions": [...] }`
 * - Alternate wrappers `{ "mcqs": [...] }`, `{ "items": [...] }`, `{ "data": [...] }`
 * - Direct JSON arrays `[...]`
 * - Markdown-fenced JSON
 * - Truncated JSON arrays (MAX_TOKENS salvage)
 */
export function parseGeminiMcqPayload(
  raw: string,
  finishReason?: string
): ParsedMcqPayloadResult {
  if (!raw || !raw.trim()) {
    throw new GeminiResponseError('Received empty content from Google Gemini API.', {
      category: 'empty_response',
      retryable: true,
      statusCode: 502,
      errorType: 'empty_response',
    });
  }

  const cleaned = stripMarkdownCodeFences(raw);

  try {
    const parsed = parseGeminiJsonResponse<any>(cleaned);
    let items: any[] | null = null;
    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.questions)) items = parsed.questions;
      else if (Array.isArray(parsed.mcqs)) items = parsed.mcqs;
      else if (Array.isArray(parsed.items)) items = parsed.items;
      else if (Array.isArray(parsed.data)) items = parsed.data;
      else if (typeof parsed.question === 'string' && Array.isArray(parsed.options)) {
        // Single MCQ object returned directly
        items = [parsed];
      }
    }

    if (items === null) {
      throw new GeminiResponseError(
        'Gemini returned unexpected JSON structure (missing "questions" array).',
        {
          category: 'unexpected_structure',
          retryable: true,
          statusCode: 502,
          errorType: 'invalid_response',
        }
      );
    }

    return {
      items,
      salvagedFromTruncation: false,
      parseStrategy: 'strict_json',
    };
  } catch (err: any) {
    if (err instanceof GeminiResponseError) {
      throw err;
    }

    // Attempt truncated-JSON object salvage before failing the batch
    const salvaged = salvageTruncatedMcqArray(cleaned);
    if (salvaged.length > 0) {
      return {
        items: salvaged,
        salvagedFromTruncation: true,
        parseStrategy: 'salvaged_truncated_array',
        parseWarning: `Salvaged ${salvaged.length} complete MCQ object(s) from ${
          finishReason === 'MAX_TOKENS' ? 'MAX_TOKENS truncated' : 'partially malformed'
        } Gemini JSON output.`,
      };
    }

    const isTruncated =
      finishReason === 'MAX_TOKENS' ||
      /unexpected end of json|unterminated string/i.test(String(err?.message || ''));

    throw new GeminiResponseError(
      err instanceof GeminiJsonParseError
        ? err.message
        : `Gemini returned ${isTruncated ? 'truncated' : 'malformed'} JSON: ${err?.message || err}`,
      {
        category: isTruncated ? 'truncated_json' : 'malformed_json',
        retryable: true,
        statusCode: 502,
        errorType: 'invalid_response',
      }
    );
  }
}
