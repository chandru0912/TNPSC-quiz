import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  canonicalLessonTitle,
  dedupeCanonicalLessons,
  deterministicSeedLessonId,
} from '../services/canonicalLessonCatalog';

// GS10 Unit II titles flipped between reads because legacy duplicate DB
// rows carried divergent titles for the same lesson identity. Canonical
// titles are the single source.
assert.equal(
  canonicalLessonTitle('general-studies', 10, 2, '2.3'),
  'India: Agriculture, Food Crops & Commercial Crops'
);
assert.equal(
  canonicalLessonTitle('group2-general-studies', 10, 2, '2.4'),
  'Minerals, Energy Resources & Industries'
);
assert.equal(
  canonicalLessonTitle('general-studies', 10, 2, '2.5'),
  'Population, Transport, Communication and Trade'
);

const node = (over: any = {}) => ({
  examGroup: 'group2',
  subjectId: 'general-studies',
  standard: 10,
  unitId: 2,
  lessonNumber: '2.3',
  lessonId: 'legacy-random-id',
  lessonTitle: 'Agriculture and Irrigation in India',
  ...over,
});
const identity = (n: any) => ({
  examId: n.examGroup,
  subjectId: n.subjectId,
  standard: n.standard,
  unitNumber: n.unitId,
  lessonNumber: n.lessonNumber,
  lessonId: n.lessonId,
  title: n.lessonTitle,
});

const canonical = node({
  lessonId: deterministicSeedLessonId('group2', 'general-studies', 2, 10, '2.3'),
  lessonTitle: 'India: Agriculture, Food Crops & Commercial Crops',
});
const legacy = node();

// Winner is canonical regardless of DB row order.
for (const rows of [[legacy, canonical], [canonical, legacy]]) {
  const out = dedupeCanonicalLessons(rows, identity);
  assert.equal(out.length, 1, 'duplicate lesson identity collapses to one row');
  assert.equal(out[0].lessonTitle, 'India: Agriculture, Food Crops & Commercial Crops');
  assert.equal(out[0].lessonId, canonical.lessonId);
}

// Canonical title alone (non-seed id) beats a legacy title.
const titled = node({ lessonId: 'aaa', lessonTitle: canonical.lessonTitle });
assert.equal(dedupeCanonicalLessons([legacy, titled], identity)[0].lessonId, 'aaa');

// Different exams / standards / lesson numbers are NOT collapsed
// (importer hard filters from PR #16 stay intact).
const distinct = dedupeCanonicalLessons(
  [
    canonical,
    node({ examGroup: 'group2a', lessonId: 'g2a', lessonTitle: canonical.lessonTitle }),
    node({ standard: 9, lessonId: 's9', lessonTitle: 'Hydrosphere and Ocean Currents' }),
    node({ lessonNumber: '2.4', lessonId: 'l24', lessonTitle: 'Minerals and Industries of India' }),
  ],
  identity
);
assert.equal(distinct.length, 4);

// Seed repair + triggers are wired: seeder deactivates non-canonical
// duplicates, initSchema and migrate fast-path reseed while duplicates
// remain (otherwise production never repairs, as with English Unit VII).
const seed = fs.readFileSync(
  path.join(__dirname, '../services/seedSyllabusCatalog.ts'),
  'utf8'
);
assert.match(seed, /Deactivated .* legacy duplicate lesson rows/);
assert.match(seed, /deterministicSeedLessonId/);
const study = fs.readFileSync(
  path.join(__dirname, '../services/studyManagementService.ts'),
  'utf8'
);
assert.match(study, /checkDuplicateLessons\.rows\[0\]\.count > 0/);
assert.match(study, /dedupeCanonicalLessons\(res\.rows/);
const migrate = fs.readFileSync(path.join(__dirname, '../migrate.ts'), 'utf8');
assert.match(migrate, /duplicateCheck\.rows\[0\]\.count === 0/);
const bulk = fs.readFileSync(
  path.join(__dirname, '../services/bulkUnitJsonImportService.ts'),
  'utf8'
);
assert.match(bulk, /dedupeCanonicalLessons\(nodes/);

console.log('PASS canonical lesson catalog dedupe tests');
