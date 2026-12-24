import assert from 'node:assert/strict';
import { allocateDifficultyTargets } from '../services/eliteDifficultyAllocation';

const cases: Array<[number, { EASY: number; MEDIUM: number; HARD: number }]> = [
  [100, { EASY: 30, MEDIUM: 50, HARD: 20 }],
  [50, { EASY: 30, MEDIUM: 50, HARD: 20 }],
  [25, { EASY: 30, MEDIUM: 50, HARD: 20 }],
  [20, { EASY: 30, MEDIUM: 50, HARD: 20 }],
  [10, { EASY: 30, MEDIUM: 50, HARD: 20 }],
  [10, { EASY: 30, MEDIUM: 45, HARD: 25 }],
];

for (const [total, dist] of cases) {
  const t = allocateDifficultyTargets(total, dist);
  assert.equal(t.EASY + t.MEDIUM + t.HARD, total, `targets must sum to ${total}: ${JSON.stringify(t)}`);
  assert.ok(t.EASY >= 0 && t.MEDIUM >= 0 && t.HARD >= 0);
}

assert.deepEqual(allocateDifficultyTargets(100, { EASY: 30, MEDIUM: 50, HARD: 20 }), {
  EASY: 30,
  MEDIUM: 50,
  HARD: 20,
});
assert.equal(allocateDifficultyTargets(25, { EASY: 30, MEDIUM: 50, HARD: 20 }).HARD, 5);

console.log('elite difficulty allocation tests passed');
