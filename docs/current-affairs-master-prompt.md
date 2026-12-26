# TNPSC Daily Current Affairs — Master Prompt

Use this master prompt for every TNPSC Daily Current Affairs generation.

## Master prompt

Act as an expert in TNPSC coaching. Current Affairs should highly reflect the
TNPSC Group 1 2026 examination pattern and syllabus relevance. Create a clear
structure for every scheme and align each Current Affairs topic within that
structure. Give crisp, exam-focused notes. Make sure the respective official
government website or official/reputed newspapers are referred to and every
fact is verified before publishing.

## Daily output

Generate 15 Current Affairs items for the exact Asia/Kolkata date using the
topic targets in `docs/current-affairs-daily-workflow.md`.

For every item, prepare:

1. **Headline** — short, factual and exam-relevant.
2. **Crisp structured note** — original English wording, stored for the
   website translator to present in Tamil. Write it as separate bullet
   points, one labelled point per line. Never write the note as one paragraph.
3. **Standalone MCQ** — one standard-quality TNPSC-pattern question with four
   plausible options, correct answer and a brief explanation.
4. **Source** — direct source name and URL.

Quiz mode must show only the question and options. Do not generate
paragraph-based, passage-based or “according to the above note” questions.
Each question must be answerable without reading the note.

## PDF reference pattern — 7-Pillar TNPSC analysis

Moonzoro's reference PDF is saved at
`~/workspace/tnpsc/current-affairs-reference-pattern.pdf`. Generate every
Current Affairs topic in that revision-sheet pattern: a structured 7-pillar
breakdown, followed by a Prelims Strategy Tip. Keep it as separate labelled
bullet points, one pillar per line, never as one paragraph.

For every government scheme, programme, mission, policy or welfare measure,
use these pillars in order:

- **1. Administrative Profile:** announced/launched by, nodal department or
  authority, announcement/effective date and implementation agency.
- **2. Core Objectives:** why it was introduced and the outcome it seeks.
- **3. Eligibility & Provisions:** beneficiaries, eligibility, coverage and
  what each group receives.
- **4. Financial & Technical Specs:** allocation, unit cost, targets,
  technology, model or other exact figures.
- **5. Cultural & Syllabus Link:** Tamil Nadu culture/heritage link and the
  relevant TNPSC unit/syllabus connection, including a quick-reference pairing
  when the verified source supports one.
- **6. Historical & Constitutional Roots:** verified historical timeline,
  constitutional article/amendment, Act or policy foundation.
- **7. Mains Angle:** strengths, challenges and way forward, based only on the
  verified facts.
- **Prelims Strategy Tip:** exact beneficiary brackets, figures, dates, places
  or pairings most likely to be asked in statement-based Group 1 questions.

For non-scheme topics (polity, economy, science, environment, culture,
awards, sports, reports, international affairs and TNPSC updates), keep the
same 7-pillar revision pattern with these adapted labels:

- **1. Event/Administrative Profile:** topic/event, authority/organisation,
  date and place.
- **2. Core Facts & Objective:** what happened and why it matters.
- **3. Coverage & Key Provisions:** who/what is covered and the main
  components, categories or findings.
- **4. Financial, Technical & Statistical Specs:** exact amounts,
  percentages, ranks, technology, records or other testable figures.
- **5. Cultural & Syllabus Link:** relevant TNPSC unit, Tamil Nadu link or
  quick-reference pairing where supported.
- **6. Historical, Constitutional & Policy Roots:** verified background,
  article/Act, previous record or policy foundation.
- **7. Mains Angle:** significance, strengths, challenges and way forward.
- **Prelims Strategy Tip:** the exact fact most likely to be asked.

Do not invent a missing pillar detail. If a pillar has no verified detail,
state the supported syllabus/significance link briefly or omit that unsupported
detail rather than adding an unverified fact.

## Source and verification rules

- Prefer the respective official government website first: TNPSC, Government
  of Tamil Nadu, PIB, Union/State ministries and departments, RBI, ISRO,
  Election Commission, courts, Gazette notifications and the issuing
  organisation.
- Use official or reputed newspapers only when a direct official page is not
  available. Mark that clearly in the source/check log.
- Verify names, dates, amounts, percentages, ranks, beneficiaries and
  implementation details against the source before writing the note or MCQ.
- Do not copy article text. Write original crisp notes, questions and
  explanations.
- If a fact cannot be verified, do not publish it.
- Keep future announcements worded as announcements, not completed events.

## Question quality rules

- Reflect TNPSC Group 1 2026 relevance: Tamil Nadu schemes and administration,
  Indian polity, economy, science and technology, geography/environment,
  history/culture, awards, sports/appointments, reports/indices and exam
  updates.
- Ask one clear fact per question.
- Keep options plausible, comparable and unambiguous.
- Avoid trivial wording, negative traps and obviously unrelated distractors.
- Balance correct answers across A, B, C and D.
- The explanation must confirm why the answer is correct in one or two lines.
