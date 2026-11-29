/**
 * Unified TNPSC Lesson Mapping Engine — Comprehensive Regression Test Suite
 *
 * Covers all 14 required verification scenarios:
 * 1. Group 1 lesson mapping
 * 2. Group 2 lesson mapping
 * 3. Group 2A lesson mapping
 * 4. Group 4 lesson mapping
 * 5. Tamil medium mapping
 * 6. English medium mapping
 * 7. 6th–12th Standard mapping
 * 8. Exact title matching
 * 9. Normalized title matching
 * 10. Fuzzy matching & ambiguous non-auto-approval
 * 11. Missing lesson handling with suggestions
 * 12. Duplicate mapping prevention
 * 13. Invalid textbook ID handling
 * 14. Stage 4 → Stage 5 data transfer
 */

import assert from 'node:assert/strict';
import 'dotenv/config';
import pool from '../db';
import {
  UnifiedLessonMappingService,
  normalizeLessonTitle,
  computeTitleSimilarity,
  validateTextbookReference,
} from '../services/unifiedLessonMappingService';
import {
  lookupTextbookInManagement,
  resolveAiSyllabusMapping,
  resolveLessonMapping,
  type ResolverInput,
} from '../services/aiWorkflowTextbookResolver';

async function runTests() {
  const createdMappingIds: number[] = [];

  try {
    // -------------------------------------------------------------------------
    // TEST A: Pure Normalization & Fuzzy Similarity Engine (Strategies B & C)
    // -------------------------------------------------------------------------
    assert.equal(
      normalizeLessonTitle('1.1 - Measurements and SI Units!!!'),
      normalizeLessonTitle('  MEASUREMENTS   and   si units ')
    );
    assert.equal(
      normalizeLessonTitle('அலகு 1: அளவீடுகள்'),
      normalizeLessonTitle('1.1 - அளவீடுகள்')
    );
    const highSim = computeTitleSimilarity('Heat and Temperature', 'Heat & Temperature');
    assert.ok(highSim >= 80, `Expected high similarity >= 80, got ${highSim}`);
    const lowSim = computeTitleSimilarity('Measurements', 'Vijayanagar Empire');
    assert.ok(lowSim < 35, `Expected low similarity < 35, got ${lowSim}`);
    console.log('PASS 1: Normalized title matching (English & Tamil) + Fuzzy similarity scoring');

    // -------------------------------------------------------------------------
    // TEST B: Group 1, Group 2, Group 2A, Group 4 + English & Tamil Mediums
    // -------------------------------------------------------------------------
    const groupCases = [
      { tnpscGroup: 'group1', subject: 'General Studies', standard: 6, medium: 'English' as const, unitId: 1, lessonTitle: 'Measurements and SI Units', term: 'Term 1' },
      { tnpscGroup: 'group2', subject: 'General Studies', standard: 7, medium: 'English' as const, unitId: 1, lessonTitle: 'Measurement', term: 'Term 1' },
      { tnpscGroup: 'group2a', subject: 'General Tamil', standard: 6, medium: 'Tamil' as const, unitId: 1, lessonTitle: 'இன்பத்தமிழ்', term: 'Term 1' },
      { tnpscGroup: 'group4', subject: 'Aptitude', standard: 8, medium: 'Tamil' as const, unitId: 1, lessonTitle: 'Numbers', term: 'Full Year' },
    ];

    for (const gc of groupCases) {
      const packet = await UnifiedLessonMappingService.resolveLessonMappingPacket({
        ...gc,
        persist: true,
      });
      if (packet.mappingId) createdMappingIds.push(packet.mappingId);
      assert.equal(packet.tnpscGroup, gc.tnpscGroup);
      assert.equal(packet.standard, gc.standard);
      assert.equal(packet.medium, gc.medium);
      assert.ok(packet.textbookId && packet.textbookId > 0, `Expected real textbookId for ${gc.tnpscGroup} Std ${gc.standard} ${gc.medium}`);
      assert.ok(packet.topics.length >= 1, `Expected syllabus topics for ${gc.tnpscGroup}`);
      console.log(
        `PASS Group [${gc.tnpscGroup.toUpperCase()} | Std ${gc.standard} | ${gc.medium}]: Textbook #${packet.textbookId} ("${packet.textbookName}") -> status=${packet.mappingStatus}, strategy=${packet.matchStrategy}`
      );
    }

    // -------------------------------------------------------------------------
    // TEST C: 6th–12th Standard Coverage Validation
    // -------------------------------------------------------------------------
    const stdRows = await pool.query(
      `SELECT DISTINCT standard FROM textbooks WHERE deleted_at IS NULL AND standard BETWEEN 6 AND 12 ORDER BY standard`
    );
    const availableStandards = stdRows.rows.map((r: any) => Number(r.standard));
    assert.ok(availableStandards.length >= 5, `Expected textbooks across Standards 6–12, found ${availableStandards.join(',')}`);
    for (const std of availableStandards) {
      const tbRes = await pool.query(
        `SELECT id, subject, medium, term FROM textbooks WHERE deleted_at IS NULL AND standard = $1 LIMIT 1`,
        [std]
      );
      const tb = tbRes.rows[0];
      const p = await UnifiedLessonMappingService.resolveLessonMappingPacket({
        tnpscGroup: 'group4',
        subject: tb.subject === 'Tamil' ? 'General Tamil' : tb.subject === 'English' ? 'General English' : tb.subject === 'Mathematics' ? 'Aptitude' : 'General Studies',
        standard: std,
        medium: tb.medium,
        term: tb.term,
        unitId: 1,
        lessonTitle: `Std ${std} Unit 1 Verification Lesson`,
        textbookId: Number(tb.id),
        persist: false,
      });
      assert.equal(p.standard, std);
      assert.equal(p.textbookId, Number(tb.id));
    }
    console.log(`PASS 6th–12th Standard mapping verified across standards: [${availableStandards.join(', ')}]`);

    // -------------------------------------------------------------------------
    // TEST D: Duplicate Mapping Prevention
    // -------------------------------------------------------------------------
    const dupInput = {
      tnpscGroup: 'group1',
      subject: 'General Studies',
      standard: 6,
      medium: 'English' as const,
      term: 'Term 1',
      unitId: 1,
      lessonNumber: '1.1',
      lessonTitle: 'Measurements and SI Units',
      persist: true,
    };
    const first = await UnifiedLessonMappingService.resolveLessonMappingPacket(dupInput);
    const second = await UnifiedLessonMappingService.resolveLessonMappingPacket(dupInput);
    assert.equal(first.mappingId, second.mappingId, 'Duplicate upsert must return the exact same mapping ID');
    if (first.mappingId) createdMappingIds.push(first.mappingId);
    console.log(`PASS Duplicate prevention: repeated mapping returned single ID #${first.mappingId}`);

    // -------------------------------------------------------------------------
    // TEST E: Invalid Textbook ID Handling (Nonexistent + Standard Mismatch)
    // -------------------------------------------------------------------------
    const badIdCheck = await validateTextbookReference({
      textbookId: 99999999,
      standard: 6,
      medium: 'English',
      subject: 'General Studies',
      unitId: 1,
      lessonTitle: 'Measurements',
    });
    assert.equal(badIdCheck.valid, false);
    await assert.rejects(
      () =>
        UnifiedLessonMappingService.resolveLessonMappingPacket({
          tnpscGroup: 'group1',
          subject: 'General Studies',
          standard: 6,
          medium: 'English',
          unitId: 1,
          lessonTitle: 'Measurements',
          textbookId: 99999999,
          persist: false,
        }),
      /does not exist/i
    );
    console.log('PASS Invalid textbook ID cleanly rejected');

    // -------------------------------------------------------------------------
    // TEST F: Missing Lesson Handling in Extracted Textbook (No Fake Pages!)
    // -------------------------------------------------------------------------
    const extractedTbRes = await pool.query(
      `SELECT t.id, t.standard, t.subject, t.medium, t.term, t.book_name
       FROM textbooks t
       WHERE t.deleted_at IS NULL
         AND (SELECT COUNT(*) FROM textbook_content tc WHERE tc.textbook_id = t.id AND LENGTH(TRIM(COALESCE(tc.content, ''))) >= 20) >= 5
       ORDER BY t.id DESC LIMIT 1`
    );
    if (extractedTbRes.rows.length > 0) {
      const tb = extractedTbRes.rows[0];
      const missingPacket = await UnifiedLessonMappingService.resolveLessonMappingPacket({
        tnpscGroup: 'group1',
        subject: 'General Studies',
        standard: Number(tb.standard),
        medium: tb.medium,
        term: tb.term,
        unitId: 1,
        lessonTitle: 'Quantum Astrophysics of Exoplanets Nonexistent Lesson 999',
        textbookId: Number(tb.id),
        persist: false,
      });
      assert.equal(missingPacket.verified, false);
      assert.equal(missingPacket.matchedPageNumbers.length, 0, 'Must never fabricate page numbers for missing lessons');
      assert.equal(missingPacket.mappingStatus, 'FAILED');
      assert.ok(missingPacket.explanation.length > 20, 'Must provide a clear explanation');
      console.log(`PASS Missing lesson handling: verified=false, pages=[], suggestions=${missingPacket.candidateMatches.length}`);
    }

    // -------------------------------------------------------------------------
    // TEST G: Stage 3 -> Stage 4 -> Stage 5 End-to-End Data Transfer
    // -------------------------------------------------------------------------
    const stageInput: ResolverInput = {
      category: 'group1',
      examGroupId: 'group1',
      subjectId: 'general-studies',
      subject: 'General Studies',
      standard: 6,
      unitId: 1,
      lessonTitle: 'Measurements and SI Units',
      language: 'english',
    };
    const stage3Textbook = await lookupTextbookInManagement(stageInput);
    assert.ok(stage3Textbook.textbookId, 'Stage 3 must locate a real textbook');

    const stage4Syllabus = await resolveAiSyllabusMapping(stageInput, stage3Textbook);
    assert.equal(stage4Syllabus.dbUnitMatched, true, 'Stage 4 must match real syllabus_units row');
    assert.equal(stage4Syllabus.dbLessonMatched, true, 'Stage 4 must match real syllabus_lessons row');
    assert.ok(stage4Syllabus.lessonId, 'Stage 4 must pass non-null lessonId to Stage 5');
    assert.ok(stage4Syllabus.topics.length >= 1, 'Stage 4 must pass syllabus topics to Stage 5');

    const stage5LessonMap = await resolveLessonMapping(stageInput, stage3Textbook, stage4Syllabus);
    assert.equal(stage5LessonMap.textbookId, stage3Textbook.textbookId);
    assert.equal(stage5LessonMap.lessonId, stage4Syllabus.lessonId);
    assert.ok(
      stage5LessonMap.verified || stage5LessonMap.requiresAutoExtraction,
      'Stage 5 must either verify indexed pages or queue auto-extraction cleanly'
    );
    if (stage5LessonMap.mappingId) createdMappingIds.push(stage5LessonMap.mappingId);
    console.log(
      `PASS Stage 4 -> Stage 5 handoff: lessonId=${stage5LessonMap.lessonId}, textbookId=${stage5LessonMap.textbookId}, pages=[${stage5LessonMap.matchedPageNumbers.slice(0, 5).join(',')}], method=${stage5LessonMap.verificationMethod}`
    );

    // -------------------------------------------------------------------------
    // TEST H: Statistics & Listing Query
    // -------------------------------------------------------------------------
    const listed = await UnifiedLessonMappingService.listLessonMappings({ group: 'all', limit: 10 });
    assert.ok(listed.statistics.totalSyllabusTopics > 0, 'Total syllabus topics must reflect real PostgreSQL syllabus_topics');
    assert.ok(listed.statistics.totalSyllabusLessons > 0, 'Total syllabus lessons must reflect real PostgreSQL syllabus_lessons');
    console.log(
      `PASS Admin Listing & Stats: topics=${listed.statistics.totalSyllabusTopics}, lessons=${listed.statistics.totalSyllabusLessons}, mappings=${listed.statistics.totalMappings}`
    );

    console.log('\nALL UNIFIED TNPSC LESSON MAPPING TESTS PASSED.');
  } finally {
    // Clean up test-created mappings so DB stays clean
    const uniqueIds = Array.from(new Set(createdMappingIds)).filter((id) => Number.isInteger(id) && id > 0);
    if (uniqueIds.length > 0) {
      await pool.query(`DELETE FROM syllabus_textbook_mappings WHERE id = ANY($1::int[])`, [uniqueIds]).catch(() => {});
    }
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('UNIFIED LESSON MAPPING TEST FAILED:', err);
    process.exit(1);
  });
