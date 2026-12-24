/**
 * Deterministic Question Validation, Normalization and Deduplication Module
 * for TNPSC Aspirant Orbit.
 *
 * Pure algorithmic validation:
 * - Interrogative question text checks
 * - Option format and duplicate option checks
 * - Correct answer index resolution (0..3)
 * - Multi-level semantic deduplication (Jaccard token similarity & Dice bigram similarity)
 */

import crypto from 'crypto';

export type Difficulty = 'Easy' | 'Medium' | 'Moderate' | 'Hard' | 'Difficult' | 'Advanced';

export interface TextbookPassage {
  pageNumber: number;
  content: string;
}

export interface TextbookContext {
  textbookId: number;
  bookName: string;
  relevantPages: number[];
  passages: TextbookPassage[];
}

export interface ExistingDbQuestionRecord {
  id?: number | string;
  question: string;
  correctAnswerText?: string;
  options?: string[];
}

export interface VerificationDetails {
  textSupport: boolean;
  answerMatches: boolean;
  optionsValid: boolean;
  unambiguous: boolean;
  notDuplicate: boolean;
  pageVerified: boolean;
  notes: string;
}

export interface ValidatedQuestion {
  question: string;
  options: string[];
  correctAnswer: number;
  correctAnswerText: string;
  explanation: string;
  difficulty: Difficulty;
  pyqPattern: string;
  sourceReference: string;
  topic: string;
  sourceTextbook?: string;
  sourcePage: number;
  textbookId?: number;
  standard: number;
  subject: string;
  term: string;
  unit: string;
  lesson: string;
  verificationStatus: 'verified' | 'needs_review' | 'rejected';
  verificationDetails?: VerificationDetails;
}

const QUESTION_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'which', 'what', 'who', 'where', 'when', 'how',
  'following', 'correct', 'statement', 'choose', 'identify', 'according', 'lesson', 'unit',
  'standard', 'term', 'tnpsc', 'question', 'are', 'was', 'were', 'that', 'this', 'these',
  'those', 'into', 'about', 'known', 'called', 'defined', 'refers', 'measured', 'used', 'using',
  'physical', 'quantity', 'type', 'example', 'below', 'given', 'true', 'false', 'among',
  'என்ன', 'யாது', 'யார்', 'எது', 'எவை', 'எங்கு', 'எப்போது', 'எவ்வாறு', 'எத்தனை',
  'என்ற', 'என்னும்', 'பின்வரும்', 'பின்வருவனவற்றுள்', 'சரியான', 'விடையை', 'தேர்ந்தெடு',
  'பாடத்தில்', 'பாடலின்', 'குறிப்பிடப்பட்டுள்ளது', 'கூறப்பட்டுள்ளது', 'அழைக்கப்படுகிறது',
  'அளக்கப்படுகிறது', 'பயன்படுகிறது', 'எனப்படும்', 'குறிக்கிறது',
]);

/**
 * Light English/Tamil stemmer so singular/plural and common inflections match
 * (e.g., "metres" <-> "metre", "units" <-> "unit", "seconds" <-> "second").
 */
export function stemToken(word: string): string {
  const w = String(word || '').toLowerCase().trim();
  if (w.length <= 3) return w;
  if (/^[a-z]+$/.test(w)) {
    if (w.endsWith('ies') && w.length > 5) return `${w.slice(0, -3)}y`;
    if (w.endsWith('es') && w.length > 4 && !w.endsWith('ees')) return w.slice(0, -1); // metres -> metre
    if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 4) {
      return w.slice(0, -1);
    }
  }
  return w;
}

export function normalizeText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/\[(?:வினா|question)\s*\d+\]/gi, ' ')
    .replace(/[^a-z0-9\u0B80-\u0BFF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenSet(text: string): Set<string> {
  return new Set(
    normalizeText(text)
      .split(' ')
      .map(stemToken)
      .filter((word) => word.length > 2 && !QUESTION_STOP_WORDS.has(word))
  );
}

/**
 * Deterministic SHA-256 hash of normalized question text for persistent DB duplicate checks.
 */
export function computeNormalizedQuestionHash(questionText: string): string {
  const norm = normalizeText(questionText);
  return crypto.createHash('sha256').update(norm).digest('hex');
}

/**
 * Canonical concept-pair fingerprint combining sorted core tokens of (question + answer).
 * Ensures that a question and its reverse (Q->A inverted to A->Q) share overlapping concept tokens.
 */
export function computeConceptFingerprint(questionText: string, correctAnswerText?: string): string {
  const combined = Array.from(tokenSet(`${questionText} ${correctAnswerText || ''}`)).sort();
  const key = combined.slice(0, 12).join('|');
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 40);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection++;
  }
  return intersection / (a.size + b.size - intersection);
}

function charBigrams(text: string): Set<string> {
  const clean = normalizeText(text).replace(/\s+/g, '');
  const bigrams = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) {
    bigrams.add(clean.slice(i, i + 2));
  }
  return bigrams;
}

export function diceSimilarity(a: string, b: string): number {
  const bgA = charBigrams(a);
  const bgB = charBigrams(b);
  if (bgA.size === 0 || bgB.size === 0) return 0;
  let overlap = 0;
  for (const g of bgA) {
    if (bgB.has(g)) overlap++;
  }
  return (2 * overlap) / (bgA.size + bgB.size);
}

function numericSignature(text: string): string {
  const numbers = normalizeText(text).match(/\d+(?:\.\d+)?/g);
  return numbers ? numbers.sort().join('|') : '';
}

export type DuplicateReason =
  | 'EXACT'
  | 'SEMANTIC'
  | 'REVERSE_QUESTION'
  | 'SAME_FACT'
  | 'OPTION_REARRANGED'
  | 'CROSS_LANGUAGE_DUPLICATE';
export type DuplicateDecision = 'UNIQUE' | 'POSSIBLE_DUPLICATE' | 'DUPLICATE';

export type DuplicateDetectionMethod =
  | 'EXACT_HASH'
  | 'EXACT_NORMALIZED'
  | 'REVERSE_INVERSION'
  | 'SEMANTIC_JACCARD'
  | 'SEMANTIC_DICE'
  | 'SAME_FACT_NUMERIC'
  | 'SAME_FACT_ANSWER'
  | 'CONCEPT_FINGERPRINT'
  | 'OPTION_REARRANGED'
  | 'CROSS_LANGUAGE';

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  decision?: DuplicateDecision;
  similarityScore?: number;
  reason?: DuplicateReason;
  detectionMethod?: DuplicateDetectionMethod;
  duplicateQuestionId?: number | string | null;
  matchedQuestion?: string;
  matchedAnswerText?: string;
}

/**
 * Lightweight bilingual Tamil <-> English canonical concept map for TNPSC cross-language
 * duplicate detection. Maps common Tamil stems/phrases to canonical English concept tokens
 * so translated duplicates of the same exam fact are caught without false positives.
 */
const TAMIL_TO_ENGLISH_CONCEPTS: Array<[string, string]> = [
  // Multi-word Tamil phrases first (longest match)
  ['குடியரசுத் தலைவர்', 'president'],
  ['குடியரசு தலைவர்', 'president'],
  ['பிரதம மந்திரி', 'prime_minister'],
  ['முதலமைச்சர்', 'chief_minister'],
  ['உச்ச நீதிமன்றம்', 'supreme_court'],
  ['உச்சநீதிமன்றம்', 'supreme_court'],
  ['உயர் நீதிமன்றம்', 'high_court'],
  ['உயர்நீதிமன்றம்', 'high_court'],
  ['அடிப்படை உரிமை', 'fundamental_right'],
  ['அடிப்படை கடமை', 'fundamental_duty'],
  ['அரசியலமைப்பு', 'constitution'],
  ['பன்னாட்டு அலகு', 'si unit'],
  ['எஸ்.ஐ', 'si'],
  ['எஸ்ஐ', 'si'],
  ['அறிவியல்', 'science'],
  ['ஒளிச்சேர்க்கை', 'photosynthesis'],
  ['புவியீர்ப்பு', 'gravity'],
  ['விடுதலைப் போராட்டம்', 'freedom_movement'],
  ['சுதந்திரப் போராட்டம்', 'freedom_movement'],
  ['பசுமைப் புரட்சி', 'green_revolution'],
  ['வெண்மைப் புரட்சி', 'white_revolution'],
  ['ஐந்தாண்டுத் திட்டம்', 'five_year_plan'],
  ['ஐந்தாண்டு திட்டம்', 'five_year_plan'],
  ['இந்திய ரிசர்வ் வங்கி', 'rbi'],
  ['ரிசர்வ் வங்கி', 'rbi'],
  // Physics / Measurements / SI Units
  ['நீள', 'length'],
  ['மீட்டர்', 'metre'],
  ['நிறை', 'mass'],
  ['கிலோகிராம்', 'kilogram'],
  ['காலத்தின்', 'time'],
  ['காலம்', 'time'],
  ['வினாடி', 'second'],
  ['வெப்பநிலை', 'temperature'],
  ['கெல்வின்', 'kelvin'],
  ['மின்னோட்ட', 'current'],
  ['ஆம்பியர்', 'ampere'],
  ['விசை', 'force'],
  ['நியூட்டன்', 'newton'],
  ['அழுத்த', 'pressure'],
  ['பாஸ்கல்', 'pascal'],
  ['ஆற்றல்', 'energy'],
  ['ஜூல்', 'joule'],
  ['திறன்', 'power'],
  ['வாட்', 'watt'],
  ['வேகம்', 'speed'],
  ['திசைவேகம்', 'velocity'],
  ['முடுக்கம்', 'acceleration'],
  ['அடர்த்தி', 'density'],
  ['அலகு', 'unit'],
  ['அளவீ', 'measurement'],
  ['ஒளி', 'light'],
  ['ஒலி', 'sound'],
  ['காந்த', 'magnet'],
  ['மின்சார', 'electricity'],
  ['மின்தடை', 'resistance'],
  ['ஓம்', 'ohm'],
  ['வோல்ட்', 'volt'],
  ['அதிர்வெண்', 'frequency'],
  ['ஹெர்ட்ஸ்', 'hertz'],
  // Chemistry & Biology
  ['அமில', 'acid'],
  ['கார', 'base'],
  ['உப்பு', 'salt'],
  ['அணு', 'atom'],
  ['மூலக்கூறு', 'molecule'],
  ['தனிம', 'element'],
  ['சேர்ம', 'compound'],
  ['ஆக்ஸிஜன்', 'oxygen'],
  ['ஆக்சிஜன்', 'oxygen'],
  ['ஹைட்ரஜன்', 'hydrogen'],
  ['நைட்ரஜன்', 'nitrogen'],
  ['கார்பன்', 'carbon'],
  ['இரும்பு', 'iron'],
  ['தங்கம்', 'gold'],
  ['வெள்ளி', 'silver'],
  ['செல்', 'cell'],
  ['உட்கரு', 'nucleus'],
  ['மைட்டோகாண்ட்ரியா', 'mitochondria'],
  ['இரத்த', 'blood'],
  ['இதய', 'heart'],
  ['நுரையீரல்', 'lung'],
  ['சிறுநீரகம்', 'kidney'],
  ['மூளை', 'brain'],
  ['வைட்டமின்', 'vitamin'],
  ['புரத', 'protein'],
  ['பாக்டீரியா', 'bacteria'],
  ['வைரஸ்', 'virus'],
  // Polity, History, Geography, Economics, Tamil
  ['சரத்து', 'article'],
  ['சட்டப்பிரிவு', 'article'],
  ['பிரிவு', 'article'],
  ['விதி', 'article'],
  ['பாராளுமன்ற', 'parliament'],
  ['நாடாளுமன்ற', 'parliament'],
  ['மக்களவை', 'lok_sabha'],
  ['மாநிலங்களவை', 'rajya_sabha'],
  ['பிரதமர்', 'prime_minister'],
  ['ஆளுநர்', 'governor'],
  ['பஞ்சாயத்து', 'panchayat'],
  ['திருத்த', 'amendment'],
  ['சுதந்திர', 'independence'],
  ['விடுதலை', 'independence'],
  ['காந்தி', 'gandhi'],
  ['அம்பேத்கர்', 'ambedkar'],
  ['நேரு', 'nehru'],
  ['படேல்', 'patel'],
  ['பாரதியார்', 'bharathiyar'],
  ['வள்ளுவர்', 'valluvar'],
  ['திருக்குறள்', 'thirukkural'],
  ['சங்க', 'sangam'],
  ['சோழ', 'chola'],
  ['சேர', 'chera'],
  ['பாண்டிய', 'pandya'],
  ['பல்லவ', 'pallava'],
  ['முகலாய', 'mughal'],
  ['மௌரிய', 'maurya'],
  ['குப்த', 'gupta'],
  ['காவிரி', 'kaveri'],
  ['கங்கை', 'ganga'],
  ['இமயமலை', 'himalaya'],
  ['நதி', 'river'],
  ['ஆறு', 'river'],
  ['மலை', 'mountain'],
  ['பூமி', 'earth'],
  ['சூரியன்', 'sun'],
  ['சந்திரன்', 'moon'],
  ['பொருளாதார', 'economy'],
  ['பணவீக்க', 'inflation'],
  ['வங்கி', 'bank'],
  ['வரி', 'tax'],
  ['பட்ஜெட்', 'budget'],
  ['மக்கள்தொகை', 'population'],
  ['இந்தியா', 'india'],
  ['இந்திய', 'india'],
  ['தமிழ்நாடு', 'tamilnadu'],
  ['தமிழக', 'tamilnadu'],
  ['தலைநகர்', 'capital'],
  ['சென்னை', 'chennai'],
  ['டெல்லி', 'delhi'],
];

const ENGLISH_SYNONYM_MAP: Record<string, string> = {
  meter: 'metre',
  meters: 'metre',
  metres: 'metre',
  kilograms: 'kilogram',
  seconds: 'second',
  units: 'unit',
  articles: 'article',
  amendments: 'amendment',
  rivers: 'river',
  mountains: 'mountain',
  cells: 'cell',
  atoms: 'atom',
  molecules: 'molecule',
  elements: 'element',
  compounds: 'compound',
  acids: 'acid',
  bases: 'base',
  vitamins: 'vitamin',
  constitution: 'constitution',
  constitutional: 'constitution',
  indian: 'india',
  international: 'si',
  system: 'si',
};

export function hasTamilScript(text: string): boolean {
  return /[\u0B80-\u0BFF]/.test(String(text || ''));
}

export function hasLatinScript(text: string): boolean {
  return /[A-Za-z]/.test(String(text || ''));
}

/**
 * Projects Tamil or English exam text into a shared canonical English concept token set
 * for cross-language duplicate detection.
 */
export function canonicalizeBilingualConceptTokens(text: string): Set<string> {
  let working = String(text || '').toLowerCase();
  const tokens = new Set<string>();

  // Extract numbers/years/article numbers/SI powers verbatim
  const nums = working.match(/\d+(?:\.\d+)?/g);
  if (nums) {
    for (const n of nums) tokens.add(n);
  }

  // Extract common 2-char exam acronyms (SI, pH, UN, MP, PM)
  const acronyms = working.match(/\b(?:si|ph|un|pm|mp|cm|kg|km|ml|mg|hz|uv|ir|ac|dc)\b/gi);
  if (acronyms) {
    for (const a of acronyms) tokens.add(a.toLowerCase());
  }

  // Replace Tamil concept phrases/stems with canonical English tokens
  if (hasTamilScript(working)) {
    for (const [tamilStem, engConcept] of TAMIL_TO_ENGLISH_CONCEPTS) {
      if (working.includes(tamilStem)) {
        for (const part of engConcept.split(/\s+/)) {
          if (part) tokens.add(part);
        }
        working = working.split(tamilStem).join(' ');
      }
    }
  }

  // Add normalized English/Latin stems
  const latinWords = normalizeText(working).match(/[a-z]{2,}/g) || [];
  for (const raw of latinWords) {
    if (QUESTION_STOP_WORDS.has(raw)) continue;
    const stemmed = stemToken(raw);
    const mapped = ENGLISH_SYNONYM_MAP[raw] || ENGLISH_SYNONYM_MAP[stemmed] || stemmed;
    if (mapped.length >= 2 && !QUESTION_STOP_WORDS.has(mapped)) {
      tokens.add(mapped);
    }
  }

  return tokens;
}

export interface StrictMcqValidationResult {
  valid: boolean;
  reasons: string[];
}

/**
 * Strict MCQ structural, completeness, and answer-explanation consistency validator.
 * Rejects incomplete questions, missing/duplicate/placeholder options, invalid correctAnswer,
 * empty/corrupted explanations, forbidden meta-phrases, and answer-explanation mismatches.
 */
/**
 * Normalizes an option string for uniqueness comparison while preserving mathematical signs/operators
 * (+, -, *, /, ^, =, %, <, >) so distinct Physics/Math choices like "+4 D" vs "-4 D" are never merged.
 */
export function normalizeOptionForComparison(opt: string): string {
  return String(opt || '')
    .toLowerCase()
    .replace(/[.,;:!?'"()[\]{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateMcqCompletenessAndConsistency(item: {
  question?: unknown;
  options?: unknown;
  correctAnswer?: unknown;
  explanation?: unknown;
  language?: string;
}): StrictMcqValidationResult {
  const reasons: string[] = [];

  const rawQuestion = String(item?.question ?? '').trim();
  const qCheck = isValidQuestionText(rawQuestion);
  if (!qCheck.valid) {
    reasons.push(qCheck.reason || 'Question text is invalid or incomplete.');
  }
  if (rawQuestion.length < 10) {
    reasons.push('Question text is too short (< 10 characters).');
  }
  if (/\uFFFD|\[object Object\]|\b(?:undefined|null|NaN)\b/i.test(rawQuestion)) {
    reasons.push('Question text contains corrupted or placeholder tokens.');
  }
  const metaPhrase = detectForbiddenMetaPhrase(rawQuestion);
  if (metaPhrase) {
    reasons.push(`Forbidden textbook/lesson meta-phrase: ${metaPhrase}`);
  }

  const rawOptions = Array.isArray(item?.options) ? item.options : [];
  if (rawOptions.length !== 4) {
    reasons.push(`Expected exactly 4 options, got ${rawOptions.length}.`);
  }
  const cleanedOptions = rawOptions.map(cleanOption);
  if (cleanedOptions.some((o) => !o || o.length === 0)) {
    reasons.push('One or more options are empty.');
  }
  const placeholderOptionPattern = /^(?:option\s*[a-d]|n\/a|tbd|todo|none|placeholder|undefined|null|\.+|-+)$/i;
  if (cleanedOptions.some((o) => placeholderOptionPattern.test(o) || /\uFFFD|\[object Object\]/.test(o))) {
    reasons.push('One or more options contain placeholder or corrupted text.');
  }
  const normOpts = cleanedOptions.map((o) => normalizeOptionForComparison(o)).filter(Boolean);
  if (cleanedOptions.length === 4 && new Set(normOpts).size < 4) {
    reasons.push('Options contain duplicate or identical choices.');
  }

  const resolvedIdx = resolveCorrectAnswerIndex(item?.correctAnswer, cleanedOptions);
  if (resolvedIdx < 0 || resolvedIdx > 3 || !cleanedOptions[resolvedIdx]) {
    reasons.push('Correct answer index is invalid or does not match any option.');
  }

  const explanation = String(item?.explanation ?? '').trim();
  if (explanation.length < 20) {
    reasons.push('Detailed explanation is missing or too short (< 20 characters).');
  }
  if (/\uFFFD|\[object Object\]|\b(?:undefined|null|TBD|TODO)\b/i.test(explanation)) {
    reasons.push('Explanation contains corrupted or placeholder text.');
  }
  const genericExplanationPattern =
    /^(?:no explanation provided\.?|option\s*\(?[a-d]\)?\s+is\s+(?:the\s+)?correct\.?|this\s+is\s+(?:the\s+)?correct\s+(?:answer|option)\.?|correct\s+answer\s*(?:is|:)\s*\(?[a-d]\)?\.?|as\s+per\s+(?:the\s+)?textbook\.?|refer\s+to\s+textbook\.?|சரியான\s+விடை\s*[அஆஇஈ]\.?)$/i;
  if (genericExplanationPattern.test(explanation)) {
    reasons.push('Explanation is generic/placeholder and lacks conceptual reasoning.');
  }

  // Tamil / English language consistency validation for BOTH question and explanation
  const reqLang = String(item?.language || '').toLowerCase();
  if (reqLang === 'tamil') {
    if (rawQuestion.length >= 10 && !/[\u0B80-\u0BFF]/.test(rawQuestion)) {
      reasons.push('Language mismatch: Tamil MCQ expected, but question contains no Tamil script.');
    }
    if (explanation.length >= 20 && !/[\u0B80-\u0BFF]/.test(explanation)) {
      reasons.push('Language mismatch: Tamil explanation expected, but explanation contains no Tamil script.');
    }
  } else if (reqLang === 'english') {
    if (/[\u0B80-\u0BFF]/.test(rawQuestion) && (rawQuestion.match(/[A-Za-z]/g) || []).length < 5) {
      reasons.push('Language mismatch: English MCQ expected, but question is written in Tamil script.');
    }
    if (/[\u0B80-\u0BFF]/.test(explanation) && (explanation.match(/[A-Za-z]/g) || []).length < 10) {
      reasons.push('Language mismatch: English explanation expected, but explanation is written in Tamil script.');
    }
  }

  // Answer-explanation consistency check: if explanation explicitly cites an option letter
  // (e.g., "Option B is correct", "Correct answer is (C)", "Answer: D", "விடை: ஆ"),
  // ensure it matches resolvedIdx.
  if (resolvedIdx >= 0 && resolvedIdx <= 3 && explanation.length >= 8) {
    const engMatch = explanation.match(
      /(?:correct\s+(?:answer|option)\s*(?:is|:)\s*\(?([A-D])\)?|option\s*\(?([A-D])\)?\s+is\s+(?:the\s+)?correct|answer\s*:\s*\(?([A-D])\)?(?:\b|$))/i
    );
    if (engMatch) {
      const citedLetter = (engMatch[1] || engMatch[2] || engMatch[3] || '').toUpperCase();
      const citedIdx = citedLetter.charCodeAt(0) - 65;
      if (citedIdx >= 0 && citedIdx <= 3 && citedIdx !== resolvedIdx) {
        reasons.push(
          `Answer-explanation mismatch: correctAnswer is ${String.fromCharCode(65 + resolvedIdx)} but explanation cites option ${citedLetter}.`
        );
      }
    }
    const tamilLetterMap: Record<string, number> = { 'அ': 0, 'ஆ': 1, 'இ': 2, 'ஈ': 3 };
    const tamilMatch = explanation.match(/(?:சரியான\s+விடை|விடை)\s*[:\-]?\s*\(?([அஆஇஈ])\)?(?:\s|$|\.)/);
    if (tamilMatch && tamilMatch[1] in tamilLetterMap) {
      const citedIdx = tamilLetterMap[tamilMatch[1]];
      if (citedIdx !== resolvedIdx) {
        reasons.push(
          `Answer-explanation mismatch: correctAnswer index ${resolvedIdx} conflicts with Tamil explanation citing (${tamilMatch[1]}).`
        );
      }
    }
  }

  return {
    valid: reasons.length === 0,
    reasons,
  };
}

const FORBIDDEN_META_PHRASE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:according to|based on|as per|from|in)\s+(?:the\s+)?(?:unit\s*\d+|lesson\s*\d+|chapter\s*\d+|textbook|given\s+chapter|given\s+passage|above\s+topic|this\s+lesson|this\s+chapter|syllabus)\b/i, label: 'Textbook/Unit/Lesson introductory reference' },
  { pattern: /\bin\s+the\s+textbook\b/i, label: 'References "in the textbook"' },
  { pattern: /\btextbook(?:'s|’s)?\s+(?:fast\s+facts|do\s+you\s+know|section|table|chapter|box|activity|scenario)\b/i, label: 'References textbook section/Fast Facts' },
  { pattern: /\baccording\s+to\s+(?:the\s+)?fast\s+facts\b/i, label: 'References "according to fast facts"' },
  { pattern: /\bas\s+(?:discussed|described|mentioned|stated|given)\s+in\s+(?:this|the)\s+(?:chapter|lesson|unit|textbook|passage|section)\b/i, label: 'References "as described/discussed in the chapter/textbook"' },
  { pattern: /\bwhich\s+of\s+the\s+following\s+is\s+mentioned\s+in\s+this\s+(?:lesson|chapter|unit)\b/i, label: 'References "mentioned in this lesson"' },
  { pattern: /\bfrom\s+unit\s*[ivx\d]+\b/i, label: 'References "from Unit ..."' },
  { pattern: /(?:பாடநூலின்படி|இப்பாடத்தில்\s+குறிப்பிடப்பட்டுள்ள|கொடுக்கப்பட்ட\s+பாடத்தில்|அலகு\s*\d+\s*இன்படி)/i, label: 'Tamil textbook/lesson meta-reference' },
];

/**
 * Detects forbidden textbook/unit/lesson/chapter introductory or meta-phrases
 * that ruin authentic TNPSC competitive examination quality.
 */
export function detectForbiddenMetaPhrase(questionText: string): string | null {
  const clean = String(questionText || '').trim();
  for (const { pattern, label } of FORBIDDEN_META_PHRASE_PATTERNS) {
    if (pattern.test(clean)) {
      return label;
    }
  }
  return null;
}

/**
 * Detects answer-based reverse question generation:
 * e.g., Existing Q: "What is the SI unit of length?" -> A: "Metre"
 *       Candidate Q: "Which physical quantity is measured in metres?" -> A: "Length"
 * Returns true when the candidate question uses the previous question's answer
 * to ask back for a concept from the previous question's stem (or vice versa).
 */
export function isReverseQuestionPair(
  candidateQuestion: string,
  candidateAnswer: string | undefined,
  existingQuestion: string,
  existingAnswer: string | undefined
): boolean {
  if (!candidateAnswer || !existingAnswer) return false;

  // Never treat generic MCQ meta-answers (e.g., "(i) and (iii) only", "Both [A] and [R] are true", "All of the above", "12 days") as reverse-question inversions
  const isGenericMetaAnswer = (ans: string) => {
    const clean = normalizeText(ans);
    if (!clean || clean.length < 4) return true;
    if (/^\d+(?:\.\d+)?\s*(?:days?|hours?|years?|months?|minutes?|seconds?|km|m|cm|kg|g|rs|percent|%)?$/.test(clean)) return true;
    if (/(?:correct explanation|all of the above|none of the above|statements?\s+(?:are|is)\s+(?:true|false|correct))/i.test(clean)) {
      return true;
    }
    // Check if removing generic choice tokens leaves zero meaningful domain words
    const META_TOKENS = new Set([
      'i', 'ii', 'iii', 'iv', 'v', 'a', 'b', 'c', 'd', '1', '2', '3', '4',
      'and', 'or', 'only', 'both', 'all', 'none', 'neither', 'either',
      'is', 'are', 'true', 'false', 'correct', 'incorrect', 'wrong', 'right',
      'statement', 'statements', 'option', 'options', 'above', 'below',
    ]);
    const domainTokens = clean.split(' ').filter((t) => t.length > 0 && !META_TOKENS.has(t));
    return domainTokens.length === 0;
  };
  if (isGenericMetaAnswer(candidateAnswer) || isGenericMetaAnswer(existingAnswer)) {
    return false;
  }

  const candQTokens = tokenSet(candidateQuestion);
  const candATokens = tokenSet(candidateAnswer);
  const existQTokens = tokenSet(existingQuestion);
  const existATokens = tokenSet(existingAnswer);

  if (candATokens.size === 0 || existATokens.size === 0) return false;

  // Exclude shared topic suffixes (e.g., "Chola", "unit", "pole", "balance") when both answers share them,
  // so two distinct questions like "Rajaraja Chola I" vs "Rajendra Chola I" never false-positive as inversions.
  const candDistinctAns = [...candATokens].filter((t) => !existATokens.has(t));
  const existDistinctAns = [...existATokens].filter((t) => !candATokens.has(t));
  const effectiveExistATokens = existDistinctAns.length > 0 ? existDistinctAns : [...existATokens];
  const effectiveCandATokens = candDistinctAns.length > 0 ? candDistinctAns : [...candATokens];

  // Check if existing answer's distinguishing tokens appear inside candidate question stem
  let existAnsInCandQ = 0;
  for (const t of effectiveExistATokens) {
    if (candQTokens.has(t)) existAnsInCandQ++;
  }
  const existAnsRatio = existAnsInCandQ / effectiveExistATokens.length;

  // Check if candidate answer's distinguishing tokens appear inside existing question stem
  let candAnsInExistQ = 0;
  for (const t of effectiveCandATokens) {
    if (existQTokens.has(t)) candAnsInExistQ++;
  }
  const candAnsRatio = candAnsInExistQ / effectiveCandATokens.length;

  // Classic direct inversion: A1 is in Q2 AND A2 is in Q1 (strict >= 0.75 to avoid 1-of-2 topic false positives)
  if (existAnsRatio >= 0.75 && candAnsRatio >= 0.75) {
    return true;
  }

  // Symmetric concept-pair overlap: (Q1 U A1) vs (Q2 U A2)
  // If A1 appears strongly in Q2 (or A2 in Q1) AND the combined fact-pair tokens strongly overlap
  if (existAnsRatio >= 0.75 || candAnsRatio >= 0.75) {
    const candFact = new Set([...candQTokens, ...candATokens]);
    const existFact = new Set([...existQTokens, ...existATokens]);
    let shared = 0;
    for (const t of candFact) {
      if (existFact.has(t)) shared++;
    }
    const factSim = jaccard(candFact, existFact);
    if (shared >= 2 && factSim >= 0.60) {
      return true;
    }
  }

  // Cross-language reverse question detection (strictly when one is Tamil and the other is English)
  const candIsTamil = hasTamilScript(candidateQuestion) || hasTamilScript(candidateAnswer);
  const existIsTamil = hasTamilScript(existingQuestion) || hasTamilScript(existingAnswer);
  if (candIsTamil !== existIsTamil) {
    const candBilingualQ = canonicalizeBilingualConceptTokens(candidateQuestion);
    const candBilingualA = canonicalizeBilingualConceptTokens(candidateAnswer);
    const existBilingualQ = canonicalizeBilingualConceptTokens(existingQuestion);
    const existBilingualA = canonicalizeBilingualConceptTokens(existingAnswer);
    const candBilingualDistinctA = [...candBilingualA].filter((t) => !existBilingualA.has(t));
    const existBilingualDistinctA = [...existBilingualA].filter((t) => !candBilingualA.has(t));
    const effCandBA = candBilingualDistinctA.length > 0 ? candBilingualDistinctA : [...candBilingualA];
    const effExistBA = existBilingualDistinctA.length > 0 ? existBilingualDistinctA : [...existBilingualA];
    if (effCandBA.length >= 1 && effExistBA.length >= 1 && candBilingualQ.size >= 2 && existBilingualQ.size >= 2) {
      let eAInCQ = 0;
      for (const t of effExistBA) if (candBilingualQ.has(t)) eAInCQ++;
      let cAInEQ = 0;
      for (const t of effCandBA) if (existBilingualQ.has(t)) cAInEQ++;
      if (eAInCQ / effExistBA.length >= 0.75 && cAInEQ / effCandBA.length >= 0.75) {
        return true;
      }
    }
  }

  return false;
}

function isStandardTemplateOptionSet(options?: string[]): boolean {
  if (!Array.isArray(options) || options.length !== 4) return false;
  const joined = options.map((o) => normalizeText(cleanOption(o))).join('|');
  // Statement I & II / numbered statement templates / Assertion-Reason / True-False
  if (
    /both.*i.*and.*ii|neither.*i.*nor.*ii|both.*1.*and.*2|neither.*1.*nor.*2|both a and r|a is true.*r is false|i only.*ii only/i.test(
      joined
    )
  ) {
    return true;
  }
  const allShortTemplate = options.every((o) =>
    /^(?:i|ii|iii|iv|1|2|3|4|only\s+[i1-4]+|[i1-4]+\s+only|both.*|neither.*|all.*|none.*|true|false)$/i.test(
      cleanOption(o).trim()
    )
  );
  return allShortTemplate;
}

/**
 * Detailed multi-level duplicate & reverse-question detector.
 */
export function checkQuestionDuplicate(
  candidateQuestion: string,
  existingBatch: Array<{ id?: number | string; question: string; options?: string[]; correctAnswer?: number; correctAnswerText?: string }>,
  existingDbQuestions: Array<string | ExistingDbQuestionRecord> = [],
  candidateCorrectAnswerText?: string,
  candidateOptions?: string[]
): DuplicateCheckResult {
  const candidateText = normalizeText(candidateQuestion);
  if (!candidateText) return { isDuplicate: true, decision: 'DUPLICATE', similarityScore: 1, reason: 'EXACT', detectionMethod: 'EXACT_NORMALIZED' };

  const cleanedCandAns = candidateCorrectAnswerText ? cleanOption(candidateCorrectAnswerText) : '';
  const candidateTokens = tokenSet(candidateQuestion);
  const candidateNumbers = numericSignature(candidateQuestion);
  const normCandidateAns = cleanedCandAns ? normalizeText(cleanedCandAns) : '';
  const candidateConceptFp = normCandidateAns
    ? computeConceptFingerprint(candidateQuestion, cleanedCandAns)
    : '';
  const candidateHasTamil = hasTamilScript(candidateQuestion);
  const candidateHasLatin = hasLatinScript(candidateQuestion);
  const candidateBilingualTokens = canonicalizeBilingualConceptTokens(candidateQuestion);
  const candidateAnsBilingualTokens = cleanedCandAns
    ? canonicalizeBilingualConceptTokens(cleanedCandAns)
    : new Set<string>();
  const candidateNormOptionsKey =
    Array.isArray(candidateOptions) && candidateOptions.length === 4
      ? candidateOptions.map((o) => normalizeText(cleanOption(o))).filter(Boolean).sort().join('|')
      : '';

  const checkAgainst = (
    otherQuestion: string,
    otherAnswerText?: string,
    otherOptions?: string[],
    otherId?: number | string | null
  ): DuplicateCheckResult => {
    const otherText = normalizeText(otherQuestion);
    if (!otherText) return { isDuplicate: false, decision: 'UNIQUE', similarityScore: 0 };
    const cleanedOtherAns = otherAnswerText ? cleanOption(otherAnswerText) : undefined;
    if (candidateText === otherText) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: 1,
        reason: 'EXACT',
        detectionMethod: 'EXACT_NORMALIZED',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    const otherTokens = tokenSet(otherQuestion);
    const tokSim = jaccard(candidateTokens, otherTokens);
    if (tokSim >= 0.62) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: tokSim,
        reason: 'SEMANTIC',
        detectionMethod: 'SEMANTIC_JACCARD',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    // Check reverse question inversion when not already an exact/direct paraphrase
    if (isReverseQuestionPair(candidateQuestion, cleanedCandAns, otherQuestion, cleanedOtherAns)) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: 0.92,
        reason: 'REVERSE_QUESTION',
        detectionMethod: 'REVERSE_INVERSION',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    // Guard character-bigram Dice similarity with token overlap >= 0.45 so shared boilerplate stems
    // ("Which of the following is an example of a...") with different concepts ("mixture" vs "pure substance",
    // "solid" vs "liquid") are never falsely rejected as semantic duplicates.
    const diceSim = diceSimilarity(candidateText, otherText);
    if (diceSim >= 0.82 && tokSim >= 0.45) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: diceSim,
        reason: 'SEMANTIC',
        detectionMethod: 'SEMANTIC_DICE',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    if (candidateNumbers && candidateNumbers === numericSignature(otherQuestion) && tokSim >= 0.45) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: tokSim,
        reason: 'SAME_FACT',
        detectionMethod: 'SAME_FACT_NUMERIC',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    const normOtherAns = cleanedOtherAns ? normalizeText(cleanedOtherAns) : '';
    if (
      normCandidateAns &&
      normOtherAns &&
      (normCandidateAns === normOtherAns || stemToken(normCandidateAns) === stemToken(normOtherAns)) &&
      normCandidateAns.length >= 3 &&
      tokSim >= 0.46
    ) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: tokSim,
        reason: 'SAME_FACT',
        detectionMethod: 'SAME_FACT_ANSWER',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    // Concept fingerprint equality or high joint (Q+A) overlap (catches paraphrased stems or explanation-to-question flips sharing the same underlying textbook fact)
    if (
      candidateConceptFp &&
      normOtherAns &&
      tokSim >= 0.40 &&
      computeConceptFingerprint(otherQuestion, cleanedOtherAns) === candidateConceptFp
    ) {
      return {
        isDuplicate: true,
        decision: 'DUPLICATE',
        similarityScore: Math.max(tokSim, 0.88),
        reason: 'SAME_FACT',
        detectionMethod: 'CONCEPT_FINGERPRINT',
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    if (cleanedCandAns && cleanedOtherAns) {
      const candFactTokens = tokenSet(`${candidateQuestion} ${cleanedCandAns}`);
      const otherFactTokens = tokenSet(`${otherQuestion} ${cleanedOtherAns}`);
      const jointSim = jaccard(candFactTokens, otherFactTokens);
      let sharedFactTokens = 0;
      for (const ft of candFactTokens) if (otherFactTokens.has(ft)) sharedFactTokens++;
      if (sharedFactTokens >= 4 && jointSim >= 0.68) {
        return {
          isDuplicate: true,
          decision: 'DUPLICATE',
          similarityScore: Math.max(tokSim, jointSim),
          reason: 'SAME_FACT',
          detectionMethod: 'CONCEPT_FINGERPRINT',
          duplicateQuestionId: otherId ?? null,
          matchedQuestion: otherQuestion,
          matchedAnswerText: cleanedOtherAns,
        };
      }
    }

    // Check option-rearranged duplicate (same normalized 4-option set + stem overlap)
    if (Array.isArray(otherOptions) && otherOptions.length === 4) {
      const otherNormOptionsKey = otherOptions.map((o) => normalizeText(cleanOption(o))).filter(Boolean).sort().join('|');
      const optionSetIsTemplate =
        isStandardTemplateOptionSet(candidateOptions) || isStandardTemplateOptionSet(otherOptions);
      const minOptionDupTokSim = optionSetIsTemplate ? 0.58 : 0.30;
      if (
        candidateNormOptionsKey &&
        otherNormOptionsKey &&
        candidateNormOptionsKey === otherNormOptionsKey &&
        tokSim >= minOptionDupTokSim
      ) {
        return {
          isDuplicate: true,
          decision: 'DUPLICATE',
          similarityScore: Math.max(tokSim, 0.86),
          reason: 'OPTION_REARRANGED',
          detectionMethod: 'OPTION_REARRANGED',
          duplicateQuestionId: otherId ?? null,
          matchedQuestion: otherQuestion,
          matchedAnswerText: cleanedOtherAns,
        };
      }
    }

    // Cross-language (Tamil <-> English) duplicate detection via canonical bilingual concept tokens
    const otherHasTamil = hasTamilScript(otherQuestion);
    const otherHasLatin = hasLatinScript(otherQuestion);
    const isCrossLanguagePair =
      (candidateHasTamil && !candidateHasLatin && otherHasLatin && !otherHasTamil) ||
      (candidateHasLatin && !candidateHasTamil && otherHasTamil && !otherHasLatin) ||
      (candidateHasTamil !== otherHasTamil);

    if (isCrossLanguagePair && candidateBilingualTokens.size >= 2) {
      const otherBilingualTokens = canonicalizeBilingualConceptTokens(otherQuestion);
      if (otherBilingualTokens.size >= 2) {
        const crossQSim = jaccard(candidateBilingualTokens, otherBilingualTokens);
        const otherAnsBilingual = cleanedOtherAns
          ? canonicalizeBilingualConceptTokens(cleanedOtherAns)
          : new Set<string>();
        const crossAnsSim =
          candidateAnsBilingualTokens.size > 0 && otherAnsBilingual.size > 0
            ? jaccard(candidateAnsBilingualTokens, otherAnsBilingual)
            : 0;
        const sameNumbers = Boolean(candidateNumbers && candidateNumbers === numericSignature(otherQuestion));

        // Combined concept fact set (Q + A)
        const candCombined = new Set([...candidateBilingualTokens, ...candidateAnsBilingualTokens]);
        const otherCombined = new Set([...otherBilingualTokens, ...otherAnsBilingual]);
        const combinedSim = jaccard(candCombined, otherCombined);

        if (
          crossQSim >= 0.58 ||
          (crossQSim >= 0.38 && (crossAnsSim >= 0.5 || sameNumbers)) ||
          (combinedSim >= 0.60 && crossAnsSim >= 0.5)
        ) {
          return {
            isDuplicate: true,
            decision: 'DUPLICATE',
            similarityScore: Math.max(crossQSim, combinedSim, 0.85),
            reason: 'CROSS_LANGUAGE_DUPLICATE',
            detectionMethod: 'CROSS_LANGUAGE',
            duplicateQuestionId: otherId ?? null,
            matchedQuestion: otherQuestion,
            matchedAnswerText: cleanedOtherAns,
          };
        }
      }
    }

    if (tokSim >= 0.52 || diceSim >= 0.72) {
      return {
        isDuplicate: false,
        decision: 'POSSIBLE_DUPLICATE',
        similarityScore: Math.max(tokSim, diceSim),
        duplicateQuestionId: otherId ?? null,
        matchedQuestion: otherQuestion,
        matchedAnswerText: cleanedOtherAns,
      };
    }

    return { isDuplicate: false, decision: 'UNIQUE', similarityScore: Math.max(tokSim, diceSim) };
  };

  let bestPossible: DuplicateCheckResult | null = null;

  for (const item of existingBatch) {
    const ansText =
      item.correctAnswerText ||
      (item.options && typeof item.correctAnswer === 'number' ? item.options[item.correctAnswer] : undefined);
    const hit = checkAgainst(item.question, ansText, item.options, item.id ?? null);
    if (hit.isDuplicate) return hit;
    if (hit.decision === 'POSSIBLE_DUPLICATE' && (!bestPossible || (hit.similarityScore || 0) > (bestPossible.similarityScore || 0))) {
      bestPossible = hit;
    }
  }

  for (const record of existingDbQuestions) {
    const qStr = typeof record === 'string' ? record : record.question;
    const ansStr = typeof record === 'string' ? undefined : record.correctAnswerText;
    const opts = typeof record === 'string' ? undefined : record.options;
    const recId = typeof record === 'string' ? null : (record.id ?? null);
    const hit = checkAgainst(qStr, ansStr, opts, recId);
    if (hit.isDuplicate) return hit;
    if (hit.decision === 'POSSIBLE_DUPLICATE' && (!bestPossible || (hit.similarityScore || 0) > (bestPossible.similarityScore || 0))) {
      bestPossible = hit;
    }
  }

  return bestPossible || { isDuplicate: false, decision: 'UNIQUE', similarityScore: 0 };
}

/**
 * Multi-level semantic duplicate detector (backward-compatible boolean wrapper).
 */
export function isSemanticallyDuplicate(
  candidateQuestion: string,
  existingBatch: Array<{ question: string; options?: string[]; correctAnswer?: number; correctAnswerText?: string }>,
  existingDbQuestions: Array<string | ExistingDbQuestionRecord> = [],
  candidateCorrectAnswerText?: string
): boolean {
  return checkQuestionDuplicate(candidateQuestion, existingBatch, existingDbQuestions, candidateCorrectAnswerText)
    .isDuplicate;
}

/**
 * Extracts a structured Topic Coverage Checklist directly from the original PDF lesson text
 * (headings, subheadings, numbered sections 1.1/1.2, Tamil headers, and user-selected topics).
 */
export function extractLessonTopicChecklist(textbookContent: string, selectedTopics?: string[]): string[] {
  const checklist: string[] = [];
  const seen = new Set<string>();

  const addTopic = (raw: string) => {
    const clean = String(raw || '')
      .replace(/^[\d.\s\-–—:•*#]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 3 || clean.length > 90) return;
    if (/^(?:page|pdf page|பக்கம்|activity|exercise|evaluation|summary|glossary|references|ict corner)\b/i.test(clean)) return;
    const key = normalizeText(clean);
    if (key.length < 3 || seen.has(key)) return;
    seen.add(key);
    checklist.push(clean);
  };

  if (Array.isArray(selectedTopics)) {
    for (const t of selectedTopics) addTopic(t);
  }

  const lines = String(textbookContent || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length < 4 || line.length > 95) continue;
    if (/^\[PDF Page \d+\]/i.test(line) || /\.indd\b/i.test(line)) continue;

    const isNumberedSection = /^\d+(?:\.\d+)+\s+[A-Za-z\u0B80-\u0BFF]/.test(line);
    const isNamedHeading =
      /^(?:unit|chapter|lesson|section|part|topic|கவிதைப்பேழை|உரைநடை|விரிவானம்|கற்கண்டு|இலக்கணம்|நூல்\s*வெளி|தெரிந்து\s*தெளிவோம்|உங்களுக்குத்\s*தெரியுமா)\b/i.test(
        line
      );
    const isShortTitleCase =
      line.length >= 6 &&
      line.length <= 60 &&
      !/[.?!,;]$/.test(line) &&
      !/^\d+$/.test(line) &&
      !/\b(?:we|you|they|it|this|that|these|those|the|a|an|is|are|was|were|to|of|in|for|with|and|or|from|by)$/i.test(line) &&
      !/^(?:to\s+do|in\s+this|let\s+us|for\s+example|figure|fig\.|table|note:|do\s+you\s+know\?|activity)/i.test(line) &&
      /^[A-Z\u0B80-\u0BFF]/.test(line) &&
      line.split(/\s+/).length <= 7;

    if (isNumberedSection || isNamedHeading || isShortTitleCase) {
      addTopic(line);
    }
    if (checklist.length >= 25) break;
  }

  return checklist;
}

/**
 * Parses `[PDF Page N]` markers from extracted textbook content into page-level passages.
 */
export function parsePdfPagePassages(textbookContent: string, fallbackPages?: number[]): TextbookPassage[] {
  const raw = String(textbookContent || '');
  const marker = /\[PDF Page\s*(\d+)\]/gi;
  const passages: TextbookPassage[] = [];
  let match: RegExpExecArray | null;
  let lastPage: number | null = null;
  let lastStart = 0;

  while ((match = marker.exec(raw)) !== null) {
    if (lastPage !== null) {
      const content = raw.slice(lastStart, match.index).trim();
      if (content) passages.push({ pageNumber: lastPage, content });
    }
    lastPage = Number(match[1]);
    lastStart = marker.lastIndex;
  }
  if (lastPage !== null) {
    const content = raw.slice(lastStart).trim();
    if (content) passages.push({ pageNumber: lastPage, content });
  }

  if (passages.length === 0 && raw.trim().length > 0) {
    passages.push({
      pageNumber: fallbackPages?.[0] ?? 1,
      content: raw.trim(),
    });
  }
  return passages;
}

/**
 * Validates that a generated MCQ's correct answer and explanation are strictly grounded
 * in the original PDF lesson text, and attributes the exact PDF page number where the fact appears.
 */
export function verifyQuestionAgainstSourcePdf(params: {
  question: string;
  options: string[];
  correctAnswerIdx: number;
  explanation: string;
  passages: TextbookPassage[];
  aiSuggestedPage?: number | null;
}): { supported: boolean; verifiedPage: number | null; reason?: string } {
  const { question, options, correctAnswerIdx, explanation, passages, aiSuggestedPage } = params;
  if (passages.length === 0) {
    return { supported: false, verifiedPage: null, reason: 'No source PDF passages available for verification.' };
  }

  const correctAns = String(options[correctAnswerIdx] || '').trim();
  const fullNormalizedPdf = normalizeText(passages.map((p) => p.content).join(' '));
  const fullPdfTokens = new Set(fullNormalizedPdf.split(' ').map(stemToken).filter((w) => w.length >= 2));

  // Extract meaningful tokens & numbers from the correct answer
  const ansNorm = normalizeText(correctAns);
  const ansNumbers = ansNorm.match(/\d+(?:\.\d+)?/g) || [];
  const ansTokens = ansNorm
    .split(' ')
    .map(stemToken)
    .filter((w) => w.length >= 3 && !QUESTION_STOP_WORDS.has(w));

  // 1. Verify numeric facts in the correct answer appear in the PDF
  for (const num of ansNumbers) {
    if (num.length >= 2 && !fullNormalizedPdf.includes(num)) {
      return {
        supported: false,
        verifiedPage: null,
        reason: `Correct answer number "${num}" not found in the source PDF lesson.`,
      };
    }
  }

  // 2. Verify key answer terms (skip answer-token check on structural tuple/combination choices such as "(i) and (ii) only", "Both A and R are true", "a-2, b-1, c-4, d-3", since Step 3 verifies all statement terms in Q+explanation)
  const isCompositeOption =
    /^(?:both|neither|all of the above|none of the above|இரண்டும்|அனைத்தும்|ஏதுமில்லை)/i.test(correctAns) ||
    /(?:\bonly\b|\bstatements?\s+(?:i|ii|iii|iv|1|2|3|4)\b|\([a-d]\)\s*(?:and|is|are)\b|[a-d]\s*[-–]\s*\d+\s*,\s*[a-d]\s*[-–]\s*\d+|மட்டுமே|கூற்றும்\s+காரணமும்|சரியான\s+விளக்கம்)/i.test(
      correctAns
    );
  if (!isCompositeOption && ansTokens.length > 0) {
    let ansHits = 0;
    for (const t of ansTokens) {
      if (fullPdfTokens.has(t) || fullNormalizedPdf.includes(t)) ansHits++;
    }
    if (ansHits === 0) {
      return {
        supported: false,
        verifiedPage: null,
        reason: `Correct answer "${correctAns}" is not supported by the source PDF lesson text.`,
      };
    }
  }

  // 3. Verify question + explanation grounding against PDF
  const expTokens = Array.from(tokenSet(`${question} ${explanation}`));
  if (expTokens.length >= 3) {
    let expHits = 0;
    for (const t of expTokens) {
      if (fullPdfTokens.has(t) || fullNormalizedPdf.includes(t)) expHits++;
    }
    const supportRatio = expHits / expTokens.length;
    if (supportRatio < 0.25) {
      return {
        supported: false,
        verifiedPage: null,
        reason: `Question/explanation has insufficient factual overlap (${Math.round(supportRatio * 100)}%) with the source PDF.`,
      };
    }
  }

  // 4. Attribute exact PDF page number by scoring each passage against (question + answer + explanation)
  const factTokens = Array.from(tokenSet(`${question} ${correctAns} ${explanation}`));
  let bestPage: number | null = null;
  let bestScore = -1;

  for (const p of passages) {
    const pNorm = normalizeText(p.content);
    let score = 0;
    if (ansNorm.length >= 3 && pNorm.includes(ansNorm)) score += 25;
    for (const t of factTokens) {
      if (pNorm.includes(t)) score += 5;
    }
    if (aiSuggestedPage && p.pageNumber === aiSuggestedPage) score += 3;
    if (score > bestScore) {
      bestScore = score;
      bestPage = p.pageNumber;
    }
  }

  const validPageSet = new Set(passages.map((p) => p.pageNumber));
  const verifiedPage =
    bestScore > 0
      ? bestPage
      : aiSuggestedPage && validPageSet.has(aiSuggestedPage)
      ? aiSuggestedPage
      : passages[0]?.pageNumber ?? null;

  return { supported: true, verifiedPage };
}

export function cleanOption(opt: unknown): string {
  return String(opt ?? '')
    .trim()
    .replace(/^[A-Da-dஅ-ஈ]\s*[\.\):\-]\s*/, '')
    .replace(/^Option\s+[A-Da-d]\s*[\.\):\-]\s*/i, '')
    .replace(/^விடை\s+[அ-ஈ]\s*[\.\):\-]\s*/i, '')
    .trim();
}

/**
 * Validates that the candidate string is a genuine interrogative question or exam prompt
 * and NOT a lesson description, chapter summary, or placeholder template.
 */
export function isValidQuestionText(rawQuestion: string): { valid: boolean; normalizedQuestion: string; reason?: string } {
  let q = String(rawQuestion || '').trim();
  if (q.length < 8) {
    return { valid: false, normalizedQuestion: q, reason: 'Question text is too short.' };
  }

  if (/\[(?:வினா|question)\s*\d+\]/i.test(q)) {
    return { valid: false, normalizedQuestion: q, reason: 'Contains numbered placeholder tag.' };
  }

  if (/^(?:chapter summary|lesson summary|unit overview|this lesson covers|பாடச் சுருக்கம்)/i.test(q)) {
    return { valid: false, normalizedQuestion: q, reason: 'Appears to be a lesson description or summary.' };
  }

  // Accept all authentic TNPSC MCQ formats:
  // 1. Standard interrogative questions ending with '?' (or containing '?' in multi-line statement prompts)
  // 2. Assertion [A] / Reason [R], Match the following, Statement I/II, Choose/Find/Identify/Select/Arrange/Pick/Fill-in-the-blank
  // 3. Tamil exam prompts (பொருத்துக, கூற்று, காரணம், சரியான, தவறான, கோடிட்ட, தேர்ந்தெடு, கண்டறிக)
  const isRecognizedExamPrompt =
    q.includes('?') ||
    q.includes('___') ||
    q.includes('……') ||
    q.includes('...') ||
    /\n/.test(q) ||
    /(?:assertion|reason|match\s+the\s+following|statement|choose|select|identify|find|arrange|consider\s+the\s+following|pick\s+out|which\s+of|fill\s+in|read\s+the\s+following|pair|chronological|simplify|evaluate|solve|calculate|compute|value\s+of|பொருத்துக|கூற்று|காரணம்|சரியான|தவறான|கோடிட்ட|தேர்ந்தெடு|கண்டறிக|வரிசைப்படுத்துக|சுருக்குக|மதிப்பு)/i.test(
      q
    );

  if (q.endsWith(':') && !/\n/.test(q) && !isRecognizedExamPrompt) {
    q = `${q.slice(0, -1).trim()}?`;
  }

  if (!isRecognizedExamPrompt && !q.endsWith('?') && !q.endsWith('.')) {
    return {
      valid: false,
      normalizedQuestion: q,
      reason: 'Question text must be a valid question or TNPSC exam prompt.',
    };
  }

  return { valid: true, normalizedQuestion: q };
}

/**
 * Resolves correctAnswer whether provided as integer index (0..3) or option text ("Option A").
 */
export function resolveCorrectAnswerIndex(rawCorrectAnswer: unknown, options: string[]): number {
  if (typeof rawCorrectAnswer === 'number' && Number.isInteger(rawCorrectAnswer)) {
    if (rawCorrectAnswer >= 0 && rawCorrectAnswer <= 3) return rawCorrectAnswer;
    if (rawCorrectAnswer >= 1 && rawCorrectAnswer <= 4) return rawCorrectAnswer - 1;
  }

  const str = String(rawCorrectAnswer ?? '').trim();
  if (/^[0-3]$/.test(str)) {
    return Number(str);
  }
  if (/^[A-Da-d]$/.test(str)) {
    return str.toUpperCase().charCodeAt(0) - 65;
  }

  const cleanedTarget = normalizeText(cleanOption(str));
  if (cleanedTarget) {
    const exactIdx = options.findIndex((opt) => normalizeText(opt) === cleanedTarget);
    if (exactIdx >= 0) return exactIdx;
  }

  return -1;
}

export function verifyQuestionItem(
  item: any,
  config: any,
  existingBatch: any[]
): {
  valid: boolean;
  question: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
  pyqPattern: string;
  sourcePage?: number;
  verificationStatus: 'verified' | 'needs_review' | 'rejected';
  verificationDetails: VerificationDetails;
} {
  const qCheck = isValidQuestionText(item?.question);
  const question = qCheck.normalizedQuestion;
  const options: string[] = Array.isArray(item?.options) ? item.options.map(cleanOption) : [];
  const correctAnswer = resolveCorrectAnswerIndex(item?.correctAnswer, options);
  const explanation = String(item?.explanation || '').trim();
  const rawPage = item?.sourcePage || item?.page || item?.pageNumber;
  const parsedPage = rawPage && !isNaN(Number(rawPage)) ? Number(rawPage) : undefined;

  const uniqueOptions = new Set(options.map((opt: string) => normalizeText(opt)));

  const textSupport = true;
  const answerMatches = correctAnswer >= 0 && correctAnswer < options.length;
  const optionsValid = options.length === 4 && uniqueOptions.size === 4 && options.every((o) => o.length > 0);
  const notDuplicate = !isSemanticallyDuplicate(
    question,
    existingBatch,
    config?.existingDbQuestions || [],
    options[correctAnswer]
  );
  const unambiguous = answerMatches && optionsValid;
  const pageVerified = parsedPage !== undefined && parsedPage > 0;

  const valid = qCheck.valid && answerMatches && optionsValid && notDuplicate;
  const verificationStatus: 'verified' | 'needs_review' | 'rejected' =
    valid ? 'verified' : (qCheck.valid && options.length >= 2 ? 'needs_review' : 'rejected');

  return {
    valid,
    question,
    options,
    correctAnswer: answerMatches ? correctAnswer : 0,
    explanation,
    pyqPattern: 'Conceptual',
    sourcePage: parsedPage,
    verificationStatus,
    verificationDetails: {
      textSupport,
      answerMatches,
      optionsValid,
      unambiguous,
      notDuplicate,
      pageVerified,
      notes: valid ? 'Verified successfully' : (qCheck.reason || 'Failed validation'),
    },
  };
}

