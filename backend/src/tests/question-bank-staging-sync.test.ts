import assert from 'assert';
import express from 'express';
import http from 'http';
import pool from '../db';
import questionsRouter from '../routes/questions';
import studyMaterialQuestionsRouter from '../routes/studyMaterialQuestions';
import { generateAdminToken } from '../middleware/auth';
import {
  processSourceTextWithGemini,
  updateGeminiTextJobQuestionsAction,
} from '../services/previousPaperAIService';

async function main() {
  const tag = `QB_STAGING_SYNC_${Date.now()}`;
  const lessonTitle = `${tag} Magnetism & Units`;
  const mainLessonTitle = `${tag} Main Practice Lesson`;
  const createdJobIds: number[] = [];
  const createdQuestionIds: number[] = [];

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/questions', questionsRouter);
  app.use('/api/study-materials/questions', studyMaterialQuestionsRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const adminToken = generateAdminToken(
    process.env.ADMIN_USERNAME || 'admin',
    'Super Admin',
    'super_admin'
  );
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminToken}`,
  };

  try {
    console.log('=== 1. Generate 25 Questions & Approve All Questions ===');
    const sourceText = Array.from({ length: 25 }, (_, i) => {
      const n = i + 1;
      return `QUESTION ${n}:\n${tag} Unique Question #${n} on measurements and SI units?\nA) Unit A${n}\nB) Unit B${n}\nC) Unit C${n}\nD) Unit D${n}`;
    }).join('\n\n');

    const job = await processSourceTextWithGemini({
      sourceText,
      adminUsername: 'staging_sync_test',
      asyncMode: false,
      meta: {
        group: 'group1',
        examName: `${tag} Test`,
        year: 2026,
        subject: 'General Studies',
        medium: 'English',
        paperType: 'QuestionBank',
        expectedQuestions: 25,
      },
      settings: {
        model: 'gemini-3.5-flash',
        batchSize: 25,
        expectedQuestions: 25,
        answerVerificationEnabled: true,
        explanationGenerationEnabled: true,
        subjectClassificationEnabled: true,
        duplicateDetectionEnabled: true,
      },
      mockGeminiFn: async (blocks) => ({
        questions: blocks.map((b) => ({
          sourceQuestionId: b.sourceQuestionId,
          originalQuestionNumber: b.originalNumber,
          questionText: `${tag} Unique Question #${b.originalNumber} on measurements and SI units?`,
          options: {
            A: `Unit A${b.originalNumber}`,
            B: `Unit B${b.originalNumber}`,
            C: `Unit C${b.originalNumber}`,
            D: `Unit D${b.originalNumber}`,
          },
          originalAnswer: null,
          aiSuggestedAnswer: 'B',
          answerConfidence: 'high',
          explanation: `Conceptual explanation confirming Unit B${b.originalNumber}.`,
          subject: 'General Studies',
          topic: 'Measurements',
          medium: 'English',
        })),
        inputTokens: 500,
        outputTokens: 900,
        modelUsed: 'gemini-3.5-flash',
      }),
    });
    assert.ok(job?.id);
    createdJobIds.push(job!.id);

    const approveRes = await updateGeminiTextJobQuestionsAction(job!.id, { type: 'approve_all' });
    assert.equal(approveRes.metrics.approvedCount, 25);
    const approvedList = approveRes.job!.extractedQuestions;
    assert.equal(approvedList.length, 25);

    console.log('=== 2. Save Approved Questions to Staging (study_materials) -> Verify DB & GET Staging ===');
    const uploadPayload = {
      allowPartialStaging: true,
      duplicateMode: 'exact_normalized',
      aiProvider: 'gemini',
      modelId: 'gemini-3.5-flash',
      generationJobId: String(job!.id),
      sourceType: 'gemini_json',
      category: 'group1',
      targetSystem: 'study_materials',
      language: 'english',
      questions: approvedList.map((q) => ({
        category: 'group1',
        subject: 'General Studies',
        classId: 6,
        unitId: 1,
        lessonTitle,
        topic: 'Measurements',
        difficulty: 'Medium',
        language: 'english',
        targetSystem: 'study_materials',
        question: q.questionText,
        options: [q.optionA, q.optionB, q.optionC, q.optionD],
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
        sourceReference: 'Samacheer Kalvi Class 6',
        verificationStatus: 'verified',
        sourceQuestionId: q.sourceQuestionId,
        sourceType: 'gemini_json',
        aiProvider: 'gemini',
        modelId: 'gemini-3.5-flash',
        generationJobId: String(job!.id),
      })),
    };

    const res1 = await fetch(`${baseUrl}/api/questions/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify(uploadPayload),
    });
    const json1: any = await res1.json();
    assert.equal(res1.status, 201, `Expected 201, got ${res1.status}: ${JSON.stringify(json1)}`);
    assert.equal(json1.success, true);
    assert.equal(json1.inserted, 25);
    assert.equal(json1.updated, 0);
    assert.equal(json1.skipped, 0);
    assert.equal(json1.failed, 0);
    assert.equal(json1.savedIds.length, 25);
    createdQuestionIds.push(...json1.savedIds);

    const listRes1 = await fetch(
      `${baseUrl}/api/study-materials/questions/admin?status=staging&lessonTitle=${encodeURIComponent(lessonTitle)}&limit=100`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const listJson1: any = await listRes1.json();
    assert.equal(listRes1.status, 200);
    assert.equal(listJson1.filteredTotal, 25, 'All 25 newly staged questions must be visible in Question Bank Staging');
    assert.equal(listJson1.data.length, 25);

    console.log('=== 3. Second Click Save -> Zero Duplicate Records Created ===');
    const res2 = await fetch(`${baseUrl}/api/questions/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify(uploadPayload),
    });
    const json2: any = await res2.json();
    assert.equal(res2.status, 200);
    assert.equal(json2.inserted, 0);
    assert.equal(json2.updated, 0);
    assert.equal(json2.skipped, 25);
    assert.equal(json2.existingStagingIds.length, 25);

    const dbCntAfter2 = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE deleted_at IS NULL AND lesson_title = $1`,
      [lessonTitle]
    );
    assert.equal(dbCntAfter2.rows[0].cnt, 25, 'DB must contain strictly 25 rows with zero duplicates');

    console.log('=== 4. Re-Save After Soft-Delete (Exact Job #24 Reproduction) -> Restores All 25 to Staging ===');
    await pool.query(
      `UPDATE questions SET deleted_at = CURRENT_TIMESTAMP WHERE lesson_title = $1`,
      [lessonTitle]
    );
    const emptyStagingCheck = await fetch(
      `${baseUrl}/api/study-materials/questions/admin?status=staging&lessonTitle=${encodeURIComponent(lessonTitle)}&limit=100`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const emptyStagingJson: any = await emptyStagingCheck.json();
    assert.equal(emptyStagingJson.filteredTotal, 0, 'Soft-deleted questions must not show in Staging before re-save');

    const res3 = await fetch(`${baseUrl}/api/questions/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify(uploadPayload),
    });
    const json3: any = await res3.json();
    assert.equal(res3.status, 201);
    assert.equal(json3.inserted, 0);
    assert.equal(json3.updated, 25, 'Soft-deleted matching rows MUST be restored & updated into Staging rather than skipped');
    assert.equal(json3.skipped, 0);
    assert.equal(json3.savedIds.length, 25);

    const listRes3 = await fetch(
      `${baseUrl}/api/study-materials/questions/admin?status=staging&lessonTitle=${encodeURIComponent(lessonTitle)}&limit=100`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const listJson3: any = await listRes3.json();
    assert.equal(listJson3.filteredTotal, 25, 'All 25 restored questions must appear immediately in Question Bank Staging');

    const totalRowsForLesson = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM questions WHERE lesson_title = $1`,
      [lessonTitle]
    );
    assert.equal(totalRowsForLesson.rows[0].cnt, 25, 'Restoration must reuse existing rows without inserting duplicates');

    console.log('=== 5. Main Practice Staging Sync & Count Accuracy ===');
    const mainPayload = {
      ...uploadPayload,
      targetSystem: 'main_practice',
      questions: uploadPayload.questions.slice(0, 5).map((q, idx) => ({
        ...q,
        question: `${tag} Main Practice Distinct Question #${idx + 1} on TNPSC syllabus?`,
        lessonTitle: mainLessonTitle,
        targetSystem: 'main_practice',
      })),
    };
    const resMain = await fetch(`${baseUrl}/api/questions/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify(mainPayload),
    });
    const jsonMain: any = await resMain.json();
    assert.equal(resMain.status, 201);
    assert.equal(jsonMain.inserted, 5);
    createdQuestionIds.push(...jsonMain.savedIds);

    const listMain = await fetch(
      `${baseUrl}/api/questions/admin?status=staging&lessonTitle=${encodeURIComponent(mainLessonTitle)}&target_system=main_practice`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const listMainJson: any = await listMain.json();
    assert.equal(listMainJson.filteredTotal, 5);
    assert.equal(listMainJson.data[0].status, 'staging');
    console.log('PASS: All 5 Question Bank Staging database sync, soft-delete restoration, and zero-duplicate assertions passed.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (createdQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [createdQuestionIds]);
    }
    if (createdJobIds.length > 0) {
      await pool.query(`DELETE FROM previous_paper_ai_text_jobs WHERE id = ANY($1::int[])`, [createdJobIds]);
    }
    await pool.end();
  }

  console.log('\nALL QUESTION BANK STAGING SYNC INTEGRATION TESTS PASSED.');
}

main().catch((err) => {
  console.error('QUESTION BANK STAGING SYNC TEST FAILED:', err);
  process.exit(1);
});
