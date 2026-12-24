import dotenv from 'dotenv';
import path from 'path';
import pool from '../db';
import {
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
  extractAndReadTextbookLesson,
  type ResolverInput,
} from '../services/aiWorkflowTextbookResolver';
import { getMappedTextbookSubjects } from '../services/mcqCascadeService';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

async function runBaselineAudit() {
  console.log('================================================================');
  console.log('BASELINE STAGE 2-6 AUDIT (BEFORE FIXES)');
  console.log('================================================================');

  // --- STAGE 2 AUDIT: Syllabus Parser & DB Syllabus Integrity ---
  console.log('\n--- [STAGE 2] SYLLABUS INTEGRITY AUDIT ---');
  for (const examId of ['group1', 'group2', 'group2a', 'group4']) {
    const unitMismatch = await pool.query(
      `SELECT su.id, su.exam_id, su.subject_id, su.unit_number, su.unit_code, su.title, su.subject_name
       FROM syllabus_units su
       WHERE su.exam_id = $1
         AND (
           (su.subject_id IN ('general-studies', $1 || '-general-studies') AND su.unit_number = 1 AND LOWER(su.title) LIKE '%aptitude%')
           OR (su.subject_id IN ('general-studies', $1 || '-general-studies') AND su.unit_number = 1 AND LOWER(su.title) LIKE '%grammar%')
         )`,
      [examId]
    );
    const dupes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM (
         SELECT subject_id, standard_number, LOWER(TRIM(title))
         FROM syllabus_lessons WHERE exam_id = $1 AND is_active = true
         GROUP BY subject_id, standard_number, LOWER(TRIM(title)) HAVING COUNT(*) > 1
       ) x`,
      [examId]
    );
    const badText = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM syllabus_units WHERE exam_id = $1 AND (subject_name ~ 'பமொழி|பொல்ல|கலல|பதொ|ொி')`,
      [examId]
    );
    console.log(
      `[${examId.toUpperCase()}] unit-subject-mismatches=${unitMismatch.rows.length}, dup-lessons=${dupes.rows[0].cnt}, corrupted-tamil-units=${badText.rows[0].cnt}`
    );
    if (unitMismatch.rows.length > 0) {
      console.log('   Mismatched units:', unitMismatch.rows.map(r => `${r.id}: u${r.unit_number} subj=${r.subject_id} title="${r.title}"`));
    }
  }

  // --- STAGE 3 AUDIT: Textbook Lookup ---
  console.log('\n--- [STAGE 3] TEXTBOOK LOOKUP BASELINE ---');
  const stage3Cases: Array<{ name: string; input: ResolverInput; expectedSubjectRegex: RegExp; expectedStd: number }> = [
    {
      name: 'TC1: Law of Motion and Movement (Std 10 General Studies Unit 1)',
      input: {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 10,
        unitId: 1,
        unitTitle: 'General Science',
        lessonTitle: 'Law of Motion and Movement',
        language: 'english',
      },
      expectedSubjectRegex: /^(Science|Physics)$/i,
      expectedStd: 10,
    },
    {
      name: 'TC1b: Law of Motion and Movement (Subject=Science directly, Std 10)',
      input: {
        category: 'group4',
        examGroupId: 'group4',
        subjectId: 'general-studies',
        subject: 'Science',
        standard: 10,
        unitId: 1,
        unitTitle: 'General Science',
        lessonTitle: 'Law of Motion and Movement',
        language: 'english',
      },
      expectedSubjectRegex: /^(Science|Physics)$/i,
      expectedStd: 10,
    },
    {
      name: 'TC1c: Optics & Acoustics (Science topic NOT in hardcoded keywords, Unit 2 passed accidentally)',
      input: {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 10,
        unitId: 1,
        unitTitle: 'General Science',
        lessonTitle: 'Optics and Thermal Physics',
        language: 'english',
      },
      expectedSubjectRegex: /^(Science|Physics)$/i,
      expectedStd: 10,
    },
    {
      name: 'TC2: Social Science Topic (Std 10 Geography - India Location Relief Drainage)',
      input: {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 10,
        unitId: 2,
        unitTitle: 'Geography of India',
        lessonTitle: 'India: Location, Relief and Drainage',
        language: 'english',
      },
      expectedSubjectRegex: /^(Social Science|Geography)$/i,
      expectedStd: 10,
    },
    {
      name: 'TC3: Measurements and SI Units (Std 6 General Studies Unit 1)',
      input: {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 6,
        unitId: 1,
        unitTitle: 'General Science',
        lessonTitle: 'Measurements and SI Units',
        language: 'english',
      },
      expectedSubjectRegex: /^Science$/i,
      expectedStd: 6,
    },
    {
      name: 'TC4: Std 7 Science Tamil Medium (Test medium vs filename bug)',
      input: {
        category: 'group1',
        examGroupId: 'group1',
        subjectId: 'general-studies',
        subject: 'General Studies',
        standard: 7,
        unitId: 1,
        unitTitle: 'General Science',
        lessonTitle: 'Measurement',
        language: 'english',
      },
      expectedSubjectRegex: /^Science$/i,
      expectedStd: 7,
    },
  ];

  for (const tc of stage3Cases) {
    try {
      const tb = await lookupTextbookInManagement(tc.input);
      const subjectOk = tc.expectedSubjectRegex.test(tb.subject) && !/social/i.test(tc.input.lessonTitle) ? tc.expectedSubjectRegex.test(tb.subject) : tc.expectedSubjectRegex.test(tb.subject);
      const bookMediumMismatch =
        tb.medium.toLowerCase() === 'english' &&
        /\btamil\b/i.test(tb.bookName) &&
        !/tamil nadu/i.test(tb.bookName) &&
        !/tamil/i.test(tb.subject);
      console.log(
        `[${subjectOk && !bookMediumMismatch ? 'PASS' : 'FAIL'}] ${tc.name}\n` +
          `   -> Selected TB#${tb.textbookId}: "${tb.bookName}" | subj=${tb.subject} | std=${tb.standard} | medium=${tb.medium} | mappedSubjects=${JSON.stringify(tb.mappedSubjects)} | contentRows=${tb.contentRows}` +
          (bookMediumMismatch ? ' | BUG: medium=English on Tamil-medium file!' : '')
      );
    } catch (err: any) {
      console.log(`[ERROR] ${tc.name} -> ${err.message}`);
    }
  }

  // --- STAGE 4 & STAGE 5 AUDIT ---
  console.log('\n--- [STAGE 4 & STAGE 5] SYLLABUS + LESSON MAPPING BASELINE ---');
  const stage45Cases: ResolverInput[] = [
    {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 10,
      unitId: 1,
      lessonTitle: 'Laws of Motion and Momentum',
      language: 'english',
    },
    {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 6,
      unitId: 1,
      lessonTitle: 'Forces and Motion',
      language: 'english',
    },
    {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 6,
      unitId: 1,
      lessonTitle: 'Measurements and SI Units',
      language: 'english',
    },
    {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 10,
      unitId: 2,
      lessonTitle: 'India: Location, Relief and Drainage',
      language: 'english',
    },
  ];

  for (const inp of stage45Cases) {
    try {
      const tb = await lookupTextbookInManagement(inp);
      const sylMap = await resolveAiSyllabusMapping(inp, tb);
      console.log(
        `[Stage 4] "${inp.lessonTitle}" -> TB#${tb.textbookId}(${tb.subject}) | mappedTextbookId=${sylMap.mappedTextbookId} | dbUnit=${sylMap.unitTitle} | dbLessonId=${sylMap.lessonId} | pages=${sylMap.sourcePageStart}-${sylMap.sourcePageEnd} | topics=${sylMap.topics.length}`
      );
      const lesMap = await resolveLessonMapping(inp, tb, sylMap);
      console.log(
        `[Stage 5] "${inp.lessonTitle}" -> TB#${lesMap.textbookId} | pages=${JSON.stringify(lesMap.matchedPageNumbers)} | method=${lesMap.verificationMethod} | verified=${lesMap.verified} | needsExt=${lesMap.requiresAutoExtraction}`
      );
      if (lesMap.matchedPageNumbers.length > 0 && lesMap.textbookId) {
        const sample = await pool.query(
          `SELECT page_number, unit_id, lesson_title, LEFT(content, 120) AS snippet
           FROM textbook_content
           WHERE textbook_id = $1 AND page_number = ANY($2::int[])
           ORDER BY page_number ASC LIMIT 3`,
          [lesMap.textbookId, lesMap.matchedPageNumbers]
        );
        console.log('   Sample extracted page titles:', sample.rows.map(r => `p${r.page_number}(u${r.unit_id}):"${r.lesson_title}"`).join(', '));
      }
    } catch (err: any) {
      console.log(`[ERROR Stage 4/5] "${inp.lessonTitle}" -> ${err.message}`);
    }
  }

  await pool.end();
}

runBaselineAudit().catch(err => {
  console.error('Audit script error:', err);
  process.exit(1);
});
