/**
 * TNPSC Question Intelligence, Book-Back Extraction & Quality Rubric Service
 *
 * Shared curriculum intelligence core used identically by EVERY AI provider
 * (NVIDIA Nemotron 3 Ultra, Google Gemini, OpenAI ChatGPT, Ollama Local AI, Anthropic Claude)
 * and all 14-stage workflow agents.
 *
 * Implements:
 * - Phase 2: Complete Samacheer Kalvi lesson analysis (headings, definitions, laws, formulas, tables, examples, highlights)
 * - Phase 3: Important Question Intelligence Engine (Textbook + Exam + Learning signals)
 * - Phase 4: Complete Book-Back Exercise Extraction across all 13 textbook formats (without inventing answer keys)
 * - Phase 5: Book-Back to TNPSC MCQ transformation rules with original references
 * - Phase 10: 7-Dimension Weighted Quality Evaluation Framework (100% total, 85/100 minimum + mandatory factual/answer/duplicate/source gates)
 */

import pool from '../db';
import {
  normalizeText,
  parsePdfPagePassages,
  stemToken,
  TextbookPassage,
  tokenSet,
} from './questionValidator';

export const ELITE_SKILL_ID = 'tnpsc-elite-question-generator';
export const UNIFIED_SKILL_NAME = 'TNPSC Elite Question Generation Engine';
export const UNIFIED_SKILL_VERSION = '2.0.0-unified';

export type ImportanceClassification =
  | 'VERY HIGH IMPORTANCE'
  | 'HIGH IMPORTANCE'
  | 'MODERATE IMPORTANCE'
  | 'BASIC IMPORTANCE';

export type BookBackFormat =
  | 'Choose the Correct Answer'
  | 'Fill in the Blanks'
  | 'True or False'
  | 'Match the Following'
  | 'Complete the Analogies'
  | 'Answer in One Word'
  | 'Answer in One or Two Words'
  | 'Short Answer Question'
  | 'Multiple Statement Question'
  | 'Identify the Correct Statement'
  | 'Identify the Incorrect Statement'
  | 'Assertion and Reason'
  | 'Textbook Exercise Question';

export interface ImportantConceptItem {
  id: string;
  concept: string;
  category:
    | 'Definition'
    | 'Law / Principle'
    | 'Formula / SI Unit'
    | 'Fact / Highlight'
    | 'Comparison / Table'
    | 'Example / Application'
    | 'Date / Personality / Place'
    | 'Heading / Subtopic';
  excerpt: string;
  sourcePage: number;
  scores: {
    textbookImportance: number;   // 0..40
    examinationRelevance: number; // 0..35
    learningImportance: number;   // 0..25
    totalImportanceScore: number; // 0..100
  };
  importanceClassification: ImportanceClassification;
  signals: string[];
  pyqMatchedCount: number;
}

export interface ExtractedBookBackQuestion {
  id: string;
  format: BookBackFormat;
  questionNumber: string;
  originalQuestion: string;
  originalOptions?: string[];
  detectedAnswerKey?: string | null;
  needsAnswerVerification: boolean;
  sourcePage: number;
  lessonTitle: string;
  bookBackReference: string;
  transformationRule: string;
}

export interface LessonIntelligenceAnalysis {
  lessonTitle: string;
  totalPagesAnalyzed: number;
  pageRange: number[];
  headingsCount: number;
  definitionsCount: number;
  lawsAndPrinciplesCount: number;
  formulasAndUnitsCount: number;
  examplesAndApplicationsCount: number;
  highlightsCount: number;
  tablesDetectedCount: number;
  pyqSignalsFound: number;
  importantConcepts: ImportantConceptItem[];
  importanceCounts: Record<ImportanceClassification, number>;
  bookBackQuestions: ExtractedBookBackQuestion[];
  bookBackPages: number[];
  intelligenceSummary: string;
  disclaimer: string;
}

export interface WeightedQualityBreakdown {
  textbookFactualAccuracy: number;       // 0..25
  tnpscSyllabusRelevance: number;        // 0..20
  conceptualAnalyticalQuality: number;   // 0..15
  answerExplanationAccuracy: number;     // 0..15
  questionClarityOptionQuality: number;  // 0..10
  originalityUniqueness: number;         // 0..10
  sourceTraceability: number;            // 0..5
  totalScore: number;                    // 0..100
  minimumThreshold: number;              // 85 by default
  passedQualityGate: boolean;
  mandatoryChecks: {
    factualVerified: boolean;
    answerVerified: boolean;
    duplicateFree: boolean;
    sourceTraceable: boolean;
  };
  overallPassed: boolean;
  failureReasons: string[];
}

const BOOK_BACK_SECTION_MARKERS: Array<{ pattern: RegExp; format: BookBackFormat; rule: string }> = [
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:choose\s+the\s+(?:correct|best|most\s+appropriate)\s+answer|multiple\s+choice|சரியான\s+(?:விடையை|விடையைத்|பதிலை)\s*(?:தேர்ந்தெடு|தேர்வு\s*செய்க))/i,
    format: 'Choose the Correct Answer',
    rule: 'Preserve core concept and valid original options when accurate; refine distractors/explanation and tag bookBackReference.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:fill\s+in\s+the\s+blanks?|கோடிட்ட\s+இடங்களை\s*(?:நிரப்புக|பூர்த்தி\s*செய்க))/i,
    format: 'Fill in the Blanks',
    rule: 'Convert the missing concept into a full interrogative question with 4 plausible syllabus-grounded options.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:state\s+whether\s+true\s+or\s+false|true\s+or\s+false|சரியா\s*[\/,]\s*தவறா|சரியா\s+தவறா)/i,
    format: 'True or False',
    rule: 'Transform True/False items into TNPSC Statement I & II or Identify Correct/Incorrect Statement 4-option MCQs.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:match\s+the\s+following|பொருத்துக)/i,
    format: 'Match the Following',
    rule: 'Construct a structured Column I (a,b,c,d) vs Column II (1,2,3,4) Match the Following MCQ with plausible code tuples.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:complete\s+the\s+analog|analog(?:y|ies)|ஒப்புமை|தொடர்புபடுத்துக)/i,
    format: 'Complete the Analogies',
    rule: 'Build an analogy-reasoning 4-option MCQ testing the underlying scientific/conceptual relationship.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:assertion\s*(?:and|&)\s*reason|கூற்று(?:ம்)?\s*(?:மற்றும்)?\s*காரணம்)/i,
    format: 'Assertion and Reason',
    rule: 'Preserve Assertion [A] and Reason [R] structure and standard 4 TNPSC logical-dependency options.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:identify\s+the\s+incorrect\s+statement|wrong\s+statement|தவறான\s+கூற்றை)/i,
    format: 'Identify the Incorrect Statement',
    rule: 'Create a clear 4-statement MCQ where exactly one statement contradicts the verified textbook.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:identify\s+the\s+correct\s+statement|சரியான\s+கூற்றை)/i,
    format: 'Identify the Correct Statement',
    rule: 'Create a 4-statement evaluation MCQ identifying the accurate textbook principle.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:multiple\s+statement|கூற்று\s+அடிப்படையிலான)/i,
    format: 'Multiple Statement Question',
    rule: 'Format statements (i), (ii), (iii) cleanly with option combinations.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:answer\s+in\s+(?:one|a)\s+or\s+two\s+words?|ஓரிரு\s+வார்த்தைகளில்)/i,
    format: 'Answer in One or Two Words',
    rule: 'Convert direct recall into a clear 4-option conceptual or factual MCQ with relatable distractors.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:answer\s+in\s+(?:one|a)\s+word|ஒரு\s+வார்த்தையில்|ஒரு\s+சொல்லில்)/i,
    format: 'Answer in One Word',
    rule: 'Convert target term into an analytical or application 4-option MCQ.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:answer\s+(?:briefly|in\s+brief|shortly|in\s+detail)|very\s+short\s+answer|short\s+answer|long\s+answer|குறுகிய\s+விடை|சுருக்கமாக\s+விடையளி|விரிவாக\s+விடையளி)/i,
    format: 'Short Answer Question',
    rule: 'Synthesize the core mechanism, cause-effect, or comparison in the answer into an analytical TNPSC 4-option MCQ.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:numerical\s+problems?|solve\s+the\s+following|problems?\s+for\s+practice|கணக்குகள்|பயிற்சி\s+வினாக்கள்)/i,
    format: 'Textbook Exercise Question',
    rule: 'Turn textbook exercise numericals/prompts into crisp calculation or conceptual 4-option MCQs preserving textbook page ref.',
  },
  {
    pattern: /^(?:[IVX\d]+[.)]\s*)?(?:think\s+and\s+answer|try\s+these|do\s+you\s+know|activity|evaluate\s+yourself|in-?text\s+questions?|சிந்தித்து\s+விடையளி|உங்களுக்குத்\s+தெரியுமா|செயல்பாடு)/i,
    format: 'Textbook Exercise Question',
    rule: 'Extract the underlying textbook concept from in-text / Think & Answer / Activity prompts and craft an independent TNPSC MCQ without copying verbatim.',
  },
];

const ANSWER_KEY_HEADING_PATTERN = /^(?:[IVX\d]+[.)]\s*)?(?:answers?|answer\s*keys?|key\s*to\s*exercises|solutions?|விடைகள்|விடைக்குறிப்பு)\s*[:\-–—]?$/i;
const EXERCISE_PAGE_PATTERN =
  /\b(?:evaluation|exercises?|choose\s+the\s+correct|fill\s+in\s+the\s+blanks?|true\s+or\s+false|match\s+the\s+following|assertion\s+and\s+reason|short\s+answer|answer\s+briefly|hot\s+questions|higher\s+order\s+thinking|think\s+and\s+answer|try\s+these|activity)\b|மதிப்பீடு|பயிற்சி|சரியான\s+விடையைத்\s+தேர்ந்தெடு|கோடிட்ட\s+இட|பொருத்துக|சரியா\s+தவறா|குறுகிய\s+விடை|சிந்தித்து\s+விடையளி/i;

function classifyImportance(score: number): ImportanceClassification {
  if (score >= 85) return 'VERY HIGH IMPORTANCE';
  if (score >= 70) return 'HIGH IMPORTANCE';
  if (score >= 50) return 'MODERATE IMPORTANCE';
  return 'BASIC IMPORTANCE';
}

async function fetchMatchingPyqSnippets(params: {
  subject: string;
  lessonTitle: string;
  headings: string[];
}): Promise<Array<{ id: number; questionText: string; tokens: Set<string> }>> {
  try {
    const kws = Array.from(
      new Set([
        ...Array.from(tokenSet(params.lessonTitle)),
        ...params.headings.flatMap((h) => Array.from(tokenSet(h))),
      ])
    )
      .filter((t) => t.length >= 4)
      .slice(0, 8);

    if (kws.length === 0) return [];

    const res = await pool
      .query(
        `SELECT id, question_text
         FROM previous_paper_questions
         WHERE deleted_at IS NULL
           AND (
             LOWER(COALESCE(subject, '')) LIKE '%' || $1 || '%'
             OR LOWER(COALESCE(question_text, '')) ~ $2
           )
         LIMIT 120`,
        [
          params.subject.toLowerCase().slice(0, 30),
          kws.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
        ]
      )
      .catch(() => ({ rows: [] as any[] }));

    return (res.rows || []).map((r: any) => ({
      id: Number(r.id),
      questionText: String(r.question_text || ''),
      tokens: tokenSet(String(r.question_text || '')),
    }));
  } catch {
    return [];
  }
}

/**
 * Extracts all available book-back / evaluation exercises across all 13 textbook formats
 * directly from the resolved Samacheer Kalvi lesson pages.
 * Never fabricates missing answer keys — flags needsAnswerVerification when no key exists.
 */
export function extractBookBackQuestions(params: {
  textbookContent: string;
  sourcePages?: number[];
  lessonTitle: string;
}): { questions: ExtractedBookBackQuestion[]; bookBackPages: number[] } {
  const passages = parsePdfPagePassages(params.textbookContent, params.sourcePages);
  const extracted: ExtractedBookBackQuestion[] = [];
  const bookBackPagesSet = new Set<number>();
  const seenQuestions = new Set<string>();

  // First collect printed answer keys ONLY if present under an explicit standalone Answer Key heading
  const printedAnswerKeys = new Map<string, string>();
  for (const p of passages) {
    const ansLines = p.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!ansLines.some((l) => ANSWER_KEY_HEADING_PATTERN.test(l))) continue;
    let inAnsBlock = false;
    for (const line of ansLines) {
      if (ANSWER_KEY_HEADING_PATTERN.test(line)) {
        inAnsBlock = true;
        continue;
      }
      if (!inAnsBlock) continue;
      if (BOOK_BACK_SECTION_MARKERS.some((m) => m.pattern.test(line))) {
        inAnsBlock = false;
        continue;
      }
      const m = line.match(/^(\d{1,2})\s*[.)\-:]\s*(.+)$/);
      if (m) {
        printedAnswerKeys.set(m[1], m[2].trim().slice(0, 120));
      }
    }
  }

  for (const passage of passages) {
    const lines = passage.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/\.indd\b/i.test(l));

    const pageIsExercise = EXERCISE_PAGE_PATTERN.test(passage.content);
    let activeFormat: BookBackFormat | null = pageIsExercise ? 'Textbook Exercise Question' : null;
    let activeRule =
      'Transform the textbook exercise concept into a clear 4-option TNPSC MCQ while retaining bookBackReference.';

    if (pageIsExercise) {
      bookBackPagesSet.add(passage.pageNumber);
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (ANSWER_KEY_HEADING_PATTERN.test(line)) {
        // Stop treating printed answer keys as new exercises
        activeFormat = null;
        continue;
      }

      // Check if line starts one of the 13 exercise format headers
      const headerMatch = BOOK_BACK_SECTION_MARKERS.find((m) => m.pattern.test(line));
      if (headerMatch) {
        activeFormat = headerMatch.format;
        activeRule = headerMatch.rule;
        bookBackPagesSet.add(passage.pageNumber);
        continue;
      }

      if (!activeFormat) continue;

      // Capture numbered question item: "1. ...", "2) ..."
      const qMatch = line.match(/^(\d{1,2})\s*[.)]\s+(.{6,})$/);
      if (!qMatch) continue;

      const qNum = qMatch[1];
      let fullQ = qMatch[2].trim();
      if (/^(?:page|table|fig|www\.|http)/i.test(fullQ)) continue;

      // Read continuation lines & options a/b/c/d or அ/ஆ/இ/ஈ until next numbered item or section header
      const capturedOpts: string[] = [];
      let j = i + 1;
      while (j < lines.length && j <= i + 8) {
        const nextLine = lines[j];
        if (/^\d{1,2}\s*[.)]\s+/.test(nextLine)) break;
        if (BOOK_BACK_SECTION_MARKERS.some((m) => m.pattern.test(nextLine))) break;
        if (ANSWER_KEY_HEADING_PATTERN.test(nextLine)) break;

        // Inline or multi-line options: a) ... b) ... c) ... d) ... or (a) ...
        const inlineOpts = nextLine.match(/(?:^|\s)[(]?(?:[a-d]|[அஆஇஈ])[).]\s*[^a-d\n]{1,60}/gi);
        if (/^[(\[]?(?:[a-d]|[அஆஇஈ])[).]\s+/i.test(nextLine) || (inlineOpts && inlineOpts.length >= 2)) {
          if (inlineOpts && inlineOpts.length >= 2) {
            for (const io of inlineOpts) {
              capturedOpts.push(io.replace(/^\s*[(]?(?:[a-d]|[அஆஇஈ])[).]\s*/i, '').trim());
            }
          } else {
            capturedOpts.push(nextLine.replace(/^[(\[]?(?:[a-d]|[அஆஇஈ])[).]\s*/i, '').trim());
          }
        } else if (fullQ.length < 320) {
          fullQ = `${fullQ} ${nextLine}`.replace(/\s+/g, ' ').trim();
        }
        j++;
      }
      i = j - 1;

      const normKey = normalizeText(fullQ).slice(0, 120);
      if (normKey.length < 8 || seenQuestions.has(normKey)) continue;
      seenQuestions.add(normKey);

      const printedAns =
        activeFormat === 'Choose the Correct Answer' || activeFormat === 'Fill in the Blanks'
          ? printedAnswerKeys.get(qNum) || null
          : null;

      extracted.push({
        id: `bb_p${passage.pageNumber}_${qNum}_${extracted.length + 1}`,
        format: activeFormat,
        questionNumber: qNum,
        originalQuestion: fullQ,
        ...(capturedOpts.length >= 2 ? { originalOptions: capturedOpts.slice(0, 4) } : {}),
        detectedAnswerKey: printedAns,
        needsAnswerVerification: !printedAns,
        sourcePage: passage.pageNumber,
        lessonTitle: params.lessonTitle,
        bookBackReference: `${params.lessonTitle} • PDF Page ${passage.pageNumber} • ${activeFormat} #${qNum}`,
        transformationRule: activeRule,
      });

      if (extracted.length >= 80) break;
    }
    if (extracted.length >= 80) break;
  }

  return {
    questions: extracted,
    bookBackPages: Array.from(bookBackPagesSet).sort((a, b) => a - b),
  };
}

/**
 * Performs comprehensive Samacheer Kalvi lesson analysis (Phases 2 & 3) and book-back extraction (Phase 4)
 * uniformly across ALL AI providers.
 */
export async function analyzeLessonIntelligence(params: {
  textbookContent: string;
  sourcePages?: number[];
  subject: string;
  standard: number;
  unitTitle: string;
  lessonTitle: string;
  selectedTopics?: string[];
  examGroup: string;
}): Promise<LessonIntelligenceAnalysis> {
  const passages = parsePdfPagePassages(params.textbookContent, params.sourcePages);
  const { questions: bookBackQuestions, bookBackPages } = extractBookBackQuestions({
    textbookContent: params.textbookContent,
    sourcePages: params.sourcePages,
    lessonTitle: params.lessonTitle,
  });

  let headingsCount = 0;
  let definitionsCount = 0;
  let lawsAndPrinciplesCount = 0;
  let formulasAndUnitsCount = 0;
  let examplesAndApplicationsCount = 0;
  let highlightsCount = 0;
  let tablesDetectedCount = 0;

  const candidateConcepts: Array<{
    concept: string;
    category: ImportantConceptItem['category'];
    excerpt: string;
    sourcePage: number;
    signals: string[];
    baseTextbookScore: number;
    baseLearningScore: number;
  }> = [];

  const seenConceptNorms = new Set<string>();
  const addConcept = (
    concept: string,
    category: ImportantConceptItem['category'],
    excerpt: string,
    sourcePage: number,
    signals: string[],
    baseTextbookScore: number,
    baseLearningScore: number
  ) => {
    const clean = concept.replace(/\s+/g, ' ').trim().slice(0, 110);
    const norm = normalizeText(clean);
    if (norm.length < 4 || seenConceptNorms.has(norm)) return;
    seenConceptNorms.add(norm);
    candidateConcepts.push({
      concept: clean,
      category,
      excerpt: excerpt.replace(/\s+/g, ' ').trim().slice(0, 260),
      sourcePage,
      signals,
      baseTextbookScore,
      baseLearningScore,
    });
  };

  for (const p of passages) {
    const lines = p.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 4 && !/\.indd\b/i.test(l));

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const nextSnippet = lines.slice(idx, Math.min(lines.length, idx + 2)).join(' ');

      if (/^\d+(?:\.\d+)+\s+[A-Za-z\u0B80-\u0BFF]/.test(line) && line.length <= 95) {
        headingsCount += 1;
        addConcept(line.replace(/^\d+(?:\.\d+)+\s+/, ''), 'Heading / Subtopic', nextSnippet, p.pageNumber, ['Syllabus Subheading'], 22, 16);
      }

      if (/\b(?:law of|newton|principle of|theorem|archimedes|pascal|boyle|ohm|faraday|joule|constitution|article\s+\d+)\b|விதி|தத்துவம்|சரத்து/i.test(line)) {
        lawsAndPrinciplesCount += 1;
        addConcept(line.slice(0, 90), 'Law / Principle', nextSnippet, p.pageNumber, ['Law / Principle', 'Analytical Potential'], 36, 23);
      }

      if (/\b(?:is defined as|means|refers to|known as|called as)\b|என்பது|எனப்படும்|வரையறை/i.test(line)) {
        definitionsCount += 1;
        addConcept(line.slice(0, 90), 'Definition', nextSnippet, p.pageNumber, ['Core Definition'], 33, 21);
      }

      if (/\b(?:si\s+unit|formula|equation|metre|kilogram|newton|joule|watt|pascal|volt|ampere|kelvin|mole|candela|m\/s|kg\s*m)\b|பன்னாட்டு\s+அலகு|சூத்திரம்/i.test(line)) {
        formulasAndUnitsCount += 1;
        addConcept(line.slice(0, 90), 'Formula / SI Unit', nextSnippet, p.pageNumber, ['Formula / SI Unit', 'Numerical Potential'], 35, 22);
      }

      if (/\b(?:do you know|points to remember|more to know|summary|note:|important)\b|உங்களுக்குத்\s*தெரியுமா|நினைவில்\s*கொள்க|தெரிந்து\s*தெளிவோம்|பாடச்\s*சுருக்கம்/i.test(line)) {
        highlightsCount += 1;
        addConcept(lines[idx + 1] || line, 'Fact / Highlight', lines.slice(idx, idx + 3).join(' '), p.pageNumber, ['Textbook Highlight / Summary'], 37, 20);
      }

      if (/\b(?:table|sl\.?\s*no|difference\s+between|comparison|distinguish)\b|அட்டவணை|வேறுபாடு/i.test(line)) {
        tablesDetectedCount += 1;
        addConcept(line.slice(0, 90), 'Comparison / Table', nextSnippet, p.pageNumber, ['Comparison / Table'], 31, 22);
      }

      if (/\b(?:example|solved problem|application|for instance)\b|எடுத்துக்காட்டு|பயன்பாடு/i.test(line)) {
        examplesAndApplicationsCount += 1;
        addConcept(line.slice(0, 90), 'Example / Application', nextSnippet, p.pageNumber, ['Application / Example'], 28, 21);
      }

      if (/\b(?:1[5-9]\d{2}|20[0-2]\d|BCE|CE|AD)\b/.test(line)) {
        addConcept(line.slice(0, 90), 'Date / Personality / Place', nextSnippet, p.pageNumber, ['Key Historical / Chronological Data'], 30, 17);
      }
    }
  }

  const pyqRows = await fetchMatchingPyqSnippets({
    subject: params.subject,
    lessonTitle: params.lessonTitle,
    headings: candidateConcepts.map((c) => c.concept).slice(0, 12),
  });

  const syllabusTopicTokens = new Set<string>([
    ...Array.from(tokenSet(params.lessonTitle)),
    ...(params.selectedTopics || []).flatMap((t) => Array.from(tokenSet(t))),
  ]);

  let pyqSignalsFound = 0;
  const importanceCounts: Record<ImportanceClassification, number> = {
    'VERY HIGH IMPORTANCE': 0,
    'HIGH IMPORTANCE': 0,
    'MODERATE IMPORTANCE': 0,
    'BASIC IMPORTANCE': 0,
  };

  const importantConcepts: ImportantConceptItem[] = candidateConcepts
    .slice(0, 45)
    .map((cand, index) => {
      const cTokens = tokenSet(`${cand.concept} ${cand.excerpt}`);
      let sylOverlap = 0;
      for (const t of cTokens) if (syllabusTopicTokens.has(t)) sylOverlap += 1;

      let pyqMatchedCount = 0;
      for (const pyq of pyqRows) {
        let shared = 0;
        for (const t of cTokens) if (pyq.tokens.has(t)) shared += 1;
        if (shared >= 2) pyqMatchedCount += 1;
      }
      if (pyqMatchedCount > 0) pyqSignalsFound += 1;

      const groupBoost =
        params.examGroup === 'group1' &&
        (cand.category === 'Law / Principle' || cand.category === 'Comparison / Table' || cand.category === 'Example / Application')
          ? 6
          : 3;

      const examRel = Math.min(
        35,
        16 + Math.min(10, sylOverlap * 3) + Math.min(8, pyqMatchedCount * 4) + groupBoost
      );
      const tbImp = Math.min(40, cand.baseTextbookScore);
      const lrnImp = Math.min(25, cand.baseLearningScore);
      const total = Math.min(100, tbImp + examRel + lrnImp);
      const cls = classifyImportance(total);

      const signals = [...cand.signals];
      if (sylOverlap > 0) signals.push(`Syllabus Alignment (${sylOverlap} terms)`);
      if (pyqMatchedCount > 0) signals.push(`PYQ Concept Match (${pyqMatchedCount} papers)`);

      return {
        id: `ic_${index + 1}`,
        concept: cand.concept,
        category: cand.category,
        excerpt: cand.excerpt,
        sourcePage: cand.sourcePage,
        scores: {
          textbookImportance: tbImp,
          examinationRelevance: examRel,
          learningImportance: lrnImp,
          totalImportanceScore: total,
        },
        importanceClassification: cls,
        signals,
        pyqMatchedCount,
      };
    })
    .sort((a, b) => b.scores.totalImportanceScore - a.scores.totalImportanceScore)
    .slice(0, 28);

  for (const ic of importantConcepts) {
    importanceCounts[ic.importanceClassification] += 1;
  }

  return {
    lessonTitle: params.lessonTitle,
    totalPagesAnalyzed: passages.length,
    pageRange: passages.map((p) => p.pageNumber),
    headingsCount,
    definitionsCount,
    lawsAndPrinciplesCount,
    formulasAndUnitsCount,
    examplesAndApplicationsCount,
    highlightsCount,
    tablesDetectedCount,
    pyqSignalsFound,
    importantConcepts,
    importanceCounts,
    bookBackQuestions,
    bookBackPages,
    intelligenceSummary: `Analyzed ${passages.length} lesson page(s): ${importantConcepts.length} ranked concepts (${importanceCounts['VERY HIGH IMPORTANCE']} Very High, ${importanceCounts['HIGH IMPORTANCE']} High) and ${bookBackQuestions.length} book-back exercise item(s) across ${bookBackPages.length} exercise page(s).`,
    disclaimer:
      'Importance classification reflects evidence-based curriculum, textbook emphasis, and historical PYQ alignment — never a guarantee of upcoming exam appearance.',
  };
}

/**
 * Phase 10: Shared 7-Dimension Weighted Quality Evaluation Framework (100% total).
 * Minimum acceptance score: 85/100 (configurable threshold, default 85).
 * Mandatory gates (factualVerified, answerVerified, duplicateFree, sourceTraceable)
 * can NEVER be bypassed by a high total score.
 */
export function evaluateMcqQualityWeighted(params: {
  question: string;
  options: string[];
  correctAnswerIdx: number;
  explanation: string;
  questionType: string;
  topic?: string;
  lessonTitle: string;
  sourcePage?: number | null;
  bookBackReference?: string | null;
  factualVerified: boolean;
  answerVerified: boolean;
  duplicateFree: boolean;
  sourceTraceable: boolean;
  minimumThreshold?: number;
}): WeightedQualityBreakdown {
  const threshold = Number.isFinite(params.minimumThreshold) ? Number(params.minimumThreshold) : 85;
  const q = String(params.question || '').trim();
  const exp = String(params.explanation || '').trim();
  const opts = Array.isArray(params.options) ? params.options.map((o) => String(o || '').trim()) : [];

  // 1. Textbook factual accuracy (max 25)
  const textbookFactualAccuracy = params.factualVerified ? 25 : 0;

  // 2. TNPSC syllabus relevance (max 20)
  const relTokens = tokenSet(`${params.lessonTitle} ${params.topic || ''}`);
  const qTokens = tokenSet(`${q} ${exp}`);
  let relHits = 0;
  for (const t of relTokens) if (qTokens.has(t)) relHits++;
  const tnpscSyllabusRelevance =
    relHits >= 2 || params.topic ? 20 : relHits === 1 ? 17 : 12;

  // 3. Conceptual and analytical quality (max 15)
  const isAnalyticalFormat = /assertion|statement|match|chronolog|analytical|application|numerical|cause|comparison|incorrect|multiple/i.test(
    params.questionType
  );
  const hasReasoningCue = /because|therefore|hence|since|due to|thus|ratio|force|law|principle|statement|assert|reason|ஏனெனில்|ஆகையால்|விதி|கூற்று/i.test(
    `${q} ${exp}`
  );
  const conceptualAnalyticalQuality =
    isAnalyticalFormat && hasReasoningCue
      ? 15
      : hasReasoningCue || q.length >= 60
      ? 14
      : q.length >= 35
      ? 12
      : 9;

  // 4. Answer and explanation accuracy (max 15)
  const answerExplanationAccuracy = !params.answerVerified
    ? 0
    : exp.length >= 100
    ? 15
    : exp.length >= 45
    ? 14
    : exp.length >= 25
    ? 11
    : 6;

  // 5. Question clarity and option quality (max 10)
  const uniqueOptCount = new Set(opts.map((o) => normalizeText(o)).filter(Boolean)).size;
  const allOptsSubstantive = opts.length === 4 && uniqueOptCount === 4 && opts.every((o) => o.length >= 1);
  const noTrivialOption = !opts.some((o) => /^(?:option\s*[a-d]|none|todo|tbd|n\/a)$/i.test(o));
  const questionClarityOptionQuality =
    allOptsSubstantive && noTrivialOption && (q.endsWith('?') || isAnalyticalFormat)
      ? 10
      : allOptsSubstantive
      ? 8
      : 4;

  // 6. Originality and uniqueness (max 10)
  const originalityUniqueness = !params.duplicateFree
    ? 0
    : params.bookBackReference
    ? 9
    : 10;

  // 7. Source traceability (max 5)
  const sourceTraceability =
    params.sourceTraceable && params.sourcePage && params.sourcePage > 0 ? 5 : params.sourceTraceable ? 4 : 0;

  const totalScore = Math.min(
    100,
    textbookFactualAccuracy +
      tnpscSyllabusRelevance +
      conceptualAnalyticalQuality +
      answerExplanationAccuracy +
      questionClarityOptionQuality +
      originalityUniqueness +
      sourceTraceability
  );

  const failureReasons: string[] = [];
  if (!params.factualVerified) failureReasons.push('Textbook factual verification failed');
  if (!params.answerVerified) failureReasons.push('Correct answer & explanation verification failed');
  if (!params.duplicateFree) failureReasons.push('Duplicate or reverse question detected');
  if (!params.sourceTraceable) failureReasons.push('Textbook source/page traceability missing');
  if (totalScore < threshold) {
    failureReasons.push(`Weighted quality score ${totalScore}/100 below minimum threshold ${threshold}/100`);
  }

  const mandatoryOk =
    params.factualVerified &&
    params.answerVerified &&
    params.duplicateFree &&
    params.sourceTraceable;

  return {
    textbookFactualAccuracy,
    tnpscSyllabusRelevance,
    conceptualAnalyticalQuality,
    answerExplanationAccuracy,
    questionClarityOptionQuality,
    originalityUniqueness,
    sourceTraceability,
    totalScore,
    minimumThreshold: threshold,
    passedQualityGate: totalScore >= threshold,
    mandatoryChecks: {
      factualVerified: params.factualVerified,
      answerVerified: params.answerVerified,
      duplicateFree: params.duplicateFree,
      sourceTraceable: params.sourceTraceable,
    },
    overallPassed: mandatoryOk && totalScore >= threshold,
    failureReasons,
  };
}

/**
 * Selects a compact, structured summary of top Important Concepts & Book-Back Exercises
 * to embed inside the shared Skill prompt regardless of which AI provider executes.
 */
export function buildSharedSkillIntelligenceBlock(
  analysis: LessonIntelligenceAnalysis,
  batchNumber: number,
  language: 'tamil' | 'english'
): string {
  const isTamil = language === 'tamil';
  const conceptPool = analysis.importantConcepts;
  const bbPool = analysis.bookBackQuestions;

  // Rotate Important Concepts and Book-Back references cleanly across batches
  const conceptSlice: ImportantConceptItem[] = [];
  if (conceptPool.length > 0) {
    const start = ((batchNumber - 1) * 5) % conceptPool.length;
    for (let i = 0; i < Math.min(8, conceptPool.length); i++) {
      conceptSlice.push(conceptPool[(start + i) % conceptPool.length]);
    }
  }

  const bbSlice: ExtractedBookBackQuestion[] = [];
  if (bbPool.length > 0) {
    const start = ((batchNumber - 1) * 3) % bbPool.length;
    for (let i = 0; i < Math.min(5, bbPool.length); i++) {
      bbSlice.push(bbPool[(start + i) % bbPool.length]);
    }
  }

  const conceptText =
    conceptSlice.length > 0
      ? conceptSlice
          .map(
            (c, i) =>
              `${i + 1}. [${c.importanceClassification} • ${c.category} • Page ${c.sourcePage}] ${c.concept}`
          )
          .join('\n')
      : isTamil
      ? 'அனைத்து பாடநூல் கருத்துகளையும் சமமாக உள்ளடக்கவும்.'
      : 'Cover all core definitions, laws, formulas, examples, and applications evenly.';

  const bbText =
    bbSlice.length > 0
      ? bbSlice
          .map(
            (b) =>
              `- [${b.format} #${b.questionNumber}, Page ${b.sourcePage}] "${b.originalQuestion.slice(0, 140)}"${b.detectedAnswerKey ? ` [Key: ${b.detectedAnswerKey}]` : ''} | Rule: ${b.transformationRule}`
          )
          .join('\n')
      : isTamil
      ? 'இந்தப் பகுதிக்கான பாடப் பின்பகுதி வினாக்கள் தனியாக இல்லை; பாடநூல் கருத்துகளிலிருந்து TNPSC தர வினாக்களை உருவாக்கவும்.'
      : 'No dedicated book-back items in this slice; focus on high-importance textbook concepts.';

  return `IMPORTANT CONCEPT INTELLIGENCE (${analysis.importantConcepts.length} ranked concepts — allocate proportionally by importance, NO single-concept repetition):
${conceptText}

EXTRACTED BOOK-BACK EXERCISES (${analysis.bookBackQuestions.length} total found on pages [${analysis.bookBackPages.join(', ') || 'inline'}]):
${bbText}
BOOK-BACK TRANSFORMATION & QUESTION-FIRST RULE:
- Combine ALL source categories: Lesson Content, Book-Back Exercises, In-Text Questions (Think & Answer / Do You Know / Activity), Tables/Diagrams/Maps/Captions, Examples, and Important Concepts.
- Read exercise answers ONLY to verify textbook facts. NEVER convert an answer directly into a question and NEVER reverse an exercise Q<->A pair.
- Follow QUESTION-FIRST sequence strictly: Source Material -> Concept Identification -> Question Construction -> 4 Options -> Answer Verification -> Detailed Explanation (>60 chars) -> Quality Gate (>=85).`;
}
