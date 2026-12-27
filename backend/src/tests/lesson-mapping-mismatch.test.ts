import assert from 'node:assert/strict';
import { resolveHintsAgainstCatalog } from '../services/bulkUnitJsonImportService';

const node = (over: any = {}) => ({
  examGroup: 'group2',
  subjectId: 'general-english',
  subjectName: 'General English',
  standard: 8,
  unitId: 7,
  syllabusUnitId: 70,
  unitTitle: 'Unit 7 - Literary Works (SSLC Standard)',
  unitDisplayOrder: 7,
  lessonId: 'eng8-7.1',
  lessonNumber: '7.1',
  lessonTitle: '8th Std (Term 1): The Nose-Jewel (Prose), Special Hero & My Reminiscence',
  lessonDisplayOrder: 1,
  term: null,
  topics: [],
  ...over,
});

const hints = (over: any = {}) => ({
  examGroup: 'group2',
  subjectSlug: 'general-english',
  subjectRaw: 'General English',
  standard: 8,
  unit: 7,
  unitTitle: 'Unit 7 - Literary Works (SSLC Standard)',
  lessonNumber: '7.1',
  lessonTitle: '8th Std (Term 1): The Nose-Jewel (Prose), Special Hero & My Reminiscence',
  lessonId: null,
  topic: null,
  language: 'english',
  difficulty: 'Medium',
  sourceReference: null,
  slugKeywords: [],
  ...over,
});

const catalog: any[] = [
  node(),
  node({ lessonId: 'eng6-6.1', standard: 6, unitId: 6, lessonNumber: '6.1', lessonTitle: 'Prose & Poetry: Sea Turtles & The Crocodile' }),
  node({ lessonId: 'eng8-6.1', unitId: 6, lessonNumber: '6.1', lessonTitle: 'Prose & Poetry: The Nose-Jewel & Special Hero' }),
];

// Exact match maps.
let r = resolveHintsAgainstCatalog(hints(), catalog, [], {} as any);
assert.equal(r.mappingStatus, 'MAPPED');
assert.equal(r.destination?.lessonId, 'eng8-7.1');

// Wrong standard in file must NOT map to the Std 8 lesson (hard filter).
r = resolveHintsAgainstCatalog(hints({ standard: 6 }), catalog, [], {} as any);
assert.notEqual(r.destination?.lessonId, 'eng8-7.1');
assert.equal(r.destination, null);

// Unit 7 file must NOT map to Unit 6 lesson with similar title.
r = resolveHintsAgainstCatalog(
  hints({ lessonTitle: 'Prose & Poetry: The Nose-Jewel & Special Hero' }),
  catalog, [], {} as any
);
assert.notEqual(r.destination?.lessonId, 'eng8-6.1');

// Renamed lesson title (website changed since generation) is held, no destination.
r = resolveHintsAgainstCatalog(
  hints({ lessonTitle: 'Completely Different Renamed Lesson About Oceans' }),
  catalog, [], {} as any
);
assert.equal(r.mappingStatus, 'MANUAL_REVIEW');
assert.equal(r.destination, null);

// Group 2A file may map to Group 2 catalog (combined paper equivalence).
r = resolveHintsAgainstCatalog(hints({ examGroup: 'group2a' }), catalog, [], {} as any);
assert.equal(r.mappingStatus, 'MAPPED');

console.log('PASS lesson-mapping mismatch regression tests');
