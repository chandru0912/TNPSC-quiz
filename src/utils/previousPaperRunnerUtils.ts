export interface GradeThreshold {
  minPercentage: number;
  grade: string;
  label: string;
  tier: 'aplus' | 'a' | 'b' | 'c' | 'd' | 'needs-improvement';
}

/**
 * Configurable grade thresholds used by Previous Year Paper Exam Mode results.
 */
export const EXAM_GRADE_THRESHOLDS: GradeThreshold[] = [
  { minPercentage: 90, grade: 'A+', label: 'Outstanding', tier: 'aplus' },
  { minPercentage: 80, grade: 'A', label: 'Excellent', tier: 'a' },
  { minPercentage: 65, grade: 'B', label: 'Very Good', tier: 'b' },
  { minPercentage: 50, grade: 'C', label: 'Good', tier: 'c' },
  { minPercentage: 35, grade: 'D', label: 'Pass', tier: 'd' },
  { minPercentage: 0, grade: 'Needs Improvement', label: 'Keep Practicing', tier: 'needs-improvement' },
];

export function computeExamGrade(
  percentage: number,
  thresholds: GradeThreshold[] = EXAM_GRADE_THRESHOLDS
): GradeThreshold {
  const safe = Number.isFinite(percentage) ? percentage : 0;
  for (const t of thresholds) {
    if (safe >= t.minPercentage) return t;
  }
  return thresholds[thresholds.length - 1];
}

export type QuestionKeyStatus = 'valid' | 'dropped' | 'multi_answer';
export type CanonicalExamGroup = 'group_1' | 'group_2_2a' | 'group_4' | 'all';

export const DEFAULT_OPTION_E_EN = 'Answer not known';
export const DEFAULT_OPTION_E_TA = 'விடை தெரியவில்லை';

const ROMAN_UNIT_MAP: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
};

export function normalizeExamGroupClient(raw?: string | null): CanonicalExamGroup {
  const clean = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean || clean === 'all') return 'all';
  if (clean === 'group_1' || clean === 'group1' || clean === 'group 1' || clean === 'gr1') return 'group_1';
  if (
    clean === 'group_2_2a' ||
    clean === 'group2_2a' ||
    clean === 'group2' ||
    clean === 'group 2' ||
    clean === 'group2a' ||
    clean === 'group 2a' ||
    clean === 'group 2 & 2a' ||
    clean === 'gr2'
  ) {
    return 'group_2_2a';
  }
  if (
    clean === 'group_4' ||
    clean === 'group4' ||
    clean === 'group 4' ||
    clean === 'group4_vao' ||
    clean.includes('vao') ||
    clean === 'gr4'
  ) {
    return 'group_4';
  }
  return 'all';
}

export function toLegacyExamCategoryClient(examGroup: CanonicalExamGroup): 'group1' | 'group2_2a' | 'group4' | 'all' {
  if (examGroup === 'group_1') return 'group1';
  if (examGroup === 'group_2_2a') return 'group2_2a';
  if (examGroup === 'group_4') return 'group4';
  return 'all';
}

export function parseUnitNumberClient(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  const str = String(raw).trim();
  if (!str) return null;
  const digitMatch = str.match(/\b(\d{1,2})\b/);
  if (digitMatch) {
    const n = Number(digitMatch[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 30) return n;
  }
  const romanMatch = str.match(/(?:unit\s*)?\b(xii|xi|x|ix|viii|vii|vi|v|iv|iii|ii|i)\b/i);
  if (romanMatch) {
    const mapped = ROMAN_UNIT_MAP[romanMatch[1].toLowerCase()];
    if (mapped) return mapped;
  }
  return null;
}

export interface NormalizedPaperQuestion {
  id: number | string;
  questionNumber: number;
  subject: string;
  topic?: string | null;
  questionText: string;
  options: [string, string, string, string];
  optionE?: string;
  optionETa?: string;
  correctAnswer: number;
  acceptedAnswers?: number[];
  keyStatus?: QuestionKeyStatus;
  explanation?: string | null;
  questionTa?: string;
  optionsTa?: [string, string, string, string];
  explanationTa?: string | null;
}

export interface CustomPaperSet {
  id: string;
  year: number;
  exam: string;
  category: 'group1' | 'group2' | 'group2a' | 'group2_2a' | 'group4';
  subjects: string;
  paperTitle?: string | null;
  medium: string;
  questions: number;
  durationMinutes: number;
  marksPerQuestion: number;
  totalMarks: number;
  isCustom: true;
  createdAt: string;
  items: NormalizedPaperQuestion[];
}

export interface SavedPypFilters {
  category: 'all' | 'group1' | 'group2_2a' | 'group4';
  year: string;
  medium: string;
  search: string;
}

export interface PracticeQuestionState {
  selectedOption: number | null;
  locked: boolean;
  isCorrect: boolean | null;
  correctAnswer: number | null;
  acceptedAnswers?: number[];
  keyStatus?: QuestionKeyStatus;
  isOptionE?: boolean;
  explanation: string | null;
  explanationSource?: string;
  showExplanation: boolean;
}

export interface PracticeSessionState {
  answers: Record<number, PracticeQuestionState>;
  currentQNum: number;
  updatedAt: number;
}

export interface CustomExamSessionState {
  startedAt: number;
  expiresAt: number;
  currentQNum: number;
  answers: Record<number, { selectedOption: number | null; isMarkedForReview: boolean; isVisited: boolean }>;
  submittedResult: {
    submittedAt: string;
    timeSpentSeconds: number;
  } | null;
}

const CUSTOM_SETS_KEY = 'tnpsc_custom_pyp_sets_v1';
const MODE_PROGRESS_PREFIX = 'tnpsc_pyp_mode_progress_v1:';
const PYP_FILTERS_KEY = 'tnpsc_pyp_filters_v1';

function readTextField(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.en === 'string') return obj.en.trim();
    if (typeof obj.english === 'string') return obj.english.trim();
  }
  return '';
}

function readTamilField(val: unknown, fallbackTa?: unknown): string {
  if (typeof fallbackTa === 'string' && fallbackTa.trim()) return fallbackTa.trim();
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.ta === 'string' && obj.ta.trim()) return obj.ta.trim();
    if (typeof obj.tamil === 'string' && obj.tamil.trim()) return obj.tamil.trim();
  }
  return '';
}

function parseCorrectAnswerIndex(rawAnswer: unknown, options: string[]): number {
  if (typeof rawAnswer === 'number' && Number.isInteger(rawAnswer) && rawAnswer >= 0 && rawAnswer <= 3) {
    return rawAnswer;
  }
  const str = String(rawAnswer ?? '').trim();
  if (/^[0-3]$/.test(str)) return Number(str);
  if (/^[A-Da-d]$/.test(str)) return str.toUpperCase().charCodeAt(0) - 65;
  const letterPrefix = str.match(/^(?:option\s*)?([A-Da-d])[).:\s]/i);
  if (letterPrefix) return letterPrefix[1].toUpperCase().charCodeAt(0) - 65;
  const matchedIdx = options.findIndex((o) => o.toLowerCase() === str.toLowerCase());
  return matchedIdx >= 0 ? matchedIdx : 0;
}

function parseAcceptedAnswerIndices(raw: any, options: string[], primaryIdx: number): number[] {
  const source =
    raw.acceptedAnswers ??
    raw.accepted_answers ??
    raw.correctAnswers ??
    raw.correct_answers ??
    raw.multiAnswer ??
    raw.multi_answer;
  const list: number[] = [];
  if (Array.isArray(source)) {
    for (const item of source) {
      const idx = parseCorrectAnswerIndex(item, options);
      if (idx >= 0 && idx <= 3 && !list.includes(idx)) list.push(idx);
    }
  } else if (typeof source === 'string' && source.trim()) {
    const tokens = source.split(/[,;/|\s]+/).map((t) => t.trim()).filter(Boolean);
    for (const tok of tokens) {
      if (/^[0-3]$/.test(tok) || /^[A-Da-d]$/.test(tok)) {
        const idx = parseCorrectAnswerIndex(tok, options);
        if (!list.includes(idx)) list.push(idx);
      }
    }
  }
  return list.length > 0 ? list : [primaryIdx];
}

function parseOptionsTuple(raw: any): {
  options: [string, string, string, string];
  optionsTa?: [string, string, string, string];
  optionE?: string;
  optionETa?: string;
  hasExplicitOptionE: boolean;
} {
  let enList: string[] = [];
  let taList: string[] | undefined;
  let optionE = readTextField(raw.optionE ?? raw.option_e);
  let optionETa = readTamilField(raw.optionE ?? raw.option_e, raw.optionETa ?? raw.option_e_ta);

  if (Array.isArray(raw.options)) {
    enList = raw.options.map((o: unknown) => readTextField(o) || String(o ?? '').trim());
    const extractedTa = raw.options.map((o: unknown) => readTamilField(o));
    if (extractedTa.slice(0, 4).every(Boolean)) taList = extractedTa;
    if (enList.length >= 5) {
      if (!optionE && enList[4]) optionE = enList[4];
      if (!optionETa && extractedTa[4]) optionETa = extractedTa[4];
    }
  } else if (raw.options && typeof raw.options === 'object') {
    const optObj = raw.options as Record<string, unknown>;
    if (Array.isArray(optObj.en)) {
      enList = optObj.en.map((o) => String(o ?? '').trim());
      if (enList.length >= 5 && !optionE && enList[4]) optionE = enList[4];
    } else if (optObj.A !== undefined || optObj.a !== undefined) {
      enList = [optObj.A ?? optObj.a, optObj.B ?? optObj.b, optObj.C ?? optObj.c, optObj.D ?? optObj.d].map((o) =>
        String(o ?? '').trim()
      );
      const eVal = optObj.E ?? optObj.e;
      if (!optionE && eVal !== undefined && String(eVal).trim()) optionE = String(eVal).trim();
    }
    if (Array.isArray(optObj.ta)) {
      taList = optObj.ta.map((o) => String(o ?? '').trim());
      if (taList.length >= 5 && !optionETa && taList[4]) optionETa = taList[4];
    }
  } else {
    enList = [
      raw.optionA ?? raw.option_a ?? '',
      raw.optionB ?? raw.option_b ?? '',
      raw.optionC ?? raw.option_c ?? '',
      raw.optionD ?? raw.option_d ?? '',
    ].map((o) => String(o ?? '').trim());
  }

  const rawTa =
    raw.optionsTa ??
    raw.options_ta ??
    raw.tamilOptions ??
    raw.options_tamil ??
    raw.translations?.ta?.options;
  if (!taList && Array.isArray(rawTa) && rawTa.length >= 4) {
    taList = rawTa.map((o: unknown) => String(o ?? '').trim());
    if (taList.length >= 5 && !optionETa && taList[4]) optionETa = taList[4];
  } else if (!taList && rawTa && typeof rawTa === 'object' && !Array.isArray(rawTa)) {
    const tObj = rawTa as Record<string, unknown>;
    if (tObj.A !== undefined || tObj.a !== undefined) {
      taList = [tObj.A ?? tObj.a, tObj.B ?? tObj.b, tObj.C ?? tObj.c, tObj.D ?? tObj.d].map((o) =>
        String(o ?? '').trim()
      );
      const eTaVal = tObj.E ?? tObj.e;
      if (!optionETa && eTaVal !== undefined && String(eTaVal).trim()) optionETa = String(eTaVal).trim();
    }
  }

  const coreEn = enList.slice(0, 4);
  if (coreEn.length !== 4 || coreEn.some((o) => !o)) {
    throw new Error('Each question must provide 4 non-empty options [A, B, C, D] (optional E supported).');
  }
  const coreTa = taList && taList.length >= 4 ? taList.slice(0, 4) : undefined;

  return {
    options: [coreEn[0], coreEn[1], coreEn[2], coreEn[3]],
    optionsTa:
      coreTa && coreTa.every(Boolean)
        ? [coreTa[0], coreTa[1], coreTa[2], coreTa[3]]
        : undefined,
    optionE: optionE || DEFAULT_OPTION_E_EN,
    optionETa: optionETa || DEFAULT_OPTION_E_TA,
    hasExplicitOptionE: Boolean(optionE),
  };
}

export function normalizeCustomQuestionArray(rawQuestions: unknown[]): NormalizedPaperQuestion[] {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error('JSON must contain a non-empty array of questions.');
  }

  return rawQuestions.map((raw: any, index: number) => {
    if (!raw || typeof raw !== 'object') {
      throw new Error(`Question ${index + 1} must be an object.`);
    }
    const questionText =
      readTextField(raw.question) ||
      readTextField(raw.questionText) ||
      readTextField(raw.question_text) ||
      readTextField(raw.questionEn) ||
      readTextField(raw.question_en);

    if (!questionText) {
      throw new Error(`Question ${index + 1} is missing question text.`);
    }

    const questionTa = readTamilField(
      raw.question,
      raw.questionTa ??
        raw.question_ta ??
        raw.tamilQuestion ??
        raw.question_tamil ??
        raw.translations?.ta?.question ??
        raw.translations?.ta?.questionText
    );

    const { options, optionsTa, optionE, optionETa } = parseOptionsTuple(raw);
    const primaryCorrect = parseCorrectAnswerIndex(
      raw.correctAnswer ?? raw.correct_answer ?? raw.answer ?? raw.correctOption,
      options
    );
    const acceptedAnswers = parseAcceptedAnswerIndices(raw, options, primaryCorrect);
    const rawKeyStatus = String(
      raw.keyStatus ?? raw.key_status ?? (raw.isDropped || raw.is_dropped || raw.dropped ? 'dropped' : '')
    ).toLowerCase().trim();
    const keyStatus: QuestionKeyStatus =
      rawKeyStatus === 'dropped' || rawKeyStatus === 'cancelled' || rawKeyStatus === 'invalid'
        ? 'dropped'
        : rawKeyStatus === 'multi' || rawKeyStatus === 'multi_answer' || rawKeyStatus === 'multiple' || acceptedAnswers.length > 1
          ? 'multi_answer'
          : 'valid';

    const explanation =
      readTextField(raw.explanation) ||
      readTextField(raw.explanationEn) ||
      readTextField(raw.explanation_en) ||
      null;

    const explanationTa =
      readTamilField(
        raw.explanation,
        raw.explanationTa ??
          raw.explanation_ta ??
          raw.tamilExplanation ??
          raw.explanation_tamil ??
          raw.translations?.ta?.explanation
      ) || null;

    const qNum = Number(raw.questionNumber ?? raw.question_number ?? index + 1);

    return {
      id: raw.id ?? index + 1,
      questionNumber: Number.isInteger(qNum) && qNum > 0 ? qNum : index + 1,
      subject: String(raw.subject || 'General Studies').trim(),
      topic: raw.topic ? String(raw.topic).trim() : null,
      questionText,
      options,
      optionE,
      optionETa,
      correctAnswer: acceptedAnswers[0] ?? primaryCorrect,
      acceptedAnswers,
      keyStatus,
      explanation,
      ...(questionTa ? { questionTa } : {}),
      ...(optionsTa ? { optionsTa } : {}),
      ...(explanationTa ? { explanationTa } : {}),
    };
  });
}

export function parseCustomPaperJson(
  rawInput: string | unknown,
  metaOverrides?: {
    exam?: string;
    category?: CustomPaperSet['category'];
    year?: number;
    subjects?: string;
    medium?: string;
  }
): CustomPaperSet {
  const parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
  const rawQuestions = Array.isArray(parsed) ? parsed : parsed?.questions || parsed?.items;
  if (!Array.isArray(rawQuestions)) {
    throw new Error('JSON must be an array of questions or an object containing a "questions" array.');
  }

  const items = normalizeCustomQuestionArray(rawQuestions);
  const meta = !Array.isArray(parsed) && parsed && typeof parsed === 'object' ? parsed : {};
  const year = Number(metaOverrides?.year ?? meta.year ?? new Date().getFullYear());
  const category = (metaOverrides?.category || meta.category || 'group4') as CustomPaperSet['category'];
  const exam =
    metaOverrides?.exam ||
    meta.exam ||
    (category === 'group1'
      ? 'TNPSC Group 1'
      : category === 'group2_2a' || category === 'group2' || category === 'group2a'
      ? 'TNPSC Group 2 and 2A'
      : 'TNPSC Group 4');
  const subjects =
    metaOverrides?.subjects ||
    meta.subjects ||
    meta.title ||
    meta.paperTitle ||
    `Custom JSON Practice Set (${items.length} Questions)`;
  const hasBilingual = items.some((q) => Boolean(q.questionTa));
  const medium = metaOverrides?.medium || meta.medium || (hasBilingual ? 'Bilingual' : 'English');
  const durationMinutes = Number(meta.durationMinutes) > 0 ? Number(meta.durationMinutes) : Math.max(15, items.length);
  const marksPerQuestion = Number(meta.marksPerQuestion) > 0 ? Number(meta.marksPerQuestion) : 1.5;

  return {
    id: `custom-${Date.now().toString(36)}`,
    year: Number.isInteger(year) && year > 1990 ? year : new Date().getFullYear(),
    exam: String(exam),
    category,
    subjects: String(subjects),
    paperTitle: meta.title || meta.paperTitle || null,
    medium: String(medium),
    questions: items.length,
    durationMinutes,
    marksPerQuestion,
    totalMarks: Math.round(items.length * marksPerQuestion),
    isCustom: true,
    createdAt: new Date().toISOString(),
    items,
  };
}

export interface ParsedTestBatchTest {
  title: string;
  subject: string;
  year: number;
  medium: string;
  durationMinutes: number;
  marksPerQuestion: number;
  unitCode?: string | null;
  unitNumber?: number | null;
  unitTitle?: string | null;
  orderIndex: number;
  questions: NormalizedPaperQuestion[];
}

export interface ParsedTestBatchValidation {
  batchTitle: string;
  batchDescription: string;
  examCategory: 'group1' | 'group2_2a' | 'group4' | 'all';
  examGroup: CanonicalExamGroup;
  unitCode: string | null;
  unitNumber: number | null;
  unitTitle: string | null;
  unitTitleTa: string | null;
  orderIndex: number;
  medium: string;
  tests: ParsedTestBatchTest[];
  totalQuestions: number;
  bilingualCount: number;
  optionECount: number;
  droppedCount: number;
  multiAnswerCount: number;
  missingExplanationCount: number;
  warnings: string[];
}

export function parseTestBatchJson(
  rawInput: string | unknown,
  overrides?: {
    batchTitle?: string;
    batchDescription?: string;
    examCategory?: 'group1' | 'group2_2a' | 'group4' | 'all';
    examGroup?: CanonicalExamGroup;
    unitCode?: string | null;
    unitNumber?: number | null;
    unitTitle?: string | null;
    unitTitleTa?: string | null;
    orderIndex?: number;
    medium?: string;
    testTitle?: string;
    subject?: string;
    year?: number;
    durationMinutes?: number;
    marksPerQuestion?: number;
  }
): ParsedTestBatchValidation {
  const parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
  const meta = !Array.isArray(parsed) && parsed && typeof parsed === 'object' ? (parsed as any) : {};

  const rawGroupInput =
    overrides?.examGroup ||
    meta.exam_group ||
    meta.examGroup ||
    overrides?.examCategory ||
    meta.examCategory ||
    meta.category ||
    'group_4';
  const examGroup = normalizeExamGroupClient(String(rawGroupInput));
  const examCategory = toLegacyExamCategoryClient(examGroup);

  const metaUnitCode = (overrides?.unitCode ?? meta.unit_code ?? meta.unitCode ?? null) as string | null;
  const metaUnitTitle = (overrides?.unitTitle ?? meta.unit_title ?? meta.unitTitle ?? null) as string | null;
  const metaUnitTitleTa = (overrides?.unitTitleTa ?? meta.unit_title_ta ?? meta.unitTitleTa ?? null) as string | null;
  const metaUnitNumber =
    (overrides?.unitNumber ?? meta.unit_number ?? meta.unitNumber ?? null) != null
      ? Number(overrides?.unitNumber ?? meta.unit_number ?? meta.unitNumber)
      : parseUnitNumberClient(metaUnitCode || metaUnitTitle);
  const metaOrderIndex = Number(overrides?.orderIndex ?? meta.order_index ?? meta.orderIndex ?? metaUnitNumber ?? 0) || 0;

  const parsedTests: ParsedTestBatchTest[] = [];

  if (Array.isArray(meta.tests) && meta.tests.length > 0) {
    meta.tests.forEach((rawTest: any, tIdx: number) => {
      const qArr = Array.isArray(rawTest?.questions) ? rawTest.questions : rawTest?.items;
      const items = normalizeCustomQuestionArray(qArr);
      const hasTa = items.some((q) => Boolean(q.questionTa));
      const dur = Number(rawTest.durationMinutes ?? rawTest.duration_minutes ?? overrides?.durationMinutes) || Math.max(15, items.length);
      const mpq = Number(rawTest.marksPerQuestion ?? rawTest.marks_per_question ?? overrides?.marksPerQuestion) || 1.5;
      const tUnitCode = rawTest.unit_code ?? rawTest.unitCode ?? metaUnitCode ?? null;
      const tUnitTitle = rawTest.unit_title ?? rawTest.unitTitle ?? metaUnitTitle ?? null;
      const tUnitNum = rawTest.unit_number ?? rawTest.unitNumber ?? parseUnitNumberClient(tUnitCode || tUnitTitle) ?? metaUnitNumber ?? null;
      const tOrder = Number(rawTest.order_index ?? rawTest.orderIndex ?? overrides?.orderIndex ?? tIdx + 1) || tIdx + 1;
      parsedTests.push({
        title: String(rawTest.title || rawTest.paperTitle || `Batch Test ${tIdx + 1}`).trim(),
        subject: String(rawTest.subject || overrides?.subject || 'General Studies').trim(),
        year: Number(rawTest.year ?? overrides?.year ?? meta.year) || new Date().getFullYear(),
        medium: String(rawTest.medium || overrides?.medium || meta.medium || (hasTa ? 'Bilingual' : 'English')).trim(),
        durationMinutes: dur,
        marksPerQuestion: mpq,
        unitCode: tUnitCode,
        unitNumber: tUnitNum,
        unitTitle: tUnitTitle,
        orderIndex: tOrder,
        questions: items,
      });
    });
  } else {
    const rawQuestions = Array.isArray(parsed) ? parsed : meta.questions || meta.items;
    if (!Array.isArray(rawQuestions)) {
      throw new Error('JSON must be an array of questions or an object containing "questions" or "tests".');
    }
    const items = normalizeCustomQuestionArray(rawQuestions);
    const hasTa = items.some((q) => Boolean(q.questionTa));
    const dur = Number(overrides?.durationMinutes ?? meta.durationMinutes ?? meta.duration_minutes) || Math.max(15, items.length);
    const mpq = Number(overrides?.marksPerQuestion ?? meta.marksPerQuestion ?? meta.marks_per_question) || 1.5;
    parsedTests.push({
      title: String(
        overrides?.testTitle || meta.testTitle || meta.test_title || meta.title || meta.paperTitle || meta.subjects || `Imported Test (${items.length} Qs)`
      ).trim(),
      subject: String(overrides?.subject || meta.subject || meta.subjects || 'General Studies').trim(),
      year: Number(overrides?.year ?? meta.year) || new Date().getFullYear(),
      medium: String(overrides?.medium || meta.medium || (hasTa ? 'Bilingual' : 'English')).trim(),
      durationMinutes: dur,
      marksPerQuestion: mpq,
      unitCode: metaUnitCode,
      unitNumber: metaUnitNumber,
      unitTitle: metaUnitTitle,
      orderIndex: metaOrderIndex > 0 ? metaOrderIndex : 1,
      questions: items,
    });
  }

  const allQuestions = parsedTests.flatMap((t) => t.questions);
  const bilingualCount = allQuestions.filter((q) => Boolean(q.questionTa)).length;
  const optionECount = allQuestions.filter((q) => Boolean(q.optionE)).length;
  const droppedCount = allQuestions.filter((q) => q.keyStatus === 'dropped').length;
  const multiAnswerCount = allQuestions.filter((q) => q.keyStatus === 'multi_answer').length;
  const missingExplanationCount = allQuestions.filter((q) => !q.explanation).length;
  const warnings: string[] = [];
  if (missingExplanationCount > 0) {
    warnings.push(`${missingExplanationCount} question(s) have no explanation text (optional).`);
  }

  const defaultMedium = parsedTests.some((t) => t.medium.toLowerCase() === 'bilingual')
    ? 'Bilingual'
    : parsedTests[0]?.medium || 'English';

  return {
    batchTitle: String(overrides?.batchTitle || meta.batchTitle || meta.batch_title || meta.title || 'Custom TNPSC Test Batch').trim(),
    batchDescription: String(overrides?.batchDescription ?? meta.description ?? '').trim(),
    examCategory,
    examGroup,
    unitCode: metaUnitCode,
    unitNumber: metaUnitNumber,
    unitTitle: metaUnitTitle,
    unitTitleTa: metaUnitTitleTa,
    orderIndex: metaOrderIndex,
    medium: String(overrides?.medium || meta.medium || defaultMedium).trim(),
    tests: parsedTests,
    totalQuestions: allQuestions.length,
    bilingualCount,
    optionECount,
    droppedCount,
    multiAnswerCount,
    missingExplanationCount,
    warnings,
  };
}

export function loadCustomPaperSets(): CustomPaperSet[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_SETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomPaperSet(set: CustomPaperSet): CustomPaperSet[] {
  const existing = loadCustomPaperSets().filter((s) => s.id !== set.id);
  const updated = [set, ...existing];
  try {
    localStorage.setItem(CUSTOM_SETS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}

export function getCustomPaperSetById(id: string): CustomPaperSet | null {
  return loadCustomPaperSets().find((s) => s.id === id) || null;
}

export function deleteCustomPaperSet(id: string): CustomPaperSet[] {
  const updated = loadCustomPaperSets().filter((s) => s.id !== id);
  try {
    localStorage.setItem(CUSTOM_SETS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage error
  }
  return updated;
}

export function modeProgressKey(paperId: string | number, mode: 'practice' | 'exam'): string {
  return `${MODE_PROGRESS_PREFIX}${String(paperId)}::${mode}`;
}

export function loadPracticeProgress(paperId: string | number): PracticeSessionState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(modeProgressKey(paperId, 'practice'));
    return raw ? (JSON.parse(raw) as PracticeSessionState) : null;
  } catch {
    return null;
  }
}

export function savePracticeProgress(paperId: string | number, state: PracticeSessionState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(modeProgressKey(paperId, 'practice'), JSON.stringify(state));
  } catch {
    // Ignore quota error
  }
}

export function clearPracticeProgress(paperId: string | number): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(modeProgressKey(paperId, 'practice'));
  } catch {
    // Ignore
  }
}

export function loadCustomExamProgress(paperId: string | number): CustomExamSessionState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(modeProgressKey(paperId, 'exam'));
    return raw ? (JSON.parse(raw) as CustomExamSessionState) : null;
  } catch {
    return null;
  }
}

export function saveCustomExamProgress(paperId: string | number, state: CustomExamSessionState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(modeProgressKey(paperId, 'exam'), JSON.stringify(state));
  } catch {
    // Ignore
  }
}

export function clearCustomExamProgress(paperId: string | number): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(modeProgressKey(paperId, 'exam'));
  } catch {
    // Ignore
  }
}

export function loadSavedPypFilters(): SavedPypFilters | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PYP_FILTERS_KEY);
    return raw ? (JSON.parse(raw) as SavedPypFilters) : null;
  } catch {
    return null;
  }
}

export function savePypFilters(filters: SavedPypFilters): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(PYP_FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // Ignore
  }
}
