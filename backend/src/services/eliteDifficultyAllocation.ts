export type EliteDifficultyKey = 'EASY' | 'MEDIUM' | 'HARD';

/**
 * Largest-remainder allocation so the 30/50/20 split always sums exactly to the
 * lesson target (plain Math.round can over-allocate, e.g. 25 -> 8+13+5 = 26).
 */
export function allocateDifficultyTargets(
  total: number,
  distribution: Partial<Record<EliteDifficultyKey, number>>
): Record<EliteDifficultyKey, number> {
  const keys: EliteDifficultyKey[] = ['EASY', 'MEDIUM', 'HARD'];
  const safeTotal = Math.max(0, Math.round(Number(total) || 0));
  const weights = keys.map((k) => Math.max(0, Number(distribution?.[k]) || 0));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 100;
  const exact = weights.map((w) => (w / weightSum) * safeTotal);
  const counts = exact.map((v) => Math.floor(v));
  const remainders = exact.map((v, i) => ({ i, frac: v - Math.floor(v) }));
  remainders.sort((a, b) => b.frac - a.frac || a.i - b.i);
  const leftover = safeTotal - counts.reduce((a, b) => a + b, 0);
  for (let n = 0; n < leftover; n++) counts[remainders[n % keys.length].i] += 1;
  return { EASY: counts[0], MEDIUM: counts[1], HARD: counts[2] };
}
