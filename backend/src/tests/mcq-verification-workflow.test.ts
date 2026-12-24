import assert from 'assert';
import pool from '../db';
import {
  getGeminiTextJob,
  processSourceTextWithGemini,
  updateGeminiTextJobQuestionsAction,
} from '../services/previousPaperAIService';
import { createPaperFromPastedQuestions } from '../services/previousPapersAdminService';
import { normalizeText } from '../services/questionValidator';

async function main() {
  const tag = `MCQ_VERIFY_${Date.now()}`;
  const createdJobIds: number[] = [];
  const createdPaperIds: number[] = [];
  const insertedQbIds: number[] = [];

  try {
    console.log('=== 1. 25 Unique Valid MCQs Without Official Answer Key -> 25 VERIFIED (0 forced NEEDS_REVIEW) ===');
    const source25 = Array.from({ length: 25 }, (_, idx) => {
      const n = idx + 1;
      const stems = [
        'Which SI unit is used to measure magnetic flux density?',
        'What is the chemical formula of heavy water?',
        'Who proposed the theory of continental drift?',
        'Which fundamental right is guaranteed under Article 21?',
        'What is the escape velocity of Earth in km/s?',
        'Which enzyme breaks down starch into maltose in human saliva?',
        'Where is the headquarters of the Indian Space Research Organisation located?',
        'Which river originates from Amarkantak plateau?',
        'What is the pH of pure neutral water at 25 degrees Celsius?',
        'Who authored the classical Tamil work Silappadikaram?',
        'Which constitutional amendment introduced GST in India?',
        'What type of lens is used to correct myopia?',
        'Which planet in the solar system has the highest albedo?',
        'Which Chola ruler constructed the Brihadisvara Temple at Thanjavur?',
        'What is the atomic number of Carbon?',
        'Which Schedule of the Indian Constitution lists official languages?',
        'What is the unit of electrical resistance?',
        'Which blood group is called the universal donor?',
        'Who founded the Self-Respect Movement in Tamil Nadu?',
        'Which atmospheric layer contains the ozone shield?',
        'What is the value of acceleration due to gravity on Earth surface?',
        'Which crop is classified as a Kharif crop in India?',
        'What is the capital city of the Vijayanagara Empire?',
        'Which metal remains liquid at room temperature?',
        'Who is known as the Father of the Indian Green Revolution?',
      ];
      return `QUESTION ${n}:\n${tag} ${stems[idx]}\nA) Choice A ${n}\nB) Choice B ${n}\nC) Choice C ${n}\nD) Choice D ${n}`;
    }).join('\n\n');

    const job25 = await processSourceTextWithGemini({
      sourceText: source25,
      adminUsername: 'verify_workflow_test',
      asyncMode: false,
      meta: {
        group: 'group1',
        examName: `${tag} Batch 25`,
        year: 2025,
        subject: 'General Studies',
        medium: 'English',
        paperType: 'Prelims',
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
          questionText: b.rawText.split('\n')[1],
          options: {
            A: `Choice A ${b.originalNumber}`,
            B: `Choice B ${b.originalNumber}`,
            C: `Choice C ${b.originalNumber}`,
            D: `Choice D ${b.originalNumber}`,
          },
          originalAnswer: null, // No official answer key in source!
          aiSuggestedAnswer: 'B',
          answerConfidence: 'high',
          explanation: `Standard factual explanation confirming Choice B for item ${b.originalNumber}.`,
          subject: 'General Science', // Same subject & topic for all 25 -> must NEVER be treated as duplicates
          topic: 'Magnetism and Materials',
          medium: 'English',
        })),
        inputTokens: 1000,
        outputTokens: 2000,
        modelUsed: 'gemini-3.5-flash',
      }),
    });

    assert.ok(job25);
    createdJobIds.push(job25!.id);
    assert.equal(job25!.extractedCount, 25);
    assert.equal(job25!.convertedMcqCount, 25);
    assert.equal(job25!.verifiedCount, 25, 'All 25 valid AI-validated MCQs must be VERIFIED, not forced to NEEDS_REVIEW');
    assert.equal(job25!.needsReviewCount, 0, 'Needs Manual Review must be 0');
    assert.equal(job25!.duplicateCount, 0, 'Unique questions sharing same subject/topic must have 0 duplicates');
    assert.equal(job25!.missingAnswerCount, 0, 'Valid AI answers must not be counted as Missing Answers');
    assert.ok(
      job25!.extractedQuestions.every((q) => q.verificationSource.includes('No Official Source Key')),
      'Must preserve accurate provenance without falsely claiming independent source key verification'
    );
    console.log('PASS: 25/25 valid MCQs without source key classified VERIFIED with 0 false NEEDS_REVIEW and 0 false duplicates.');

    console.log('=== 2. Approve All Verified + Reject + Delete + Edit Status Counters & DB Persistence ===');
    const approveAllRes = await updateGeminiTextJobQuestionsAction(job25!.id, { type: 'approve_all_verified' });
    assert.equal(approveAllRes.updatedCount, 25);
    assert.equal(approveAllRes.metrics.verifiedCount, 0);
    assert.equal(approveAllRes.metrics.approvedCount, 25);

    const q2ClientId = approveAllRes.job!.extractedQuestions[1].clientId;
    const rejectRes = await updateGeminiTextJobQuestionsAction(job25!.id, {
      type: 'reject',
      clientIds: [q2ClientId],
    });
    assert.equal(rejectRes.metrics.approvedCount, 24);
    assert.equal(rejectRes.metrics.rejectedCount, 1);
    assert.equal(rejectRes.metrics.needsReviewCount, 0, 'Rejecting MUST set REJECTED, NOT NEEDS_REVIEW');
    assert.equal(rejectRes.job!.extractedQuestions[1].verificationStatus, 'REJECTED');

    const q25ClientId = rejectRes.job!.extractedQuestions[24].clientId;
    const deleteRes = await updateGeminiTextJobQuestionsAction(job25!.id, {
      type: 'delete',
      clientIds: [q25ClientId],
    });
    assert.equal(deleteRes.metrics.extractedCount, 24);
    assert.equal(deleteRes.metrics.approvedCount, 23);
    assert.equal(deleteRes.metrics.rejectedCount, 1);
    const reloaded = await getGeminiTextJob(job25!.id);
    assert.equal(reloaded!.extractedCount, 24);
    assert.equal(reloaded!.approvedCount, 23);
    assert.equal(reloaded!.rejectedCount, 1);
    console.log('PASS: Approve All Verified, individual Reject -> REJECTED, Delete & live DB counters verified.');

    console.log('=== 3. Mixed Status Classification: Conflict, Low-Confidence, Duplicate (Normalized), Missing Answer & Valid Approval Guards ===');
    const mixedSource = [
      `QUESTION 1:\n${tag} What is Newtons Second Law of Motion?  \nA) F=ma\nB) E=mc2\nC) V=IR\nD) PV=nRT`,
      `QUESTION 2:\n${tag}   what is newtons second law of motion?!\nA) F=ma\nB) E=mc2\nC) V=IR\nD) PV=nRT`, // Normalized duplicate of Q1!
      `QUESTION 3:\n${tag} Ambiguous historical date without source consensus?\nA) 1905\nB) 1906\nC) 1907\nD) 1908\nANSWER: A`, // Source vs AI conflict
      `QUESTION 4:\n${tag} Incomplete answer question with no key or suggestion?\nA) Opt 1\nB) Opt 2\nC) Opt 3\nD) Opt 4`, // Missing answer
      `QUESTION 5:\n${tag} Valid review item that admin approves into staging?\nA) Delhi\nB) Chennai\nC) Mumbai\nD) Kolkata`, // Preliminary -> NEEDS_REVIEW -> admin approves
    ].join('\n\n');

    const mixedJob = await processSourceTextWithGemini({
      sourceText: mixedSource,
      adminUsername: 'verify_workflow_test',
      asyncMode: false,
      meta: {
        group: 'group4',
        examName: `${tag} Mixed`,
        year: 2025,
        subject: 'General Studies',
        medium: 'English',
        paperType: 'Prelims',
        expectedQuestions: 5,
      },
      settings: {
        model: 'gemini-3.5-flash',
        batchSize: 10,
        expectedQuestions: 5,
        answerVerificationEnabled: true,
        explanationGenerationEnabled: true,
        subjectClassificationEnabled: true,
        duplicateDetectionEnabled: true,
      },
      mockGeminiFn: async (blocks) => ({
        questions: blocks.map((b) => {
          const n = Number(b.originalNumber);
          if (n === 1) {
            return {
              sourceQuestionId: b.sourceQuestionId,
              originalQuestionNumber: '1',
              questionText: `${tag} What is Newtons Second Law of Motion?  `,
              options: { A: 'F=ma', B: 'E=mc2', C: 'V=IR', D: 'PV=nRT' },
              originalAnswer: null,
              aiSuggestedAnswer: 'A',
              answerConfidence: 'high',
              explanation: 'Force equals mass times acceleration per Newtons Second Law.',
              subject: 'General Science',
              medium: 'English',
            };
          }
          if (n === 2) {
            return {
              sourceQuestionId: b.sourceQuestionId,
              originalQuestionNumber: '2',
              questionText: `${tag}   what is newtons second law of motion?!`,
              options: { A: 'F=ma', B: 'E=mc2', C: 'V=IR', D: 'PV=nRT' },
              originalAnswer: null,
              aiSuggestedAnswer: 'A',
              answerConfidence: 'high',
              explanation: 'Normalized duplicate formatting difference test.',
              subject: 'General Science',
              medium: 'English',
            };
          }
          if (n === 3) {
            return {
              sourceQuestionId: b.sourceQuestionId,
              originalQuestionNumber: '3',
              questionText: `${tag} Ambiguous historical date without source consensus?`,
              options: { A: '1905', B: '1906', C: '1907', D: '1908' },
              originalAnswer: 'A',
              aiSuggestedAnswer: 'C',
              explanation: 'Answer conflict between source A and AI suggestion C.',
              subject: 'Indian History',
              medium: 'English',
            };
          }
          if (n === 4) {
            return {
              sourceQuestionId: b.sourceQuestionId,
              originalQuestionNumber: '4',
              questionText: `${tag} Incomplete answer question with no key or suggestion?`,
              options: { A: 'Opt 1', B: 'Opt 2', C: 'Opt 3', D: 'Opt 4' },
              originalAnswer: null,
              aiSuggestedAnswer: null,
              explanation: '',
              subject: 'General Studies',
              medium: 'English',
            };
          }
          return {
            sourceQuestionId: b.sourceQuestionId,
            originalQuestionNumber: '5',
            questionText: `${tag} Valid review item that admin approves into staging?`,
            options: { A: 'Delhi', B: 'Chennai', C: 'Mumbai', D: 'Kolkata' },
            originalAnswer: null,
            aiSuggestedAnswer: 'A',
            answerConfidence: 'low',
            explanation: 'AI reported low confidence; manual confirmation helpful.',
            subject: 'Indian Geography',
            medium: 'English',
          };
        }),
        inputTokens: 400,
        outputTokens: 600,
        modelUsed: 'gemini-3.5-flash',
      }),
    });

    assert.ok(mixedJob);
    createdJobIds.push(mixedJob!.id);
    const qs = mixedJob!.extractedQuestions;
    assert.equal(qs[0].verificationStatus, 'VERIFIED', 'Original question must stay VERIFIED');
    assert.equal(qs[0].isDuplicate, false);
    assert.equal(qs[1].verificationStatus, 'DUPLICATE', 'Only normalized duplicate counterpart must be flagged DUPLICATE');
    assert.equal(qs[1].isDuplicate, true);
    assert.equal(qs[1].duplicateOfNumber, 1);
    assert.equal(qs[2].verificationStatus, 'NEEDS_REVIEW', 'Answer conflict must be NEEDS_REVIEW');
    assert.equal(qs[3].verificationStatus, 'MISSING_ANSWER', 'Null answer must be MISSING_ANSWER');
    assert.equal(qs[4].verificationStatus, 'NEEDS_REVIEW', 'Low confidence AI suggestion must be NEEDS_REVIEW');

    // Attempt to approve DUPLICATE (Q2) & MISSING_ANSWER (Q4) -> must be blocked!
    const badApprove = await updateGeminiTextJobQuestionsAction(mixedJob!.id, {
      type: 'approve',
      clientIds: [qs[1].clientId, qs[3].clientId],
    });
    assert.equal(badApprove.updatedCount, 0, 'Genuinely duplicate/missing-answer items must NOT be approved');
    assert.equal(badApprove.skippedInvalid.length, 2);

    // Admin approves valid NEEDS_REVIEW item (Q5) -> becomes APPROVED and can save to Staging!
    const validReviewApprove = await updateGeminiTextJobQuestionsAction(mixedJob!.id, {
      type: 'approve',
      clientIds: [qs[4].clientId],
    });
    assert.equal(validReviewApprove.updatedCount, 1);
    const approvedQ5 = validReviewApprove.job!.extractedQuestions[4];
    assert.equal(approvedQ5.verificationStatus, 'APPROVED');
    assert.equal(approvedQ5.isApproved, true);

    // Admin fills answer on Q4 -> transitions from MISSING_ANSWER to VERIFIED
    const fixedQ4Res = await updateGeminiTextJobQuestionsAction(mixedJob!.id, {
      type: 'update_question',
      clientId: qs[3].clientId,
      patch: { correctAnswer: 2 },
    });
    assert.equal(fixedQ4Res.job!.extractedQuestions[3].verificationStatus, 'VERIFIED');
    assert.equal(fixedQ4Res.metrics.missingAnswerCount, 0);

    // Verify approved NEEDS_REVIEW question persists into PYP staging as is_approved = true without auto-publishing
    const stagedPaper = await createPaperFromPastedQuestions({
      group: 'group4',
      year: 2025,
      paperTitle: `${tag} Approved Review Staging`,
      medium: 'English',
      questions: [
        {
          originalQuestionNumber: approvedQ5.originalQuestionNumber,
          questionText: approvedQ5.questionText,
          optionA: approvedQ5.optionA,
          optionB: approvedQ5.optionB,
          optionC: approvedQ5.optionC,
          optionD: approvedQ5.optionD,
          correctAnswer: approvedQ5.correctAnswer,
          verificationStatus: approvedQ5.verificationStatus,
          verificationSource: approvedQ5.verificationSource,
          isApproved: approvedQ5.isApproved,
          explanation: approvedQ5.explanation,
          subject: approvedQ5.subject,
          topic: approvedQ5.topic,
        },
      ],
    });
    assert.ok(stagedPaper?.paper.id);
    createdPaperIds.push(stagedPaper!.paper.id);
    assert.equal(stagedPaper!.paper.status, 'staging');
    assert.equal(stagedPaper!.questions[0].isApproved, true);
    assert.equal(stagedPaper!.questions[0].needsReview, false);

    // Verify normalizeText matches punctuation/case/space differences identically
    assert.equal(
      normalizeText('  What is Newtons   Second Law?! '),
      normalizeText('what is newtons second law')
    );

    // Verify approve_all transitions every question in mixedJob to APPROVED in DB
    const approveAllActionRes = await updateGeminiTextJobQuestionsAction(mixedJob!.id, { type: 'approve_all' });
    assert.equal(approveAllActionRes.updatedCount, mixedJob!.extractedCount);
    assert.equal(approveAllActionRes.metrics.approvedCount, mixedJob!.extractedCount);
    console.log('PASS: Mixed status transitions, guards, normalized duplicate detection, approve_all, and staging persistence verified.');
  } finally {
    if (createdJobIds.length > 0) {
      await pool.query(`DELETE FROM previous_paper_ai_text_jobs WHERE id = ANY($1::int[])`, [createdJobIds]);
    }
    if (createdPaperIds.length > 0) {
      await pool.query(`DELETE FROM previous_year_papers WHERE id = ANY($1::int[])`, [createdPaperIds]);
    }
    if (insertedQbIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [insertedQbIds]);
    }
    await pool.end();
  }

  console.log('\nALL MCQ VERIFICATION WORKFLOW TESTS PASSED.');
}

main().catch((err) => {
  console.error('MCQ VERIFICATION WORKFLOW TEST FAILED:', err);
  process.exit(1);
});
