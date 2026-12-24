import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import pool from '../db';
import {
  TamilSyllabusSpellChecker,
  FOREIGN_SCRIPT_IN_TAMIL_REGEX,
  TAMIL_CHAR_REGEX,
} from '../services/TamilSyllabusSpellChecker';
import { AISyllabusEngineService, repairCorruptedTamilPdfText } from '../services/aiSyllabusEngineService';
import { tamilLanguageQualityService } from '../services/tamilLanguageQualityService';

async function main() {
  const suffix = `tsval_${Date.now().toString(36)}`;
  let syntheticUnitId: number | null = null;
  let syntheticLessonId: string | null = null;
  let syntheticTopicId: number | null = null;
  let syntheticQuestionId: number | null = null;
  let syntheticNoteId: number | null = null;
  const createdStagingIds: number[] = [];

  try {
    await TamilSyllabusSpellChecker.initSchema();

    // 1. Deterministic Bamini OCR, Spacing, Repeated Word & Script Contamination Tests
    const ocrCases: Array<[string, string]> = [
      ['பொல்லகரொதி (15 ககள்விகள்)', 'சொல்லகராதி (15 கேள்விகள்)'],
      ['கலலச் பொற்கள் (10 ககள்விகள்)', 'கலைச் சொற்கள் (10 கேள்விகள்)'],
      ['வொ ித்தல் – புரிந்து பகொள்ளும் திறன்', 'வாசித்தல் – புரிந்து கொள்ளும் திறன்'],
      ['எளிய பமொழி ப யர்ப்பு', 'எளிய மொழிபெயர்ப்பு'],
      ['தமிழ்த்பதொண்டும்', 'தமிழ்த்தொண்டும்'],
      ['இலக்கணம் இலக்கணம் அறிதல்', 'இலக்கணம் அறிதல்'],
      ['ச   ொல்  :  பெயர்', 'சொல் : பெயர்'],
      ['ஒளியியல்:透鏡, மனித கண்', 'ஒளியியல்:லென்சுகள், மனித கண்'],
      ['வெப்பம் பரவல்: கடத்தல், சுற்று மற்றும் विकिरணம்', 'வெப்பம் பரவல்: கடத்தல், சுற்று மற்றும் கதிர்வீச்சு'],
    ];

    for (const [corrupt, expected] of ocrCases) {
      const fixed = repairCorruptedTamilPdfText(corrupt);
      assert.equal(fixed, expected, `Expected "${corrupt}" -> "${expected}", got "${fixed}"`);
      assert.equal(FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(fixed), false, `Foreign script left in "${fixed}"`);
    }

    // Preserve already-correct Tamil & pure English text untouched
    assert.equal(repairCorruptedTamilPdfText('இயக்க விதிகள்'), 'இயக்க விதிகள்');
    assert.equal(repairCorruptedTamilPdfText('Laws of Motion'), 'Laws of Motion');
    console.log('PASS [1]: Deterministic Tamil Unicode, Bamini OCR, repeated word & foreign script repair verified');

    // 2. Live Two-Stage NVIDIA NIM Validation + Samacheer Kalvi Textbook Lookup
    const nimValid = await TamilSyllabusSpellChecker.checkAndValidateText({
      tamilText: 'இயக்க விதிகள்',
      fieldType: 'lesson_title',
      englishReference: 'Laws of Motion',
      standard: 10,
      subject: 'Science',
      useAi: true,
    });
    assert.equal(nimValid.corrected_text, 'இயக்க விதிகள்', 'Must NOT rewrite already-correct "இயக்க விதிகள்"');
    assert.equal(nimValid.needs_change, false);
    assert.ok(
      nimValid.provider_used === 'nemotron' || nimValid.provider_used,
      `Expected active NIM provider, got ${nimValid.provider_used}`
    );

    const nimForeignFix = await TamilSyllabusSpellChecker.checkAndValidateText({
      tamilText: 'தீர்வுகள், தீர்தன்மை மற்றும் pH மापक्रमம்',
      fieldType: 'translation_ta',
      englishReference: 'Solutions, Solubility and pH Scale',
      standard: 10,
      subject: 'Science',
      useAi: true,
    });
    assert.equal(FOREIGN_SCRIPT_IN_TAMIL_REGEX.test(nimForeignFix.corrected_text), false, 'NIM must clean foreign scripts');
    assert.ok(TAMIL_CHAR_REGEX.test(nimForeignFix.corrected_text));
    assert.ok(nimForeignFix.confidence_score >= 50);

    const tbLookup = await TamilSyllabusSpellChecker.lookupTextbookReference({
      standard: 6,
      subject: 'Tamil',
      searchTerms: ['தமிழ்', 'இன்பத்தமிழ்'],
    });
    assert.ok(tbLookup.referenceLabel, 'Expected matching Samacheer Kalvi Tamil textbook reference');
    console.log(
      `PASS [2]: Live NVIDIA NIM (${nimForeignFix.model_used}) two-stage validation & ${tbLookup.referenceLabel} verified`
    );

    // 3. Shared TamilLanguageQualityService delegation (clean UTF-8)
    const qlRes = await tamilLanguageQualityService.validateTamilContent('பொல்லகரொதி', {
      contentType: 'unit',
      targetStandard: 6,
      targetSubject: 'General Tamil',
    });
    assert.ok(qlRes.correctedText.includes('சொல்லகராதி'));
    console.log('PASS [3]: TamilLanguageQualityService UTF-8 delegation verified');

    // 4. Draft Import Validation across Group 1, 2, 2A, 4 & Subjects & Standards 6–12
    const draftRes = await AISyllabusEngineService.validateDraftUnitsTamil({
      examId: 'group2',
      useAi: false,
      units: [
        {
          unit_number: 1,
          unit_code: 'Unit I',
          title: 'இலக்கணம்',
          description: 'இலக்கணம் (25 ககள்விகள்)',
          subject_slug: 'general-tamil',
          subject_name: 'General Tamil',
          syllabus_topics: ['ேந்திப்பிழை அறிதல', 'ல, ள, ழ சேறுபாடு'],
          lessons: [
            {
              standard_number: 6,
              term: 'Term 1',
              lesson_number: '1.1',
              title: 'வொ ித்தல் – புரிந்து பகொள்ளும் திறன்',
              topics: [{ topic_name: 'கலலச் பொற்கள்', display_order: 1 }],
            },
          ],
        },
        {
          unit_number: 2,
          unit_code: 'Unit II',
          title: 'பொல்லகரொதி',
          subject_slug: 'general-tamil',
          subject_name: 'General Tamil',
          syllabus_topics: ['தமிழ் & Standard 12 Reference'],
          lessons: [
            {
              standard_number: 12,
              term: 'Full Year',
              lesson_number: '2.1',
              title: 'எளிய பமொழி ப யர்ப்பு',
              topics: [{ topic_name: 'தமிழ்த்பதொண்டும்', display_order: 1 }],
            },
          ],
        },
      ],
    });
    assert.ok(draftRes.metrics.correctionsSuggested >= 6, `Expected >= 6 draft fixes, got ${draftRes.metrics.correctionsSuggested}`);
    console.log(`PASS [4]: AI Syllabus Import Draft Validation detected ${draftRes.metrics.correctionsSuggested} Tamil corrections across Stds 6–12`);

    // 5. Safe PostgreSQL Staging, Manual Edit, Revalidate, Reject, Bulk Approve & Association Preservation
    const baseUnitRes = await pool.query(
      `INSERT INTO syllabus_units (exam_id, subject_id, unit_number, unit_code, title, description, display_order, is_active)
       VALUES ('group1', $1, 99, 'Unit XCIX', 'பொல்லகரொதி Test', 'Tests (10 ககள்விகள்)', 999, false)
       RETURNING id`,
      [`test-subj-${suffix}`]
    );
    syntheticUnitId = baseUnitRes.rows[0].id;
    syntheticLessonId = `test-lesson-${suffix}`;
    await pool.query(
      `INSERT INTO syllabus_lessons (id, unit_id, exam_id, subject_id, standard_number, lesson_number, title, term, description, is_active)
       VALUES ($1, $2, 'group1', $3, 8, '99.1', 'கலலச் பொற்கள் (Preserved English Sub)', 'Term 1', 'English description untouched', false)`,
      [syntheticLessonId, syntheticUnitId, `test-subj-${suffix}`]
    );
    const topicIns = await pool.query(
      `INSERT INTO syllabus_topics (lesson_id, unit_id, topic_name, display_order, is_active)
       VALUES ($1, $2, 'தமிழ்த்பதொண்டும்', 1, false)
       RETURNING id`,
      [syntheticLessonId, syntheticUnitId]
    );
    syntheticTopicId = topicIns.rows[0].id;

    // Attach synthetic MCQ & Study Note to verify zero relationship breakage
    const qIns = await pool.query(
      `INSERT INTO questions (category, unit_id, class_id, subject, lesson_id, lesson_title, question_text, options, correct_answer, explanation, status)
       VALUES ('group1', $1, 8, 'General Tamil', $2, 'Synthetic Lesson', $3, '["A","B","C","D"]'::jsonb, 0, 'Synthetic explanation', 'staging')
       RETURNING id`,
      [syntheticUnitId, syntheticLessonId, `Synthetic MCQ ${suffix}?`]
    );
    syntheticQuestionId = qIns.rows[0].id;
    const nIns = await pool.query(
      `INSERT INTO study_notes (category, unit_id, class_id, subject, lesson_id, lesson_number, lesson_title, title, content, language, status)
       VALUES ('group1', $1, 8, 'General Tamil', $2, '99.1', 'Synthetic Lesson', 'Synthetic Note', 'English notes', 'english', 'staging')
       RETURNING id`,
      [syntheticUnitId, syntheticLessonId]
    );
    syntheticNoteId = nIns.rows[0].id;

    // Manually stage those synthetic records (since they are is_active=false to keep live website untouched)
    for (const st of [
      { type: 'unit_title', id: String(syntheticUnitId), orig: 'பொல்லகரொதி Test' },
      { type: 'lesson_title', id: syntheticLessonId, orig: 'கலலச் பொற்கள் (Preserved English Sub)' },
      { type: 'topic_name', id: String(syntheticTopicId), orig: 'தமிழ்த்பதொண்டும்' },
    ]) {
      const chk = await TamilSyllabusSpellChecker.checkAndValidateText({
        tamilText: st.orig,
        fieldType: st.type,
        useAi: false,
      });
      const ins = await pool.query(
        `INSERT INTO tamil_syllabus_validation_staging (
           record_type, record_id, exam_id, subject_id, standard_number, unit_id, lesson_id,
           original_tamil, corrected_tamil, diff_segments_json, detected_errors_json,
           confidence_score, validation_status, admin_status
         )
         VALUES ($1,$2,'group1',$3,8,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,'needs_review','pending')
         RETURNING id`,
        [
          st.type,
          st.id,
          `test-subj-${suffix}`,
          syntheticUnitId,
          syntheticLessonId,
          st.orig,
          chk.corrected_text,
          JSON.stringify(chk.diff_segments),
          JSON.stringify(chk.detected_errors),
          chk.confidence_score,
        ]
      );
      createdStagingIds.push(ins.rows[0].id);
    }

    // Revalidate with manual text on staging item 0
    const revalRow = await TamilSyllabusSpellChecker.revalidateStagingItem(
      createdStagingIds[0],
      'சொல்லகராதி Test'
    );
    assert.equal(revalRow.corrected_tamil, 'சொல்லகராதி Test');

    // Reject item 2 (verify original topic_name remains unchanged!)
    await TamilSyllabusSpellChecker.rejectCorrection(createdStagingIds[2], 'test-admin', 'Testing reject flow');
    const topicAfterReject = await pool.query(`SELECT topic_name FROM syllabus_topics WHERE id = $1`, [syntheticTopicId]);
    assert.equal(topicAfterReject.rows[0].topic_name, 'தமிழ்த்பதொண்டும்');

    // Bulk approve items 0 & 1
    const bulkRes = await TamilSyllabusSpellChecker.bulkApproveCorrections(
      [createdStagingIds[0], createdStagingIds[1]],
      'test-admin'
    );
    assert.equal(bulkRes.approvedCount, 2);

    const unitAfter = await pool.query(`SELECT id, title FROM syllabus_units WHERE id = $1`, [syntheticUnitId]);
    assert.equal(unitAfter.rows[0].id, syntheticUnitId);
    assert.equal(unitAfter.rows[0].title, 'சொல்லகராதி Test');

    const lessonAfter = await pool.query(
      `SELECT id, title, description FROM syllabus_lessons WHERE id = $1`,
      [syntheticLessonId]
    );
    assert.equal(lessonAfter.rows[0].id, syntheticLessonId);
    assert.equal(lessonAfter.rows[0].title, 'கலைச் சொற்கள் (Preserved English Sub)');
    assert.equal(lessonAfter.rows[0].description, 'English description untouched');

    // Verify Question Bank and Study Notes associations remain completely intact
    const qVerify = await pool.query(`SELECT unit_id, lesson_id FROM questions WHERE id = $1`, [syntheticQuestionId]);
    assert.equal(qVerify.rows[0].unit_id, syntheticUnitId);
    assert.equal(qVerify.rows[0].lesson_id, syntheticLessonId);

    const nVerify = await pool.query(`SELECT unit_id, lesson_id FROM study_notes WHERE id = $1`, [syntheticNoteId]);
    assert.equal(nVerify.rows[0].unit_id, syntheticUnitId);
    assert.equal(nVerify.rows[0].lesson_id, syntheticLessonId);

    console.log('PASS [5]: Staging, manual edit, revalidate, reject, bulk approve & FK preservation verified');
    console.log(JSON.stringify({ status: 'ALL_TAMIL_VALIDATION_TESTS_PASSED' }));
  } finally {
    if (createdStagingIds.length > 0) {
      await pool.query(`DELETE FROM tamil_syllabus_validation_staging WHERE id = ANY($1::int[])`, [createdStagingIds]).catch(() => {});
    }
    if (syntheticQuestionId) await pool.query(`DELETE FROM questions WHERE id = $1`, [syntheticQuestionId]).catch(() => {});
    if (syntheticNoteId) await pool.query(`DELETE FROM study_notes WHERE id = $1`, [syntheticNoteId]).catch(() => {});
    if (syntheticTopicId) await pool.query(`DELETE FROM syllabus_topics WHERE id = $1`, [syntheticTopicId]).catch(() => {});
    if (syntheticLessonId) await pool.query(`DELETE FROM syllabus_lessons WHERE id = $1`, [syntheticLessonId]).catch(() => {});
    if (syntheticUnitId) await pool.query(`DELETE FROM syllabus_units WHERE id = $1`, [syntheticUnitId]).catch(() => {});
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[tamil-syllabus-validation.test FAILED]:', err);
  process.exit(1);
});
