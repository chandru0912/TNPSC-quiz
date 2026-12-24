# TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL

Version: 1.0.0-nemotron  
Primary model: NVIDIA Nemotron 3 Ultra (`nemotron`)  
Scope: TNPSC Group 1 / 2 / 2A / 4, Samacheer Kalvi Standards 6-12 (General Studies, General Tamil, General English, Aptitude, Mental Ability)

## Purpose
Read the selected Samacheer Kalvi textbook end-to-end (lesson content + book-back/in-text exercises, examples, tables, diagrams/captions, facts) and generate TNPSC-standard MCQs with strict source traceability, exact requested count, and zero duplicates.

## Mandatory rules
1. **Exact count (hard constraint):** generate exactly the requested count. Min 1, max 100. Never return more/fewer. Task is COMPLETE only when `accepted_unique_count == requested_count`.
2. **Question-first only:** SOURCE MATERIAL -> CONCEPT IDENTIFICATION -> QUESTION CONSTRUCTION -> 4 OPTIONS -> ANSWER VERIFICATION -> EXPLANATION -> QUALITY VALIDATION. Never ANSWER->QUESTION. Never expose the answer in the question. Never convert/reverse a textbook answer into a question.
3. **Source coverage:** use lesson paragraphs, definitions/facts/events/dates/names/places, principles, examples, tables, diagram captions, in-text questions, and ALL book-back exercise types (choose/fill/match/TF/one-word/short/long/think/activity/lesson-end). Use exercises as concept sources; do not copy or superficially reword them.
4. **Syllabus hierarchy (strict):** EXAM -> SUBJECT -> STANDARD -> TERM -> VOLUME -> UNIT -> LESSON -> TOPIC -> SOURCE MATERIAL -> MCQ. Never mix unrelated standard/subject/unit/lesson/edition.
5. **Quality:** TNPSC exam standard (not school-level, not guessable, not artificially confusing). Difficulty target: Moderate 20% / Advanced 50% / Expert 30% (mapped to Easy/Medium/Hard internally). Formats only when appropriate: conceptual, statement/multi-statement, match, assertion-reason, chronological, classification, cause-effect, comparison, application/analytical.
6. **MCQ format:** question + options A-D + exactly one correct answer + detailed explanation (>60 chars, why correct and why others wrong) + difficulty + questionType + topic + source metadata (textbook, standard, subject, medium, term, volume, unit, lesson, source page, source content category). No placeholder/fabricated page numbers.
7. **Dedup (mandatory):** reject exact, near-duplicate, semantic, reverse, rephrased, same-concept-superficial, cross-batch, and existing-QB duplicates. Use normalized + semantic + concept/fact fingerprint comparison. Replace rejected items with a different concept.
8. **Independent verification:** every question scored 0-100; accept only >=85 and no critical factual/structural error. Reject wrong/ambiguous/unsupported/duplicate/incomplete/missing-explanation/invalid-options/out-of-syllabus.
9. **Batching & reliability:** default batch size 10 (bounded). Preserve accepted questions across retries; retry only failed/missing slots; idempotent staging; no infinite retries; report incomplete with reason if unrecoverable.
10. **Persistence:** save valid questions to staging only; admin approval required before publish. Keep source refs, verification score, rejection reasons, generation task/batch IDs.

## Output JSON object (per batch)
```json
{"questions":[{"question":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"correctAnswer":"A","explanation":"...","difficulty":"Medium","questionType":"Conceptual Understanding","topic":"...","sourcePage":12,"sourceContentCategory":"book_back_exercise|lesson_content|in_text_question|table|diagram|example|activity","bookBackReference":"... or null","syllabusReference":"Std X > Subject > Unit > Lesson"}]}
```
Return ONLY valid JSON. No markdown fences, no `<think>`, no commentary.
