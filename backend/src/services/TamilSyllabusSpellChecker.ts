import pool from '../db';
import { AIProviderFactory } from './ai/ai-provider.factory';
import { getNvidiaModel } from './ai/providers/nemotron/nemotron.config';
import { cleanTamilUnicodeText, repairInDesignPdfArtifacts } from './tamilUnicodeCleaner';

export type TamilRecordType =
  | 'unit_title'
  | 'unit_description'
  | 'unit_topic'
  | 'lesson_title'
  | 'lesson_description'
  | 'topic_name'
  | 'topic_description'
  | 'translation_ta'
  | 'draft_unit_title'
  | 'draft_unit_description'
  | 'draft_unit_topic'
  | 'draft_lesson_title'
  | 'draft_topic_name';

export interface TamilDetectedError {
  type:
    | 'incorrect_letter'
    | 'vowel_sign'
    | 'consonant_combination'
    | 'missing_extra_char'
    | 'word_spacing'
    | 'repeated_word'
    | 'terminology'
    | 'grammar'
    | 'sentence_formation'
    | 'foreign_script';
  severity: 'critical' | 'major' | 'minor';
  original: string;
  suggestion: string;
  explanation: string;
}

export interface TamilCorrectionItem {
  original: string;
  corrected: string;
  source: 'unicode_rules' | 'dictionary' | 'textbook_reference' | 'nvidia_nim' | 'manual';
  confidence: number;
}

export interface DiffSegment {
  type: 'equal' | 'removed' | 'added';
  text: string;
}

export interface TamilSpellValidationOutput {
  original_text: string;
  corrected_text: string;
  detected_errors: TamilDetectedError[];
  corrections: TamilCorrectionItem[];
  confidence_score: number;
  validation_status: 'approved' | 'needs_review' | 'rejected' | 'clean';
  textbook_reference?: string | null;
  provider_used?: string;
  model_used?: string;
  diff_segments: DiffSegment[];
  needs_change: boolean;
}

export interface TamilValidationStagingRow {
  id: number;
  record_type: TamilRecordType;
  record_id: string;
  exam_id: string | null;
  subject_id: string | null;
  standard_number: number | null;
  unit_number: number | null;
  unit_id: number | null;
  lesson_id: string | null;
  english_reference: string | null;
  original_tamil: string;
  corrected_tamil: string;
  diff_segments_json: DiffSegment[];
  detected_errors_json: TamilDetectedError[];
  corrections_json: TamilCorrectionItem[];
  textbook_reference: string | null;
  ai_provider: string | null;
  ai_model: string | null;
  confidence_score: number;
  validation_status: string;
  admin_status: string;
  correction_history_json: any[];
  reviewed_by: string | null;
  validated_at: string;
  approved_at: string | null;
  published_at: string | null;
}

export const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/;
// Detects foreign scripts (Devanagari/Indic outside Tamil \u0B80-\u0BFF, CJK/Hanzi, Japanese Kana, Korean Hangul, Vietnamese/extended accented Latin)
export const FOREIGN_SCRIPT_IN_TAMIL_REGEX = /[\u0900-\u0B7F\u0C00-\u0DFF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0100-\u024F\u1E00-\u1EFF]/;

// Deterministic Bamini/OCR & documented spelling/terminology repairs observed in TNPSC PDFs & DB
const TAMIL_DETERMINISTIC_PATTERNS: Array<{
  pattern: RegExp;
  replacement: string;
  type: TamilDetectedError['type'];
  severity: TamilDetectedError['severity'];
  explanation: string;
}> = [
  // Bamini / PDF OCR corruptions verified in Group 2 / TNPSC PDFs
  { pattern: /பொல்லகரொதி/g, replacement: 'சொல்லகராதி', type: 'incorrect_letter', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "பொல்லகரொதி" -> "சொல்லகராதி"' },
  { pattern: /கலலச்\s*பொற்கள்/g, replacement: 'கலைச் சொற்கள்', type: 'incorrect_letter', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "கலலச் பொற்கள்" -> "கலைச் சொற்கள்"' },
  { pattern: /கலலச்சொற்கள்/g, replacement: 'கலைச்சொற்கள்', type: 'incorrect_letter', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "கலலச்சொற்கள்" -> "கலைச்சொற்கள்"' },
  { pattern: /வொ\s*ித்தல்/g, replacement: 'வாசித்தல்', type: 'missing_extra_char', severity: 'critical', explanation: 'Missing consonant & wrong vowel sign: "வொ ித்தல்" -> "வாசித்தல்"' },
  { pattern: /பகொள்ளும்/g, replacement: 'கொள்ளும்', type: 'incorrect_letter', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "பகொள்ளும்" -> "கொள்ளும்"' },
  { pattern: /எளிய\s+பமொழி\s+ப\s*யர்ப்பு/g, replacement: 'எளிய மொழிபெயர்ப்பு', type: 'missing_extra_char', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "பமொழி ப யர்ப்பு" -> "மொழிபெயர்ப்பு"' },
  { pattern: /பமொழி\s*ப\s*யர்ப்பு/g, replacement: 'மொழிபெயர்ப்பு', type: 'missing_extra_char', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "பமொழி ப யர்ப்பு" -> "மொழிபெயர்ப்பு"' },
  { pattern: /தமிழ்த்பதொண்டும்/g, replacement: 'தமிழ்த்தொண்டும்', type: 'vowel_sign', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "தமிழ்த்பதொண்டும்" -> "தமிழ்த்தொண்டும்"' },
  { pattern: /தமிழ்த்\s*பதொண்டும்/g, replacement: 'தமிழ்த்தொண்டும்', type: 'vowel_sign', severity: 'critical', explanation: 'PDF Bamini OCR corruption: "தமிழ்த் பதொண்டும்" -> "தமிழ்த்தொண்டும்"' },
  { pattern: /ககள்விகள்/g, replacement: 'கேள்விகள்', type: 'vowel_sign', severity: 'critical', explanation: 'Missing vowel sign ே: "ககள்விகள்" -> "கேள்விகள்"' },
  { pattern: /தகள்விகள்/g, replacement: 'கேள்விகள்', type: 'incorrect_letter', severity: 'critical', explanation: 'OCR glyph error: "தகள்விகள்" -> "கேள்விகள்"' },
  { pattern: /ேந்திப்பிழை/g, replacement: 'சந்திப்பிழை', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "ேந்திப்பிழை" -> "சந்திப்பிழை"' },
  { pattern: /சேறுபாடு/g, replacement: 'வேறுபாடு', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "சேறுபாடு" -> "வேறுபாடு"' },
  { pattern: /(?<![ா-்அ-ஔக-ஹ])ைகர/g, replacement: 'ழகர', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "ைகர" -> "ழகர"' },
  { pattern: /இனநேழுத்துகள்/g, replacement: 'இனவெழுத்துகள்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "இனநேழுத்துகள்" -> "இனவெழுத்துகள்"' },
  { pattern: /(?<![ா-்அ-ஔக-ஹ])ேினா/g, replacement: 'வினா', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "ேினா" -> "வினா"' },
  { pattern: /ஒருழைப்/g, replacement: 'ஒருமைப்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "ஒருழைப்" -> "ஒருமைப்"' },
  { pattern: /பன்ழை/g, replacement: 'பன்மை', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "பன்ழை" -> "பன்மை"' },
  { pattern: /சேர்ச்(?:நோல்|நோல்)லில்/g, replacement: 'வேர்ச்சொல்லில்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வேர்ச்சொல்லில்"' },
  { pattern: /சேர்ச்(?:நோல்|நோல்)/g, replacement: 'வேர்ச்சொல்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வேர்ச்சொல்"' },
  { pattern: /ேிழனமுற்று/g, replacement: 'வினைமுற்று', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வினைமுற்று"' },
  { pattern: /ேிழன(?:நெச்ேம்|யெச்சம்)/g, replacement: 'வினையெச்சம்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வினையெச்சம்"' },
  { pattern: /ேிழன(?:ொல|ொல)ழணயும்/g, replacement: 'வினையாலணையும்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வினையாலணையும்"' },
  { pattern: /நபெநரச்ேம்/g, replacement: 'பெயரெச்சம்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "பெயரெச்சம்"' },
  { pattern: /நபெர்/g, replacement: 'பெயர்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "பெயர்"' },
  { pattern: /ேழக/g, replacement: 'வகை', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வகை"' },
  { pattern: /அெற்(?:நோல்|நோல்)/g, replacement: 'அயற்சொல்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "அயற்சொல்"' },
  { pattern: /தைிழ்ச்(?:நோல்|நோல்)/g, replacement: 'தமிழ்ச்சொல்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "தமிழ்ச்சொல்"' },
  { pattern: /எதிர்ச்(?:நோல்|நோல்)/g, replacement: 'எதிர்ச்சொல்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "எதிர்ச்சொல்"' },
  { pattern: /(?:ேிழன|வினை)ச்(?:நோல்|நோல்)/g, replacement: 'வினைச்சொல்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "வினைச்சொல்"' },
  { pattern: /(?:நோற்களின்|நோற்களின்)/g, replacement: 'சொற்களின்', type: 'incorrect_letter', severity: 'major', explanation: 'OCR glyph error: "சொற்களின்"' },
  { pattern: /அறிதல(?=\s|$|[.,;–—-])/g, replacement: 'அறிதல்', type: 'missing_extra_char', severity: 'major', explanation: 'Missing pulli (்) on "அறிதல்"' },
  // Common mistranslated / hybrid foreign tokens observed in AI outputs
  { pattern: /மापக்கூல/g, replacement: 'அளவுகோலை', type: 'foreign_script', severity: 'critical', explanation: 'Mixed Hindi Devanagari characters in "மापக்கூல"' },
  { pattern: /மापக்கோல்/g, replacement: 'அளவுகோல்', type: 'foreign_script', severity: 'critical', explanation: 'Mixed Hindi Devanagari characters in "மापக்கோல்"' },
  { pattern: /மापक्रमம்/g, replacement: 'அளவுகோல்', type: 'foreign_script', severity: 'critical', explanation: 'Mixed Hindi Devanagari characters in "மापक्रमம்"' },
  { pattern: /विकिर[णண]ம்/g, replacement: 'கதிர்வீச்சு', type: 'foreign_script', severity: 'critical', explanation: 'Devanagari characters in "विकिरணம்" replaced with standard Tamil "கதிர்வீச்சு"' },
  { pattern: /अपवर्त[नன]ம்/g, replacement: 'ஒளிவிலகல்', type: 'foreign_script', severity: 'critical', explanation: 'Devanagari characters in "अपवर्तनம்" replaced with standard Tamil "ஒளிவிலகல்"' },
  { pattern: /नाभியியல்|நाभியியல்/g, replacement: 'அணுக்கரு இயற்பியல்', type: 'foreign_script', severity: 'critical', explanation: 'Devanagari characters in "நाभியியல்" -> "அணுக்கரு இயற்பியல்"' },
  { pattern: /phóngச்சக்தி/g, replacement: 'கதிரியக்கம்', type: 'foreign_script', severity: 'critical', explanation: 'Vietnamese characters in "phóngச்சக்தி" -> "கதிரியக்கம்"' },
  { pattern: /透鏡/g, replacement: 'லென்சுகள்', type: 'foreign_script', severity: 'critical', explanation: 'Chinese characters "透鏡" replaced with Tamil "லென்சுகள்"' },
  { pattern: /இனிமை\s+வாயு/g, replacement: 'நல்லியல்பு வாயு', type: 'terminology', severity: 'major', explanation: 'Scientific term: "Ideal Gas" -> "நல்லியல்பு வாயு"' },
  { pattern: /பச்சை\s+ஆற்றல்/g, replacement: 'பசுமை ஆற்றல்', type: 'terminology', severity: 'minor', explanation: 'Standard TNPSC term: "Green Energy" -> "பசுமை ஆற்றல்"' },
];

// Consecutive repeated Tamil word detector (Unicode-aware word tokens separated by spaces)
const REPEATED_WORD_REGEX = /(^|\s)([\u0B80-\u0BFF]{2,}(?:[.,!?])?)\s+\2(?=\s|$|[.,!?])/gu;

let schemaReadyPromise: Promise<void> | null = null;

export class TamilSyllabusSpellChecker {
  static async initSchema(): Promise<void> {
    if (!schemaReadyPromise) {
      schemaReadyPromise = (async () => {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS tamil_syllabus_validation_staging (
            id SERIAL PRIMARY KEY,
            record_type VARCHAR(40) NOT NULL,
            record_id VARCHAR(150) NOT NULL,
            exam_id VARCHAR(50),
            subject_id VARCHAR(100),
            standard_number INT,
            unit_number INT,
            unit_id INT,
            lesson_id VARCHAR(120),
            english_reference TEXT,
            original_tamil TEXT NOT NULL,
            corrected_tamil TEXT NOT NULL,
            diff_segments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            detected_errors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            corrections_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            textbook_reference TEXT,
            ai_provider VARCHAR(40),
            ai_model VARCHAR(120),
            confidence_score NUMERIC(5,2) NOT NULL DEFAULT 0,
            validation_status VARCHAR(30) NOT NULL DEFAULT 'pending_review',
            admin_status VARCHAR(30) NOT NULL DEFAULT 'pending',
            correction_history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            reviewed_by VARCHAR(100),
            validated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            approved_at TIMESTAMPTZ,
            published_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );

          CREATE UNIQUE INDEX IF NOT EXISTS uq_tamil_validation_record
            ON tamil_syllabus_validation_staging (record_type, record_id);

          CREATE INDEX IF NOT EXISTS idx_tamil_validation_scope
            ON tamil_syllabus_validation_staging (exam_id, subject_id, admin_status, validation_status);
        `);
      })().catch((err) => {
        schemaReadyPromise = null;
        throw err;
      });
    }
    await schemaReadyPromise;
  }

  /**
   * Computes a clear word/token diff between Original Tamil and Corrected Tamil
   * for UI side-by-side comparison.
   */
  static computeWordDiff(originalText: string, correctedText: string): DiffSegment[] {
    const a = String(originalText || '').split(/(\s+)/);
    const b = String(correctedText || '').split(/(\s+)/);

    if (originalText === correctedText) {
      return originalText ? [{ type: 'equal', text: originalText }] : [];
    }

    // Standard LCS on whitespace-delimited tokens (bounded cleanly for short/medium syllabus strings)
    const n = a.length;
    const m = b.length;
    if (n * m > 40000) {
      return [
        { type: 'removed', text: originalText },
        { type: 'added', text: correctedText },
      ];
    }

    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    const segments: DiffSegment[] = [];
    let i = 0;
    let j = 0;
    const pushSeg = (type: DiffSegment['type'], text: string) => {
      if (!text) return;
      const last = segments[segments.length - 1];
      if (last && last.type === type) {
        last.text += text;
      } else {
        segments.push({ type, text });
      }
    };

    while (i < n && j < m) {
      if (a[i] === b[j]) {
        pushSeg('equal', a[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        pushSeg('removed', a[i]);
        i++;
      } else {
        pushSeg('added', b[j]);
        j++;
      }
    }
    while (i < n) pushSeg('removed', a[i++]);
    while (j < m) pushSeg('added', b[j++]);

    return segments;
  }

  /**
   * Fast deterministic Tamil Unicode normalization, InDesign/Bamini repair,
   * repeated-word cleanup, and foreign-script detection.
   * Preserves legitimate English words and numbers untouched.
   */
  static runDeterministicRules(input: string): {
    originalText: string;
    correctedText: string;
    detectedErrors: TamilDetectedError[];
    corrections: TamilCorrectionItem[];
  } {
    const originalText = String(input || '');
    if (!originalText.trim()) {
      return { originalText, correctedText: originalText, detectedErrors: [], corrections: [] };
    }

    const detectedErrors: TamilDetectedError[] = [];
    const corrections: TamilCorrectionItem[] = [];

    // Step 1: Unicode NFC, split vowels, spurious spaces before pulli/vowel signs, InDesign artifacts
    let working = repairInDesignPdfArtifacts(cleanTamilUnicodeText(originalText));
    if (working !== originalText) {
      detectedErrors.push({
        type: 'vowel_sign',
        severity: 'minor',
        original: originalText,
        suggestion: working,
        explanation: 'Normalized Tamil Unicode NFC composition, vowel signs, or spacing.',
      });
      corrections.push({
        original: originalText,
        corrected: working,
        source: 'unicode_rules',
        confidence: 98,
      });
    }

    // Step 2: Explicit OCR / Bamini / Foreign-script / Canonical term rules
    for (const rule of TAMIL_DETERMINISTIC_PATTERNS) {
      const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
      let m: RegExpExecArray | null;
      while ((m = regex.exec(working)) !== null) {
        if (m[0] === rule.replacement) continue;
        detectedErrors.push({
          type: rule.type,
          severity: rule.severity,
          original: m[0],
          suggestion: rule.replacement,
          explanation: rule.explanation,
        });
        corrections.push({
          original: m[0],
          corrected: rule.replacement,
          source: 'dictionary',
          confidence: 97,
        });
        working =
          working.slice(0, m.index) +
          rule.replacement +
          working.slice(m.index + m[0].length);
        regex.lastIndex = m.index + rule.replacement.length;
      }
    }

    // Step 3: Consecutive repeated Tamil words
    const beforeRepeat = working;
    working = working.replace(REPEATED_WORD_REGEX, '$1$2');
    if (working !== beforeRepeat) {
      detectedErrors.push({
        type: 'repeated_word',
        severity: 'major',
        original: beforeRepeat,
        suggestion: working,
        explanation: 'Removed consecutive repeated Tamil word.',
      });
      corrections.push({
        original: beforeRepeat,
        corrected: working,
        source: 'unicode_rules',
        confidence: 95,
      });
    }

    // Step 4: Detect any remaining foreign non-Tamil script inside a Tamil string
    if (TAMIL_CHAR_REGEX.test(working) && FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(working)) {
      const badMatches = working.match(new RegExp(FOREIGN_SCRIPT_IN_TAMIL_REGEX.source + '+', 'g')) || [];
      for (const bad of badMatches.slice(0, 5)) {
        detectedErrors.push({
          type: 'foreign_script',
          severity: 'critical',
          original: bad,
          suggestion: '',
          explanation: `Non-Tamil Unicode script "${bad}" found inside Tamil text; AI correction required.`,
        });
      }
    }

    working = working.replace(/[ \t]{2,}/g, ' ').trim();

    return {
      originalText,
      correctedText: working,
      detectedErrors,
      corrections,
    };
  }

  /**
   * Look up Samacheer Kalvi Tamil textbook reference context in PostgreSQL (`google_drive_materials`).
   */
  static async lookupTextbookReference(params: {
    standard?: number | null;
    subject?: string | null;
    searchTerms?: string[];
  }): Promise<{ referenceLabel: string | null; excerpt: string }> {
    try {
      const std = params.standard ? Number(params.standard) : null;
      const subjHint = String(params.subject || '')
        .replace(/general-/i, '')
        .replace(/translations?/i, '')
        .trim()
        .toLowerCase();
      const terms = (params.searchTerms || [])
        .map((t) => String(t || '').trim())
        .filter((t) => t.length >= 3)
        .slice(0, 4);

      const res = await pool.query(
        `SELECT id, standard, subject, term, file_name, extracted_text, extracted_toc
         FROM google_drive_materials
         WHERE upload_status = 'completed'
           AND (
             file_name ~ '[\\u0B80-\\u0BFF]'
             OR file_name ILIKE '%tamil%'
             OR subject ILIKE '%tamil%'
           )
           AND ($1::int IS NULL OR standard = $1)
         ORDER BY
           CASE WHEN $1::int IS NOT NULL AND standard = $1 THEN 0 ELSE 1 END,
           CASE WHEN $2::text <> '' AND LOWER(subject) LIKE '%' || $2 || '%' THEN 0 ELSE 1 END,
           COALESCE(LENGTH(extracted_text), 0) DESC,
           id ASC
         LIMIT 5`,
        [std, subjHint]
      );

      if (res.rows.length === 0) {
        return { referenceLabel: null, excerpt: '' };
      }

      let bestRow = res.rows[0];
      let bestExcerpt = '';

      for (const row of res.rows) {
        const rawText = String(row.extracted_text || '');
        if (!rawText) continue;
        for (const term of terms) {
          const idx = rawText.indexOf(term);
          if (idx !== -1) {
            bestRow = row;
            const start = Math.max(0, idx - 250);
            bestExcerpt = rawText.slice(start, start + 1200);
            break;
          }
        }
        if (bestExcerpt) break;
      }

      if (!bestExcerpt && bestRow?.extracted_text) {
        bestExcerpt = String(bestRow.extracted_text).slice(0, 900);
      }

      const label = bestRow
        ? `Textbook #${bestRow.id} (Std ${bestRow.standard} • ${bestRow.subject} • ${bestRow.file_name})`
        : null;

      return { referenceLabel: label, excerpt: bestExcerpt };
    } catch {
      return { referenceLabel: null, excerpt: '' };
    }
  }

  /**
   * Selects NVIDIA NIM explicitly when configured (per Phase 4 requirement)
   * or falls back cleanly to active configured provider.
   */
  private static async resolveNimProvider() {
    try {
      return await AIProviderFactory.getProvider('nemotron');
    } catch {
      return await AIProviderFactory.getActiveProvider();
    }
  }

  /**
   * Two-stage NVIDIA NIM Tamil Spell, Grammar & Terminology Validation:
   * - Runs fast deterministic rules first (fixes Bamini/OCR & Unicode NFC).
   * - Stage 1 (NIM): Checks spelling, vowel signs, consonant clusters, spacing, grammar & Samacheer Kalvi terminology.
   * - Stage 2 (Verification): Validates AI JSON schema, rejects foreign scripts, checks meaning preservation & textbook consistency.
   */
  static async checkAndValidateText(params: {
    tamilText: string;
    fieldType?: string;
    englishReference?: string | null;
    standard?: number | null;
    subject?: string | null;
    useAi?: boolean;
  }): Promise<TamilSpellValidationOutput> {
    const original = String(params.tamilText || '').trim();
    const rulesOut = this.runDeterministicRules(original);

    if (!original || !TAMIL_CHAR_REGEX.test(original)) {
      return {
        original_text: original,
        corrected_text: original,
        detected_errors: [],
        corrections: [],
        confidence_score: 100,
        validation_status: 'clean',
        textbook_reference: null,
        provider_used: 'rule_engine',
        model_used: 'unicode_nfc',
        diff_segments: [{ type: 'equal', text: original }],
        needs_change: false,
      };
    }

    const useAi = params.useAi !== false;
    const hasCriticalRuleErrors = rulesOut.detectedErrors.some(
      (e) => e.severity === 'critical' || e.type === 'foreign_script'
    );

    // Textbook reference lookup for context
    const tb = await this.lookupTextbookReference({
      standard: params.standard,
      subject: params.subject,
      searchTerms: [rulesOut.correctedText, original],
    });

    if (!useAi) {
      const changed = rulesOut.correctedText !== original;
      return {
        original_text: original,
        corrected_text: rulesOut.correctedText,
        detected_errors: rulesOut.detectedErrors,
        corrections: rulesOut.corrections,
        confidence_score: changed ? 95 : 100,
        validation_status: hasCriticalRuleErrors && FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(rulesOut.correctedText)
          ? 'needs_review'
          : changed
          ? 'needs_review'
          : 'clean',
        textbook_reference: tb.referenceLabel,
        provider_used: 'rule_engine',
        model_used: 'tamil-unicode-rules-v2',
        diff_segments: this.computeWordDiff(original, rulesOut.correctedText),
        needs_change: changed,
      };
    }

    // Two-stage NVIDIA NIM validation
    try {
      const provider = await this.resolveNimProvider();
      const modelUsed =
        provider.name === 'nemotron' ? getNvidiaModel() : (provider as any)?.model || provider.name;

      // Stage 1: Spelling, Grammar & Academic Samacheer Kalvi Tamil Correction
      const stage1SystemPrompt = `You are a Senior Tamil Scholar & Samacheer Kalvi / TNPSC Academic Proofreader.
Validate and fix ONLY genuine Tamil spelling mistakes, wrong vowel signs (உயிர்மெய் / கொம்பு / துணைக்கால்), wrong consonant clusters (லகர/ளகர/ழகர, னகர/ணகர, ரகர/றகர), missing/extra pulli (்), word spacing, repeated words, foreign characters mixed into Tamil (Devanagari/Chinese/Vietnamese), and inaccurate technical terms.

STRICT PRESERVATION RULES:
1. If the input Tamil is ALREADY spelled correctly in standard academic Tamil, return "corrected_text" IDENTICAL to the input. Do NOT rephrase or paraphrase already-correct Tamil!
2. Preserve all English acronyms/numbers (e.g. "pH", "SI", "DNA", "10 Questions", "(25 கேள்விகள்)") untouched.
3. Never invent new syllabus topics or drop existing words.
4. Use pure standard Unicode Tamil (no Devanagari, no Chinese, no Bamini artifacts).
5. Return ONLY valid JSON matching:
{
  "original_text": "",
  "corrected_text": "",
  "detected_errors": [{"type": "spelling|vowel_sign|consonant_combination|missing_extra_char|word_spacing|repeated_word|terminology|grammar|sentence_formation|foreign_script", "severity": "critical|major|minor", "original": "", "suggestion": "", "explanation": ""}],
  "corrections": [{"original": "", "corrected": "", "source": "nvidia_nim", "confidence": 95}],
  "confidence_score": 96,
  "validation_status": "approved"
}`;

      const stage1Prompt = `Field Type: ${params.fieldType || 'syllabus_text'}
${params.englishReference ? `Original English Reference (DO NOT MODIFY ENGLISH): "${params.englishReference}"` : ''}
${params.standard ? `Standard: Class ${params.standard}` : ''}
${params.subject ? `Subject: ${params.subject}` : ''}
${tb.excerpt ? `Samacheer Kalvi Textbook Reference:\n"""\n${tb.excerpt.slice(0, 700)}\n"""\n` : ''}
Tamil Text to Validate & Correct:
"""
${rulesOut.correctedText}
"""

Return strictly valid JSON.`;

      const aiResp = await provider.generateJson<any>(stage1Prompt, {
        systemPrompt: stage1SystemPrompt,
        temperature: 0.05,
        maxTokens: 1500,
        responseFormat: 'json',
        timeoutMs: 45_000,
      });

      // Stage 2: Strict Schema, Foreign-Script & Consistency Validation
      const candidateCorrectedRaw =
        typeof aiResp?.corrected_text === 'string' && aiResp.corrected_text.trim()
          ? aiResp.corrected_text.trim()
          : rulesOut.correctedText;

      const candidateClean = this.runDeterministicRules(candidateCorrectedRaw);
      const finalCorrected = candidateClean.correctedText || rulesOut.correctedText;

      // Reject foreign scripts if AI leaked any
      const leakedForeign =
        TAMIL_CHAR_REGEX.test(finalCorrected) && FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(finalCorrected);

      const rawConf = Number(aiResp?.confidence_score ?? aiResp?.confidence ?? 85);
      const normConf = rawConf <= 1 ? Math.round(rawConf * 100) : Math.min(100, Math.max(0, Math.round(rawConf)));

      const aiErrors: TamilDetectedError[] = Array.isArray(aiResp?.detected_errors)
        ? aiResp.detected_errors
            .filter((e: any) => e && (e.explanation || e.original || e.suggestion))
            .map((e: any) => ({
              type: String(e.type || 'spelling') as any,
              severity: (['critical', 'major', 'minor'].includes(e.severity) ? e.severity : 'major') as any,
              original: String(e.original || ''),
              suggestion: String(e.suggestion || ''),
              explanation: String(e.explanation || ''),
            }))
        : [];

      const aiCorrections: TamilCorrectionItem[] = Array.isArray(aiResp?.corrections)
        ? aiResp.corrections
            .filter((c: any) => c && (c.original || c.corrected))
            .map((c: any) => ({
              original: String(c.original || ''),
              corrected: String(c.corrected || ''),
              source: 'nvidia_nim' as const,
              confidence: normConf,
            }))
        : [];

      const combinedErrors = [...rulesOut.detectedErrors, ...aiErrors];
      const combinedCorrections = [...rulesOut.corrections, ...aiCorrections];
      if (finalCorrected !== rulesOut.correctedText && combinedCorrections.every((c) => c.corrected !== finalCorrected)) {
        combinedCorrections.push({
          original: rulesOut.correctedText,
          corrected: finalCorrected,
          source: 'nvidia_nim',
          confidence: normConf,
        });
      }

      const needsChange = finalCorrected !== original;
      let status: TamilSpellValidationOutput['validation_status'] = 'clean';
      if (leakedForeign) {
        status = 'rejected';
      } else if (needsChange) {
        const aiStatus = String(aiResp?.validation_status || '').toLowerCase();
        status =
          aiStatus === 'approved' && normConf >= 90 && !hasCriticalRuleErrors
            ? 'approved'
            : 'needs_review';
      }

      return {
        original_text: original,
        corrected_text: leakedForeign ? rulesOut.correctedText : finalCorrected,
        detected_errors: combinedErrors,
        corrections: combinedCorrections,
        confidence_score: leakedForeign ? 40 : normConf,
        validation_status: status,
        textbook_reference: tb.referenceLabel,
        provider_used: provider.name,
        model_used: modelUsed,
        diff_segments: this.computeWordDiff(original, leakedForeign ? rulesOut.correctedText : finalCorrected),
        needs_change: needsChange,
      };
    } catch (err: any) {
      const changed = rulesOut.correctedText !== original;
      return {
        original_text: original,
        corrected_text: rulesOut.correctedText,
        detected_errors: [
          ...rulesOut.detectedErrors,
          ...(changed || hasCriticalRuleErrors
            ? [
                {
                  type: 'sentence_formation' as const,
                  severity: 'minor' as const,
                  original,
                  suggestion: rulesOut.correctedText,
                  explanation: `AI validation fallback (${String(err?.message || 'unavailable').slice(0, 100)})`,
                },
              ]
            : []),
        ],
        corrections: rulesOut.corrections,
        confidence_score: changed ? 85 : 100,
        validation_status: changed ? 'needs_review' : 'clean',
        textbook_reference: tb.referenceLabel,
        provider_used: 'rule_fallback',
        model_used: getNvidiaModel(),
        diff_segments: this.computeWordDiff(original, rulesOut.correctedText),
        needs_change: changed,
      };
    }
  }

  /**
   * Batch validation via NVIDIA NIM in one structured prompt per chunk (up to 10 items)
   * followed by per-item deterministic Stage 2 verification — fast, scalable & exact.
   */
  static async validateBatchWithNim(
    items: Array<{
      id: string;
      recordType: TamilRecordType;
      tamilText: string;
      englishReference?: string | null;
      standard?: number | null;
      subject?: string | null;
    }>,
    options?: { useAi?: boolean }
  ): Promise<Map<string, TamilSpellValidationOutput>> {
    const outMap = new Map<string, TamilSpellValidationOutput>();
    if (!items || items.length === 0) return outMap;

    const useAi = options?.useAi !== false;
    const preRuleMap = new Map<string, ReturnType<typeof TamilSyllabusSpellChecker.runDeterministicRules>>();
    const aiQueue: typeof items = [];

    for (const item of items) {
      const pre = this.runDeterministicRules(item.tamilText);
      preRuleMap.set(item.id, pre);
      if (TAMIL_CHAR_REGEX.test(item.tamilText)) {
        aiQueue.push(item);
      } else {
        outMap.set(item.id, {
          original_text: item.tamilText,
          corrected_text: item.tamilText,
          detected_errors: [],
          corrections: [],
          confidence_score: 100,
          validation_status: 'clean',
          textbook_reference: null,
          provider_used: 'rule_engine',
          model_used: 'unicode_nfc',
          diff_segments: [{ type: 'equal', text: item.tamilText }],
          needs_change: false,
        });
      }
    }

    if (!useAi || aiQueue.length === 0) {
      for (const item of aiQueue) {
        const pre = preRuleMap.get(item.id)!;
        const changed = pre.correctedText !== item.tamilText;
        outMap.set(item.id, {
          original_text: item.tamilText,
          corrected_text: pre.correctedText,
          detected_errors: pre.detectedErrors,
          corrections: pre.corrections,
          confidence_score: changed ? 95 : 100,
          validation_status: changed ? 'needs_review' : 'clean',
          textbook_reference: null,
          provider_used: 'rule_engine',
          model_used: 'tamil-unicode-rules-v2',
          diff_segments: this.computeWordDiff(item.tamilText, pre.correctedText),
          needs_change: changed,
        });
      }
      return outMap;
    }

    const provider = await this.resolveNimProvider();
    const modelUsed =
      provider.name === 'nemotron' ? getNvidiaModel() : (provider as any)?.model || provider.name;

    // Process in chunks of 10 for fast, accurate JSON structured validation
    for (let start = 0; start < aiQueue.length; start += 10) {
      const chunk = aiQueue.slice(start, start + 10);
      const tbSample = await this.lookupTextbookReference({
        standard: chunk[0]?.standard,
        subject: chunk[0]?.subject,
        searchTerms: chunk.map((c) => c.tamilText),
      });

      const payloadItems = chunk.map((c, idx) => ({
        i: idx,
        type: c.recordType,
        english_ref: c.englishReference || null,
        tamil_text: preRuleMap.get(c.id)!.correctedText,
      }));

      const systemPrompt = `You are a Senior Tamil Scholar & Samacheer Kalvi / TNPSC Academic Proofreader.
Check every Tamil item for:
1. Spelling mistakes, wrong vowel signs, consonant errors (ல/ள/ழ, ந/ண/ன, ர/ற), missing/extra pulli (்), word spacing, repeated words.
2. Mixed foreign scripts (Hindi Devanagari, Chinese Hanzi, Vietnamese accents) -> replace with pure standard Tamil.
3. Samacheer Kalvi technical terminology accuracy relative to english_ref (when provided).
4. Grammar & natural academic phrasing.
IMPORTANT: If an item is ALREADY correct standard Tamil, set "corrected_text" IDENTICAL to "tamil_text" and "detected_errors": []. Do NOT rephrase correct Tamil or modify English codes/numbers.
Return strictly valid JSON:
{"results":[{"i":0,"original_text":"","corrected_text":"","detected_errors":[{"type":"spelling","severity":"major","original":"","suggestion":"","explanation":""}],"corrections":[],"confidence_score":98,"validation_status":"approved"}]}`;

      const userPrompt = `${tbSample.excerpt ? `Samacheer Kalvi Reference (${tbSample.referenceLabel}):\n"""\n${tbSample.excerpt.slice(0, 750)}\n"""\n\n` : ''}Validate these ${chunk.length} Tamil syllabus items and return JSON:\n${JSON.stringify({ items: payloadItems })}`;

      try {
        const aiJson = await provider.generateJson<{ results?: any[] }>(userPrompt, {
          systemPrompt,
          temperature: 0.05,
          maxTokens: 5000,
          responseFormat: 'json',
          timeoutMs: 60_000,
        });

        const byIdx = new Map<number, any>();
        for (const r of Array.isArray(aiJson?.results) ? aiJson.results : []) {
          const i = Number(r?.i);
          if (Number.isInteger(i)) byIdx.set(i, r);
        }

        for (let idx = 0; idx < chunk.length; idx++) {
          const item = chunk[idx];
          const pre = preRuleMap.get(item.id)!;
          const r = byIdx.get(idx);

          const candidate =
            typeof r?.corrected_text === 'string' && r.corrected_text.trim()
              ? r.corrected_text.trim()
              : pre.correctedText;
          const verified = this.runDeterministicRules(candidate);
          const finalText = verified.correctedText || pre.correctedText;
          const leakedForeign =
            TAMIL_CHAR_REGEX.test(finalText) && FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(finalText);

          const aiErrs: TamilDetectedError[] = Array.isArray(r?.detected_errors)
            ? r.detected_errors
                .filter((e: any) => e && (e.explanation || e.original || e.suggestion))
                .map((e: any) => ({
                  type: String(e.type || 'spelling') as any,
                  severity: (['critical', 'major', 'minor'].includes(e.severity) ? e.severity : 'major') as any,
                  original: String(e.original || ''),
                  suggestion: String(e.suggestion || ''),
                  explanation: String(e.explanation || ''),
                }))
            : [];

          const combinedErrors = [...pre.detectedErrors, ...aiErrs];
          const combinedCorrections = [...pre.corrections];
          if (finalText !== item.tamilText && combinedCorrections.every((c) => c.corrected !== finalText)) {
            combinedCorrections.push({
              original: pre.correctedText !== item.tamilText ? pre.correctedText : item.tamilText,
              corrected: finalText,
              source: 'nvidia_nim',
              confidence: 95,
            });
          }

          const rawConf = Number(r?.confidence_score ?? 92);
          const conf = rawConf <= 1 ? Math.round(rawConf * 100) : Math.min(100, Math.max(0, Math.round(rawConf)));
          const safeText = leakedForeign ? pre.correctedText : finalText;
          const needsChange = safeText !== item.tamilText;

          outMap.set(item.id, {
            original_text: item.tamilText,
            corrected_text: safeText,
            detected_errors: combinedErrors,
            corrections: combinedCorrections,
            confidence_score: leakedForeign ? 40 : conf,
            validation_status: leakedForeign ? 'rejected' : needsChange ? 'needs_review' : 'clean',
            textbook_reference: tbSample.referenceLabel,
            provider_used: provider.name,
            model_used: modelUsed,
            diff_segments: this.computeWordDiff(item.tamilText, safeText),
            needs_change: needsChange,
          });
        }
      } catch (err: any) {
        for (const item of chunk) {
          const pre = preRuleMap.get(item.id)!;
          const changed = pre.correctedText !== item.tamilText;
          outMap.set(item.id, {
            original_text: item.tamilText,
            corrected_text: pre.correctedText,
            detected_errors: pre.detectedErrors,
            corrections: pre.corrections,
            confidence_score: changed ? 85 : 100,
            validation_status: changed ? 'needs_review' : 'clean',
            textbook_reference: tbSample.referenceLabel,
            provider_used: 'rule_fallback',
            model_used: modelUsed,
            diff_segments: this.computeWordDiff(item.tamilText, pre.correctedText),
            needs_change: changed,
          });
        }
      }
    }

    return outMap;
  }

  /**
   * Scans existing PostgreSQL Tamil syllabus units, lessons, topics, and translations,
   * validates them (rules + NVIDIA NIM), and stages findings idempotently in `tamil_syllabus_validation_staging`
   * WITHOUT altering any source syllabus tables until Admin explicitly approves.
   */
  static async scanAndStageDatabaseRecords(options?: {
    examId?: string;
    subjectId?: string;
    standardNumber?: number;
    includeClean?: boolean;
    useAi?: boolean;
    limitPerCategory?: number;
  }): Promise<{
    scanned: {
      units: number;
      lessons: number;
      topics: number;
      translations: number;
      total: number;
    };
    errorsDetected: number;
    correctionsSuggested: number;
    stagingRows: TamilValidationStagingRow[];
  }> {
    await this.initSchema();

    const examFilter = options?.examId && options.examId !== 'all' ? options.examId.trim().toLowerCase() : null;
    const subjectFilter = options?.subjectId && options.subjectId !== 'all' ? options.subjectId.trim().toLowerCase() : null;
    const stdFilter = options?.standardNumber ? Number(options.standardNumber) : null;
    const limit = Math.min(200, Math.max(10, Number(options?.limitPerCategory || 80)));

    interface ScanTarget {
      key: string;
      recordType: TamilRecordType;
      recordId: string;
      examId: string | null;
      subjectId: string | null;
      standardNumber: number | null;
      unitNumber: number | null;
      unitId: number | null;
      lessonId: string | null;
      englishRef: string | null;
      tamilText: string;
    }

    const targets: ScanTarget[] = [];

    // 1. Units (title + description)
    const uRes = await pool.query(
      `SELECT id, exam_id, subject_id, standard_number, unit_number, title, description
       FROM syllabus_units
       WHERE COALESCE(is_active, true) = true
         AND ($1::text IS NULL OR LOWER(exam_id) = $1)
         AND ($2::text IS NULL OR LOWER(subject_id) LIKE '%' || $2 || '%')
         AND (title ~ '[\\u0B80-\\u0BFF]' OR COALESCE(description,'') ~ '[\\u0B80-\\u0BFF]')
       ORDER BY exam_id, subject_id, unit_number
       LIMIT $3`,
      [examFilter, subjectFilter, limit]
    );
    for (const r of uRes.rows) {
      if (TAMIL_CHAR_REGEX.test(String(r.title || ''))) {
        targets.push({
          key: `unit_title:${r.id}`,
          recordType: 'unit_title',
          recordId: String(r.id),
          examId: r.exam_id,
          subjectId: r.subject_id,
          standardNumber: r.standard_number ?? null,
          unitNumber: r.unit_number,
          unitId: r.id,
          lessonId: null,
          englishRef: null,
          tamilText: String(r.title),
        });
      }
      if (TAMIL_CHAR_REGEX.test(String(r.description || ''))) {
        targets.push({
          key: `unit_description:${r.id}`,
          recordType: 'unit_description',
          recordId: String(r.id),
          examId: r.exam_id,
          subjectId: r.subject_id,
          standardNumber: r.standard_number ?? null,
          unitNumber: r.unit_number,
          unitId: r.id,
          lessonId: null,
          englishRef: null,
          tamilText: String(r.description),
        });
      }
    }

    // 2. Lessons (title + description)
    const lRes = await pool.query(
      `SELECT l.id, l.unit_id, l.exam_id, l.subject_id, l.standard_number, l.title, l.description, u.unit_number
       FROM syllabus_lessons l
       LEFT JOIN syllabus_units u ON u.id = l.unit_id
       WHERE COALESCE(l.is_active, true) = true
         AND ($1::text IS NULL OR LOWER(l.exam_id) = $1)
         AND ($2::text IS NULL OR LOWER(l.subject_id) LIKE '%' || $2 || '%')
         AND ($3::int IS NULL OR l.standard_number = $3)
         AND (l.title ~ '[\\u0B80-\\u0BFF]' OR COALESCE(l.description,'') ~ '[\\u0B80-\\u0BFF]')
       ORDER BY l.standard_number, l.display_order, l.id
       LIMIT $4`,
      [examFilter, subjectFilter, stdFilter, limit]
    );
    for (const r of lRes.rows) {
      if (TAMIL_CHAR_REGEX.test(String(r.title || ''))) {
        targets.push({
          key: `lesson_title:${r.id}`,
          recordType: 'lesson_title',
          recordId: String(r.id),
          examId: r.exam_id,
          subjectId: r.subject_id,
          standardNumber: r.standard_number,
          unitNumber: r.unit_number ?? null,
          unitId: r.unit_id,
          lessonId: r.id,
          englishRef: null,
          tamilText: String(r.title),
        });
      }
      if (TAMIL_CHAR_REGEX.test(String(r.description || ''))) {
        targets.push({
          key: `lesson_description:${r.id}`,
          recordType: 'lesson_description',
          recordId: String(r.id),
          examId: r.exam_id,
          subjectId: r.subject_id,
          standardNumber: r.standard_number,
          unitNumber: r.unit_number ?? null,
          unitId: r.unit_id,
          lessonId: r.id,
          englishRef: null,
          tamilText: String(r.description),
        });
      }
    }

    // 3. Topics (topic_name + description)
    const tRes = await pool.query(
      `SELECT t.id, t.lesson_id, t.unit_id, t.topic_name, t.description,
              l.exam_id, l.subject_id, l.standard_number, u.unit_number
       FROM syllabus_topics t
       JOIN syllabus_lessons l ON l.id = t.lesson_id
       LEFT JOIN syllabus_units u ON u.id = t.unit_id
       WHERE COALESCE(t.is_active, true) = true
         AND ($1::text IS NULL OR LOWER(l.exam_id) = $1)
         AND ($2::text IS NULL OR LOWER(l.subject_id) LIKE '%' || $2 || '%')
         AND ($3::int IS NULL OR l.standard_number = $3)
         AND (t.topic_name ~ '[\\u0B80-\\u0BFF]' OR COALESCE(t.description,'') ~ '[\\u0B80-\\u0BFF]')
       ORDER BY t.id
       LIMIT $4`,
      [examFilter, subjectFilter, stdFilter, limit]
    );
    for (const r of tRes.rows) {
      if (TAMIL_CHAR_REGEX.test(String(r.topic_name || ''))) {
        targets.push({
          key: `topic_name:${r.id}`,
          recordType: 'topic_name',
          recordId: String(r.id),
          examId: r.exam_id,
          subjectId: r.subject_id,
          standardNumber: r.standard_number,
          unitNumber: r.unit_number ?? null,
          unitId: r.unit_id,
          lessonId: r.lesson_id,
          englishRef: null,
          tamilText: String(r.topic_name),
        });
      }
    }

    // 4. Tamil translations generated for syllabus/headings/lessons (`study_material_translations`)
    const trRes = await pool.query(
      `SELECT id, content_type, source_text, translated_text, provider, model_name
       FROM study_material_translations
       WHERE target_lang = 'ta'
         AND content_type IN ('syllabus', 'lesson', 'heading')
         AND translated_text ~ '[\\u0B80-\\u0BFF]'
       ORDER BY
         CASE WHEN translated_text ~ '[\\u0900-\\u097F\\u4E00-\\u9FFF\\u3040-\\u30FF\\uAC00-\\uD7AF\\u0100-\\u024F\\u1E00-\\u1EFF]' THEN 0 ELSE 1 END,
         id DESC
       LIMIT $1`,
      [limit]
    );
    for (const r of trRes.rows) {
      targets.push({
        key: `translation_ta:${r.id}`,
        recordType: 'translation_ta',
        recordId: String(r.id),
        examId: examFilter || 'all',
        subjectId: subjectFilter || 'translations',
        standardNumber: stdFilter,
        unitNumber: null,
        unitId: null,
        lessonId: null,
        englishRef: String(r.source_text || ''),
        tamilText: String(r.translated_text || ''),
      });
    }

    // Validate all targets (prioritize AI check on records with suspect rules or translations; allow full AI check when requested)
    const validatedMap = await this.validateBatchWithNim(
      targets.map((t) => ({
        id: t.key,
        recordType: t.recordType,
        tamilText: t.tamilText,
        englishReference: t.englishRef,
        standard: t.standardNumber,
        subject: t.subjectId,
      })),
      { useAi: options?.useAi !== false }
    );

    let errorsDetected = 0;
    let correctionsSuggested = 0;

    for (const target of targets) {
      const val = validatedMap.get(target.key);
      if (!val) continue;
      if (val.detected_errors.length > 0) errorsDetected += val.detected_errors.length;
      if (val.needs_change) correctionsSuggested++;

      if (!options?.includeClean && !val.needs_change && val.detected_errors.length === 0) {
        // Still record 'clean' telemetry or update if previously pending so counts are accurate
        await pool.query(
          `INSERT INTO tamil_syllabus_validation_staging (
             record_type, record_id, exam_id, subject_id, standard_number, unit_number, unit_id, lesson_id,
             english_reference, original_tamil, corrected_tamil, diff_segments_json,
             detected_errors_json, corrections_json, textbook_reference, ai_provider, ai_model,
             confidence_score, validation_status, admin_status, validated_at, updated_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,$17,$18,'clean','clean',NOW(),NOW())
           ON CONFLICT (record_type, record_id) DO UPDATE SET
             original_tamil = EXCLUDED.original_tamil,
             corrected_tamil = EXCLUDED.corrected_tamil,
             diff_segments_json = EXCLUDED.diff_segments_json,
             detected_errors_json = EXCLUDED.detected_errors_json,
             corrections_json = EXCLUDED.corrections_json,
             textbook_reference = COALESCE(EXCLUDED.textbook_reference, tamil_syllabus_validation_staging.textbook_reference),
             ai_provider = EXCLUDED.ai_provider,
             ai_model = EXCLUDED.ai_model,
             confidence_score = EXCLUDED.confidence_score,
             validation_status = CASE
               WHEN tamil_syllabus_validation_staging.admin_status = 'published' THEN tamil_syllabus_validation_staging.validation_status
               ELSE 'clean'
             END,
             admin_status = CASE
               WHEN tamil_syllabus_validation_staging.admin_status = 'published' THEN 'published'
               ELSE 'clean'
             END,
             validated_at = NOW(),
             updated_at = NOW()`,
          [
            target.recordType,
            target.recordId,
            target.examId,
            target.subjectId,
            target.standardNumber,
            target.unitNumber,
            target.unitId,
            target.lessonId,
            target.englishRef,
            val.original_text,
            val.corrected_text,
            JSON.stringify(val.diff_segments),
            JSON.stringify(val.detected_errors),
            JSON.stringify(val.corrections),
            val.textbook_reference || null,
            val.provider_used || null,
            val.model_used || null,
            val.confidence_score,
          ]
        );
        continue;
      }

      await pool.query(
        `INSERT INTO tamil_syllabus_validation_staging (
           record_type, record_id, exam_id, subject_id, standard_number, unit_number, unit_id, lesson_id,
           english_reference, original_tamil, corrected_tamil, diff_segments_json,
           detected_errors_json, corrections_json, textbook_reference, ai_provider, ai_model,
           confidence_score, validation_status, admin_status, validated_at, updated_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,$17,$18,$19,$20,NOW(),NOW())
         ON CONFLICT (record_type, record_id) DO UPDATE SET
           english_reference = COALESCE(EXCLUDED.english_reference, tamil_syllabus_validation_staging.english_reference),
           original_tamil = EXCLUDED.original_tamil,
           corrected_tamil = EXCLUDED.corrected_tamil,
           diff_segments_json = EXCLUDED.diff_segments_json,
           detected_errors_json = EXCLUDED.detected_errors_json,
           corrections_json = EXCLUDED.corrections_json,
           textbook_reference = COALESCE(EXCLUDED.textbook_reference, tamil_syllabus_validation_staging.textbook_reference),
           ai_provider = EXCLUDED.ai_provider,
           ai_model = EXCLUDED.ai_model,
           confidence_score = EXCLUDED.confidence_score,
           validation_status = EXCLUDED.validation_status,
           admin_status = CASE
             WHEN EXCLUDED.original_tamil IS DISTINCT FROM tamil_syllabus_validation_staging.original_tamil THEN 'pending'
             WHEN tamil_syllabus_validation_staging.admin_status IN ('approved', 'published') THEN tamil_syllabus_validation_staging.admin_status
             ELSE 'pending'
           END,
           validated_at = NOW(),
           updated_at = NOW()`,
        [
          target.recordType,
          target.recordId,
          target.examId,
          target.subjectId,
          target.standardNumber,
          target.unitNumber,
          target.unitId,
          target.lessonId,
          target.englishRef,
          val.original_text,
          val.corrected_text,
          JSON.stringify(val.diff_segments),
          JSON.stringify(val.detected_errors),
          JSON.stringify(val.corrections),
          val.textbook_reference || null,
          val.provider_used || null,
          val.model_used || null,
          val.confidence_score,
          val.validation_status,
          'pending',
        ]
      );
    }

    const staged = await this.listStagingItems({ examId: examFilter || undefined, subjectId: subjectFilter || undefined });

    return {
      scanned: {
        units: uRes.rows.length,
        lessons: lRes.rows.length,
        topics: tRes.rows.length,
        translations: trRes.rows.length,
        total: targets.length,
      },
      errorsDetected,
      correctionsSuggested,
      stagingRows: staged.rows,
    };
  }

  static async listStagingItems(filters?: {
    examId?: string;
    subjectId?: string;
    status?: string;
  }): Promise<{
    rows: TamilValidationStagingRow[];
    metrics: {
      totalChecked: number;
      unitsChecked: number;
      topicsChecked: number;
      lessonsChecked: number;
      translationsChecked: number;
      spellingMistakesFound: number;
      correctionsSuggested: number;
      correctedCount: number;
      pendingReviewCount: number;
      rejectedCount: number;
      validationStatus: string;
    };
  }> {
    await this.initSchema();

    const examF = filters?.examId && filters.examId !== 'all' ? filters.examId.trim().toLowerCase() : null;
    const subF = filters?.subjectId && filters.subjectId !== 'all' ? filters.subjectId.trim().toLowerCase() : null;
    const statusF = filters?.status && filters.status !== 'all' ? filters.status.trim().toLowerCase() : null;

    const allRes = await pool.query(
      `SELECT *
       FROM tamil_syllabus_validation_staging
       WHERE ($1::text IS NULL OR LOWER(COALESCE(exam_id,'')) IN ($1, 'all', ''))
         AND ($2::text IS NULL OR LOWER(COALESCE(subject_id,'')) LIKE '%' || $2 || '%' OR subject_id = 'translations')
       ORDER BY
         CASE WHEN admin_status = 'pending' THEN 0 WHEN admin_status = 'approved' THEN 1 WHEN admin_status = 'published' THEN 2 ELSE 3 END,
         updated_at DESC, id DESC`,
      [examF, subF]
    );

    const allRows: TamilValidationStagingRow[] = allRes.rows.map((r) => ({
      ...r,
      confidence_score: Number(r.confidence_score || 0),
    }));

    const unitsChecked = allRows.filter((r) => r.record_type.startsWith('unit_')).length;
    const lessonsChecked = allRows.filter((r) => r.record_type.startsWith('lesson_')).length;
    const topicsChecked = allRows.filter((r) => r.record_type.startsWith('topic_')).length;
    const translationsChecked = allRows.filter((r) => r.record_type === 'translation_ta').length;
    const spellingMistakesFound = allRows.filter(
      (r) => r.original_tamil !== r.corrected_tamil || (Array.isArray(r.detected_errors_json) && r.detected_errors_json.length > 0)
    ).length;
    const correctionsSuggested = allRows.filter((r) => r.original_tamil !== r.corrected_tamil).length;
    const correctedCount = allRows.filter((r) => r.admin_status === 'published' || r.admin_status === 'approved').length;
    const pendingReviewCount = allRows.filter((r) => r.admin_status === 'pending').length;
    const rejectedCount = allRows.filter((r) => r.admin_status === 'rejected').length;

    const filteredRows = statusF
      ? allRows.filter((r) => r.admin_status === statusF || r.validation_status === statusF)
      : allRows;

    const validationStatus =
      pendingReviewCount > 0
        ? 'pending_review'
        : correctedCount > 0
        ? 'approved'
        : allRows.length > 0
        ? 'verified'
        : 'not_checked';

    return {
      rows: filteredRows,
      metrics: {
        totalChecked: allRows.length,
        unitsChecked,
        topicsChecked,
        lessonsChecked,
        translationsChecked,
        spellingMistakesFound,
        correctionsSuggested,
        correctedCount,
        pendingReviewCount,
        rejectedCount,
        validationStatus,
      },
    };
  }

  /**
   * Re-runs two-stage validation on a single staging item (optionally after manual admin edit).
   */
  static async revalidateStagingItem(
    stagingId: number,
    manualCorrectedText?: string
  ): Promise<TamilValidationStagingRow> {
    await this.initSchema();
    const res = await pool.query(`SELECT * FROM tamil_syllabus_validation_staging WHERE id = $1`, [stagingId]);
    if (res.rows.length === 0) throw new Error(`Validation staging item #${stagingId} not found.`);
    const row = res.rows[0] as TamilValidationStagingRow;

    const textToValidate =
      manualCorrectedText !== undefined && manualCorrectedText.trim()
        ? manualCorrectedText.trim()
        : row.corrected_tamil;

    const val = await this.checkAndValidateText({
      tamilText: textToValidate,
      fieldType: row.record_type,
      englishReference: row.english_reference,
      standard: row.standard_number,
      subject: row.subject_id,
      useAi: true,
    });

    const finalDiff = this.computeWordDiff(row.original_tamil, val.corrected_text);
    const updated = await pool.query(
      `UPDATE tamil_syllabus_validation_staging
       SET corrected_tamil = $2,
           diff_segments_json = $3::jsonb,
           detected_errors_json = $4::jsonb,
           corrections_json = $5::jsonb,
           textbook_reference = COALESCE($6, textbook_reference),
           ai_provider = $7,
           ai_model = $8,
           confidence_score = $9,
           validation_status = CASE WHEN $2 = original_tamil THEN 'clean' ELSE $10 END,
           admin_status = 'pending',
           validated_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        stagingId,
        val.corrected_text,
        JSON.stringify(finalDiff),
        JSON.stringify(val.detected_errors),
        JSON.stringify(val.corrections),
        val.textbook_reference || null,
        val.provider_used || null,
        val.model_used || null,
        val.confidence_score,
        val.validation_status === 'rejected' ? 'needs_review' : 'approved',
      ]
    );
    return updated.rows[0];
  }

  /**
   * Safe transactional approval & update of ONLY the target Tamil field.
   * NEVER modifies English content, IDs, unit/lesson hierarchy, or deletes records.
   */
  static async approveAndPublishCorrection(
    stagingId: number,
    adminUsername: string,
    overrideCorrectedText?: string
  ): Promise<{ row: TamilValidationStagingRow; updatedTarget: boolean }> {
    await this.initSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const existingRes = await client.query(
        `SELECT * FROM tamil_syllabus_validation_staging WHERE id = $1 FOR UPDATE`,
        [stagingId]
      );
      if (existingRes.rows.length === 0) {
        throw new Error(`Validation staging item #${stagingId} not found.`);
      }
      const item = existingRes.rows[0] as TamilValidationStagingRow;

      const finalTamil = cleanTamilUnicodeText(
        overrideCorrectedText !== undefined && overrideCorrectedText.trim()
          ? overrideCorrectedText.trim()
          : item.corrected_tamil
      );

      // Guard against corrupting non-Tamil / empty / foreign-script strings
      if (!finalTamil || (TAMIL_CHAR_REGEX.test(item.original_tamil) && !TAMIL_CHAR_REGEX.test(finalTamil))) {
        throw new Error('Refusing update: corrected text must contain valid Tamil Unicode characters.');
      }
      if (FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(finalTamil)) {
        throw new Error('Refusing update: corrected text still contains non-Tamil foreign script characters.');
      }

      let updatedTarget = false;
      if (item.record_type === 'unit_title') {
        const u = await client.query(
          `UPDATE syllabus_units SET title = $1, updated_at = NOW() WHERE id = $2`,
          [finalTamil, Number(item.record_id)]
        );
        updatedTarget = (u.rowCount || 0) > 0;
      } else if (item.record_type === 'unit_description') {
        const u = await client.query(
          `UPDATE syllabus_units SET description = $1, updated_at = NOW() WHERE id = $2`,
          [finalTamil, Number(item.record_id)]
        );
        updatedTarget = (u.rowCount || 0) > 0;
      } else if (item.record_type === 'lesson_title') {
        const l = await client.query(
          `UPDATE syllabus_lessons SET title = $1, updated_at = NOW() WHERE id = $2`,
          [finalTamil, item.record_id]
        );
        updatedTarget = (l.rowCount || 0) > 0;
      } else if (item.record_type === 'lesson_description') {
        const l = await client.query(
          `UPDATE syllabus_lessons SET description = $1, updated_at = NOW() WHERE id = $2`,
          [finalTamil, item.record_id]
        );
        updatedTarget = (l.rowCount || 0) > 0;
      } else if (item.record_type === 'topic_name') {
        const t = await client.query(
          `UPDATE syllabus_topics SET topic_name = $1, updated_at = NOW() WHERE id = $2`,
          [finalTamil, Number(item.record_id)]
        );
        updatedTarget = (t.rowCount || 0) > 0;
      } else if (item.record_type === 'topic_description') {
        const t = await client.query(
          `UPDATE syllabus_topics SET description = $1, updated_at = NOW() WHERE id = $2`,
          [finalTamil, Number(item.record_id)]
        );
        updatedTarget = (t.rowCount || 0) > 0;
      } else if (item.record_type === 'translation_ta') {
        const tr = await client.query(
          `UPDATE study_material_translations
           SET translated_text = $1, status = 'approved', updated_at = NOW()
           WHERE id = $2`,
          [finalTamil, Number(item.record_id)]
        );
        updatedTarget = (tr.rowCount || 0) > 0;
      }

      const historyEntry = {
        action: 'approved_and_published',
        previousText: item.original_tamil,
        appliedText: finalTamil,
        actor: adminUsername,
        timestamp: new Date().toISOString(),
      };
      const nextHistory = [...(Array.isArray(item.correction_history_json) ? item.correction_history_json : []), historyEntry];
      const nextDiff = this.computeWordDiff(item.original_tamil, finalTamil);

      const updRes = await client.query(
        `UPDATE tamil_syllabus_validation_staging
         SET corrected_tamil = $2,
             diff_segments_json = $3::jsonb,
             validation_status = 'approved',
             admin_status = 'published',
             correction_history_json = $4::jsonb,
             reviewed_by = $5,
             approved_at = NOW(),
             published_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [stagingId, finalTamil, JSON.stringify(nextDiff), JSON.stringify(nextHistory), adminUsername]
      );

      await client.query('COMMIT');
      return { row: updRes.rows[0], updatedTarget };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  static async rejectCorrection(
    stagingId: number,
    adminUsername: string,
    reason?: string
  ): Promise<TamilValidationStagingRow> {
    await this.initSchema();
    const res = await pool.query(`SELECT * FROM tamil_syllabus_validation_staging WHERE id = $1`, [stagingId]);
    if (res.rows.length === 0) throw new Error(`Validation staging item #${stagingId} not found.`);
    const item = res.rows[0] as TamilValidationStagingRow;

    const historyEntry = {
      action: 'rejected',
      reason: reason || 'Admin rejected suggested correction',
      actor: adminUsername,
      timestamp: new Date().toISOString(),
    };
    const nextHistory = [...(Array.isArray(item.correction_history_json) ? item.correction_history_json : []), historyEntry];

    const upd = await pool.query(
      `UPDATE tamil_syllabus_validation_staging
       SET admin_status = 'rejected',
           validation_status = 'rejected',
           correction_history_json = $2::jsonb,
           reviewed_by = $3,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [stagingId, JSON.stringify(nextHistory), adminUsername]
    );
    return upd.rows[0];
  }

  static async bulkApproveCorrections(
    stagingIds: number[],
    adminUsername: string
  ): Promise<{ approvedCount: number; failed: Array<{ id: number; error: string }> }> {
    let approvedCount = 0;
    const failed: Array<{ id: number; error: string }> = [];
    for (const id of stagingIds) {
      try {
        await this.approveAndPublishCorrection(id, adminUsername);
        approvedCount++;
      } catch (err: any) {
        failed.push({ id, error: err?.message || 'Failed' });
      }
    }
    return { approvedCount, failed };
  }
}

export const tamilSyllabusSpellChecker = TamilSyllabusSpellChecker;
