import assert from 'node:assert/strict';
import {
  CURRENT_AFFAIRS_TOPICS,
  formatPgDate,
  getTodayInIndia,
  normalizeDate,
  normalizeMonth,
  shiftDate,
  validateCurrentAffairsItem,
} from '../services/currentAffairsService';

function runTests() {
  assert.equal(CURRENT_AFFAIRS_TOPICS.length, 10);
  assert.ok(CURRENT_AFFAIRS_TOPICS.some((topic) => topic.key === 'tamil-nadu-government-schemes'));
  assert.ok(CURRENT_AFFAIRS_TOPICS.some((topic) => topic.key === 'tnpsc-exam-updates'));

  // 19:00 UTC is already the next calendar day in Asia/Kolkata.
  assert.equal(getTodayInIndia(new Date('2026-12-26T19:00:00.000Z')), '2026-12-27');
  assert.equal(getTodayInIndia(new Date('2026-12-26T18:29:59.000Z')), '2026-12-26');

  // Local midnight Date objects (matching node-pg DATE parsing) must preserve the local calendar date.
  const localMidnightDec26 = new Date(2026, 11, 26, 0, 0, 0);
  assert.equal(formatPgDate(localMidnightDec26), '2026-12-26');
  assert.equal(formatPgDate('2026-12-28'), '2026-12-28');

  // Previous day (before 1 day) date shifting
  assert.equal(shiftDate('2026-12-28', -1), '2026-12-27');
  assert.equal(shiftDate('2026-12-27', 1), '2026-12-28');

  assert.equal(normalizeDate('2026-12-26'), '2026-12-26');
  assert.equal(normalizeMonth('2026-12'), '2026-12');
  assert.throws(() => normalizeDate('2026-02-30'), /valid calendar date/);
  assert.throws(() => normalizeMonth('2026-13'), /YYYY-MM/);

  const item = validateCurrentAffairsItem({
    topicKey: 'science-technology-space',
    headline: 'Example space update',
    note: 'A verified current-affairs note.',
    questionText: 'Which organisation is associated with the update?',
    options: ['ISRO', 'RBI', 'SEBI', 'NITI Aayog'],
    correctAnswer: 'A',
    explanation: 'The source identifies ISRO.',
    sourceName: 'ISRO',
    sourceUrl: 'https://www.isro.gov.in/',
    eventDate: '2026-12-26',
  });
  assert.equal(item.correctAnswer, 0);
  assert.equal(item.difficulty, 'Medium');

  assert.throws(
    () => validateCurrentAffairsItem({ ...item, topicKey: 'unknown-topic' }),
    /Unknown Current Affairs topic/
  );
  assert.throws(
    () => validateCurrentAffairsItem({ ...item, sourceUrl: 'not-a-url' }),
    /valid URL/
  );
  assert.throws(
    () => validateCurrentAffairsItem({ ...item, options: ['A', 'A', 'B', 'C'] }),
    /must be different/
  );

  console.log('Current Affairs service tests passed.');
}

runTests();
