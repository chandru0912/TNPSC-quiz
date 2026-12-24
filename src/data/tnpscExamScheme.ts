/**
 * Centralized Official TNPSC Examination Question Distribution Config
 * Reference: https://www.tnpsc.gov.in/English/scheme.html
 *
 * IMPORTANT:
 * - Represents OFFICIAL TNPSC examination question counts (single source of truth).
 * - Completely separate from PostgreSQL database Practice MCQ counts.
 * - Never sums alternative language options (Group 2 & 2A: General Tamil OR General English).
 */

export type ExamGroupKey = 'group1' | 'group2_2a' | 'group4_vao'
export type ExamSubjectKey = 'general-studies' | 'aptitude' | 'general-tamil' | 'general-english'
export type Group2LanguageAlternative = 'general-tamil' | 'general-english'

export interface OfficialExamSubjectConfig {
  examGroup: ExamGroupKey
  subjectKey: ExamSubjectKey
  displayName: string
  partLabel: string
  standardLabel: string
  /** Official TNPSC exam question count, or null if additional practice only (e.g. Group 4 General English) */
  officialExamQuestions: number | null
  /** Whether this subject counts toward the official 200-question examination total */
  isOfficialExamSubject: boolean
  /** True for Group 2 & 2A Part C alternative languages (General Tamil OR General English) */
  isAlternativeLanguage?: boolean
  alternativeNote?: string
  /** Formatted badge text rendered in the card top-right green pill */
  examBadgeLabel: string
}

export interface OfficialExamSchemeConfig {
  examGroup: ExamGroupKey
  examTitle: string
  officialTotalQuestions: number
  schemeUrl: string
  hasAlternativeLanguages: boolean
  subjects: Record<ExamSubjectKey, OfficialExamSubjectConfig | undefined>
}

export const TNPSC_OFFICIAL_SCHEME_URL = 'https://www.tnpsc.gov.in/English/scheme.html'

export const TNPSC_EXAM_SCHEMES: Record<ExamGroupKey, OfficialExamSchemeConfig> = {
  group1: {
    examGroup: 'group1',
    examTitle: 'TNPSC Group 1 – Preliminary Examination',
    officialTotalQuestions: 200,
    schemeUrl: TNPSC_OFFICIAL_SCHEME_URL,
    hasAlternativeLanguages: false,
    subjects: {
      'general-studies': {
        examGroup: 'group1',
        subjectKey: 'general-studies',
        displayName: 'General Studies',
        partLabel: 'Part A • Degree Standard',
        standardLabel: 'Degree Standard',
        officialExamQuestions: 175,
        isOfficialExamSubject: true,
        examBadgeLabel: '175 Exam Questions',
      },
      aptitude: {
        examGroup: 'group1',
        subjectKey: 'aptitude',
        displayName: 'Aptitude and Mental Ability',
        partLabel: 'Part B • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 25,
        isOfficialExamSubject: true,
        examBadgeLabel: '25 Exam Questions',
      },
      'general-tamil': undefined,
      'general-english': undefined,
    },
  },

  group2_2a: {
    examGroup: 'group2_2a',
    examTitle: 'TNPSC Group 2 & 2A – Preliminary Examination',
    officialTotalQuestions: 200,
    schemeUrl: TNPSC_OFFICIAL_SCHEME_URL,
    hasAlternativeLanguages: true,
    subjects: {
      'general-studies': {
        examGroup: 'group2_2a',
        subjectKey: 'general-studies',
        displayName: 'General Studies',
        partLabel: 'Part A • Degree Standard',
        standardLabel: 'Degree Standard',
        officialExamQuestions: 75,
        isOfficialExamSubject: true,
        examBadgeLabel: '75 Exam Questions',
      },
      aptitude: {
        examGroup: 'group2_2a',
        subjectKey: 'aptitude',
        displayName: 'Aptitude and Mental Ability',
        partLabel: 'Part B • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 25,
        isOfficialExamSubject: true,
        examBadgeLabel: '25 Exam Questions',
      },
      'general-tamil': {
        examGroup: 'group2_2a',
        subjectKey: 'general-tamil',
        displayName: 'General Tamil (பொதுத் தமிழ்)',
        partLabel: 'Part C • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 100,
        isOfficialExamSubject: true,
        isAlternativeLanguage: true,
        alternativeNote: 'Alternative Language Option (Tamil OR English)',
        examBadgeLabel: '100 Exam Questions',
      },
      'general-english': {
        examGroup: 'group2_2a',
        subjectKey: 'general-english',
        displayName: 'General English',
        partLabel: 'Part C • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 100,
        isOfficialExamSubject: true,
        isAlternativeLanguage: true,
        alternativeNote: 'Alternative Language Option (English OR Tamil)',
        examBadgeLabel: '100 Exam Questions (Alternative)',
      },
    },
  },

  group4_vao: {
    examGroup: 'group4_vao',
    examTitle: 'TNPSC Group 4 – Examination',
    officialTotalQuestions: 200,
    schemeUrl: TNPSC_OFFICIAL_SCHEME_URL,
    hasAlternativeLanguages: false,
    subjects: {
      'general-tamil': {
        examGroup: 'group4_vao',
        subjectKey: 'general-tamil',
        displayName: 'General Tamil (பொதுத் தமிழ்)',
        partLabel: 'Part A • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 100,
        isOfficialExamSubject: true,
        examBadgeLabel: '100 Exam Questions',
      },
      'general-studies': {
        examGroup: 'group4_vao',
        subjectKey: 'general-studies',
        displayName: 'General Studies',
        partLabel: 'Part B • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 75,
        isOfficialExamSubject: true,
        examBadgeLabel: '75 Exam Questions',
      },
      aptitude: {
        examGroup: 'group4_vao',
        subjectKey: 'aptitude',
        displayName: 'Aptitude and Mental Ability',
        partLabel: 'Part B • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: 25,
        isOfficialExamSubject: true,
        examBadgeLabel: '25 Exam Questions',
      },
      'general-english': {
        examGroup: 'group4_vao',
        subjectKey: 'general-english',
        displayName: 'General English',
        partLabel: 'Additional Practice • SSLC Standard',
        standardLabel: 'SSLC Standard',
        officialExamQuestions: null,
        isOfficialExamSubject: false,
        examBadgeLabel: 'Additional Practice (Non-Exam)',
      },
    },
  },
}

export function getOfficialExamSubjectConfig(
  examGroup: ExamGroupKey,
  subjectKey: ExamSubjectKey
): OfficialExamSubjectConfig | undefined {
  return TNPSC_EXAM_SCHEMES[examGroup]?.subjects[subjectKey]
}

/**
 * Dynamically calculates total official examination questions for a given group.
 * For Group 2 & 2A, includes ONLY ONE selected alternative language (never adds both together).
 * For Group 4, excludes non-exam additional practice subjects (officialExamQuestions === null).
 */
export function calculateOfficialExamTotal(
  examGroup: ExamGroupKey,
  selectedLanguageOption: Group2LanguageAlternative = 'general-tamil'
): number {
  const scheme = TNPSC_EXAM_SCHEMES[examGroup]
  if (!scheme) return 0

  let total = 0
  for (const cfg of Object.values(scheme.subjects)) {
    if (!cfg || !cfg.isOfficialExamSubject || typeof cfg.officialExamQuestions !== 'number') {
      continue
    }
    if (cfg.isAlternativeLanguage && cfg.subjectKey !== selectedLanguageOption) {
      continue
    }
    total += cfg.officialExamQuestions
  }
  return total
}
