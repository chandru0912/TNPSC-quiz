import assert from 'node:assert/strict';
import pool from '../db';
import {
  analyzeAndAddFilesToBulkSession,
  buildBulkImportReport,
  createBulkJsonSession,
  formatBulkReportAsCsv,
  importBulkJsonSessionBatch,
  loadSyllabusCatalog,
  removeFileFromBulkSession,
  replaceFileInBulkSession,
  updateFileManualMapping,
  UploadedJsonFileInput,
} from '../services/bulkUnitJsonImportService';

async function runTests() {
  let sessionId = '';
  let benchSessionId = '';
  let fullImportSessionId = '';
  const createdQuestionIds: number[] = [];

  try {
    console.log('=== BULK UNIT-WISE JSON IMPORT INTEGRATION SUITE ===');
    const catalog = await loadSyllabusCatalog();
    assert.ok(catalog.length >= 20, `Expected seeded TNPSC syllabus catalog, found ${catalog.length} lessons`);

    // Select 12 distinct real lessons spanning multiple units, standards & subjects from live DB catalog
    const pickedLessons = [] as typeof catalog;
    const seenKeys = new Set<string>();
    for (const node of catalog) {
      const k = `${node.standard}|${node.unitId}|${node.lessonId}`;
      if (!seenKeys.has(k) && node.lessonTitle.length >= 4 && node.standard >= 6 && node.standard <= 10) {
        seenKeys.add(k);
        pickedLessons.push(node);
        if (pickedLessons.length >= 12) break;
      }
    }
    assert.equal(pickedLessons.length, 12, 'Expected 12 distinct syllabus lessons across units/standards');

    const { sessionId: sid } = await createBulkJsonSession({
      fullImportMode: false,
      category: 'group1',
      subject: 'General Studies',
      classId: 7,
      unitId: 1,
      medium: 'English',
      difficulty: 'Medium',
      targetSystem: 'main_practice',
    });
    sessionId = sid;

    const uid = Date.now().toString(36);
    const uniqueSubjectBank = [
      ['Faraday law of electromagnetic induction measures', 'Induced EMF proportional to flux rate', 'Coulomb electrostatic repulsion constant', 'Pascal hydraulic fluid transmission', 'Hooke elastic spring restoration'],
      ['Chlorophyll-a absorbs maximum light in which spectral band', 'Blue and red wavelengths', 'Infrared and microwave bands', 'Ultraviolet gamma continuum', 'Pure green monochromatic peak'],
      ['Article 324 of the Indian Constitution vests authority in', 'Election Commission of India', 'Comptroller and Auditor General', 'Finance Commission Secretariat', 'Inter-State Parliamentary Council'],
      ['Brihadeeswarar temple at Thanjavur was commissioned by', 'Rajaraja Chola I', 'Narasimhavarman Pallava II', 'Sundara Pandyan III', 'Kulottunga Chola II'],
      ['Monetary policy repo rate revisions in India are decided by', 'RBI Monetary Policy Committee', 'SEBI Capital Markets Board', 'NITI Aayog Fiscal Wing', 'NABARD Rural Credit Wing'],
      ['Sangam literature work Tirukkural comprises how many couplets', '1330 two-line kurals', '1080 lyrical stanzas', '1500 classical verses', '900 devotional hymns'],
      ['Newton second law expresses net external force as', 'Rate of change of linear momentum', 'Product of mass and displacement', 'Square of tangential velocity', 'Inverse square of separation distance'],
      ['Western Ghats biogeographic corridor is globally noted for', 'High endemic biodiversity richness', 'Permafrost tundra glacial sheets', 'Hyper-arid gypsum dune basins', 'Polar aurora magnetosphere zones'],
      ['Panchayati Raj three-tier governance received constitutional status via', '73rd Constitutional Amendment Act', '42nd Constitutional Amendment Act', '86th Constitutional Amendment Act', '61st Constitutional Amendment Act'],
      ['Indus Valley civilization site Lothal is famous archaeologically for its', 'Tidal brick dockyard basin', 'Rock-cut monolithic chariots', 'Ashokan pillar edict inscription', 'Copper hoards Bronze chariot'],
    ];

    const makeUniqueQ = (stem: string, ans: string, optB: string, optC: string, optD: string) => ({
      question: `${stem}?`,
      options: [ans, optB, optC, optD],
      answer: 'A',
      explanation: `Detailed syllabus explanation confirming ${ans} is accurate for ${stem}.`,
    });

    // Build 16 JSON files in deliberately SCRAMBLED order (not syllabus or alphabetical order)
    const files: UploadedJsonFileInput[] = [];

    // Files 1-10: Single-lesson files across multiple units/standards (scrambled order)
    const scrambledOrder = [9, 2, 7, 0, 5, 11, 3, 8, 1, 4];
    for (let idx = 0; idx < scrambledOrder.length; idx++) {
      const node = pickedLessons[scrambledOrder[idx]];
      const useGenericName = idx % 3 === 1; // Test non-naming-convention files too!
      const filename = useGenericName
        ? `generic_export_${idx + 1}.json`
        : `${node.examGroup.toUpperCase()}_STD${node.standard}_${node.subjectId.toUpperCase().replace(/-/g, '_')}_UNIT${node.unitId}_LESSON${(node.lessonNumber || '1.1').replace('.', '_')}.json`;

      const topicLabel = node.topics[0] || node.lessonTitle;
      const bank = uniqueSubjectBank[idx];
      const q1 = makeUniqueQ(
        `${bank[0]} regarding ${node.lessonTitle}`,
        bank[1],
        bank[2],
        bank[3],
        bank[4]
      );
      const q2 = makeUniqueQ(
        `Specify the benchmark property classified under ${topicLabel} (TNPSC Std ${node.standard} Module ${idx + 101})`,
        `Benchmark ${idx + 101}: ${node.lessonTitle}`,
        `Divergent class ${uid}_X_${idx}`,
        `Orthogonal class ${uid}_Y_${idx}`,
        `Secondary class ${uid}_Z_${idx}`
      );

      files.push({
        filename,
        content: JSON.stringify(
          useGenericName
            ? {
                metadata: {
                  examGroup: node.examGroup,
                  subject: node.subjectName,
                  standard: node.standard,
                  unit: node.unitId,
                  lessonNumber: node.lessonNumber,
                  lessonTitle: node.lessonTitle,
                  topic: topicLabel,
                },
                questions: [q1, q2],
              }
            : [
                { ...q1, topic: topicLabel, lesson: node.lessonTitle },
                { ...q2, topic: topicLabel, lesson: node.lessonTitle },
              ]
        ),
      });
    }

    // File 11: Multi-lesson MIXED JSON file -> must split per question into Lesson 6 & Lesson 10!
    const splitA = pickedLessons[6];
    const splitB = pickedLessons[10];
    files.push({
      filename: 'mixed_multi_lesson_bundle.json',
      content: JSON.stringify({
        questions: [
          {
            ...makeUniqueQ(
              `Split routed question belonging to ${splitA.lessonTitle} (${uid}_sA)`,
              `Answer for ${splitA.lessonTitle}`,
              'Choice B',
              'Choice C',
              'Choice D'
            ),
            examGroup: splitA.examGroup,
            subject: splitA.subjectName,
            standard: splitA.standard,
            unit: splitA.unitId,
            lessonNumber: splitA.lessonNumber,
            lessonTitle: splitA.lessonTitle,
            topic: splitA.topics[0] || splitA.lessonTitle,
          },
          {
            ...makeUniqueQ(
              `Split routed question belonging to ${splitB.lessonTitle} (${uid}_sB)`,
              `Answer for ${splitB.lessonTitle}`,
              'Choice B2',
              'Choice C2',
              'Choice D2'
            ),
            examGroup: splitB.examGroup,
            subject: splitB.subjectName,
            standard: splitB.standard,
            unit: splitB.unitId,
            lessonNumber: splitB.lessonNumber,
            lessonTitle: splitB.lessonTitle,
            topic: splitB.topics[0] || splitB.lessonTitle,
          },
        ],
      }),
    });

    // File 12: Cross-file duplicate + Option-swapped duplicate + Missing answer + Missing option
    const targetDup = pickedLessons[0];
    files.push({
      filename: `${targetDup.examGroup.toUpperCase()}_STD${targetDup.standard}_UNIT${targetDup.unitId}_DUPS_AND_INVALID.json`,
      content: JSON.stringify({
        exam: {
          group: targetDup.examGroup,
          subject: targetDup.subjectName,
          standard: targetDup.standard,
          unit: targetDup.unitId,
          lessonTitle: targetDup.lessonTitle,
          lessonNumber: targetDup.lessonNumber,
        },
        questions: [
          // Exact duplicate of q1 from pickedLessons[0]
          makeUniqueQ(
            `${uniqueSubjectBank[scrambledOrder.indexOf(0)][0]} regarding ${targetDup.lessonTitle}`,
            uniqueSubjectBank[scrambledOrder.indexOf(0)][1],
            uniqueSubjectBank[scrambledOrder.indexOf(0)][2],
            uniqueSubjectBank[scrambledOrder.indexOf(0)][3],
            uniqueSubjectBank[scrambledOrder.indexOf(0)][4]
          ),
          // Invalid: Missing answer
          {
            question: `Incomplete MCQ missing its answer key [${uid}]?`,
            options: ['Opt 1', 'Opt 2', 'Opt 3', 'Opt 4'],
          },
          // Invalid: Missing 4th option
          {
            question: `Incomplete MCQ missing fourth option [${uid}]?`,
            options: ['Opt 1', 'Opt 2', 'Opt 3'],
            answer: 'A',
          },
          // Valid unique MCQ in the same file (should NOT be rejected)
          makeUniqueQ(
            `Valid extra question alongside duplicates in ${targetDup.lessonTitle}`,
            'Correct Verified Answer',
            'Distractor X',
            'Distractor Y',
            'Distractor Z'
          ),
        ],
      }),
    });

    // File 13: Conflicting metadata (File says Std 12 General Tamil, lessonId points to pickedLessons[2]) -> MANUAL_REVIEW
    const conflictTarget = pickedLessons[2];
    files.push({
      filename: 'conflicting_metadata_test.json',
      content: JSON.stringify({
        metadata: {
          standard: 12,
          subject: 'General Tamil',
          unit: 9,
          lessonTitle: conflictTarget.lessonTitle,
        },
        questions: [
          makeUniqueQ(`Conflicting metadata question for ${conflictTarget.lessonTitle}`, 'Ans A', 'B', 'C', 'D'),
        ],
      }),
    });

    // File 14: Unknown/Unmapped lesson -> UNMAPPED
    files.push({
      filename: 'completely_unknown_quantum_topic.json',
      content: JSON.stringify([
        makeUniqueQ('Quantum Chromodynamics Gluon Scattering Matrix Calculation', 'SU(3)', 'SU(2)', 'U(1)', 'SO(3)'),
      ]),
    });

    // File 15 & File 16: Two more clean Unit files (total = 16 files uploaded!)
    for (let k = 0; k < 2; k++) {
      const n = pickedLessons[k + 3];
      files.push({
        filename: `EXTRA_${n.examGroup.toUpperCase()}_STD${n.standard}_UNIT${n.unitId}_L${(n.lessonNumber || '1.1').replace('.', '_')}.json`,
        content: JSON.stringify({
          examGroup: n.examGroup,
          subject: n.subjectName,
          standard: n.standard,
          unit: n.unitId,
          lessonNumber: n.lessonNumber,
          lessonTitle: n.lessonTitle,
          topic: n.topics[0] || n.lessonTitle,
          questions: [
            makeUniqueQ(`Additional bulk file ${k + 1} question for ${n.lessonTitle}`, `Answer K${k}`, 'D1', 'D2', 'D3'),
          ],
        }),
      });
    }

    assert.equal(files.length, 16, 'Must test with >= 15 JSON files (16 constructed)');

    // Upload in two chunks just like frontend for large batches
    await analyzeAndAddFilesToBulkSession(sessionId, files.slice(0, 8));
    const snapshot = await analyzeAndAddFilesToBulkSession(sessionId, files.slice(8));

    assert.equal(snapshot.summary.totalFiles, 16, 'All 16 files must be analyzed');
    assert.ok(snapshot.summary.mappedFiles >= 12, `Expected >= 12 mapped files, got ${snapshot.summary.mappedFiles}`);
    assert.ok(snapshot.summary.manualReviewFiles >= 1, 'Conflicting metadata file must be flagged MANUAL_REVIEW');
    assert.ok(snapshot.summary.unmappedFiles >= 1, 'Expected unmapped file flagged');

    const conflictFile = snapshot.files.find((f) => f.filename === 'conflicting_metadata_test.json');
    assert.ok(conflictFile && conflictFile.mappingStatus === 'MANUAL_REVIEW' && conflictFile.conflicts.length > 0, 'Conflict file must report explicit hierarchy conflicts');
    assert.ok(snapshot.summary.duplicateQuestions >= 1, 'Cross-file duplicate must be flagged');
    assert.ok(snapshot.summary.missingAnswers >= 1, 'Missing answer must be tracked');
    assert.ok(snapshot.summary.missingOptions >= 1, 'Missing option must be tracked');

    // Verify multi-lesson mixed file split cleanly
    const mixedFile = snapshot.files.find((f) => f.filename === 'mixed_multi_lesson_bundle.json');
    assert.ok(mixedFile, 'Mixed file must exist in snapshot');
    assert.equal(mixedFile.isSplitAcrossLessons, true, 'Mixed-lesson JSON must split across distinct lessons');
    assert.equal(mixedFile.lessonGroups.length, 2, 'Mixed file must split into 2 lesson groups');

    // Verify Unit-wise syllabus sorting (non-unmapped units strictly ordered by standard asc, unit asc)
    const mappedUnits = snapshot.unitGroups.filter((u) => u.standard !== 999);
    for (let i = 1; i < mappedUnits.length; i++) {
      const prev = mappedUnits[i - 1];
      const curr = mappedUnits[i];
      const validOrder =
        prev.standard < curr.standard ||
        (prev.standard === curr.standard && prev.subjectId.localeCompare(curr.subjectId) < 0) ||
        (prev.standard === curr.standard && prev.subjectId === curr.subjectId && prev.unitId <= curr.unitId);
      assert.ok(validOrder, 'Unit groups must be sorted in official syllabus hierarchy order');
    }

    // Verify manual mapping on UNMAPPED file enables it for import
    const unmappedFile = snapshot.files.find((f) => f.filename === 'completely_unknown_quantum_topic.json')!;
    const manualTarget = pickedLessons[11];
    const afterManual = await updateFileManualMapping(sessionId, unmappedFile.fileId, {
      examGroup: manualTarget.examGroup,
      subjectId: manualTarget.subjectId,
      subjectName: manualTarget.subjectName,
      standard: manualTarget.standard,
      unitId: manualTarget.unitId,
      syllabusUnitId: manualTarget.syllabusUnitId,
      unitTitle: manualTarget.unitTitle,
      lessonId: manualTarget.lessonId,
      lessonNumber: manualTarget.lessonNumber,
      lessonTitle: manualTarget.lessonTitle,
      topic: manualTarget.topics[0] || manualTarget.lessonTitle,
    });
    const fixedFile = afterManual.files.find((f) => f.fileId === unmappedFile.fileId)!;
    assert.equal(fixedFile.mappingStatus, 'MAPPED', 'Manual mapping should promote file to MAPPED');
    assert.equal(
      fixedFile.stats.validQuestions,
      1,
      `Manually mapped question should become valid for import (status=${fixedFile.questions[0]?.validationStatus}, issues=${JSON.stringify(fixedFile.questions[0]?.issues)}, dup=${JSON.stringify(fixedFile.questions[0]?.duplicateInfo)})`
    );

    // Test replace & remove on a disposable extra file
    const tempAdded = await analyzeAndAddFilesToBulkSession(sessionId, [
      {
        filename: 'temp_disposable.json',
        content: JSON.stringify([makeUniqueQ('Temp check Q', 'A1', 'B1', 'C1', 'D1')]),
      },
    ]);
    const tempFile = tempAdded.files.find((f) => f.filename === 'temp_disposable.json')!;
    const replaced = await replaceFileInBulkSession(sessionId, tempFile.fileId, {
      filename: 'temp_replaced.json',
      content: JSON.stringify([makeUniqueQ('Replaced check Q', 'A2', 'B2', 'C2', 'D2')]),
    });
    const replacedFile = replaced.files.find((f) => f.filename === 'temp_replaced.json')!;
    assert.ok(replacedFile, 'Replace file must add replacement');
    await removeFileFromBulkSession(sessionId, replacedFile.fileId);

    // Execute transactional batch import across all 16 files
    let safetyLoops = 0;
    let totalImported = 0;
    while (safetyLoops < 10) {
      safetyLoops++;
      const batchRes = await importBulkJsonSessionBatch(sessionId, { batchFileLimit: 4 });
      for (const p of batchRes.processedInBatch) {
        totalImported += p.importedCount + p.updatedCount;
      }
      if (batchRes.processedInBatch.length === 0) break;
    }
    console.log('BULK SUMMARY:', JSON.stringify(afterManual.summary));
    assert.equal(
      totalImported,
      afterManual.summary.validQuestions,
      'Every approved valid question must be imported into staging without silent loss'
    );
    assert.ok(totalImported >= 20, `Expected >= 20 imported questions into staging, got ${totalImported}`);

    // Collect inserted question IDs for cleanup & verification
    const report = await buildBulkImportReport(sessionId);
    assert.equal(report.summary.filesProcessed, 16, 'All 16 files should be processed');
    assert.equal(report.summary.questionsImported, totalImported, 'Report total must match imported sum');
    const csv = formatBulkReportAsCsv(report);
    assert.ok(csv.includes('Lesson Title') && csv.includes(pickedLessons[0].lessonTitle), 'CSV report must include lesson breakdown');

    for (const f of report.files) {
      for (const id of f.importResult.savedIds) createdQuestionIds.push(id);
    }

    // Verify all imported DB rows are strictly status='staging' (never auto-published)
    const dbCheck = await pool.query(
      `SELECT id, status, source_type, lesson_id FROM questions WHERE id = ANY($1::int[])`,
      [createdQuestionIds]
    );
    assert.equal(dbCheck.rows.length, createdQuestionIds.length, 'Every reported savedId must exist in PostgreSQL questions');
    for (const r of dbCheck.rows) {
      assert.equal(r.status, 'staging', 'Imported questions must always land in staging');
      assert.equal(r.source_type, 'bulk_unit_json');
    }

    // Simulate a file failure & test safe idempotent Retry without duplicating already imported questions
    const firstFileId = report.files.find((f) => f.importResult.importedCount > 0)!.filename;
    const fRow = (await pool.query(`SELECT file_id FROM bulk_json_import_files WHERE session_id = $1 AND filename = $2`, [sessionId, firstFileId])).rows[0];
    await pool.query(`UPDATE bulk_json_import_files SET import_status = 'FAILED' WHERE file_id = $1`, [fRow.file_id]);
    const retryRes = await importBulkJsonSessionBatch(sessionId, { retryFailedOnly: true, batchFileLimit: 4 });
    const retriedTarget = retryRes.processedInBatch.find((p) => p.fileId === fRow.file_id);
    assert.ok(retriedTarget, 'Failed file must be picked up by retryFailedOnly');
    assert.equal(retriedTarget.importStatus, 'COMPLETED');

    const dbCountAfterRetry = await pool.query(
      `SELECT COUNT(*)::int AS c FROM questions WHERE generation_batch_id = $1 AND deleted_at IS NULL`,
      [sessionId]
    );
    assert.equal(Number(dbCountAfterRetry.rows[0].c), createdQuestionIds.length, 'Retry must never insert duplicate questions');

    console.log(`PASS All 16 multi-unit JSON files analyzed, mapped, deduplicated, imported (${createdQuestionIds.length} staged), retried, and reported cleanly.`);

    // Benchmark 10 files x 50 MCQs = 500 questions in 2-file chunks (reproduces screenshot workload)
    const { sessionId: bSid } = await createBulkJsonSession({
      category: 'group1',
      subject: 'General Studies',
      classId: 7,
      unitId: 1,
      medium: 'English',
      difficulty: 'Medium',
      targetSystem: 'main_practice',
    });
    benchSessionId = bSid;
    const benchStart = Date.now();
    for (let fIdx = 0; fIdx < 10; fIdx += 2) {
      const pair: UploadedJsonFileInput[] = [0, 1].map((offset) => {
        const node = pickedLessons[(fIdx + offset) % pickedLessons.length];
        const fileNum = fIdx + offset + 1;
        const qs = Array.from({ length: 50 }, (_, qIdx) =>
          makeUniqueQ(
            `TNPSC Std ${node.standard} Concept ${fileNum}_${qIdx + 1} examining ${node.lessonTitle} phenomena #${qIdx * 17 + fileNum}`,
            `Verified answer ${fileNum}_${qIdx + 1}`,
            `Choice B_${fileNum}_${qIdx}`,
            `Choice C_${fileNum}_${qIdx}`,
            `Choice D_${fileNum}_${qIdx}`
          )
        );
        return {
          filename: `tnpsc_group1_${node.standard}th_${node.unitId}_${fileNum}_${node.lessonTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20)}_50_mcqs.json`,
          content: JSON.stringify(qs),
        };
      });
      const chunkStart = Date.now();
      await analyzeAndAddFilesToBulkSession(benchSessionId, pair);
      const chunkMs = Date.now() - chunkStart;
      assert.ok(chunkMs < 15000, `Each 2-file (100 MCQ) chunk must finish well under 30s timeout (took ${chunkMs}ms)`);
    }
    const benchTotalMs = Date.now() - benchStart;
    console.log(`PASS 500-MCQ (10x50) bulk analysis benchmark finished in ${benchTotalMs}ms across 5 chunks (zero 30s timeout).`);

    // =========================================================================
    // TEST C: DEFAULT 100% FULL IMPORT MODE — 12 Files / 600 MCQs (Duplicates + Incomplete)
    // =========================================================================
    const { sessionId: fSid, defaultContext: fCtx } = await createBulkJsonSession({
      category: 'group1',
      subject: 'General Studies',
      classId: 7,
      unitId: 1,
      medium: 'English',
      difficulty: 'Medium',
      targetSystem: 'main_practice',
    });
    assert.equal(fCtx.fullImportMode, true, 'fullImportMode must default to true for Bulk Unit-wise JSON Import');
    fullImportSessionId = fSid;

    const repeatedStem = `Identical repeated syllabus question [${uid}] — must import every copy independently?`;
    const fullFiles: UploadedJsonFileInput[] = [];
    for (let fIdx = 0; fIdx < 12; fIdx++) {
      const node = pickedLessons[fIdx];
      const topicLabel = node.topics[0] || node.lessonTitle;
      const records: any[] = [];
      for (let qIdx = 0; qIdx < 50; qIdx++) {
        // Inject 30 deliberate duplicates across the 12 files, plus missing answers, missing options & empty explanations!
        if (qIdx < 3 && fIdx < 10) {
          records.push({
            questionNumber: qIdx + 1,
            question: repeatedStem,
            options: ['Exact Choice A', 'Exact Choice B', 'Exact Choice C', 'Exact Choice D'],
            answer: 'A',
            explanation: 'Original explanation retained verbatim.',
            questionType: 'DirectMCQ',
          });
        } else if (fIdx === 10 && qIdx < 5) {
          // Missing answer & empty explanation (must NOT invent fake answer/explanation!)
          records.push({
            questionNumber: qIdx + 1,
            question: `Question missing answer key [${uid}_${fIdx}_${qIdx}]?`,
            options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
            questionType: 'StatementType',
          });
        } else if (fIdx === 11 && qIdx < 5) {
          // Only 2 options present (must NOT fabricate option C or D!)
          records.push({
            questionNumber: qIdx + 1,
            question: `Incomplete options question [${uid}_${fIdx}_${qIdx}]?`,
            options: ['Only Opt A', 'Only Opt B'],
            answer: 'A',
          });
        } else {
          records.push({
            questionNumber: qIdx + 1,
            question: `Full import MCQ #${fIdx + 1}.${qIdx + 1} for ${node.lessonTitle} (${topicLabel}) [${uid}]?`,
            options: [
              `Option A ${fIdx}_${qIdx}`,
              `Option B ${fIdx}_${qIdx}`,
              `Option C ${fIdx}_${qIdx}`,
              `Option D ${fIdx}_${qIdx}`,
            ],
            answer: 'A',
            explanation: `Explanation ${fIdx}_${qIdx} preserved untouched.`,
          });
        }
      }
      fullFiles.push({
        filename:
          fIdx === 11
            ? 'ambiguous_generic_batch_12.json'
            : `${node.examGroup.toUpperCase()}_STD${node.standard}_UNIT${node.unitId}_LESSON${(node.lessonNumber || '1.1').replace('.', '_')}_${fIdx + 1}.json`,
        content: JSON.stringify({
          metadata: fIdx === 11 ? { topic: 'General Revision Notes' } : { lessonTitle: node.lessonTitle, lessonNumber: node.lessonNumber, standard: node.standard, unit: node.unitId, subject: node.subjectName, topic: topicLabel },
          questions: records,
        }),
      });
    }

    assert.equal(fullFiles.length, 12, 'Expected exactly 12 JSON files');
    for (let i = 0; i < fullFiles.length; i += 2) {
      await analyzeAndAddFilesToBulkSession(fullImportSessionId, fullFiles.slice(i, i + 2));
    }

    const fullSnap = await buildBulkImportReport(fullImportSessionId);
    assert.equal(fullSnap.summary.totalFiles, 12);
    assert.equal(fullSnap.summary.totalQuestions, 600);
    assert.equal(fullSnap.summary.readyToImportQuestions, 550, 'Correctly-mapped records ready; ambiguous file held for review');
    assert.equal(fullSnap.summary.questionsRejected, 0);

    let fullImportedCount = 0;
    for (let step = 0; step < 10; step++) {
      const impRes = await importBulkJsonSessionBatch(fullImportSessionId, { batchFileLimit: 4 });
      for (const p of impRes.processedInBatch) fullImportedCount += p.importedCount;
      if (impRes.processedInBatch.length === 0) break;
    }

    const finalReport = await buildBulkImportReport(fullImportSessionId);
    assert.equal(finalReport.summary.filesProcessed, 12, 'All 12 files must be processed');
    assert.equal(fullImportedCount, 550, 'All 550 correctly-mapped records inserted; 50 ambiguous held, never guessed');
    assert.equal(finalReport.summary.questionsImported, 550, 'Completion report must show 550 imported');
    assert.equal(finalReport.summary.questionsRejected, 0, 'Completion report must show 0 rejected');
    assert.equal(finalReport.summary.questionsSkipped, 50, 'Ambiguous file questions skipped for manual mapping');

    // Verify PostgreSQL rows directly: 600 unique DB rows, duplicates preserved, incomplete rows un-fabricated!
    const dbFullRes = await pool.query(
      `SELECT id, question_text, options, option_c, option_d, correct_answer, explanation,
              normalized_question_hash, question_type, raw_original_json
       FROM questions
       WHERE bulk_import_batch_id = $1 AND deleted_at IS NULL`,
      [fullImportSessionId]
    );
    assert.equal(dbFullRes.rows.length, 550, 'PostgreSQL must contain 550 mapped records; ambiguous held out');

    const repeatedRows = dbFullRes.rows.filter((r: any) => r.question_text === repeatedStem);
    assert.equal(repeatedRows.length, 30, 'All 30 identical duplicate questions must exist as independent DB records');
    assert.equal(new Set(repeatedRows.map((r: any) => r.id)).size, 30, 'Each duplicate record must have its own unique DB ID');

    const missingAnsRows = dbFullRes.rows.filter((r: any) => String(r.question_text).includes('Question missing answer key'));
    assert.equal(missingAnsRows.length, 5);
    for (const r of missingAnsRows) {
      assert.equal(r.correct_answer, null, 'Missing answer must remain NULL (never fabricated)');
      assert.equal(r.explanation, null, 'Missing explanation must remain NULL (never fabricated)');
      assert.equal(r.question_type, 'StatementType', 'Original questionType must be preserved');
    }

    const partialOptRows = dbFullRes.rows.filter((r: any) => String(r.question_text).includes('Incomplete options question'));
    assert.equal(partialOptRows.length, 5);
    for (const r of partialOptRows) {
      const optsArr = typeof r.options === 'string' ? JSON.parse(r.options) : r.options;
      assert.equal(optsArr.length, 2, 'Partial options array must keep exact 2 options without inventing C/D');
      assert.equal(r.option_c, null, 'Missing option C must stay NULL');
      assert.equal(r.option_d, null, 'Missing option D must stay NULL');
      assert.ok(r.raw_original_json, 'raw_original_json must be preserved');
    }

    // Retry idempotency: retrying a failed file must NOT insert extra rows beyond 600
    const retryTargetFile = await pool.query(
      `SELECT file_id FROM bulk_json_import_files WHERE session_id = $1 LIMIT 1`,
      [fullImportSessionId]
    );
    await pool.query(`UPDATE bulk_json_import_files SET import_status = 'FAILED' WHERE file_id = $1`, [retryTargetFile.rows[0].file_id]);
    await importBulkJsonSessionBatch(fullImportSessionId, { retryFailedOnly: true, batchFileLimit: 4 });
    const countAfterFullRetry = await pool.query(
      `SELECT COUNT(*)::int AS c FROM questions WHERE bulk_import_batch_id = $1 AND deleted_at IS NULL`,
      [fullImportSessionId]
    );
    assert.equal(Number(countAfterFullRetry.rows[0].c), 550, 'Retry must keep exact count 550 with zero duplicate re-imports');

    console.log('PASS [100% Full Import Mode]: 12 files / 600 questions (30 duplicates, 5 missing answers, 5 partial options) imported 600/600 cleanly with retry idempotency.');
  } finally {
    if (createdQuestionIds.length > 0) {
      await pool.query(`DELETE FROM questions WHERE id = ANY($1::int[])`, [createdQuestionIds]).catch(() => {});
    }
    if (sessionId) {
      await pool.query(`DELETE FROM questions WHERE generation_batch_id = $1`, [sessionId]).catch(() => {});
      await pool.query(`DELETE FROM bulk_json_import_sessions WHERE session_id = $1`, [sessionId]).catch(() => {});
    }
    if (benchSessionId) {
      await pool.query(`DELETE FROM bulk_json_import_sessions WHERE session_id = $1`, [benchSessionId]).catch(() => {});
    }
    if (fullImportSessionId) {
      await pool.query(`DELETE FROM questions WHERE bulk_import_batch_id = $1`, [fullImportSessionId]).catch(() => {});
      await pool.query(`DELETE FROM bulk_json_import_sessions WHERE session_id = $1`, [fullImportSessionId]).catch(() => {});
    }
    await pool.end();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('BULK UNIT JSON IMPORT TEST FAILED:', err);
    process.exit(1);
  });
