/**
 * Permanent skill definition: TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL
 * Loaded automatically by MCQ generation flows (Nemotron / Elite engine).
 */
export const ULTIMATE_TEXTBOOK_MCQ_SKILL_ID = 'TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL';
export const ULTIMATE_TEXTBOOK_MCQ_SKILL_NAME = 'TNPSC Ultimate Textbook Intelligence & MCQ Generation Skill';
export const ULTIMATE_TEXTBOOK_MCQ_SKILL_VERSION = '1.0.0-nemotron';

export const ULTIMATE_TEXTBOOK_MCQ_SKILL_RULES = `SKILL: ${ULTIMATE_TEXTBOOK_MCQ_SKILL_NAME} (${ULTIMATE_TEXTBOOK_MCQ_SKILL_ID} v${ULTIMATE_TEXTBOOK_MCQ_SKILL_VERSION})
MANDATORY RULES (apply to every generated MCQ):
- EXACT COUNT: generate exactly the requested count (min 1, max 100). Never more/fewer. Complete only when accepted_unique_count == requested_count.
- QUESTION-FIRST ONLY: SOURCE MATERIAL -> CONCEPT IDENTIFICATION -> QUESTION CONSTRUCTION -> 4 OPTIONS -> ANSWER VERIFICATION -> EXPLANATION -> QUALITY VALIDATION. NEVER answer->question. NEVER reverse/copy a textbook answer into a question. NEVER expose the answer in the question stem.
- FULL TEXTBOOK COVERAGE: use lesson paragraphs, definitions, facts, events, dates, names, places, principles, examples, tables, diagram captions, in-text questions, and ALL book-back exercise types (choose/fill/match/TF/one-word/short/long/think/activity/lesson-end). Use exercises as concept sources only; do not copy or superficially reword.
- SYLLABUS HIERARCHY: EXAM > SUBJECT > STANDARD > TERM > VOLUME > UNIT > LESSON > TOPIC > SOURCE MATERIAL > MCQ. Never mix unrelated standard/subject/unit/lesson/edition.
- TNPSC QUALITY: exam-standard (not school-level, not guessable, not artificially confusing). Difficulty target Moderate 20% / Advanced 50% / Expert 30% (map to Easy/Medium/Hard). Use appropriate formats: conceptual, statement/multi-statement, match, assertion-reason, chronological, classification, cause-effect, comparison, application/analytical.
- MCQ FORMAT: clear question + A-D plausible same-category options + exactly one correct answer + detailed explanation (>60 chars: why correct and why others wrong) + difficulty + questionType + topic + source metadata (textbook, standard, subject, term, volume, unit, lesson, sourcePage, sourceContentCategory). Never fabricate page numbers.
- ZERO DUPLICATES: reject exact/near/semantic/reverse/rephrased/same-concept-superficial/cross-batch/existing-QB duplicates; replace with a different concept.
- INDEPENDENT VERIFICATION: accept only score >= 85 and no critical factual/structural error; reject wrong/ambiguous/unsupported/duplicate/incomplete/missing-explanation/invalid-options/out-of-syllabus.
- STAGING ONLY: never auto-publish; preserve source refs, verification score, rejection reasons, generation batch/task IDs.`;

export function applyUltimateTextbookMcqSkill(systemPrompt: string): string {
  const base = String(systemPrompt || '').trim();
  if (base.includes(ULTIMATE_TEXTBOOK_MCQ_SKILL_ID)) return base;
  return `${ULTIMATE_TEXTBOOK_MCQ_SKILL_RULES}\n\n${base}`.trim();
}
