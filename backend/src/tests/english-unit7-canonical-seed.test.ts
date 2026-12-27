import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CANONICAL_SYLLABUS_LESSONS,
  getCanonicalLessons,
} from '../data/canonicalSyllabusLessons';
import {
  AISyllabusEngineService,
  CANONICAL_SUBJECT_DEFINITIONS,
} from '../services/aiSyllabusEngineService';
import { resolveHintsAgainstCatalog } from '../services/bulkUnitJsonImportService';

// Exact frontend registry titles (src/data/group2EnglishData.ts,
// general-english-7-<std>) — backend canonical must mirror them so bulk
// Unit VII files map to Unit VII instead of falling back to Unit VI.
const EXPECTED_UNIT7: Record<number, Array<[string, string]>> = {
  6: [
    ['7.1', '6th Std (Term 1): Sea Turtles (Prose) & The Crocodile (Poem)'],
    ['7.2', '6th Std (Term 2): Sports Stars, Teamwork & I Dream of Spices'],
    ['7.3', '6th Std (Term 3): From a Railway Carriage, A Tragic Story & The Star'],
  ],
  7: [
    ['7.1', '7th Std (Term 1): Eidgah (Prose), The Listeners & Your Space'],
    ['7.2', '7th Std (Term 2): The Wind on Haunted Hill, The Last Stone Carver & Wandering Singers'],
    ['7.3', '7th Std (Term 3): A Prayer to the Teacher, Sea Fever, Courage & Age of Chivalry'],
  ],
  8: [
    ['7.1', '8th Std (Term 1): The Nose Jewel, Special Hero & My Reminiscence'],
    ['7.2', '8th Std (Term 2): Sir Isaac Newton & The Grumble Family'],
    ['7.3', '8th Std (Term 3): The Comet, The Secret of the Machines & The Cat and the Painkiller'],
  ],
  9: [
    ['7.1', '9th Std (Term 1): Learning The Game & Stopping by Woods on a Snowy Evening'],
    ['7.2', "9th Std (Term 2): I Can't Climb Trees Anymore, A Poison Tree & Old Man River"],
    ['7.3', '9th Std (Term 3): Water – Elixir of Life, Seventeen Oranges & The Spider and The Fly'],
  ],
  10: [
    ['7.1', '10th Std (Complete SSLC): His First Flight, The Night the Ghost Got In, The Attic & The Dying Detective'],
  ],
  11: [['7.1', '11th Standard: Higher Secondary Literary & Linguistic Analysis']],
  12: [['7.1', '12th Standard: Higher Secondary Literary & Linguistic Analysis']],
};

// 1. Canonical dataset contains English Unit 7 for standards 6-12, exact
//    lesson numbers/titles, 15 lessons total, unique lessonIds.
const unit7 = CANONICAL_SYLLABUS_LESSONS.filter(
  (l) => l.subjectId === 'general-english' && l.unitId === 7
);
assert.equal(unit7.length, 15, 'English Unit 7 must have 15 canonical lessons');
assert.equal(new Set(unit7.map((l) => l.lessonId)).size, 15, 'Unit 7 lessonIds unique');
for (const std of [6, 7, 8, 9, 10, 11, 12]) {
  const rows = unit7
    .filter((l) => l.standard === std)
    .sort((a, b) => a.lessonNumber.localeCompare(b.lessonNumber));
  assert.deepEqual(
    rows.map((l) => [l.lessonNumber, l.title]),
    EXPECTED_UNIT7[std],
    `Unit 7 std ${std} lesson numbers/titles must match frontend registry`
  );
}

// 2. getCanonicalLessons: Unit 7 returns only Unit 7 (legacy 4<->7 alias
//    removed), Unit 4 no longer leaks Unit 7 lessons.
assert.deepEqual(
  getCanonicalLessons('general-english', 8, 7).map((l) => l.lessonNumber).sort(),
  ['7.1', '7.2', '7.3']
);
assert.ok(
  getCanonicalLessons('general-english', 8, 4).every((l) => l.unitId === 4),
  'Unit 4 must not include Unit 7 lessons'
);

// 3. Unit definitions: English has 7 units, VI = Translation,
//    VII = Literary Works (SSLC Standard).
const englishDef = CANONICAL_SUBJECT_DEFINITIONS.find((s) => s.id === 'general-english')!;
assert.equal(englishDef.units.length, 7, 'General English must define 7 units');
assert.equal(englishDef.units[5].unit_number, 6);
assert.equal(englishDef.units[5].title, 'Translation');
assert.equal(englishDef.units[6].unit_number, 7);
assert.equal(englishDef.units[6].unit_code, 'Unit VII');
assert.equal(englishDef.units[6].title, 'Literary Works (SSLC Standard)');

// 4. Seed source (getCanonicalUnitsForSubject) yields Unit 7 with all
//    15 lessons across standards 6-12.
const canonicalUnits = AISyllabusEngineService.getCanonicalUnitsForSubject(
  'group2',
  'general-english',
  [6, 7, 8, 9, 10, 11, 12]
);
assert.equal(canonicalUnits.length, 7);
const seedUnit7 = canonicalUnits.find((u) => u.unit_number === 7)!;
assert.equal(seedUnit7.title, 'Literary Works (SSLC Standard)');
assert.equal(seedUnit7.lessons.length, 15);
for (const std of [6, 7, 8, 9, 10, 11, 12]) {
  assert.equal(
    seedUnit7.lessons.filter((l: any) => l.standard_number === std).length,
    EXPECTED_UNIT7[std].length,
    `seed Unit 7 std ${std} count`
  );
}

// 5. Bulk mapping: a Unit VII file resolves to the Unit 7 lesson, not the
//    similarly titled Unit 6 literary lesson, when the catalog is built the
//    way the seed builds DB rows.
const catalog: any[] = canonicalUnits.flatMap((u) =>
  u.lessons.map((l: any, idx: number) => ({
    examGroup: 'group2',
    subjectId: 'general-english',
    subjectName: 'General English',
    standard: l.standard_number,
    unitId: u.unit_number,
    syllabusUnitId: u.unit_number,
    unitTitle: `${u.unit_code} - ${u.title}`,
    unitDisplayOrder: u.unit_number,
    lessonId: `group2-general-english-u${u.unit_number}-s${l.standard_number}-l${String(l.lesson_number).replace(/[^a-zA-Z0-9]/g, '_')}`,
    lessonNumber: l.lesson_number,
    lessonTitle: l.title,
    lessonDisplayOrder: idx + 1,
    term: l.term || null,
    topics: [],
  }))
);
const hints = (over: any = {}) => ({
  examGroup: 'group2',
  subjectSlug: 'general-english',
  subjectRaw: 'General English',
  standard: 8,
  unit: 7,
  unitTitle: 'Unit 7 - Literary Works (SSLC Standard)',
  lessonNumber: '7.1',
  lessonTitle: '8th Std (Term 1): The Nose Jewel, Special Hero & My Reminiscence',
  lessonId: null,
  topic: null,
  language: 'english',
  difficulty: 'Medium',
  sourceReference: null,
  slugKeywords: [],
  ...over,
});
let r = resolveHintsAgainstCatalog(hints() as any, catalog, [], {} as any);
assert.equal(r.mappingStatus, 'MAPPED');
assert.equal(r.destination?.unitId, 7, 'Unit VII file must map to Unit 7, not Unit 6');
assert.equal(r.destination?.lessonId, 'group2-general-english-u7-s8-l7_1');

r = resolveHintsAgainstCatalog(
  hints({
    standard: 6,
    lessonTitle: '6th Std (Term 1): Sea Turtles (Prose) & The Crocodile (Poem)',
  }) as any,
  catalog,
  [],
  {} as any
);
assert.equal(r.mappingStatus, 'MAPPED');
assert.equal(r.destination?.unitId, 7);
assert.equal(r.destination?.lessonId, 'group2-general-english-u7-s6-l7_1');

// 6. Seed repair SQL: canonical title wins on conflict (no COALESCE keeping
//    stale seeded title), existing unit rows get canonical title/code, and
//    the boot-time seed trigger fires while English Unit 7 lessons are
//    missing even when total lesson count >= 1800.
const seedSrc = fs.readFileSync(
  path.join(__dirname, '../services/seedSyllabusCatalog.ts'),
  'utf8'
);
assert.ok(seedSrc.includes('title = EXCLUDED.title'), 'lesson upsert must update title');
assert.ok(
  !seedSrc.includes('COALESCE(syllabus_lessons.title'),
  'lesson upsert must not keep stale seeded title via COALESCE'
);
assert.ok(
  seedSrc.includes('UPDATE syllabus_units') && seedSrc.includes('title = $3'),
  'existing unit rows must be repaired to canonical title'
);
const studySrc = fs.readFileSync(
  path.join(__dirname, '../services/studyManagementService.ts'),
  'utf8'
);
assert.ok(studySrc.includes('u.unit_number = 7'), 'seed trigger must check English Unit 7');
assert.ok(
  studySrc.includes('checkEnglishUnit7Lessons.rows[0].count < 30'),
  'seed trigger must reseed while Group2+2A Unit 7 lessons < 30'
);

// 7. Production boot path: ensureDatabaseSchema() fast-path must not return
//    early while English Unit VII lessons are missing from the seeded DB.
//    Regression: PR #17's reseed check lived inside initSchema(), but the
//    fast-path returned before runMigration()/initSchema() ever ran on an
//    already-migrated DB, so bulk import catalog had no Unit 7 lessons
//    (exact Unit VII files UNMAPPED, manual mapping capped at Unit VI).
const migrateSrc = fs.readFileSync(path.join(__dirname, '../migrate.ts'), 'utf8');
const fastPathIdx = migrateSrc.indexOf('has_vs_ended_at');
const unit7CheckIdx = migrateSrc.indexOf('unit7Check.rows[0].count >= 30');
assert.ok(fastPathIdx >= 0 && unit7CheckIdx > fastPathIdx, 'fast-path must check Unit VII count');
assert.ok(
  migrateSrc.includes("u.unit_number = 7") &&
    migrateSrc.includes("l.exam_id IN ('group2', 'group2a')"),
  'fast-path Unit VII check must scope to Group 2/2A English Unit 7'
);
const repairIdx = migrateSrc.indexOf('StudyManagementService.initSchema()', unit7CheckIdx);
assert.ok(repairIdx > unit7CheckIdx, 'short Unit VII catalog must run seed repair before returning');

console.log('PASS english Unit 7 canonical seed tests');
