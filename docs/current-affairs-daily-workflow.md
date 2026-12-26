# TNPSC Daily Current Affairs workflow

Always use the saved master prompt in
`docs/current-affairs-master-prompt.md` (also saved for Muse at
`~/workspace/tnpsc/current-affairs-master-prompt.md`) for every daily
Current Affairs generation.

## Product behaviour

- Student route: `/current-affairs`
- Admin route: `/admin/current-affairs`
- The current date is calculated in `Asia/Kolkata`. At midnight IST, the student
  “today” view rolls to the new date automatically.
- Every published date remains stored permanently in the archive.
- Today and the previous six calendar days are free.
- Older archive dates and full month compilations require the existing
  `mcq_practice` entitlement, which is included in MCQ Practice and Test Batch.
- If today’s set is not published yet, students see the latest published date
  with a notice instead of a blank page.
- Notes mode shows the headline, short note and source. Quiz mode is
  question-only: it shows the standalone question and options without the
  headline, note paragraph or source until after submission.

## TNPSC topics and daily target

Prepare 15 verified facts/MCQs per day:

| Topic key | Target |
| --- | ---: |
| `tamil-nadu-government-schemes` | 3 |
| `tamil-nadu-culture-heritage` | 2 |
| `indian-polity-governance` | 2 |
| `indian-economy-budget` | 2 |
| `science-technology-space` | 2 |
| `environment-geography-climate` | 1 |
| `history-culture-awards` | 1 |
| `sports-persons-appointments` | 1 |
| `reports-indices-international` | 1 |
| `tnpsc-exam-updates` | As needed |

## Source rules

Prefer primary/official sources: TNPSC, Government of Tamil Nadu, PIB,
Union ministries, RBI, ISRO, Election Commission, Supreme Court/High Court,
Gazette notifications, and the organisation that issued a report or award.
Every item must carry `sourceName` and a direct `sourceUrl`. Do not copy news
article text; write an original short note, MCQ and explanation from the fact.
Notes must follow Moonzoro's PDF reference pattern in the master prompt: a
7-pillar TNPSC analysis for every topic, followed by a Prelims Strategy Tip.
Schemes use Administrative Profile, Core Objectives, Eligibility &
Provisions, Financial & Technical Specs, Cultural & Syllabus Link, Historical
& Constitutional Roots and Mains Angle. Other topics use the adapted
Event/Administrative Profile, Core Facts & Objective, Coverage & Key
Provisions, Financial/Technical/Statistical Specs, Cultural & Syllabus Link,
Historical/Constitutional/Policy Roots and Mains Angle. Omit unsupported
details instead of inventing them. Store and display every note as separate
bullet points, one labelled pillar per line — never as one paragraph.

## Question quality rules

- Generate standard, TNPSC-pattern questions of good quality. Each question
  must stand alone and be answerable without reading the note paragraph.
- Do not create paragraph-based, passage-based or “according to the above
  note” questions for the daily quiz.
- Ask one clear, exam-relevant fact per question. Avoid trivial wording,
  ambiguous options, negative traps and options that are obviously unrelated.
- Keep all four options plausible and in the same category/unit where
  applicable. Balance correct-answer positions across A/B/C/D.
- The explanation should briefly confirm the fact after submission; it should
  not be needed to understand the question.

## Daily publishing steps

1. Research the current India date and verify each fact against its source.
2. Create a JSON array using the item format below.
3. Open Admin → Current Affairs. Today is selected automatically.
4. Bulk-import the JSON for that exact date.
5. Check topic coverage, answers, explanations and source links.
6. Publish the date.
7. Open Student Dashboard → Current Affairs and verify today, archive and quiz.

Re-importing the same headline/question for the same date updates the existing
item instead of creating a duplicate.

## JSON item format

```json
[
  {
    "topicKey": "tamil-nadu-government-schemes",
    "headline": "Short factual headline",
    "note": "Original 2-4 line TNPSC-focused note.",
    "questionText": "TNPSC-pattern MCQ question?",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "correctAnswer": 0,
    "explanation": "Why the correct answer is correct.",
    "sourceName": "Government of Tamil Nadu",
    "sourceUrl": "https://example.gov.in/direct-source",
    "eventDate": "2026-12-26",
    "difficulty": "Medium"
  }
]
```

Content is stored in English. Tamil presentation should use the website’s
translator flow, consistent with the current question-bank workflow.
