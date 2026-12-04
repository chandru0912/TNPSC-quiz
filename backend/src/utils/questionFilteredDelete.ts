/**
 * Strict TNPSC Group-Wise Filtered Delete & Preview Utility
 *
 * Guarantees:
 * 1. Never executes an unrestricted DELETE on `questions`.
 * 2. Independently validates the requested TNPSC Group against supported values.
 * 3. Rejects missing or invalid Group parameters (HTTP 400) without touching any rows.
 * 4. Requires explicit multi-group confirmation (`confirmAllGroups: true` + token) for `all`.
 * 5. Locks candidate rows (`FOR UPDATE`) inside a PostgreSQL transaction and verifies
 *    that EVERY targeted row belongs strictly to the selected TNPSC Group before deleting.
 * 6. Respects all active filters (Group, Subject, Standard, Unit, Lesson, Status, Difficulty, Search).
 */

import { PoolClient } from 'pg';

export type CanonicalTnpscGroupKey = 'group1' | 'group2a' | 'group4';

export interface ResolvedGroupSpec {
  mode: 'single_group' | 'all_groups';
  groupKey: CanonicalTnpscGroupKey | 'all';
  groupLabel: string;
  dbAliases: string[];
}

export interface FilteredDeleteRequestParams {
  category?: unknown;
  examGroup?: unknown;
  group?: unknown;
  subject?: unknown;
  subjectId?: unknown;
  classId?: unknown;
  standard?: unknown;
  unitId?: unknown;
  lessonId?: unknown;
  lessonTitle?: unknown;
  lesson?: unknown;
  status?: unknown;
  difficulty?: unknown;
  search?: unknown;
  confirmAllGroups?: unknown;
  confirmationToken?: unknown;
}

export const ALL_GROUPS_CONFIRMATION_TOKEN = 'DELETE_ALL_TNPSC_GROUPS';

const GROUP_SPEC_MAP: Record<CanonicalTnpscGroupKey, { label: string; aliases: string[] }> = {
  group1: {
    label: 'TNPSC Group 1',
    aliases: ['group1'],
  },
  group2a: {
    label: 'TNPSC Group 2A',
    aliases: ['group2', 'group2a', 'group2_2a'],
  },
  group4: {
    label: 'TNPSC Group 4',
    aliases: ['group4', 'vao', 'group4_vao'],
  },
};

const INPUT_TO_CANONICAL_GROUP: Record<string, CanonicalTnpscGroupKey> = {
  group1: 'group1',
  'group 1': 'group1',
  'group-1': 'group1',
  'tnpsc group 1': 'group1',
  group2: 'group2a',
  group2a: 'group2a',
  group2_2a: 'group2a',
  'group 2': 'group2a',
  'group 2a': 'group2a',
  'group 2/2a': 'group2a',
  'group-2': 'group2a',
  'group-2a': 'group2a',
  'tnpsc group 2': 'group2a',
  'tnpsc group 2a': 'group2a',
  'tnpsc group 2/2a': 'group2a',
  group4: 'group4',
  vao: 'group4',
  group4_vao: 'group4',
  'group 4': 'group4',
  'group-4': 'group4',
  'tnpsc group 4': 'group4',
};

/**
 * Strictly validates and resolves the requested TNPSC Group.
 * Never interprets a missing/empty/invalid group as permission to delete all groups.
 */
export function validateAndResolveDeleteGroup(
  params: FilteredDeleteRequestParams,
  options: { isExecution: boolean }
): { ok: true; group: ResolvedGroupSpec } | { ok: false; statusCode: number; message: string } {
  const rawCandidate = params.examGroup ?? params.category ?? params.group;

  if (rawCandidate === undefined || rawCandidate === null || typeof rawCandidate !== 'string' || !rawCandidate.trim()) {
    return {
      ok: false,
      statusCode: 400,
      message:
        'A valid TNPSC Group (group1, group2a, or group4) is required for filtered deletion. Missing group parameter is not allowed.',
    };
  }

  const normalized = rawCandidate.trim().toLowerCase().replace(/\s+/g, ' ');

  if (normalized === 'all' || normalized === 'all_groups' || normalized === 'all tnpsc groups') {
    const confirmedFlag = params.confirmAllGroups === true;
    const validToken = params.confirmationToken === ALL_GROUPS_CONFIRMATION_TOKEN;

    if (!confirmedFlag || (options.isExecution && !validToken)) {
      return {
        ok: false,
        statusCode: 400,
        message:
          'Deleting across All TNPSC Groups is blocked without explicit multi-group confirmation (confirmAllGroups: true and confirmationToken).',
      };
    }

    return {
      ok: true,
      group: {
        mode: 'all_groups',
        groupKey: 'all',
        groupLabel: 'All TNPSC Groups',
        dbAliases: [],
      },
    };
  }

  const canonical = INPUT_TO_CANONICAL_GROUP[normalized];
  if (!canonical) {
    return {
      ok: false,
      statusCode: 400,
      message: `Invalid TNPSC Group "${rawCandidate}". Supported groups are: TNPSC Group 1 (group1), TNPSC Group 2A (group2a), TNPSC Group 4 (group4).`,
    };
  }

  const spec = GROUP_SPEC_MAP[canonical];
  return {
    ok: true,
    group: {
      mode: 'single_group',
      groupKey: canonical,
      groupLabel: spec.label,
      dbAliases: spec.aliases,
    },
  };
}

export interface BuiltFilteredQuery {
  whereClause: string;
  values: any[];
  groupAliasParamIndex: number | null;
  activeFilters: Record<string, string>;
}

/**
 * Builds a strictly parameterized SQL WHERE clause matching the active Question Bank filters.
 */
export function buildFilteredQuestionsWhere(
  targetSystem: 'study_materials' | 'main_practice',
  group: ResolvedGroupSpec,
  params: FilteredDeleteRequestParams
): BuiltFilteredQuery {
  const conditions: string[] = [];
  const values: any[] = [];
  let paramIndex = 1;
  const activeFilters: Record<string, string> = {
    group: group.groupLabel,
  };

  // 1. Target system isolation
  if (targetSystem === 'study_materials') {
    conditions.push(`target_system = 'study_materials'`);
  } else {
    conditions.push(`(target_system = 'main_practice' OR target_system IS NULL)`);
  }

  // 2. Mandatory TNPSC Group isolation (when single_group)
  let groupAliasParamIndex: number | null = null;
  if (group.mode === 'single_group') {
    groupAliasParamIndex = paramIndex;
    // Matches rows belonging strictly to the selected group across both `category` and `exam_group_id`,
    // while explicitly preventing deletion of any row whose `category` or `exam_group_id` belongs to another group.
    conditions.push(
      `(
        (LOWER(TRIM(COALESCE(category, ''))) = ANY($${paramIndex}::text[]) OR LOWER(TRIM(COALESCE(exam_group_id, ''))) = ANY($${paramIndex}::text[]))
        AND (category IS NULL OR TRIM(category) = '' OR LOWER(TRIM(category)) = ANY($${paramIndex}::text[]))
        AND (exam_group_id IS NULL OR TRIM(exam_group_id) = '' OR LOWER(TRIM(exam_group_id)) = ANY($${paramIndex}::text[]))
      )`
    );
    values.push(group.dbAliases);
    paramIndex++;
  }

  // 3. Subject filter
  const rawSubj = (params.subject ?? params.subjectId) as string | undefined;
  if (rawSubj && typeof rawSubj === 'string' && rawSubj.trim() !== '' && rawSubj.trim().toLowerCase() !== 'all') {
    const cleanSubj = rawSubj.trim().toLowerCase();
    activeFilters.subject = rawSubj.trim();
    if (cleanSubj === 'general studies' || cleanSubj === 'general-studies') {
      conditions.push(
        `(LOWER(TRIM(subject)) IN ('general studies', 'general-studies', 'general science', 'geography', 'history & inm', 'indian polity', 'economy & tn admin', 'tamil nadu heritage', 'science', 'social science', 'physics', 'chemistry', 'biology', 'history', 'polity', 'economics', 'current events') OR LOWER(TRIM(COALESCE(subject_id, ''))) = 'general-studies')`
      );
    } else if (cleanSubj === 'general tamil' || cleanSubj === 'general-tamil') {
      conditions.push(
        `(LOWER(subject) LIKE '%tamil%' OR LOWER(subject) LIKE '%தமிழ்%' OR LOWER(TRIM(COALESCE(subject_id, ''))) = 'general-tamil')`
      );
    } else if (cleanSubj === 'general english' || cleanSubj === 'general-english') {
      conditions.push(
        `(LOWER(subject) LIKE '%english%' OR LOWER(TRIM(COALESCE(subject_id, ''))) = 'general-english')`
      );
    } else if (cleanSubj.includes('aptitude')) {
      conditions.push(
        `(LOWER(subject) LIKE '%aptitude%' OR LOWER(TRIM(COALESCE(subject_id, ''))) = 'aptitude')`
      );
    } else {
      conditions.push(`(LOWER(TRIM(subject)) = $${paramIndex} OR LOWER(TRIM(COALESCE(subject_id, ''))) = $${paramIndex})`);
      values.push(cleanSubj);
      paramIndex++;
    }
  }

  // 4. Standard / Class filter
  const rawClass = params.classId ?? params.standard;
  if (rawClass !== undefined && rawClass !== null && String(rawClass).trim() !== '' && String(rawClass).trim().toLowerCase() !== 'all') {
    const parsedClass = Number(rawClass);
    if (!Number.isNaN(parsedClass) && parsedClass > 0) {
      conditions.push(`(class_id = $${paramIndex} OR standard_id = $${paramIndex})`);
      values.push(parsedClass);
      paramIndex++;
      activeFilters.standard = `${parsedClass}th Standard`;
    }
  }

  // 5. Unit filter
  if (params.unitId !== undefined && params.unitId !== null && String(params.unitId).trim() !== '' && String(params.unitId).trim().toLowerCase() !== 'all') {
    const parsedUnit = Number(params.unitId);
    if (!Number.isNaN(parsedUnit) && parsedUnit > 0) {
      conditions.push(`unit_id = $${paramIndex}`);
      values.push(parsedUnit);
      paramIndex++;
      activeFilters.unit = `Unit ${parsedUnit}`;
    }
  }

  // 6. Lesson filter
  const cleanLessonId =
    params.lessonId && typeof params.lessonId === 'string' && params.lessonId.trim() !== '' && params.lessonId.trim().toLowerCase() !== 'all'
      ? params.lessonId.trim()
      : null;
  const rawLessonTitle = (params.lessonTitle ?? params.lesson) as string | undefined;
  const cleanTitle =
    rawLessonTitle && typeof rawLessonTitle === 'string' && rawLessonTitle.trim() !== '' && rawLessonTitle.trim().toLowerCase() !== 'all'
      ? rawLessonTitle.trim()
      : null;

  if (cleanLessonId && cleanTitle) {
    conditions.push(
      `(lesson_id = $${paramIndex} OR LOWER(TRIM(lesson_title)) = LOWER(TRIM($${paramIndex + 1})) OR LOWER(lesson_title) LIKE $${paramIndex + 2})`
    );
    values.push(cleanLessonId, cleanTitle, `%${cleanTitle.slice(0, 30).toLowerCase()}%`);
    paramIndex += 3;
    activeFilters.lesson = cleanTitle;
  } else if (cleanLessonId) {
    conditions.push(`(lesson_id = $${paramIndex} OR LOWER(lesson_title) LIKE $${paramIndex + 1})`);
    values.push(cleanLessonId, `%${cleanLessonId.toLowerCase()}%`);
    paramIndex += 2;
    activeFilters.lesson = cleanLessonId;
  } else if (cleanTitle) {
    conditions.push(
      `(LOWER(TRIM(lesson_title)) = LOWER(TRIM($${paramIndex})) OR LOWER(lesson_title) LIKE $${paramIndex + 1})`
    );
    values.push(cleanTitle, `%${cleanTitle.slice(0, 30).toLowerCase()}%`);
    paramIndex += 2;
    activeFilters.lesson = cleanTitle;
  }

  // 7. Status filter
  if (params.status && typeof params.status === 'string' && params.status.trim() !== '' && params.status.trim().toLowerCase() !== 'all') {
    conditions.push(`status = $${paramIndex}`);
    values.push(params.status.trim());
    paramIndex++;
    activeFilters.status = params.status.trim();
  }

  // 8. Difficulty filter
  if (params.difficulty && typeof params.difficulty === 'string' && params.difficulty.trim() !== '' && params.difficulty.trim().toLowerCase() !== 'all') {
    conditions.push(`difficulty = $${paramIndex}`);
    values.push(params.difficulty.trim());
    paramIndex++;
    activeFilters.difficulty = params.difficulty.trim();
  }

  // 9. Search filter
  if (params.search && typeof params.search === 'string' && params.search.trim() !== '') {
    const trimmed = params.search.trim();
    activeFilters.search = trimmed;
    if (!Number.isNaN(Number(trimmed))) {
      conditions.push(
        `(id = $${paramIndex} OR LOWER(question_text) LIKE $${paramIndex + 1} OR LOWER(lesson_title) LIKE $${paramIndex + 1})`
      );
      values.push(Number(trimmed), `%${trimmed.toLowerCase()}%`);
      paramIndex += 2;
    } else {
      conditions.push(
        `(LOWER(question_text) LIKE $${paramIndex} OR LOWER(lesson_title) LIKE $${paramIndex} OR LOWER(subject) LIKE $${paramIndex} OR LOWER(COALESCE(topic, '')) LIKE $${paramIndex})`
      );
      values.push(`%${trimmed.toLowerCase()}%`);
      paramIndex++;
    }
  }

  return {
    whereClause: `WHERE ${conditions.join(' AND ')}`,
    values,
    groupAliasParamIndex,
    activeFilters,
  };
}

function classifyRowGroup(cat: string, eg: string): CanonicalTnpscGroupKey | 'other' {
  const c = (cat || eg || '').trim().toLowerCase();
  if (c === 'group1') return 'group1';
  if (c === 'group2' || c === 'group2a' || c === 'group2_2a') return 'group2a';
  if (c === 'group4' || c === 'vao' || c === 'group4_vao') return 'group4';
  return 'other';
}

/**
 * Returns the exact real-time backend count and per-group breakdown for the active filters.
 */
export async function previewSafeFilteredDelete(
  client: PoolClient,
  targetSystem: 'study_materials' | 'main_practice',
  params: FilteredDeleteRequestParams
): Promise<
  | {
      ok: true;
      mode: 'single_group' | 'all_groups';
      groupKey: CanonicalTnpscGroupKey | 'all';
      groupLabel: string;
      matchingCount: number;
      groupBreakdown: Record<string, number>;
      activeFilters: Record<string, string>;
    }
  | { ok: false; statusCode: number; message: string }
> {
  const resolved = validateAndResolveDeleteGroup(params, { isExecution: false });
  if (!resolved.ok) return resolved;

  const built = buildFilteredQuestionsWhere(targetSystem, resolved.group, params);
  const res = await client.query(
    `SELECT
       LOWER(TRIM(COALESCE(category, ''))) AS cat,
       LOWER(TRIM(COALESCE(exam_group_id, ''))) AS eg,
       COUNT(*)::int AS cnt
     FROM questions
     ${built.whereClause}
     GROUP BY 1, 2`,
    built.values
  );

  const groupBreakdown: Record<string, number> = {
    group1: 0,
    group2a: 0,
    group4: 0,
  };
  let matchingCount = 0;

  for (const row of res.rows) {
    const cnt = Number(row.cnt || 0);
    matchingCount += cnt;
    const key = classifyRowGroup(String(row.cat || ''), String(row.eg || ''));
    groupBreakdown[key] = (groupBreakdown[key] || 0) + cnt;
  }

  return {
    ok: true,
    mode: resolved.group.mode,
    groupKey: resolved.group.groupKey,
    groupLabel: resolved.group.groupLabel,
    matchingCount,
    groupBreakdown,
    activeFilters: built.activeFilters,
  };
}

/**
 * Executes a transactionally locked, group-verified filtered deletion.
 * Rolls back immediately if ANY targeted record does not belong to the selected TNPSC Group.
 */
export async function executeSafeFilteredDelete(
  client: PoolClient,
  targetSystem: 'study_materials' | 'main_practice',
  params: FilteredDeleteRequestParams
): Promise<
  | {
      ok: true;
      deletedCount: number;
      groupKey: CanonicalTnpscGroupKey | 'all';
      groupLabel: string;
      mode: 'single_group' | 'all_groups';
      message: string;
    }
  | { ok: false; statusCode: number; message: string }
> {
  const resolved = validateAndResolveDeleteGroup(params, { isExecution: true });
  if (!resolved.ok) return resolved;

  const built = buildFilteredQuestionsWhere(targetSystem, resolved.group, params);

  await client.query('BEGIN');
  try {
    // 1. Lock all matching rows for update to protect against concurrent mutations
    const lockedRes = await client.query(
      `SELECT
         id,
         LOWER(TRIM(COALESCE(category, ''))) AS cat,
         LOWER(TRIM(COALESCE(exam_group_id, ''))) AS eg
       FROM questions
       ${built.whereClause}
       FOR UPDATE`,
      built.values
    );

    if (lockedRes.rows.length === 0) {
      await client.query('COMMIT');
      return {
        ok: true,
        deletedCount: 0,
        groupKey: resolved.group.groupKey,
        groupLabel: resolved.group.groupLabel,
        mode: resolved.group.mode,
        message: `No matching ${resolved.group.groupLabel} questions found to delete.`,
      };
    }

    // 2. Strict pre-delete row-level group ownership verification
    const allowedSet = new Set(resolved.group.dbAliases);
    if (resolved.group.mode === 'single_group') {
      for (const row of lockedRes.rows) {
        const cat = String(row.cat || '');
        const eg = String(row.eg || '');
        const catValid = cat === '' || allowedSet.has(cat);
        const egValid = eg === '' || allowedSet.has(eg);
        const hasMatchingGroup = allowedSet.has(cat) || allowedSet.has(eg);
        if (!hasMatchingGroup || !catValid || !egValid) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            statusCode: 409,
            message: `Safety check aborted deletion: Question #${row.id} (category="${cat}", exam_group_id="${eg}") does not strictly belong to ${resolved.group.groupLabel}. Zero questions were deleted.`,
          };
        }
      }
    }

    const lockedIds: number[] = lockedRes.rows.map((r: any) => Number(r.id));

    // 3. Execute strictly scoped DELETE on the exact locked IDs (+ redundant group SQL guard)
    let deleteResult;
    if (resolved.group.mode === 'single_group') {
      deleteResult = await client.query(
        `DELETE FROM questions
         WHERE id = ANY($1::int[])
           AND (LOWER(TRIM(COALESCE(category, ''))) = ANY($2::text[]) OR LOWER(TRIM(COALESCE(exam_group_id, ''))) = ANY($2::text[]))
         RETURNING id`,
        [lockedIds, resolved.group.dbAliases]
      );
    } else {
      deleteResult = await client.query(
        `DELETE FROM questions
         WHERE id = ANY($1::int[])
         RETURNING id`,
        [lockedIds]
      );
    }

    if ((deleteResult.rowCount ?? 0) !== lockedIds.length) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        statusCode: 409,
        message: `Safety check aborted deletion: expected ${lockedIds.length} locked row(s) for ${resolved.group.groupLabel}, but matched ${deleteResult.rowCount ?? 0}. Transaction rolled back.`,
      };
    }

    await client.query('COMMIT');

    return {
      ok: true,
      deletedCount: deleteResult.rowCount ?? 0,
      groupKey: resolved.group.groupKey,
      groupLabel: resolved.group.groupLabel,
      mode: resolved.group.mode,
      message:
        resolved.group.mode === 'single_group'
          ? `Deleted ${deleteResult.rowCount} ${resolved.group.groupLabel} question(s). Other TNPSC Groups were untouched.`
          : `Deleted ${deleteResult.rowCount} question(s) across All TNPSC Groups.`,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}
