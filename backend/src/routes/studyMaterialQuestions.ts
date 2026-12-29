import { Router, Request, Response } from 'express';
import { PoolClient } from 'pg';
import pool from '../db';
import { requireAdminAuth, requireStudentOrAdminAuth } from '../middleware/auth';
import {
  isSemanticallyDuplicate,
  isValidQuestionText,
  resolveCorrectAnswerIndex,
  ExistingDbQuestionRecord,
} from '../services/questionValidator';
import { mapRowToQuestion, QuestionDTO } from './questions';
import {
  MAX_TRANSLATION_IDS,
  normalizeQuestionIds,
  translateStudyMaterialQuestions,
} from '../services/mcqTranslationService';
import { getCached, setCached, invalidateCachePrefix } from '../utils/cache';
import { QuestionCountService, invalidateQuestionCountCaches } from '../services/questionCountService';
import { platformContentSyncMiddleware } from '../services/studentDashboardService';
import {
  previewSafeFilteredDelete,
  executeSafeFilteredDelete,
} from '../utils/questionFilteredDelete';
import {
  ensureQuestionProtectionSchema,
  snapshotAndSoftDeleteQuestions,
} from '../services/questionDeletionProtectionService';

const router = Router();
router.use(platformContentSyncMiddleware);

/**
 * GET /api/study-materials/questions (Public Student Practice Endpoint)
 * Strictly queries ONLY questions with target_system = 'study_materials' AND status = 'published'.
 * NEVER returns Main MCQ Practice questions.
 * Filter by: group (category), subject (subjectId), standard (classId), unitId, lessonId, lesson (lessonTitle), language.
 */
router.get('/', requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const {
      group,
      category,
      subject,
      subjectId,
      standard,
      classId,
      unitId,
      unit,
      lessonId,
      lesson,
      lessonTitle,
      limit = '300',
      offset = '0',
    } = req.query;

    await ensureQuestionProtectionSchema();
    const queryConditions: string[] = [
      'deleted_at IS NULL',
      "target_system = 'study_materials'",
      "status = 'published'",
      "COALESCE(verification_status, 'verified') <> 'rejected'",
    ];
    const values: any[] = [];
    let paramIndex = 1;

    // 1. Exam Group / Category Filter
    const rawGroup = (group || category) as string | undefined;
    if (rawGroup && typeof rawGroup === 'string' && rawGroup !== 'all') {
      const cleanGroup = rawGroup.trim().toLowerCase();
      if (cleanGroup === 'group2_2a' || cleanGroup === 'group2' || cleanGroup === 'group2a') {
        queryConditions.push(`(category IN ('group2', 'group2a', 'group2_2a') OR exam_group_id IN ('group2', 'group2a', 'group2_2a'))`);
      } else if (cleanGroup === 'group4_vao' || cleanGroup === 'group4' || cleanGroup === 'vao') {
        queryConditions.push(`(category IN ('group4', 'vao', 'group4_vao') OR exam_group_id IN ('group4', 'vao', 'group4_vao'))`);
      } else {
        queryConditions.push(`(category = $${paramIndex} OR exam_group_id = $${paramIndex})`);
        values.push(cleanGroup);
        paramIndex++;
      }
    }

    // 2. Unit Filter
    const parsedUnit = Number(unitId || unit);
    if (!isNaN(parsedUnit) && parsedUnit > 0) {
      queryConditions.push(`unit_id = $${paramIndex++}`);
      values.push(parsedUnit);
    }

    // 3. Standard / Class Filter
    const parsedClass = Number(classId || standard);
    if (!isNaN(parsedClass) && parsedClass > 0) {
      queryConditions.push(`(class_id = $${paramIndex} OR standard_id = $${paramIndex} OR class_id IS NULL)`);
      values.push(parsedClass);
      paramIndex++;
    }

    // 4. Subject Filter
    const rawSubj = (subject || subjectId) as string | undefined;
    if (rawSubj && typeof rawSubj === 'string' && rawSubj.trim() !== '' && rawSubj.toLowerCase() !== 'all') {
      const cleanSubj = rawSubj.trim().toLowerCase();
      if (cleanSubj.includes('tamil') || cleanSubj.includes('தமிழ்')) {
        queryConditions.push(`(LOWER(subject) LIKE '%tamil%' OR LOWER(subject) LIKE '%தமிழ்%' OR subject_id = 'general-tamil')`);
      } else if (cleanSubj.includes('english')) {
        queryConditions.push(`(LOWER(subject) LIKE '%english%' OR subject_id = 'general-english')`);
      } else if (cleanSubj.includes('aptitude')) {
        queryConditions.push(`(LOWER(subject) LIKE '%aptitude%' OR subject_id = 'aptitude')`);
      } else if (cleanSubj === 'general-studies' || cleanSubj === 'general studies') {
        queryConditions.push(`(LOWER(subject) IN ('general studies', 'general-studies', 'general science', 'geography', 'history & inm', 'indian polity', 'economy & tn admin', 'tamil nadu heritage') OR subject_id = 'general-studies')`);
      } else {
        queryConditions.push(`(LOWER(subject) = $${paramIndex} OR subject_id = $${paramIndex})`);
        values.push(cleanSubj);
        paramIndex++;
      }
    }

    // 5. Strict Lesson Filter (Exact 1-to-1 mapping with resilient matching)
    const cleanLessonId = lessonId && typeof lessonId === 'string' && lessonId.trim() !== 'all' ? lessonId.trim() : null;
    const cleanLessonTitle = (lessonTitle || lesson) as string | undefined;
    const cleanTitle = cleanLessonTitle && typeof cleanLessonTitle === 'string' && cleanLessonTitle.trim() !== 'all' ? cleanLessonTitle.trim() : null;

    if (cleanLessonId && cleanTitle) {
      queryConditions.push(`(lesson_id = $${paramIndex} OR LOWER(TRIM(lesson_title)) = LOWER(TRIM($${paramIndex + 1})) OR LOWER(lesson_title) LIKE $${paramIndex + 2})`);
      values.push(cleanLessonId);
      values.push(cleanTitle);
      values.push(`%${cleanTitle.slice(0, 30)}%`);
      paramIndex += 3;
    } else if (cleanLessonId) {
      queryConditions.push(`(lesson_id = $${paramIndex} OR LOWER(lesson_title) LIKE $${paramIndex + 1})`);
      values.push(cleanLessonId);
      values.push(`%${cleanLessonId}%`);
      paramIndex += 2;
    } else if (cleanTitle) {
      queryConditions.push(`(LOWER(TRIM(lesson_title)) = LOWER(TRIM($${paramIndex})) OR LOWER(lesson_title) LIKE $${paramIndex + 1})`);
      values.push(cleanTitle);
      values.push(`%${cleanTitle.slice(0, 30)}%`);
      paramIndex += 2;
    }

    // Unified Question Bank: do NOT split English and Tamil into separate MCQ collections.
    // Display language is handled via cached translations on the same Question ID.

    const whereClause = `WHERE ${queryConditions.join(' AND ')}`;
    const safeLimit = Math.min(Math.max(1, parseInt(limit as string, 10) || 300), 500);
    const safeOffset = Math.max(0, parseInt(offset as string, 10) || 0);

    const dataQuery = `
      SELECT * FROM questions 
      ${whereClause} 
      ORDER BY id ASC 
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `;
    const dataValues = [...values, safeLimit, safeOffset];
    const dataResult = await pool.query(dataQuery, dataValues);

    let totalCount: number;
    if (safeOffset === 0 && dataResult.rows.length < safeLimit) {
      totalCount = dataResult.rows.length;
    } else {
      const countQuery = `SELECT COUNT(*) AS total FROM questions ${whereClause}`;
      const totalResult = await pool.query(countQuery, values);
      totalCount = parseInt(totalResult.rows[0].total, 10);
    }

    const questions: QuestionDTO[] = dataResult.rows.map(mapRowToQuestion);

    return res.status(200).json({
      status: 'success',
      targetSystem: 'study_materials',
      total: totalCount,
      count: questions.length,
      limit: safeLimit,
      offset: safeOffset,
      data: questions,
    });
  } catch (error: any) {
    console.error('Error fetching Study Materials questions:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to retrieve Study Materials questions from database',
      error: error.message,
    });
  }
});

/**
 * GET /api/study-materials/questions/admin (Protected Admin Endpoint)
 * List and filter Study Materials questions (staging and published)
 */
router.get('/admin', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const {
      search,
      group,
      category,
      subject,
      classId,
      standard,
      unitId,
      lessonId,
      lessonTitle,
      lesson,
      language,
      status,
      verificationStatus,
      difficulty,
      limit = '50',
      offset = '0',
    } = req.query;

    await ensureQuestionProtectionSchema();
    const queryConditions: string[] = ['deleted_at IS NULL', "target_system = 'study_materials'"];
    const values: any[] = [];
    let paramIndex = 1;

    // Filter by group
    const rawGroup = (group || category) as string | undefined;
    if (rawGroup && typeof rawGroup === 'string' && rawGroup !== 'all') {
      const cleanGroup = rawGroup.trim().toLowerCase();
      if (cleanGroup === 'group2_2a' || cleanGroup === 'group2' || cleanGroup === 'group2a') {
        queryConditions.push(`(category IN ('group2', 'group2a', 'group2_2a') OR exam_group_id IN ('group2', 'group2a', 'group2_2a'))`);
      } else if (cleanGroup === 'group4_vao' || cleanGroup === 'group4' || cleanGroup === 'vao') {
        queryConditions.push(`(category IN ('group4', 'vao', 'group4_vao') OR exam_group_id IN ('group4', 'vao', 'group4_vao'))`);
      } else {
        queryConditions.push(`(category = $${paramIndex} OR exam_group_id = $${paramIndex})`);
        values.push(cleanGroup);
        paramIndex++;
      }
    }

    // Filter by unit
    const parsedUnit = Number(unitId);
    if (!isNaN(parsedUnit) && parsedUnit > 0) {
      queryConditions.push(`unit_id = $${paramIndex++}`);
      values.push(parsedUnit);
    }

    // Filter by class / standard
    const parsedClass = Number(classId || standard);
    if (!isNaN(parsedClass) && parsedClass > 0) {
      queryConditions.push(`(class_id = $${paramIndex} OR standard_id = $${paramIndex})`);
      values.push(parsedClass);
      paramIndex++;
    }

    // Filter by subject
    if (subject && typeof subject === 'string' && subject !== 'all') {
      queryConditions.push(`LOWER(subject) = $${paramIndex++}`);
      values.push(subject.trim().toLowerCase());
    }

    // Filter by lessonId and lessonTitle (resilient fallback matching)
    const cleanLessonId = lessonId && typeof lessonId === 'string' && lessonId.trim() !== 'all' ? lessonId.trim() : null;
    const lTitle = (lessonTitle || lesson) as string | undefined;
    const cleanTitle = lTitle && typeof lTitle === 'string' && lTitle.trim() !== 'all' ? lTitle.trim() : null;

    if (cleanLessonId && cleanTitle) {
      queryConditions.push(`(lesson_id = $${paramIndex} OR LOWER(TRIM(lesson_title)) = LOWER(TRIM($${paramIndex + 1})) OR LOWER(lesson_title) LIKE $${paramIndex + 2})`);
      values.push(cleanLessonId);
      values.push(cleanTitle);
      values.push(`%${cleanTitle.slice(0, 30)}%`);
      paramIndex += 3;
    } else if (cleanLessonId) {
      queryConditions.push(`(lesson_id = $${paramIndex} OR LOWER(lesson_title) LIKE $${paramIndex + 1})`);
      values.push(cleanLessonId);
      values.push(`%${cleanLessonId}%`);
      paramIndex += 2;
    } else if (cleanTitle) {
      queryConditions.push(`(LOWER(TRIM(lesson_title)) = LOWER(TRIM($${paramIndex})) OR LOWER(lesson_title) LIKE $${paramIndex + 1})`);
      values.push(cleanTitle);
      values.push(`%${cleanTitle.slice(0, 30)}%`);
      paramIndex += 2;
    }

    // Filter by language
    if (language && typeof language === 'string' && language !== 'all') {
      queryConditions.push(`LOWER(language) = $${paramIndex++}`);
      values.push(language.trim().toLowerCase());
    }

    // Filter by status
    if (status && typeof status === 'string' && status !== 'all') {
      queryConditions.push(`status = $${paramIndex++}`);
      values.push(status);
    }

    // Filter by difficulty
    if (difficulty && typeof difficulty === 'string' && difficulty !== 'all') {
      queryConditions.push(`difficulty = $${paramIndex++}`);
      values.push(difficulty);
    }

    // Pending Review matches the admin metric: needs_review or legacy NULL.
    if (verificationStatus === 'needs_review') {
      queryConditions.push(`(verification_status = 'needs_review' OR verification_status IS NULL)`);
    } else if (verificationStatus === 'verified' || verificationStatus === 'rejected') {
      queryConditions.push(`verification_status = $${paramIndex++}`);
      values.push(verificationStatus);
    }

    // Search query
    if (search && typeof search === 'string' && search.trim()) {
      const trimmed = search.trim();
      if (!isNaN(Number(trimmed))) {
        queryConditions.push(`(id = $${paramIndex} OR LOWER(question_text) LIKE $${paramIndex + 1} OR LOWER(lesson_title) LIKE $${paramIndex + 1})`);
        values.push(Number(trimmed));
        values.push(`%${trimmed.toLowerCase()}%`);
        paramIndex += 2;
      } else {
        queryConditions.push(`(LOWER(question_text) LIKE $${paramIndex} OR LOWER(lesson_title) LIKE $${paramIndex} OR LOWER(subject) LIKE $${paramIndex})`);
        values.push(`%${trimmed.toLowerCase()}%`);
        paramIndex++;
      }
    }

    const whereClause = `WHERE ${queryConditions.join(' AND ')}`;
    const safeLimit = Math.min(Math.max(1, parseInt(limit as string, 10) || 50), 200);
    const safeOffset = Math.max(0, parseInt(offset as string, 10) || 0);

    const countQuery = `SELECT COUNT(DISTINCT id) AS filtered_total FROM questions ${whereClause}`;
    const dataQuery = `
      SELECT * FROM questions 
      ${whereClause} 
      ORDER BY id DESC 
      LIMIT $${paramIndex++} OFFSET $${paramIndex++}
    `;
    const dataValues = [...values, safeLimit, safeOffset];

    const [resolvedMetrics, countResult, dataResult] = await Promise.all([
      QuestionCountService.getAdminQuestionBankMetrics('study_materials'),
      pool.query(countQuery, values),
      pool.query(dataQuery, dataValues),
    ]);

    const filteredTotal = parseInt(countResult.rows[0].filtered_total, 10);

    return res.status(200).json({
      status: 'success',
      targetSystem: 'study_materials',
      metrics: resolvedMetrics,
      filteredTotal,
      data: dataResult.rows.map(mapRowToQuestion),
    });
  } catch (error: any) {
    console.error('Error fetching Study Materials admin questions:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to retrieve Study Materials questions',
      error: error.message,
    });
  }
});

/**
 * POST /api/study-materials/questions/translate (Public Student Endpoint)
 * Returns validated Tamil display translations for existing Study Materials question IDs.
 * Only the translation cache is written; original questions, options and correct answers are never modified.
 * English is intentionally not served here: students receive the original canonical English row directly.
 */
router.post('/translate', requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const rawLanguage = String(req.body?.targetLanguage || req.body?.language || 'ta').trim().toLowerCase();
    if (!['ta', 'tamil'].includes(rawLanguage)) {
      return res.status(400).json({
        status: 'error',
        message: 'Only Tamil (ta) translation is supported. English questions are served from the original question bank.',
      });
    }

    const rawIds = req.body?.questionIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ status: 'error', message: 'A non-empty questionIds array is required.' });
    }
    if (rawIds.length > MAX_TRANSLATION_IDS) {
      return res.status(400).json({
        status: 'error',
        message: `A maximum of ${MAX_TRANSLATION_IDS} question IDs can be translated per request.`,
      });
    }

    const questionIds = normalizeQuestionIds(rawIds);
    if (questionIds.length === 0) {
      return res.status(400).json({ status: 'error', message: 'All question IDs must be positive integers.' });
    }

    const cacheOnly = Boolean(req.body?.cacheOnly);
    const pretranslate = Boolean(req.body?.pretranslate ?? req.body?.background);
    const result = await translateStudyMaterialQuestions(questionIds, { cacheOnly, pretranslate });
    return res.status(200).json({
      status: 'success',
      language: 'ta',
      count: result.translations.length,
      data: result.translations,
      missingIds: result.missingIds,
      failedIds: result.failures.map((failure) => failure.questionId),
      errors: result.failures,
      stats: result.stats,
    });
  } catch (error: any) {
    console.error('[Study Materials Translation Error]:', error?.message || error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to translate study material questions. Please retry.',
    });
  }
});

/**
 * POST /api/study-materials/questions/upload (Protected)
 * Uploads questions directly into Study Materials staging.
 * Enforces target_system = 'study_materials'.
 */
router.post('/upload', requireAdminAuth, async (req: Request, res: Response) => {
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    const rawList = Array.isArray(req.body) ? req.body : req.body?.questions;

    if (!Array.isArray(rawList) || rawList.length === 0) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid request body: expected an array of questions or { questions: [...] }',
      });
    }

    let insertedCount = 0;
    let skippedDuplicates = 0;
    const insertedIds: number[] = [];
    const validationErrors: { index: number; reason: string }[] = [];
    const validQuestions: any[] = [];

    rawList.forEach((q, index) => {
      const rawQuestionText = q.question || q.questionText || q.question_text;
      const lessonTitle = q.lessonTitle || q.lesson_title || q.lesson;
      const unitId = Number(q.unitId || q.unit_id || String(q.unit || '').replace(/\D+/g, '') || 1);
      const rawCorrectAnswer = q.correctAnswer !== undefined ? q.correctAnswer : q.correct_answer;
      let options = q.options;

      if (typeof options === 'string') {
        try {
          options = JSON.parse(options);
        } catch {
          options = options.split('|').map((s: string) => s.trim());
        }
      }

      const qValidation = isValidQuestionText(rawQuestionText);
      if (!qValidation.valid) {
        validationErrors.push({ index: index + 1, reason: qValidation.reason || 'Missing or invalid question text' });
        return;
      }
      const questionText = qValidation.normalizedQuestion;

      if (!lessonTitle || typeof lessonTitle !== 'string') {
        validationErrors.push({ index: index + 1, reason: 'Missing lesson title' });
        return;
      }
      if (isNaN(unitId) || unitId < 1 || unitId > 20) {
        validationErrors.push({ index: index + 1, reason: 'unitId must be between 1 and 20' });
        return;
      }
      if (!Array.isArray(options) || options.length !== 4 || options.some((opt) => typeof opt !== 'string' || !opt.trim())) {
        validationErrors.push({ index: index + 1, reason: 'Options must have exactly 4 non-empty items' });
        return;
      }
      const cleanedOptions = options.map((opt: string) => String(opt).trim());
      const correctAnswer = resolveCorrectAnswerIndex(rawCorrectAnswer, cleanedOptions);
      if (correctAnswer < 0 || correctAnswer > 3) {
        validationErrors.push({ index: index + 1, reason: 'correctAnswer must match one of the 4 options or be index 0..3' });
        return;
      }

      const rawCategory = (q.category || req.body?.category || 'group2').trim().toLowerCase();
      const topic = (q.topic || lessonTitle || '').trim();
      const rawLang = String(q.language || req.body?.language || '').trim().toLowerCase();
      const resolvedLang = rawLang === 'english' ? 'english' : 'tamil';
      const classId = q.classId || q.class_id || q.standard || q.standardId || null;
      const rawLessonId = (q.lessonId || q.lesson_id || req.body?.lessonId || '').trim();
      const lessonId = rawLessonId ||
        ((lessonTitle.includes('எழுத்து இலக்கணம்') || lessonTitle.includes('1.1')) && Number(classId) === 6 && unitId === 1 ? 'gt-1-6-t1-l1' : (rawLessonId || null));
      const subject = q.subject || 'General Studies';
      const subjectId = q.subjectId || q.subject_id || (subject ? subject.toLowerCase().replace(/\s+/g, '-') : 'general-studies');

      validQuestions.push({
        targetSystem: 'study_materials',
        category: rawCategory,
        examGroupId: rawCategory,
        unitId,
        classId,
        standardId: classId,
        subject,
        subjectId,
        lessonTitle: lessonTitle.trim(),
        lessonId,
        language: resolvedLang,
        topic,
        difficulty: ['Easy', 'Medium', 'Hard'].includes(q.difficulty) ? q.difficulty : 'Medium',
        tag: q.tag || `TNPSC • Unit ${unitId}: ${subject}`,
        questionText: questionText.trim(),
        options: JSON.stringify(cleanedOptions),
        optionA: cleanedOptions[0],
        optionB: cleanedOptions[1],
        optionC: cleanedOptions[2],
        optionD: cleanedOptions[3],
        correctAnswer,
        correctAnswerText: cleanedOptions[correctAnswer],
        explanation: (q.explanation || 'No explanation provided.').trim(),
        sourceReference: q.sourceReference || q.source_reference || null,
        status: 'staging',
        textbookId: q.textbookId || q.textbook_id || null,
        sourcePage: q.sourcePage || q.source_page || null,
        verificationStatus: ['verified', 'needs_review', 'rejected'].includes(q.verificationStatus || q.verification_status)
          ? (q.verificationStatus || q.verification_status)
          : 'verified',
      });
    });

    if (validationErrors.length > 0) {
      return res.status(400).json({
        status: 'error',
        message: `Validation failed: ${validationErrors.length} question(s) had errors.`,
        errors: validationErrors,
      });
    }

    if (validQuestions.length === 0) {
      return res.status(400).json({
        status: 'error',
        message: 'No valid questions found in upload',
      });
    }

    // Semantic Duplicate Check against Study Materials questions
    const uniqueLessons = Array.from(new Set(validQuestions.map((vq) => vq.lessonTitle.toLowerCase())));
    const existingDbRes = await client.query(
      `SELECT question_text, options, correct_answer FROM questions
       WHERE target_system = 'study_materials'
         AND (LOWER(lesson_title) = ANY($1) OR (class_id = $2 AND LOWER(subject) = LOWER($3) AND unit_id = $4))`,
      [
        uniqueLessons,
        validQuestions[0].classId ? Number(validQuestions[0].classId) : null,
        validQuestions[0].subject,
        validQuestions[0].unitId,
      ]
    );
    const dbRecords: ExistingDbQuestionRecord[] = existingDbRes.rows.map((r: any) => {
      const opts = typeof r.options === 'string' ? JSON.parse(r.options) : r.options;
      return {
        question: r.question_text,
        correctAnswerText: Array.isArray(opts) ? opts[r.correct_answer] : undefined,
      };
    });

    const acceptedForInsert: Array<{ question: string; correctAnswerText?: string }> = [];

    await client.query('BEGIN');

    for (const q of validQuestions) {
      if (isSemanticallyDuplicate(q.questionText, acceptedForInsert, dbRecords, q.correctAnswerText)) {
        skippedDuplicates++;
        continue;
      }

      const insertQuery = `
        INSERT INTO questions (
          target_system, category, exam_group_id, unit_id, class_id, standard_id,
          subject, subject_id, lesson_title, lesson_id, language, topic,
          difficulty, tag, question_text, options, option_a, option_b, option_c, option_d,
          correct_answer, explanation, source_reference, status, textbook_id, source_page, verification_status
        )
        VALUES (
          'study_materials', $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10, $11,
          $12, $13, $14, $15, $16, $17, $18, $19,
          $20, $21, $22, 'staging', $23, $24, $25
        )
        ON CONFLICT (lesson_title, question_text) WHERE COALESCE(source_type, '') <> 'bulk_unit_json' DO NOTHING
        RETURNING id;
      `;
      const values = [
        q.category,
        q.examGroupId,
        q.unitId,
        q.classId,
        q.standardId,
        q.subject,
        q.subjectId,
        q.lessonTitle,
        q.lessonId,
        q.language,
        q.topic,
        q.difficulty,
        q.tag,
        q.questionText,
        q.options,
        q.optionA,
        q.optionB,
        q.optionC,
        q.optionD,
        q.correctAnswer,
        q.explanation,
        q.sourceReference,
        q.textbookId,
        q.sourcePage,
        q.verificationStatus,
      ];

      const resInsert = await client.query(insertQuery, values);
      if (resInsert.rowCount && resInsert.rowCount > 0) {
        insertedCount++;
        acceptedForInsert.push({ question: q.questionText, correctAnswerText: q.correctAnswerText });
        if (resInsert.rows && resInsert.rows[0] && resInsert.rows[0].id) {
          insertedIds.push(resInsert.rows[0].id);
        }
      } else {
        skippedDuplicates++;
      }
    }

    await client.query('COMMIT');
    invalidateQuestionCountCaches();

    return res.status(201).json({
      status: 'success',
      targetSystem: 'study_materials',
      message: `Study Materials questions staged: ${insertedCount} inserted, ${skippedDuplicates} duplicates skipped.`,
      received: rawList.length,
      validated: validQuestions.length,
      inserted: insertedCount,
      skippedDuplicates,
      insertedIds,
    });
  } catch (error: any) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {}
    }
    console.error('Error in Study Materials upload:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to process Study Materials question upload',
      error: error.message,
    });
  } finally {
    client?.release();
  }
});

/**
 * PATCH /api/study-materials/questions/publish (Protected)
 * Publishes selected staging questions exclusively to Study Materials.
 * Validates that each question has valid lesson metadata.
 */
router.patch('/publish', requireAdminAuth, async (req: Request, res: Response) => {
  const { ids } = req.body || {};

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({
      status: 'error',
      message: 'A non-empty ids array is required.',
    });
  }

  const parsedIds = ids.map((id: any) => Number(id));
  if (parsedIds.some((id: number) => !Number.isInteger(id) || id <= 0)) {
    return res.status(400).json({ status: 'error', message: 'All question IDs must be positive integers.' });
  }
  const uniqueIds = [...new Set(parsedIds)];

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    // Lock selected rows (accept any target_system to safely migrate or publish into Study Materials)
    const existing = await client.query(
      `SELECT id, status, lesson_id, lesson_title, target_system, category, subject, unit_id, class_id FROM questions 
       WHERE id = ANY($1) FOR UPDATE`,
      [uniqueIds]
    );
    const foundStatus = new Map<number, string>(existing.rows.map((row: any) => [row.id, row.status] as [number, string]));
    const missingIds = uniqueIds.filter((id) => !foundStatus.has(id));
    if (missingIds.length > 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        status: 'error',
        message: `Cannot publish: ${missingIds.length} question(s) not found in the database.`,
        missingIds,
      });
    }

    const alreadyPublishedIds = uniqueIds.filter((id) => foundStatus.get(id) === 'published');
    const stagingIds = uniqueIds.filter((id) => foundStatus.get(id) === 'staging');
    const invalidStatusIds = uniqueIds.filter((id) => !['staging', 'published'].includes(foundStatus.get(id) || ''));

    if (invalidStatusIds.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        status: 'error',
        message: `Cannot publish: ${invalidStatusIds.length} question(s) are archived or in an invalid state.`,
        invalidStatusIds,
      });
    }

    // Idempotent: If all selected questions are already published, return success immediately
    if (stagingIds.length === 0 && alreadyPublishedIds.length > 0) {
      await client.query('COMMIT');
      const m = await QuestionCountService.getAdminQuestionBankMetrics('study_materials');
      return res.status(200).json({
        status: 'success',
        targetSystem: 'study_materials',
        message: 'All selected questions are already published.',
        publishedCount: 0,
        publishedIds: alreadyPublishedIds,
        metrics: m,
      });
    }

    // Strict Lesson Mapping Validation on staging rows
    const stagingRows = existing.rows.filter((row: any) => stagingIds.includes(row.id));
    const invalidLessonQuestions = stagingRows.filter((row: any) => {
      const hasLessonId = row.lesson_id && String(row.lesson_id).trim().length > 0;
      const hasLessonTitle = row.lesson_title && String(row.lesson_title).trim().length > 0;
      return !hasLessonId && !hasLessonTitle;
    });

    if (invalidLessonQuestions.length > 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        status: 'error',
        message: `Cannot publish: ${invalidLessonQuestions.length} question(s) lack required lesson metadata.`,
        invalidIds: invalidLessonQuestions.map((row: any) => row.id),
      });
    }

    // Update with complete metadata preservation
    const result = await client.query(
      `UPDATE questions 
       SET status = 'published',
           updated_at = CURRENT_TIMESTAMP,
           target_system = 'study_materials',
           exam_group_id = COALESCE(exam_group_id, category),
           subject_id = COALESCE(subject_id, LOWER(REPLACE(subject, ' ', '-'))),
           standard_id = COALESCE(standard_id, class_id),
           language = COALESCE(language, 'tamil'),
           lesson_id = CASE
             WHEN lesson_id IS NOT NULL AND TRIM(lesson_id) != '' THEN TRIM(lesson_id)
             WHEN (lesson_title LIKE '%எழுத்து இலக்கணம்%' OR lesson_title LIKE '%1.1%') AND class_id = 6 AND unit_id = 1 THEN 'gt-1-6-t1-l1'
             ELSE COALESCE(lesson_id, 'gt-1-6-t1-l1')
           END,
           option_a = COALESCE(option_a, options->>0),
           option_b = COALESCE(option_b, options->>1),
           option_c = COALESCE(option_c, options->>2),
           option_d = COALESCE(option_d, options->>3)
       WHERE id = ANY($1) AND status = 'staging'
       RETURNING id`,
      [stagingIds]
    );

    await client.query('COMMIT');

    // Fetch live metrics directly from PostgreSQL (Single Source of Truth)
    invalidateQuestionCountCaches();
    const liveM = await QuestionCountService.getAdminQuestionBankMetrics('study_materials');

    const allPublishedIds = [...result.rows.map((row: any) => row.id), ...alreadyPublishedIds];

    return res.status(200).json({
      status: 'success',
      targetSystem: 'study_materials',
      message: `Successfully published ${result.rowCount} question(s) exclusively to Study Materials.`,
      publishedCount: result.rowCount,
      publishedIds: allPublishedIds,
      metrics: liveM,
    });
  } catch (error: any) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {}
    }
    console.error('Error publishing Study Materials questions:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to publish Study Materials questions',
      error: error.message,
    });
  } finally {
    client?.release();
  }
});

/**
 * POST /api/study-materials/questions/delete-filtered/preview (Protected Admin Endpoint)
 * Returns the exact backend count and per-group breakdown for the active filters before deletion.
 */
router.post('/delete-filtered/preview', requireAdminAuth, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const preview = await previewSafeFilteredDelete(client, 'study_materials', req.body || {});
    if (!preview.ok) {
      return res.status(preview.statusCode).json({
        status: 'error',
        message: preview.message,
      });
    }
    return res.status(200).json({
      status: 'success',
      ...preview,
    });
  } catch (error: any) {
    console.error('Error previewing Study Materials filtered delete:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to preview filtered deletion count',
      error: error.message,
    });
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/study-materials/questions (Batch / Group-Isolated Filtered Deletion)
 * Deletes questions strictly belonging to target_system = 'study_materials' AND the validated TNPSC Group + active filters.
 */
router.delete('/', requireAdminAuth, async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const { ids, deleteAll = false } = req.body || {};

    if (Array.isArray(ids) && ids.length > 0) {
      const validIds = Array.from(
        new Set(ids.filter((id: any) => !isNaN(Number(id)) && Number(id) > 0).map((id: any) => Number(id)))
      );
      if (validIds.length === 0) {
        return res.status(400).json({ status: 'error', message: 'Deletion failed. No records were deleted. Reason: No valid question IDs provided.' });
      }
      await ensureQuestionProtectionSchema();
      const adminUser = (req as any).admin?.username || (req as any).admin?.email || 'admin';
      await client.query('BEGIN');
      let softDel;
      try {
        const eligible = await client.query(
          `SELECT id FROM questions WHERE id = ANY($1::int[]) AND target_system = 'study_materials' AND deleted_at IS NULL`,
          [validIds]
        );
        const eligibleIds = eligible.rows.map((r: any) => Number(r.id));
        softDel = await snapshotAndSoftDeleteQuestions(client, eligibleIds, {
          actionType: 'bulk_delete',
          deletedBy: String(adminUser),
          reason: 'Admin Study Materials bulk delete selected',
        });
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      }

      const deletedSet = new Set(softDel.deletedIds);
      const failedIds = validIds.filter((id) => !deletedSet.has(id));
      const requestedCount = validIds.length;
      const deletedCount = softDel.deletedCount;
      const failedCount = failedIds.length;

      invalidateQuestionCountCaches();

      if (deletedCount === 0) {
        return res.status(404).json({
          status: 'error',
          requestedCount,
          deletedCount: 0,
          failedCount,
          failedIds,
          message: 'Deletion failed. No records were deleted. Reason: Selected questions were not found or were already deleted.',
        });
      }

      const message =
        failedCount > 0
          ? `${deletedCount} questions deleted. ${failedCount} questions could not be deleted.`
          : `${deletedCount} question${deletedCount === 1 ? '' : 's'} successfully deleted.`;

      return res.status(200).json({
        status: 'success',
        message,
        requestedCount,
        deletedCount,
        failedCount,
        failedIds,
        auditLogId: softDel.auditLogId,
      });
    }

    if (deleteAll) {
      const adminUser = (req as any).admin?.username || (req as any).admin?.email || 'admin';
      const outcome = await executeSafeFilteredDelete(client, 'study_materials', {
        ...(req.body || {}),
        deletedBy: String(adminUser),
      } as any);
      if (!outcome.ok) {
        return res.status(outcome.statusCode).json({
          status: 'error',
          deletedCount: 0,
          message: `Deletion failed. No records were deleted. Reason: ${outcome.message}`,
        });
      }
      invalidateQuestionCountCaches();
      return res.status(200).json({
        status: 'success',
        message: outcome.message,
        deletedCount: outcome.deletedCount,
        auditLogId: outcome.auditLogId,
        groupKey: outcome.groupKey,
        groupLabel: outcome.groupLabel,
        mode: outcome.mode,
      });
    }

    return res.status(400).json({ status: 'error', message: 'Invalid deletion request. Provide ids array or deleteAll: true with a valid TNPSC Group.' });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', message: 'Failed to delete Study Materials questions', error: error.message });
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/study-materials/questions/:id (Protected)
 * Deletes a question strictly belonging to Study Materials.
 */
router.delete('/:id(\\d+)', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    await ensureQuestionProtectionSchema();
    const adminUser = (req as any).admin?.username || (req as any).admin?.email || 'admin';
    const eligible = await pool.query(
      `SELECT id FROM questions WHERE id = $1 AND target_system = 'study_materials' AND deleted_at IS NULL`,
      [id]
    );
    if (eligible.rows.length === 0) {
      return res.status(404).json({ status: 'error', deletedCount: 0, message: `Deletion failed. No records were deleted. Reason: Study Materials question #${id} not found.` });
    }
    const softDel = await snapshotAndSoftDeleteQuestions(pool, [id], {
      actionType: 'single_delete',
      deletedBy: String(adminUser),
      reason: 'Admin Study Materials single delete',
    });
    invalidateQuestionCountCaches();
    return res.status(200).json({
      status: 'success',
      deletedCount: softDel.deletedCount,
      auditLogId: softDel.auditLogId,
      message: '1 question successfully deleted.',
    });
  } catch (error: any) {
    return res.status(500).json({ status: 'error', deletedCount: 0, message: `Deletion failed. No records were deleted. Reason: ${error.message}` });
  }
});

export default router;
