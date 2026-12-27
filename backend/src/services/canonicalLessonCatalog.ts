/**
 * canonicalLessonCatalog.ts
 *
 * Single deterministic source for lesson identity. The seeded DB can hold
 * legacy duplicate rows for the same (exam, subject, standard, unit,
 * lesson_number) with divergent titles (e.g. GS10 2.3 "Agriculture and
 * Irrigation in India" vs canonical "India: Agriculture, Food Crops &
 * Commercial Crops"). Every catalog reader (bulk importer, syllabus
 * lessons API/filter/modal) must collapse those duplicates the same way:
 * prefer the canonical seed row (deterministic id + canonical title),
 * never whichever row the DB happened to return first.
 */
import { CANONICAL_SYLLABUS_LESSONS } from '../data/canonicalSyllabusLessons';

export function normalizeCatalogSubjectId(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^group[0-9a-z]+-/, '');
}

export function canonicalLessonTitle(
  subjectId: string,
  standard: number,
  unitNumber: number,
  lessonNumber: string
): string | null {
  const subject = normalizeCatalogSubjectId(subjectId);
  const num = String(lessonNumber || '').trim();
  if (!subject || !num) return null;
  const found = CANONICAL_SYLLABUS_LESSONS.find(
    (l) =>
      l.subjectId === subject &&
      l.standard === Number(standard) &&
      l.unitId === Number(unitNumber) &&
      l.lessonNumber === num
  );
  return found ? found.title : null;
}

/** Deterministic id the canonical seeder writes for a lesson row. */
export function deterministicSeedLessonId(
  examId: string,
  subjectId: string,
  unitNumber: number,
  standard: number,
  lessonNumber: string
): string {
  const subject = normalizeCatalogSubjectId(subjectId);
  const num = String(lessonNumber || '').replace(/[^a-zA-Z0-9]/g, '_');
  return `${String(examId || '').toLowerCase().trim()}-${subject}-u${unitNumber}-s${standard}-l${num}`;
}

export interface CatalogLessonIdentity {
  examId: string;
  subjectId: string;
  standard: number;
  unitNumber: number;
  lessonNumber: string;
  lessonId: string;
  title: string;
}

/**
 * Higher is more canonical. Deterministic seed id and exact canonical
 * title dominate; remaining ties break on lesson id so the winner never
 * depends on DB row order.
 */
export function canonicalLessonRank(identity: CatalogLessonIdentity): number {
  const canonicalTitle = canonicalLessonTitle(
    identity.subjectId,
    identity.standard,
    identity.unitNumber,
    identity.lessonNumber
  );
  let rank = 0;
  if (
    identity.lessonId ===
    deterministicSeedLessonId(
      identity.examId,
      identity.subjectId,
      identity.unitNumber,
      identity.standard,
      identity.lessonNumber
    )
  ) {
    rank += 4;
  }
  if (canonicalTitle && identity.title.trim() === canonicalTitle) rank += 2;
  return rank;
}

export function catalogLessonKey(identity: CatalogLessonIdentity): string {
  const num = String(identity.lessonNumber || '').trim();
  // Lessons without a number can only be identified by title.
  const lessonPart = num || `title:${identity.title.trim().toLowerCase()}`;
  return [
    String(identity.examId || '').toLowerCase().trim(),
    normalizeCatalogSubjectId(identity.subjectId),
    Number(identity.standard),
    Number(identity.unitNumber),
    lessonPart,
  ].join('|');
}

/**
 * Collapse duplicate rows for the same lesson identity, keeping the most
 * canonical row. Input order does not affect the outcome.
 */
export function dedupeCanonicalLessons<T>(
  items: T[],
  identityOf: (item: T) => CatalogLessonIdentity
): T[] {
  const winners = new Map<string, { item: T; rank: number; lessonId: string }>();
  const order: string[] = [];
  for (const item of items) {
    const identity = identityOf(item);
    const key = catalogLessonKey(identity);
    const rank = canonicalLessonRank(identity);
    const existing = winners.get(key);
    if (!existing) {
      winners.set(key, { item, rank, lessonId: identity.lessonId });
      order.push(key);
    } else if (
      rank > existing.rank ||
      (rank === existing.rank && identity.lessonId < existing.lessonId)
    ) {
      winners.set(key, { item, rank, lessonId: identity.lessonId });
    }
  }
  return order.map((key) => winners.get(key)!.item);
}
