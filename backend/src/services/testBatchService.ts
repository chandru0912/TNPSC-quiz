import pool from '../db';
import { submitAssessmentAttempt } from './markListService';
import { calculateAttemptAward, type AwardType } from './awardService';
import { normalizeKeyStatus, type QuestionKeyStatus } from './unifiedAnalyticsModel';

export type ExamGroup = 'group_1' | 'group_2_2a' | 'group_4' | 'all';
export type LegacyExamCategory = 'group1' | 'group2_2a' | 'group4' | 'all';

export const DEFAULT_OPTION_E_EN = 'Answer not known';
export const DEFAULT_OPTION_E_TA = 'விடை தெரியவில்லை';

export interface CanonicalUnitDefinition {
  unitNumber: number;
  unitCode: string;
  unitTitle: string;
  unitTitleTa: string;
  keywords: string[];
}

export const TNPSC_CANONICAL_UNITS: CanonicalUnitDefinition[] = [
  {
    unitNumber: 1,
    unitCode: 'Unit I',
    unitTitle: 'General Science',
    unitTitleTa: 'பொது அறிவியல்',
    keywords: ['general science', 'science', 'physics', 'chemistry', 'biology', 'botany', 'zoology'],
  },
  {
    unitNumber: 2,
    unitCode: 'Unit II',
    unitTitle: 'Current Events',
    unitTitleTa: 'நடப்பு நிகழ்வுகள்',
    keywords: ['current events', 'current affairs'],
  },
  {
    unitNumber: 3,
    unitCode: 'Unit III',
    unitTitle: 'Geography of India & Tamil Nadu',
    unitTitleTa: 'இந்தியா மற்றும் தமிழ்நாட்டின் புவியியல்',
    keywords: ['geography', 'monsoon', 'rivers', 'climate'],
  },
  {
    unitNumber: 4,
    unitCode: 'Unit IV',
    unitTitle: 'History and Culture of India',
    unitTitleTa: 'இந்தியாவின் வரலாறு மற்றும் பண்பாடு',
    keywords: ['history and culture', 'indus', 'gupta', 'mughal', 'history'],
  },
  {
    unitNumber: 5,
    unitCode: 'Unit V',
    unitTitle: 'Indian Polity & Constitution',
    unitTitleTa: 'இந்திய ஆட்சியியல் மற்றும் அரசியலமைப்பு',
    keywords: ['indian polity', 'polity', 'constitution', 'parliament', 'judiciary', 'fundamental rights'],
  },
  {
    unitNumber: 6,
    unitCode: 'Unit VI',
    unitTitle: 'Indian Economy & Planning',
    unitTitleTa: 'இந்தியப் பொருளாதாரம்',
    keywords: ['indian economy', 'economy', 'economic', 'planning', 'rbi', 'fiscal', 'gst'],
  },
  {
    unitNumber: 7,
    unitCode: 'Unit VII',
    unitTitle: 'Indian National Movement',
    unitTitleTa: 'இந்திய தேசிய இயக்கம்',
    keywords: ['national movement', 'freedom struggle', 'gandhi', 'independence'],
  },
  {
    unitNumber: 8,
    unitCode: 'Unit VIII',
    unitTitle: 'History, Culture & Heritage of TN',
    unitTitleTa: 'தமிழ்நாட்டின் வரலாறு, மரபு, பண்பாடு',
    keywords: ['tamil nadu', 'pothu tamil', 'general tamil', 'tamil heritage', 'sangam', 'thirukkural', 'chola', 'pandya', 'pallava'],
  },
  {
    unitNumber: 9,
    unitCode: 'Unit IX',
    unitTitle: 'Development Administration in TN',
    unitTitleTa: 'தமிழகத்தில் வளர்ச்சி நிர்வாகம்',
    keywords: ['development administration', 'e-governance', 'reservation', 'social justice', 'welfare'],
  },
  {
    unitNumber: 10,
    unitCode: 'Unit X',
    unitTitle: 'Aptitude & Mental Ability',
    unitTitleTa: 'திறனறிவு மற்றும் மனக்கணக்கு நுண்ணறிவு',
    keywords: ['aptitude', 'mental ability', 'reasoning', 'lcm', 'hcf', 'percentage', 'ratio', 'maths', 'math'],
  },
];

const ROMAN_TO_NUM: Record<string, number> = {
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

export function normalizeExamGroup(raw?: string | null): ExamGroup {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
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
    clean === 'group 2 and 2a' ||
    clean === 'gr2'
  ) {
    return 'group_2_2a';
  }
  if (
    clean === 'group_4' ||
    clean === 'group4' ||
    clean === 'group 4' ||
    clean === 'group4_vao' ||
    clean === 'group 4 & vao' ||
    clean.includes('vao') ||
    clean === 'gr4'
  ) {
    return 'group_4';
  }
  return 'all';
}

export function toLegacyExamCategory(examGroup: ExamGroup): LegacyExamCategory {
  if (examGroup === 'group_1') return 'group1';
  if (examGroup === 'group_2_2a') return 'group2_2a';
  if (examGroup === 'group_4') return 'group4';
  return 'all';
}

export function parseUnitNumber(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  const str = String(raw).trim();
  if (!str) return null;

  // Match explicit digit (e.g. "Unit 5", "5", "u8")
  const digitMatch = str.match(/\b(\d{1,2})\b/);
  if (digitMatch) {
    const n = Number(digitMatch[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 30) return n;
  }

  // Match Roman numeral after "Unit" or standalone (e.g. "Unit VIII", "IX")
  const romanMatch = str.match(/(?:unit\s*)?\b(xii|xi|x|ix|viii|vii|vi|v|iv|iii|ii|i)\b/i);
  if (romanMatch) {
    const mapped = ROMAN_TO_NUM[romanMatch[1].toLowerCase()];
    if (mapped) return mapped;
  }

  return null;
}

export function formatUnitCode(unitNumber: number): string {
  const canonical = TNPSC_CANONICAL_UNITS.find((u) => u.unitNumber === unitNumber);
  return canonical ? canonical.unitCode : `Unit ${unitNumber}`;
}

export function resolveCanonicalUnit(
  unitCode?: string | null,
  unitTitle?: string | null,
  subject?: string | null,
  explicitNumber?: number | null
): { unitNumber: number | null; unitCode: string | null; unitTitle: string | null; unitTitleTa: string | null } {
  let num =
    typeof explicitNumber === 'number' && Number.isInteger(explicitNumber) && explicitNumber > 0
      ? explicitNumber
      : parseUnitNumber(unitCode) ?? parseUnitNumber(unitTitle);

  if (!num) {
    const hay = `${unitTitle || ''} ${subject || ''}`.toLowerCase();
    for (const def of TNPSC_CANONICAL_UNITS) {
      if (def.keywords.some((kw) => hay.includes(kw))) {
        num = def.unitNumber;
        break;
      }
    }
  }

  const canonical = num ? TNPSC_CANONICAL_UNITS.find((u) => u.unitNumber === num) : undefined;
  return {
    unitNumber: num ?? null,
    unitCode: unitCode?.trim() || (canonical ? canonical.unitCode : num ? `Unit ${num}` : null),
    unitTitle: unitTitle?.trim() || (canonical ? canonical.unitTitle : null),
    unitTitleTa: canonical ? canonical.unitTitleTa : null,
  };
}

export interface NormalizedBatchQuestion {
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
  questionTa?: string | null;
  optionsTa?: [string, string, string, string] | null;
  explanationTa?: string | null;
}

export interface TestBatchTestRecord {
  id: number;
  batchId: number;
  title: string;
  subject: string;
  year: number;
  medium: string;
  durationMinutes: number;
  marksPerQuestion: number;
  totalMarks: number;
  totalQuestions: number;
  status: 'draft' | 'published';
  unitCode: string | null;
  unitNumber: number | null;
  unitTitle: string | null;
  orderIndex: number;
  legacyMockTestId: number | null;
  legacyMockTestSlug: string | null;
  sourceType: string;
  standard: string | null;
  lesson: string | null;
  createdAt: string;
  updatedAt: string;
  questions?: NormalizedBatchQuestion[];
}

export interface TestBatchRecord {
  id: number;
  title: string;
  description: string;
  examCategory: LegacyExamCategory;
  examGroup: ExamGroup;
  unitCode: string | null;
  unitNumber: number | null;
  unitTitle: string | null;
  unitTitleTa: string | null;
  orderIndex: number;
  medium: string;
  status: 'draft' | 'published';
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  tests: TestBatchTestRecord[];
}

const DEMO_TAMIL_QUESTIONS: NormalizedBatchQuestion[] = [
  {
    id: 101,
    questionNumber: 1,
    subject: 'Tamil Heritage',
    topic: 'Thirukkural',
    questionText: 'How many Adhikarams (chapters) and Kurals (couplets) are contained in Thirukkural?',
    questionTa: 'திருக்குறளில் எத்தனை அதிகாரங்களும் எத்தனை குறட்பாக்களும் உள்ளன?',
    options: ['100 chapters, 1000 couplets', '133 chapters, 1330 couplets', '120 chapters, 1200 couplets', '130 chapters, 1300 couplets'],
    optionsTa: ['100 அதிகாரங்கள், 1000 குறள்கள்', '133 அதிகாரங்கள், 1330 குறள்கள்', '120 அதிகாரங்கள், 1200 குறள்கள்', '130 அதிகாரங்கள், 1300 குறள்கள்'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 1,
    acceptedAnswers: [1],
    keyStatus: 'valid',
    explanation: 'Thirukkural consists of 3 parts (Aram, Porul, Inbam), 133 Adhikarams, and 10 couplets per chapter totalling 1330 Kurals.',
    explanationTa: 'திருக்குறள் அறத்துப்பால், பொருட்பால், இன்பத்துப்பால் என 3 பிரிவுகளையும், 133 அதிகாரங்களையும், மொத்தம் 1330 குறட்பாக்களையும் கொண்டுள்ளது.',
  },
  {
    id: 102,
    questionNumber: 2,
    subject: 'Pothu Tamil',
    topic: 'Sangam Literature',
    questionText: 'Which Sangam text is famously celebrated as "Nedunthokai"?',
    questionTa: '“நெடுந்தொகை” எனப் போற்றப்படும் சங்க இலக்கிய நூல் எது?',
    options: ['Kuruntokai', 'Narrinai', 'Agananuru', 'Purananuru'],
    optionsTa: ['குறுந்தொகை', 'நற்றிணை', 'அகநானூறு', 'புறநானூறு'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 2,
    acceptedAnswers: [2],
    keyStatus: 'valid',
    explanation: 'Agananuru is called Nedunthokai because its poems are relatively long (13 to 31 lines).',
    explanationTa: 'அகநானூறு பாடல்கள் 13 முதல் 31 அடிகள் வரை நீண்டு அமைந்துள்ளதால் “நெடுந்தொகை” என அழைக்கப்படுகிறது.',
  },
  {
    id: 103,
    questionNumber: 3,
    subject: 'Pothu Tamil',
    topic: 'Tamil Scholars',
    questionText: 'Who wrote the epic poem "Panchali Sabatham" and popularized modern Tamil prose-poetry?',
    questionTa: '“பாஞ்சாலி சபதம்” என்ற காவியத்தை இயற்றியவர் யார்?',
    options: ['Bharathidasan', 'Subramania Bharati', 'Namakkal Kavignar', 'Kannadasan'],
    optionsTa: ['பாரதிதாசன்', 'சுப்பிரமணிய பாரதியார்', 'நாமக்கல் கவிஞர்', 'கண்ணதாசன்'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 1,
    acceptedAnswers: [1],
    keyStatus: 'valid',
    explanation: 'Mahakavi Subramania Bharatiyar composed Panchali Sabatham based on an episode from the Mahabharata.',
    explanationTa: 'மகாகவி சுப்பிரமணிய பாரதியார் மகாபாரத நிகழ்வை அடிப்படையாகக் கொண்டு பாஞ்சாலி சபதம் காவியத்தைப் படைத்தார்.',
  },
  {
    id: 104,
    questionNumber: 4,
    subject: 'Pothu Tamil',
    topic: 'Grammar',
    questionText: 'How many Uyir Ezhuthukkal (vowels) are there in the Tamil alphabet?',
    questionTa: 'தமிழ் மொழியில் உயிர் எழுத்துக்கள் எத்தனை?',
    options: ['10', '12', '18', '247'],
    optionsTa: ['10', '12', '18', '247'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 1,
    acceptedAnswers: [1],
    keyStatus: 'valid',
    explanation: 'Tamil has 12 vowels (5 Kuril + 7 Nedil), 18 consonants, 216 Uyirmei letters, and 1 Ayutham.',
    explanationTa: 'தமிழ் எழுத்துக்களில் 12 உயிர் எழுத்துக்களும் (5 குறில் + 7 நெடில்), 18 மெய் எழுத்துக்களும் உள்ளன.',
  },
  {
    id: 105,
    questionNumber: 5,
    subject: 'Tamil Heritage',
    topic: 'Silappathikaram',
    questionText: 'Who is the author of the twin Tamil epic "Silappathikaram"?',
    questionTa: 'இரட்டைக் காப்பியங்களில் ஒன்றான சிலப்பதிகாரத்தின் ஆசிரியர் யார்?',
    options: ['Sittalai Sattanar', 'Ilango Adigal', 'Thiruttakka Devar', 'Kambar'],
    optionsTa: ['சீத்தலைச் சாத்தனார்', 'இளங்கோவடிகள்', 'திருத்தக்கதேவர்', 'கம்பர்'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 1,
    acceptedAnswers: [1],
    keyStatus: 'valid',
    explanation: 'Chera prince Ilango Adigal authored Silappathikaram, focusing on Kannagi and Kovalan.',
    explanationTa: 'சேர இளவரசர் இளங்கோவடிகள் கண்ணகி மற்றும் கோவலன் வரலாற்றை மையமாகக் கொண்டு சிலப்பதிகாரத்தை இயற்றினார்.',
  },
];

const DEMO_GS_QUESTIONS: NormalizedBatchQuestion[] = [
  {
    id: 201,
    questionNumber: 1,
    subject: 'Indian Polity',
    topic: 'Fundamental Rights',
    questionText: 'Which Article of the Indian Constitution guarantees Equality Before Law?',
    questionTa: 'சட்டத்தின் முன் அனைவரும் சமம் என்பதை உறுதி செய்யும் இந்திய அரசியலமைப்புச் சட்டப்பிரிவு எது?',
    options: ['Article 14', 'Article 17', 'Article 21', 'Article 32'],
    optionsTa: ['சட்டப்பிரிவு 14', 'சட்டப்பிரிவு 17', 'சட்டப்பிரிவு 21', 'சட்டப்பிரிவு 32'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 0,
    acceptedAnswers: [0],
    keyStatus: 'valid',
    explanation: 'Article 14 under Fundamental Rights ensures equality before the law and equal protection of laws.',
    explanationTa: 'அடிப்படை உரிமைகளில் உள்ள சட்டப்பிரிவு 14 சட்டத்தின் முன் சமத்துவத்தையும் சமமான பாதுகாப்பையும் வழங்குகிறது.',
  },
  {
    id: 202,
    questionNumber: 2,
    subject: 'Indian National Movement',
    topic: 'Freedom Struggle in Tamil Nadu',
    questionText: 'Who led the Vedaranyam Salt Satyagraha march in Tamil Nadu in April 1930?',
    questionTa: '1930 ஏப்ரலில் தமிழ்நாட்டில் வேதாரண்யம் உப்பு சத்தியாகிரகப் பேரணியைத் தலைமை தாங்கி நடத்தியவர் யார்?',
    options: ['V.O. Chidambaram Pillai', 'C. Rajagopalachari', 'K. Kamaraj', 'Subramania Siva'],
    optionsTa: ['வ.உ. சிதம்பரனார்', 'இராஜாஜி (சி. இராஜகோபாலாச்சாரி)', 'காமராஜர்', 'சுப்பிரமணிய சிவா'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 1,
    acceptedAnswers: [1],
    keyStatus: 'valid',
    explanation: 'C. Rajagopalachari led 100 volunteers from Tiruchirappalli to Vedaranyam in April 1930.',
    explanationTa: '1930 ஏப்ரலில் திருச்சிராப்பள்ளியிலிருந்து வேதாரண்யம் வரை இராஜாஜி உப்பு சத்தியாகிரகத்தை நடத்தினார்.',
  },
  {
    id: 203,
    questionNumber: 3,
    subject: 'Geography',
    topic: 'Rivers of Tamil Nadu',
    questionText: 'Which perennial river originates in Agasthyamalai hills of Tamil Nadu and flows solely within the state?',
    questionTa: 'அகத்தியமலைக் குன்றுகளில் உற்பத்தியாகி தமிழ்நாட்டிற்குள்ளேயே பாயும் வற்றாத ஆறு எது?',
    options: ['Kaveri', 'Palar', 'Thamirabarani', 'Vaigai'],
    optionsTa: ['காவிரி', 'பாலாறு', 'தாமிரபரணி', 'வைகை'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 2,
    acceptedAnswers: [2],
    keyStatus: 'valid',
    explanation: 'Thamirabarani originates in Pothigai/Agasthyamalai hills in Tirunelveli district and flows into the Gulf of Mannar.',
    explanationTa: 'தாமிரபரணி பொதிகை மலைத் தொடரின் அகத்தியமலையில் தோன்றி மன்னார் வளைகுடாவில் கலக்கும் வற்றாத நதியாகும்.',
  },
  {
    id: 204,
    questionNumber: 4,
    subject: 'General Science',
    topic: 'SI Units',
    questionText: 'What is the SI unit of luminous intensity?',
    questionTa: 'ஒளிச்செறிவின் (Luminous Intensity) SI அலகு யாது?',
    options: ['Kelvin', 'Candela', 'Mole', 'Lux'],
    optionsTa: ['கெல்வின்', 'கேண்டிலா', 'மோல்', 'லக்ஸ்'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 1,
    acceptedAnswers: [1],
    keyStatus: 'valid',
    explanation: 'Candela (cd) is the SI base unit of luminous intensity.',
    explanationTa: 'ஒளிச்செறிவின் அடிப்படை SI அலகு கேண்டிலா (cd) ஆகும்.',
  },
  {
    id: 205,
    questionNumber: 5,
    subject: 'Aptitude',
    topic: 'Ratio & Proportion',
    questionText: 'If two numbers are in the ratio 3:5 and their sum is 160, what is the larger number?',
    questionTa: 'இரு எண்களின் விகிதம் 3:5 மற்றும் அவற்றின் கூடுதல் 160 எனில், பெரிய எண் எது?',
    options: ['60', '80', '100', '120'],
    optionsTa: ['60', '80', '100', '120'],
    optionE: DEFAULT_OPTION_E_EN,
    optionETa: DEFAULT_OPTION_E_TA,
    correctAnswer: 2,
    acceptedAnswers: [2],
    keyStatus: 'valid',
    explanation: 'Total parts = 3 + 5 = 8. 1 part = 160 / 8 = 20. Larger number = 5 × 20 = 100.',
    explanationTa: 'மொத்தப் பங்குகள் = 3 + 5 = 8. ஒரு பங்கு = 160 / 8 = 20. பெரிய எண் = 5 × 20 = 100.',
  },
];

let schemaPromise: Promise<void> | null = null;
let demoSeedPromise: Promise<void> | null = null;
let mockMigrationPromise: Promise<{ migratedBatches: number; migratedTests: number; skippedTests: number }> | null = null;

export async function ensureTestBatchSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS test_batches (
          id SERIAL PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT DEFAULT '',
          exam_category TEXT NOT NULL DEFAULT 'group4',
          exam_group TEXT NOT NULL DEFAULT 'group_4',
          unit_code TEXT,
          unit_number INTEGER,
          unit_title TEXT,
          unit_title_ta TEXT,
          order_index INTEGER NOT NULL DEFAULT 0,
          medium TEXT NOT NULL DEFAULT 'English',
          status TEXT NOT NULL DEFAULT 'draft',
          is_demo BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS test_batch_tests (
          id SERIAL PRIMARY KEY,
          batch_id INTEGER NOT NULL REFERENCES test_batches(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT 'General Studies',
          year INTEGER NOT NULL DEFAULT 2025,
          medium TEXT NOT NULL DEFAULT 'English',
          duration_minutes INTEGER NOT NULL DEFAULT 30,
          marks_per_question NUMERIC(6,2) NOT NULL DEFAULT 1.5,
          total_marks NUMERIC(8,2) NOT NULL DEFAULT 15,
          total_questions INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'published',
          questions JSONB NOT NULL DEFAULT '[]'::jsonb,
          unit_code TEXT,
          unit_number INTEGER,
          unit_title TEXT,
          order_index INTEGER NOT NULL DEFAULT 0,
          legacy_mock_test_id INTEGER,
          legacy_mock_test_slug TEXT,
          source_type TEXT NOT NULL DEFAULT 'test_batch',
          standard TEXT,
          lesson TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // Additive evolution for existing production/dev tables
      await pool.query(`
        ALTER TABLE test_batches ADD COLUMN IF NOT EXISTS exam_group TEXT NOT NULL DEFAULT 'group_4';
        ALTER TABLE test_batches ADD COLUMN IF NOT EXISTS unit_code TEXT;
        ALTER TABLE test_batches ADD COLUMN IF NOT EXISTS unit_number INTEGER;
        ALTER TABLE test_batches ADD COLUMN IF NOT EXISTS unit_title TEXT;
        ALTER TABLE test_batches ADD COLUMN IF NOT EXISTS unit_title_ta TEXT;
        ALTER TABLE test_batches ADD COLUMN IF NOT EXISTS order_index INTEGER NOT NULL DEFAULT 0;

        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS unit_code TEXT;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS unit_number INTEGER;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS unit_title TEXT;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS order_index INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS legacy_mock_test_id INTEGER;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS legacy_mock_test_slug TEXT;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'test_batch';
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS standard TEXT;
        ALTER TABLE test_batch_tests ADD COLUMN IF NOT EXISTS lesson TEXT;
      `);

      // Safe backfill of exam_group from legacy exam_category
      await pool.query(`
        UPDATE test_batches
        SET exam_group = CASE
          WHEN LOWER(COALESCE(exam_category, '')) IN ('group1', 'group 1', 'group_1') THEN 'group_1'
          WHEN LOWER(COALESCE(exam_category, '')) IN ('group2_2a', 'group2', 'group2a', 'group 2', 'group 2a', 'group_2_2a') THEN 'group_2_2a'
          WHEN LOWER(COALESCE(exam_category, '')) IN ('group4', 'group4_vao', 'group 4', 'group_4') THEN 'group_4'
          ELSE 'all'
        END
        WHERE exam_group IS NULL OR TRIM(exam_group) = ''
           OR (exam_group = 'group_4' AND LOWER(COALESCE(exam_category, '')) NOT IN ('group4', 'group4_vao', 'group 4', 'group_4', ''));
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_test_batches_status ON test_batches(status);
        CREATE INDEX IF NOT EXISTS idx_test_batches_exam_unit_order ON test_batches(exam_group, unit_number, order_index, id);
        CREATE INDEX IF NOT EXISTS idx_test_batch_tests_batch_id ON test_batch_tests(batch_id);
        CREATE INDEX IF NOT EXISTS idx_test_batch_tests_order ON test_batch_tests(batch_id, order_index, id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_test_batch_tests_legacy_mt_id
          ON test_batch_tests(legacy_mock_test_id)
          WHERE legacy_mock_test_id IS NOT NULL;
      `);
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  await schemaPromise;
}

export async function ensureDemoTestBatchSeeded(): Promise<void> {
  if (!demoSeedPromise) {
    demoSeedPromise = (async () => {
      await ensureTestBatchSchema();
      const cntRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM test_batches`);
      if ((cntRes.rows[0]?.cnt ?? 0) === 0) {
        const batchInsert = await pool.query(
          `INSERT INTO test_batches
             (title, description, exam_category, exam_group, unit_code, unit_number, unit_title, unit_title_ta, order_index, medium, status, is_demo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'published', TRUE)
           RETURNING id`,
          [
            'Unit VIII: History, Culture & Heritage of TN',
            'Realistic preloaded sample batch for TNPSC Group 4 & VAO preparation covering Pothu Tamil, General Studies, Indian Polity, Science, and Aptitude.',
            'group4',
            'group_4',
            'Unit VIII',
            8,
            'History, Culture & Heritage of TN',
            'தமிழ்நாட்டின் வரலாறு, மரபு, பண்பாடு',
            8,
            'Bilingual',
          ]
        );
        const batchId = batchInsert.rows[0].id;
        await pool.query(
          `INSERT INTO test_batch_tests
             (batch_id, title, subject, year, medium, duration_minutes, marks_per_question, total_marks, total_questions, status, unit_code, unit_number, unit_title, order_index, source_type, questions)
           VALUES
             ($1, $2, $3, $4, 'Bilingual', 15, 1.5, $5, $6, 'published', 'Unit VIII', 8, 'History, Culture & Heritage of TN', 1, 'test_batch', $7::jsonb),
             ($1, $8, $9, $4, 'Bilingual', 15, 1.5, $10, $11, 'published', 'Unit VIII', 8, 'History, Culture & Heritage of TN', 2, 'test_batch', $12::jsonb)`,
          [
            batchId,
            'Demo Test 1: Pothu Tamil & Heritage Sample',
            'Pothu Tamil & Tamil Heritage',
            2025,
            DEMO_TAMIL_QUESTIONS.length * 1.5,
            DEMO_TAMIL_QUESTIONS.length,
            JSON.stringify(DEMO_TAMIL_QUESTIONS),
            'Demo Test 2: General Studies, Polity & Aptitude Sample',
            'General Studies & Aptitude',
            DEMO_GS_QUESTIONS.length * 1.5,
            DEMO_GS_QUESTIONS.length,
            JSON.stringify(DEMO_GS_QUESTIONS),
          ]
        );
      }
    })().catch((err) => {
      demoSeedPromise = null;
      throw err;
    });
  }
  await demoSeedPromise;
}

/**
 * Idempotently migrates existing published/scheduled unit-wise and lesson-wise mock tests
 * into the exam-wise -> unit-wise Test Batch hierarchy, preserving the exact existing display
 * order (`COALESCE(published_at, created_at) DESC, id DESC`).
 * Never modifies or deletes legacy `mock_tests` or `mock_test_attempts` rows.
 */
export async function migrateUnitWiseMockTestsToTestBatches(options: { force?: boolean } = {}): Promise<{
  migratedBatches: number;
  migratedTests: number;
  skippedTests: number;
}> {
  await ensureTestBatchSchema();

  if (options.force) {
    mockMigrationPromise = null;
  }
  if (mockMigrationPromise) {
    return mockMigrationPromise;
  }

  mockMigrationPromise = (async () => {
    // Guard for fresh DBs where mock_tests may not exist yet
    const existsRes = await pool.query(`
      SELECT to_regclass('public.mock_tests') AS mt_reg,
             to_regclass('public.mock_test_questions') AS mtq_reg,
             to_regclass('public.questions') AS q_reg
    `);
    const regRow = existsRes.rows[0] || {};
    if (!regRow.mt_reg || !regRow.mtq_reg || !regRow.q_reg) {
      return { migratedBatches: 0, migratedTests: 0, skippedTests: 0 };
    }

    const mtRes = await pool.query(`
      SELECT
        mt.id,
        mt.slug,
        mt.title,
        mt.description,
        mt.category,
        mt.tnpsc_group,
        mt.test_category,
        mt.subject,
        mt.standard,
        mt.unit,
        mt.lesson,
        mt.duration_minutes,
        mt.marks_per_question,
        mt.total_marks,
        mt.question_language,
        mt.published_at,
        mt.created_at
      FROM mock_tests mt
      WHERE COALESCE(mt.test_category, 'full_length') IN ('unit_wise', 'lesson_wise')
        AND mt.status IN ('published', 'scheduled')
        AND COALESCE(mt.approval_status, 'approved') = 'approved'
      ORDER BY COALESCE(mt.published_at, mt.created_at) DESC, mt.id DESC
    `);

    if (mtRes.rows.length === 0) {
      return { migratedBatches: 0, migratedTests: 0, skippedTests: 0 };
    }

    // Group strictly preserving exact query order within each (exam_group, unit_number) bucket
    const bucketMap = new Map<
      string,
      {
        examGroup: ExamGroup;
        unitNumber: number;
        unitCode: string;
        unitTitle: string;
        unitTitleTa: string | null;
        tests: any[];
      }
    >();

    let skippedTests = 0;
    for (const row of mtRes.rows) {
      const rawGroup = `${row.category || ''} ${row.tnpsc_group || ''}`.trim();
      const examGroup = normalizeExamGroup(row.tnpsc_group || row.category || rawGroup);
      if (examGroup === 'all') {
        skippedTests += 1;
        continue;
      }
      const resolvedUnit = resolveCanonicalUnit(row.unit, row.unit, row.subject);
      const unitNumber = resolvedUnit.unitNumber ?? 1;
      const unitCode = resolvedUnit.unitCode || formatUnitCode(unitNumber);
      const unitTitle = resolvedUnit.unitTitle || (row.unit ? String(row.unit).trim() : row.subject || `Unit ${unitNumber}`);
      const key = `${examGroup}::${unitNumber}`;
      const existing = bucketMap.get(key);
      if (existing) {
        existing.tests.push({ ...row, _resolvedUnitCode: unitCode, _resolvedUnitNumber: unitNumber, _resolvedUnitTitle: unitTitle });
      } else {
        bucketMap.set(key, {
          examGroup,
          unitNumber,
          unitCode,
          unitTitle,
          unitTitleTa: resolvedUnit.unitTitleTa,
          tests: [{ ...row, _resolvedUnitCode: unitCode, _resolvedUnitNumber: unitNumber, _resolvedUnitTitle: unitTitle }],
        });
      }
    }

    let migratedBatches = 0;
    let migratedTests = 0;

    for (const bucket of bucketMap.values()) {
      const legacyCategory = toLegacyExamCategory(bucket.examGroup);
      const findBatchRes = await pool.query(
        `SELECT id FROM test_batches
         WHERE exam_group = $1 AND unit_number = $2
         ORDER BY is_demo ASC, id ASC
         LIMIT 1`,
        [bucket.examGroup, bucket.unitNumber]
      );

      let batchId: number;
      if (findBatchRes.rows.length > 0) {
        batchId = Number(findBatchRes.rows[0].id);
      } else {
        const insBatch = await pool.query(
          `INSERT INTO test_batches
             (title, description, exam_category, exam_group, unit_code, unit_number, unit_title, unit_title_ta, order_index, medium, status, is_demo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Bilingual', 'published', FALSE)
           RETURNING id`,
          [
            `${bucket.unitCode}: ${bucket.unitTitle}`,
            `Unit-wise test batch for ${bucket.unitCode} — ${bucket.unitTitle}. Includes migrated mock tests in original order.`,
            legacyCategory,
            bucket.examGroup,
            bucket.unitCode,
            bucket.unitNumber,
            bucket.unitTitle,
            bucket.unitTitleTa,
            bucket.unitNumber,
          ]
        );
        batchId = Number(insBatch.rows[0].id);
        migratedBatches += 1;
      }

      for (let i = 0; i < bucket.tests.length; i += 1) {
        const mt = bucket.tests[i];
        const orderIndex = i + 1;

        const qRes = await pool.query(
          `SELECT
             q.id,
             q.subject,
             q.topic,
             q.question_text,
             q.options,
             q.correct_answer,
             q.explanation
           FROM mock_test_questions mtq
           JOIN questions q ON q.id = mtq.question_id
           WHERE mtq.mock_test_id = $1
           ORDER BY mtq.question_order ASC, mtq.id ASC`,
          [mt.id]
        );

        if (qRes.rows.length === 0) {
          skippedTests += 1;
          continue;
        }

        const normalizedQuestions: NormalizedBatchQuestion[] = [];
        for (let qi = 0; qi < qRes.rows.length; qi += 1) {
          const qr = qRes.rows[qi];
          const optsRaw = typeof qr.options === 'string' ? JSON.parse(qr.options) : qr.options;
          if (!Array.isArray(optsRaw) || optsRaw.length < 4) continue;
          const optA = String(optsRaw[0] ?? '').trim();
          const optB = String(optsRaw[1] ?? '').trim();
          const optC = String(optsRaw[2] ?? '').trim();
          const optD = String(optsRaw[3] ?? '').trim();
          if (!optA || !optB || !optC || !optD) continue;
          const optE = optsRaw.length >= 5 && String(optsRaw[4] ?? '').trim() ? String(optsRaw[4]).trim() : DEFAULT_OPTION_E_EN;
          const corrIdx = Number.isInteger(Number(qr.correct_answer)) && Number(qr.correct_answer) >= 0 && Number(qr.correct_answer) <= 3
            ? Number(qr.correct_answer)
            : 0;

          normalizedQuestions.push({
            id: Number(qr.id), // preserve original question ID for bookmarks/history compatibility
            questionNumber: normalizedQuestions.length + 1,
            subject: String(qr.subject || mt.subject || 'General Studies').trim(),
            topic: qr.topic ? String(qr.topic).trim() : null,
            questionText: String(qr.question_text || '').trim(),
            options: [optA, optB, optC, optD],
            optionE: optE,
            optionETa: DEFAULT_OPTION_E_TA,
            correctAnswer: corrIdx,
            acceptedAnswers: [corrIdx],
            keyStatus: 'valid',
            explanation: qr.explanation ? String(qr.explanation).trim() : null,
          });
        }

        if (normalizedQuestions.length === 0) {
          skippedTests += 1;
          continue;
        }

        const mpq = Number(mt.marks_per_question) > 0 ? Number(mt.marks_per_question) : 1.5;
        const dur = Number(mt.duration_minutes) > 0 ? Number(mt.duration_minutes) : Math.max(15, normalizedQuestions.length);
        const totalMarks = Math.round(normalizedQuestions.length * mpq * 100) / 100;
        const qLang = String(mt.question_language || 'both').toLowerCase();
        const medium = qLang === 'ta' ? 'Tamil' : qLang === 'en' ? 'English' : 'Bilingual';
        const yearMatch = String(mt.published_at || mt.created_at || '').match(/\d{4}/);
        const year = yearMatch ? Number(yearMatch[0]) : new Date().getFullYear();

        await pool.query(
          `INSERT INTO test_batch_tests
             (batch_id, title, subject, year, medium, duration_minutes, marks_per_question, total_marks, total_questions,
              status, questions, unit_code, unit_number, unit_title, order_index,
              legacy_mock_test_id, legacy_mock_test_slug, source_type, standard, lesson)
           VALUES
             ($1, $2, $3, $4, $5, $6, $7, $8, $9,
              'published', $10::jsonb, $11, $12, $13, $14,
              $15, $16, 'mock_test', $17, $18)
           ON CONFLICT (legacy_mock_test_id) WHERE legacy_mock_test_id IS NOT NULL
           DO UPDATE SET
             batch_id = EXCLUDED.batch_id,
             title = EXCLUDED.title,
             subject = EXCLUDED.subject,
             duration_minutes = EXCLUDED.duration_minutes,
             marks_per_question = EXCLUDED.marks_per_question,
             total_marks = EXCLUDED.total_marks,
             total_questions = EXCLUDED.total_questions,
             questions = EXCLUDED.questions,
             unit_code = EXCLUDED.unit_code,
             unit_number = EXCLUDED.unit_number,
             unit_title = EXCLUDED.unit_title,
             order_index = EXCLUDED.order_index,
             legacy_mock_test_slug = EXCLUDED.legacy_mock_test_slug,
             standard = EXCLUDED.standard,
             lesson = EXCLUDED.lesson,
             updated_at = NOW()`,
          [
            batchId,
            String(mt.title || `Mock Test ${mt.id}`).trim(),
            String(mt.subject || bucket.unitTitle).trim(),
            year,
            medium,
            dur,
            mpq,
            totalMarks,
            normalizedQuestions.length,
            JSON.stringify(normalizedQuestions),
            mt._resolvedUnitCode,
            mt._resolvedUnitNumber,
            mt._resolvedUnitTitle,
            orderIndex,
            Number(mt.id),
            mt.slug ? String(mt.slug) : null,
            mt.standard ? String(mt.standard) : null,
            mt.lesson ? String(mt.lesson) : null,
          ]
        );
        migratedTests += 1;
      }
    }

    return { migratedBatches, migratedTests, skippedTests };
  })().catch((err) => {
    mockMigrationPromise = null;
    console.warn('[TestBatch] Mock test migration warning:', err?.message || err);
    return { migratedBatches: 0, migratedTests: 0, skippedTests: 0 };
  });

  return mockMigrationPromise;
}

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

function parseSingleAnswerIdx(rawAnswer: unknown, options: string[]): number {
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

function parseAcceptedAnswers(raw: any, options: string[], primaryIdx: number): number[] {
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
      const idx = parseSingleAnswerIdx(item, options);
      if (idx >= 0 && idx <= 3 && !list.includes(idx)) list.push(idx);
    }
  } else if (typeof source === 'string' && source.trim()) {
    const tokens = source.split(/[,;/|\s]+/).map((t) => t.trim()).filter(Boolean);
    for (const tok of tokens) {
      if (/^[0-3]$/.test(tok) || /^[A-Da-d]$/.test(tok)) {
        const idx = parseSingleAnswerIdx(tok, options);
        if (!list.includes(idx)) list.push(idx);
      }
    }
  }

  if (list.length === 0) return [primaryIdx];
  return list;
}

export function normalizeTestBatchQuestions(rawQuestions: unknown[]): NormalizedBatchQuestion[] {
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

    let enOpts: string[] = [];
    let taOpts: string[] | null = null;
    let optionE =
      readTextField(raw.optionE ?? raw.option_e) ||
      '';
    let optionETa =
      readTamilField(raw.optionE ?? raw.option_e, raw.optionETa ?? raw.option_e_ta) ||
      '';

    if (Array.isArray(raw.options)) {
      enOpts = raw.options.map((o: unknown) => readTextField(o) || String(o ?? '').trim());
      const extractedTa = raw.options.map((o: unknown) => readTamilField(o));
      if (extractedTa.slice(0, 4).every(Boolean)) taOpts = extractedTa;
      if (enOpts.length >= 5) {
        if (!optionE && enOpts[4]) optionE = enOpts[4];
        if (!optionETa && extractedTa[4]) optionETa = extractedTa[4];
      }
    } else if (raw.options && typeof raw.options === 'object') {
      const optObj = raw.options as Record<string, unknown>;
      if (Array.isArray(optObj.en)) {
        enOpts = optObj.en.map((o) => String(o ?? '').trim());
        if (enOpts.length >= 5 && !optionE && enOpts[4]) optionE = enOpts[4];
      } else if (optObj.A !== undefined || optObj.a !== undefined) {
        enOpts = [optObj.A ?? optObj.a, optObj.B ?? optObj.b, optObj.C ?? optObj.c, optObj.D ?? optObj.d].map(
          (o) => String(o ?? '').trim()
        );
        const eVal = optObj.E ?? optObj.e;
        if (!optionE && eVal !== undefined && String(eVal).trim()) optionE = String(eVal).trim();
      }
      if (Array.isArray(optObj.ta)) {
        taOpts = optObj.ta.map((o) => String(o ?? '').trim());
        if (taOpts.length >= 5 && !optionETa && taOpts[4]) optionETa = taOpts[4];
      }
    } else {
      enOpts = [
        raw.optionA ?? raw.option_a ?? '',
        raw.optionB ?? raw.option_b ?? '',
        raw.optionC ?? raw.option_c ?? '',
        raw.optionD ?? raw.option_d ?? '',
      ].map((o) => String(o ?? '').trim());
    }

    const rawTaOpts =
      raw.optionsTa ??
      raw.options_ta ??
      raw.tamilOptions ??
      raw.options_tamil ??
      raw.translations?.ta?.options;
    if (!taOpts && Array.isArray(rawTaOpts) && rawTaOpts.length >= 4) {
      taOpts = rawTaOpts.map((o: unknown) => String(o ?? '').trim());
      if (taOpts.length >= 5 && !optionETa && taOpts[4]) optionETa = taOpts[4];
    } else if (!taOpts && rawTaOpts && typeof rawTaOpts === 'object' && !Array.isArray(rawTaOpts)) {
      const tObj = rawTaOpts as Record<string, unknown>;
      if (tObj.A !== undefined || tObj.a !== undefined) {
        taOpts = [tObj.A ?? tObj.a, tObj.B ?? tObj.b, tObj.C ?? tObj.c, tObj.D ?? tObj.d].map((o) =>
          String(o ?? '').trim()
        );
        const eTaVal = tObj.E ?? tObj.e;
        if (!optionETa && eTaVal !== undefined && String(eTaVal).trim()) optionETa = String(eTaVal).trim();
      }
    }

    const coreOpts = enOpts.slice(0, 4);
    if (coreOpts.length !== 4 || coreOpts.some((o) => !o)) {
      throw new Error(`Question ${index + 1} must provide 4 non-empty options [A, B, C, D] (optional E supported).`);
    }

    const questionTa =
      readTamilField(
        raw.question,
        raw.questionTa ??
          raw.question_ta ??
          raw.tamilQuestion ??
          raw.question_tamil ??
          raw.translations?.ta?.question ??
          raw.translations?.ta?.questionText
      ) || null;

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

    const primaryCorrect = parseSingleAnswerIdx(
      raw.correctAnswer ?? raw.correct_answer ?? raw.answer ?? raw.correctOption,
      coreOpts
    );
    const acceptedAnswers = parseAcceptedAnswers(raw, coreOpts, primaryCorrect);
    const rawKeyStatus =
      raw.keyStatus ??
      raw.key_status ??
      (raw.isDropped || raw.is_dropped || raw.dropped ? 'dropped' : undefined);
    let keyStatus: QuestionKeyStatus = normalizeKeyStatus(rawKeyStatus);
    if (keyStatus !== 'dropped' && acceptedAnswers.length > 1) {
      keyStatus = 'multi_answer';
    }

    const qNum = Number(raw.questionNumber ?? raw.question_number ?? index + 1);
    const coreTaOpts = taOpts && taOpts.length >= 4 ? taOpts.slice(0, 4) : null;

    return {
      id: raw.id ?? index + 1,
      questionNumber: Number.isInteger(qNum) && qNum > 0 ? qNum : index + 1,
      subject: String(raw.subject || 'General Studies').trim(),
      topic: raw.topic ? String(raw.topic).trim() : null,
      questionText,
      options: [coreOpts[0], coreOpts[1], coreOpts[2], coreOpts[3]],
      optionE: optionE || DEFAULT_OPTION_E_EN,
      optionETa: optionETa || DEFAULT_OPTION_E_TA,
      correctAnswer: acceptedAnswers[0] ?? primaryCorrect,
      acceptedAnswers,
      keyStatus,
      explanation,
      ...(questionTa ? { questionTa } : {}),
      ...(coreTaOpts && coreTaOpts.every(Boolean)
        ? { optionsTa: [coreTaOpts[0], coreTaOpts[1], coreTaOpts[2], coreTaOpts[3]] as [string, string, string, string] }
        : {}),
      ...(explanationTa ? { explanationTa } : {}),
    };
  });
}

function mapTestRow(row: any, includeQuestions: boolean): TestBatchTestRecord {
  const qs = Array.isArray(row.questions) ? row.questions : [];
  return {
    id: Number(row.id),
    batchId: Number(row.batch_id),
    title: String(row.title),
    subject: String(row.subject || 'General Studies'),
    year: Number(row.year || 2025),
    medium: String(row.medium || 'English'),
    durationMinutes: Number(row.duration_minutes || 30),
    marksPerQuestion: Number(row.marks_per_question || 1.5),
    totalMarks: Number(row.total_marks || 0),
    totalQuestions: Number(row.total_questions ?? qs.length),
    status: row.status === 'draft' ? 'draft' : 'published',
    unitCode: row.unit_code ? String(row.unit_code) : null,
    unitNumber: row.unit_number != null ? Number(row.unit_number) : null,
    unitTitle: row.unit_title ? String(row.unit_title) : null,
    orderIndex: Number(row.order_index ?? 0),
    legacyMockTestId: row.legacy_mock_test_id != null ? Number(row.legacy_mock_test_id) : null,
    legacyMockTestSlug: row.legacy_mock_test_slug ? String(row.legacy_mock_test_slug) : null,
    sourceType: String(row.source_type || 'test_batch'),
    standard: row.standard ? String(row.standard) : null,
    lesson: row.lesson ? String(row.lesson) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(includeQuestions ? { questions: qs } : {}),
  };
}

function mapBatchRow(row: any, tests: TestBatchTestRecord[]): TestBatchRecord {
  const examGroup = normalizeExamGroup(row.exam_group || row.exam_category);
  const examCategory = toLegacyExamCategory(examGroup);
  return {
    id: Number(row.id),
    title: String(row.title),
    description: String(row.description || ''),
    examCategory,
    examGroup,
    unitCode: row.unit_code ? String(row.unit_code) : null,
    unitNumber: row.unit_number != null ? Number(row.unit_number) : null,
    unitTitle: row.unit_title ? String(row.unit_title) : null,
    unitTitleTa: row.unit_title_ta ? String(row.unit_title_ta) : null,
    orderIndex: Number(row.order_index ?? 0),
    medium: String(row.medium || 'English'),
    status: row.status === 'published' ? 'published' : 'draft',
    isDemo: Boolean(row.is_demo),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tests,
  };
}

export async function listTestBatches(options: {
  includeDrafts?: boolean;
  includeQuestions?: boolean;
  examGroup?: string;
  unit?: string;
}): Promise<TestBatchRecord[]> {
  await ensureDemoTestBatchSeeded();
  await migrateUnitWiseMockTestsToTestBatches();
  const { includeDrafts = false, includeQuestions = false, examGroup, unit } = options;

  const where: string[] = [];
  const params: any[] = [];
  if (!includeDrafts) {
    where.push(`status = 'published'`);
  }
  if (examGroup && examGroup !== 'all') {
    const normGroup = normalizeExamGroup(examGroup);
    if (normGroup !== 'all') {
      params.push(normGroup);
      where.push(`(exam_group = $${params.length} OR exam_group = 'all')`);
    }
  }
  if (unit && unit !== 'all') {
    const unitNum = parseUnitNumber(unit);
    if (unitNum !== null) {
      params.push(unitNum);
      where.push(`unit_number = $${params.length}`);
    } else {
      params.push(String(unit).trim().toLowerCase());
      where.push(`(LOWER(COALESCE(unit_code, '')) = $${params.length} OR LOWER(COALESCE(unit_title, '')) LIKE '%' || $${params.length} || '%')`);
    }
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const batchSql = `
    SELECT * FROM test_batches
    ${whereSql}
    ORDER BY exam_group ASC, COALESCE(unit_number, 999) ASC, order_index ASC, is_demo DESC, id ASC
  `;
  const batchesRes = await pool.query(batchSql, params);
  if (batchesRes.rows.length === 0) return [];

  const batchIds = batchesRes.rows.map((b: any) => b.id);
  const testsSql = includeDrafts
    ? `SELECT * FROM test_batch_tests WHERE batch_id = ANY($1::int[]) ORDER BY order_index ASC, id ASC`
    : `SELECT * FROM test_batch_tests WHERE batch_id = ANY($1::int[]) AND status = 'published' ORDER BY order_index ASC, id ASC`;
  const testsRes = await pool.query(testsSql, [batchIds]);

  const byBatch = new Map<number, TestBatchTestRecord[]>();
  for (const tRow of testsRes.rows) {
    const mapped = mapTestRow(tRow, includeQuestions);
    const list = byBatch.get(mapped.batchId) || [];
    list.push(mapped);
    byBatch.set(mapped.batchId, list);
  }

  return batchesRes.rows.map((b: any) => mapBatchRow(b, byBatch.get(Number(b.id)) || []));
}

export async function getTestBatchTestForRunner(testId: number) {
  await ensureDemoTestBatchSeeded();
  const res = await pool.query(
    `SELECT t.*, b.title AS batch_title, b.exam_category, b.exam_group, b.unit_code AS batch_unit_code,
            b.unit_number AS batch_unit_number, b.unit_title AS batch_unit_title, b.status AS batch_status
     FROM test_batch_tests t
     JOIN test_batches b ON b.id = t.batch_id
     WHERE t.id = $1`,
    [testId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  if (row.batch_status !== 'published' || row.status !== 'published') {
    return null;
  }

  const rawQuestions: NormalizedBatchQuestion[] = Array.isArray(row.questions) ? row.questions : [];
  const sanitizedQuestions = rawQuestions.map((q, idx) => ({
    id: q.id ?? idx + 1,
    questionNumber: idx + 1,
    subject: q.subject || row.subject || 'General Studies',
    topic: q.topic || null,
    questionText: q.questionText,
    options: q.options,
    optionE: q.optionE || DEFAULT_OPTION_E_EN,
    optionETa: q.optionETa || DEFAULT_OPTION_E_TA,
    keyStatus: normalizeKeyStatus(q.keyStatus),
    ...(q.questionTa ? { questionTa: q.questionTa } : {}),
    ...(q.optionsTa ? { optionsTa: q.optionsTa } : {}),
  }));

  const examGroup = normalizeExamGroup(row.exam_group || row.exam_category);

  return {
    paper: {
      id: Number(row.id),
      year: Number(row.year || 2025),
      exam: String(row.batch_title || row.title),
      category: toLegacyExamCategory(examGroup),
      examGroup,
      unitCode: row.unit_code || row.batch_unit_code || null,
      unitNumber: row.unit_number ?? row.batch_unit_number ?? null,
      unitTitle: row.unit_title || row.batch_unit_title || null,
      legacyMockTestId: row.legacy_mock_test_id != null ? Number(row.legacy_mock_test_id) : null,
      sourceType: String(row.source_type || 'test_batch'),
      subjects: String(row.title),
      totalQuestions: sanitizedQuestions.length,
      durationMinutes: Number(row.duration_minutes || 30),
      marksPerQuestion: Number(row.marks_per_question || 1.5),
      totalMarks: Number(row.total_marks || Math.round(sanitizedQuestions.length * 1.5)),
    },
    questions: sanitizedQuestions,
  };
}

export async function checkTestBatchPracticeAnswer(
  testId: number,
  questionId: number | string,
  selectedOption: number
) {
  await ensureDemoTestBatchSeeded();
  const res = await pool.query(`SELECT questions FROM test_batch_tests WHERE id = $1`, [testId]);
  if (res.rows.length === 0) return null;

  const qs: NormalizedBatchQuestion[] = Array.isArray(res.rows[0].questions) ? res.rows[0].questions : [];
  const found = qs.find((q) => String(q.id) === String(questionId));
  if (!found) return null;

  const correctAnswer = Number(found.correctAnswer ?? 0);
  const acceptedAnswers =
    Array.isArray(found.acceptedAnswers) && found.acceptedAnswers.length > 0
      ? found.acceptedAnswers.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 3)
      : [correctAnswer];
  const rawStatus = normalizeKeyStatus(found.keyStatus);
  const keyStatus: QuestionKeyStatus =
    rawStatus === 'dropped'
      ? 'dropped'
      : rawStatus === 'multi_answer' || acceptedAnswers.length > 1
        ? 'multi_answer'
        : 'valid';
  const isOptionE = selectedOption === 4;
  const isCorrect =
    keyStatus === 'dropped'
      ? true
      : !isOptionE && acceptedAnswers.includes(selectedOption);

  return {
    questionId: found.id,
    selectedOption,
    isOptionE,
    isCorrect,
    correctAnswer,
    acceptedAnswers,
    keyStatus,
    explanation: found.explanation || null,
    explanation_ta: found.explanationTa || null,
    explanationSource: found.explanation ? 'batch' : 'none',
  };
}

export async function submitTestBatchExam(
  testId: number,
  answers: Record<string, number | string | null>,
  timeSpentSeconds: number,
  studentId?: number | null
) {
  await ensureDemoTestBatchSeeded();
  const res = await pool.query(
    `SELECT t.*, b.title AS batch_title, b.exam_category, b.exam_group,
            b.unit_code AS batch_unit_code, b.unit_number AS batch_unit_number, b.unit_title AS batch_unit_title
     FROM test_batch_tests t
     JOIN test_batches b ON b.id = t.batch_id
     WHERE t.id = $1`,
    [testId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  const qs: NormalizedBatchQuestion[] = Array.isArray(row.questions) ? row.questions : [];
  const marksPerQuestion = Number(row.marks_per_question || 1.5);

  let attemptedQuestions = 0;
  let correctAnswers = 0;
  let incorrectAnswers = 0;
  let unansweredECount = 0;
  let droppedCount = 0;
  let multiAnswerCount = 0;

  const reviewQuestions = qs.map((q, idx) => {
    const qNum = idx + 1;
    const rawSel = answers[String(qNum)] ?? answers[String(q.id)];
    const parsedNum =
      typeof rawSel === 'number' && Number.isInteger(rawSel)
        ? rawSel
        : rawSel === 'E' || rawSel === 'e'
          ? 4
          : null;
    const isOptionE = parsedNum === 4;
    const selectedOption = parsedNum !== null && parsedNum >= 0 && parsedNum <= 4 ? parsedNum : null;

    const primaryCorrect = Number(q.correctAnswer ?? 0);
    const acceptedAnswers =
      Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0
        ? q.acceptedAnswers.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 3)
        : [primaryCorrect];
    const rawStatus = normalizeKeyStatus(q.keyStatus);
    const keyStatus: QuestionKeyStatus =
      rawStatus === 'dropped'
        ? 'dropped'
        : rawStatus === 'multi_answer' || acceptedAnswers.length > 1
          ? 'multi_answer'
          : 'valid';
    const isDropped = keyStatus === 'dropped';
    const isMultiAnswer = keyStatus === 'multi_answer';

    if (isDropped) droppedCount += 1;
    if (isMultiAnswer) multiAnswerCount += 1;

    let isCorrect = false;
    if (isDropped) {
      // Dropped questions award full mark without penalizing
      isCorrect = true;
      correctAnswers += 1;
    } else if (isOptionE) {
      unansweredECount += 1;
    } else if (selectedOption !== null) {
      attemptedQuestions += 1;
      isCorrect = acceptedAnswers.includes(selectedOption);
      if (isCorrect) correctAnswers += 1;
      else incorrectAnswers += 1;
    }

    return {
      id: q.id ?? qNum,
      questionNumber: qNum,
      subject: q.subject || row.subject || 'General Studies',
      topic: q.topic || null,
      questionText: q.questionText,
      options: q.options,
      optionE: q.optionE || DEFAULT_OPTION_E_EN,
      optionETa: q.optionETa || DEFAULT_OPTION_E_TA,
      selectedOption,
      correctAnswer: primaryCorrect,
      acceptedAnswers,
      keyStatus,
      isDropped,
      isMultiAnswer,
      isOptionE,
      isCorrect,
      explanation: q.explanation || null,
      explanationSource: q.explanation ? 'batch' : 'none',
      ...(q.questionTa ? { questionTa: q.questionTa } : {}),
      ...(q.optionsTa ? { optionsTa: q.optionsTa } : {}),
      ...(q.explanationTa ? { explanationTa: q.explanationTa } : {}),
    };
  });

  const maxScore = Math.round(qs.length * marksPerQuestion * 100) / 100;
  const score = Math.round(correctAnswers * marksPerQuestion * 100) / 100;
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0;
  const accuracy = attemptedQuestions > 0 ? Math.round((correctAnswers / attemptedQuestions) * 1000) / 10 : 0;
  const safeDuration = Math.max(0, Math.round(timeSpentSeconds || 0));

  const examGroup = normalizeExamGroup(row.exam_group || row.exam_category);
  const legacyCategory = toLegacyExamCategory(examGroup);
  const resolvedUnitNumber =
    row.unit_number != null
      ? Number(row.unit_number)
      : row.batch_unit_number != null
        ? Number(row.batch_unit_number)
        : parseUnitNumber(row.unit_code || row.batch_unit_code || row.batch_title);

  let attemptId: number | null = null;
  let awardType: AwardType = 'NONE';
  if (studentId && Number.isFinite(studentId) && (attemptedQuestions > 0 || unansweredECount > 0 || droppedCount > 0)) {
    try {
      const outcome = await submitAssessmentAttempt(studentId, {
        testId: `tb-${row.id}`,
        testTitle: `${row.batch_title ? `${row.batch_title} - ` : ''}${row.title}`,
        category: legacyCategory === 'all' ? 'group4' : legacyCategory,
        groupId: legacyCategory === 'all' ? 'group4' : legacyCategory,
        unitId: resolvedUnitNumber,
        subject: String(row.subject || 'General Studies'),
        assessmentType: 'test_batch',
        sourceType: 'test_batch',
        batchId: String(row.batch_id),
        totalQuestions: qs.length,
        attemptedQuestions,
        correctAnswers,
        incorrectAnswers,
        unansweredQuestions: Math.max(0, qs.length - attemptedQuestions - unansweredECount),
        unansweredECount,
        droppedCount,
        multiAnswerCount,
        score,
        maxScore,
        timeSpentSeconds: safeDuration,
        mockTestFormat: resolvedUnitNumber ? 'unit_wise' : 'full_length',
        responses: reviewQuestions.map((rq) => ({
          questionId: rq.id,
          questionText: rq.questionText,
          options: rq.options,
          subject: rq.subject,
          topic: rq.topic || undefined,
          selectedOption: rq.selectedOption,
          correctAnswer: rq.correctAnswer,
          acceptedAnswers: rq.acceptedAnswers,
          keyStatus: rq.keyStatus,
          isDropped: rq.isDropped,
          isMultiAnswer: rq.isMultiAnswer,
          isOptionE: rq.isOptionE,
          isCorrect: rq.isCorrect,
        })),
      });
      if (outcome.attemptId) attemptId = outcome.attemptId;
      if (outcome.awardType) awardType = outcome.awardType;
    } catch (syncErr) {
      console.error('[TestBatch] Record unified attempt notice:', syncErr);
    }
  }
  if (awardType === 'NONE' && percentage > 0) {
    const derived = await calculateAttemptAward(percentage);
    awardType = derived.awardType;
  }

  return {
    sessionId: `batch-exam-${row.id}-${Date.now()}`,
    attemptId,
    status: 'submitted',
    submittedAt: new Date().toISOString(),
    paper: {
      id: Number(row.id),
      batchId: Number(row.batch_id),
      year: Number(row.year || 2025),
      exam: String(row.batch_title || row.title),
      category: legacyCategory,
      examGroup,
      unitCode: row.unit_code || row.batch_unit_code || null,
      unitNumber: resolvedUnitNumber,
      unitTitle: row.unit_title || row.batch_unit_title || null,
      subjects: String(row.title),
    },
    summary: {
      totalQuestions: qs.length,
      attemptedQuestions,
      correctAnswers,
      incorrectAnswers,
      unansweredQuestions: Math.max(0, qs.length - attemptedQuestions - unansweredECount),
      unansweredECount,
      droppedCount,
      multiAnswerCount,
      score,
      maxScore,
      percentage,
      accuracy,
      awardType,
      timeSpentSeconds: safeDuration,
    },
    reviewQuestions,
  };
}

export async function createAdminTestBatch(payload: {
  title: string;
  description?: string;
  examCategory?: string;
  examGroup?: string;
  exam_group?: string;
  unitCode?: string | null;
  unit_code?: string | null;
  unitNumber?: number | null;
  unit_number?: number | null;
  unitTitle?: string | null;
  unit_title?: string | null;
  unitTitleTa?: string | null;
  unit_title_ta?: string | null;
  orderIndex?: number;
  order_index?: number;
  medium?: string;
  status?: 'draft' | 'published';
  tests?: Array<{
    title: string;
    subject?: string;
    year?: number;
    medium?: string;
    durationMinutes?: number;
    marksPerQuestion?: number;
    unitCode?: string | null;
    unit_code?: string | null;
    unitNumber?: number | null;
    unit_number?: number | null;
    unitTitle?: string | null;
    unit_title?: string | null;
    orderIndex?: number;
    order_index?: number;
    status?: 'draft' | 'published';
    questions: unknown[];
  }>;
}): Promise<TestBatchRecord> {
  await ensureDemoTestBatchSeeded();
  const examGroup = normalizeExamGroup(payload.examGroup || payload.exam_group || payload.examCategory || 'group_4');
  const legacyCategory = toLegacyExamCategory(examGroup);
  const rawUnitCode = payload.unitCode ?? payload.unit_code ?? null;
  const rawUnitTitle = payload.unitTitle ?? payload.unit_title ?? null;
  const rawUnitNum = payload.unitNumber ?? payload.unit_number ?? null;
  const resolvedUnit = resolveCanonicalUnit(
    rawUnitCode,
    rawUnitTitle,
    payload.title,
    rawUnitNum != null ? Number(rawUnitNum) : null
  );
  const batchOrderIndex = Number(payload.orderIndex ?? payload.order_index ?? resolvedUnit.unitNumber ?? 0);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const batchRes = await client.query(
      `INSERT INTO test_batches
         (title, description, exam_category, exam_group, unit_code, unit_number, unit_title, unit_title_ta, order_index, medium, status, is_demo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, FALSE)
       RETURNING *`,
      [
        String(payload.title || 'New Test Batch').trim(),
        String(payload.description || '').trim(),
        legacyCategory,
        examGroup,
        resolvedUnit.unitCode,
        resolvedUnit.unitNumber,
        resolvedUnit.unitTitle,
        payload.unitTitleTa ?? payload.unit_title_ta ?? resolvedUnit.unitTitleTa,
        Number.isFinite(batchOrderIndex) ? batchOrderIndex : 0,
        String(payload.medium || 'English').trim(),
        payload.status === 'published' ? 'published' : 'draft',
      ]
    );
    const batchRow = batchRes.rows[0];
    const createdTests: TestBatchTestRecord[] = [];

    for (let idx = 0; idx < (payload.tests || []).length; idx += 1) {
      const t = (payload.tests || [])[idx];
      const normalized = normalizeTestBatchQuestions(t.questions);
      const mpq = Number(t.marksPerQuestion) > 0 ? Number(t.marksPerQuestion) : 1.5;
      const dur = Number(t.durationMinutes) > 0 ? Number(t.durationMinutes) : Math.max(15, normalized.length);
      const totalMarks = Math.round(normalized.length * mpq * 100) / 100;
      const hasTa = normalized.some((q) => Boolean(q.questionTa));
      const tUnit = resolveCanonicalUnit(
        t.unitCode ?? t.unit_code ?? resolvedUnit.unitCode,
        t.unitTitle ?? t.unit_title ?? resolvedUnit.unitTitle,
        t.subject,
        t.unitNumber ?? t.unit_number ?? resolvedUnit.unitNumber
      );
      const tOrder = Number(t.orderIndex ?? t.order_index ?? idx + 1);

      const tRes = await client.query(
        `INSERT INTO test_batch_tests
           (batch_id, title, subject, year, medium, duration_minutes, marks_per_question, total_marks, total_questions,
            status, unit_code, unit_number, unit_title, order_index, source_type, questions)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'test_batch', $15::jsonb)
         RETURNING *`,
        [
          batchRow.id,
          String(t.title || `${batchRow.title} - Test`).trim(),
          String(t.subject || 'General Studies').trim(),
          Number(t.year) > 1990 ? Number(t.year) : new Date().getFullYear(),
          String(t.medium || (hasTa ? 'Bilingual' : batchRow.medium || 'English')).trim(),
          dur,
          mpq,
          totalMarks,
          normalized.length,
          t.status === 'draft' ? 'draft' : 'published',
          tUnit.unitCode,
          tUnit.unitNumber,
          tUnit.unitTitle,
          Number.isFinite(tOrder) ? tOrder : idx + 1,
          JSON.stringify(normalized),
        ]
      );
      createdTests.push(mapTestRow(tRes.rows[0], true));
    }

    await client.query('COMMIT');
    return mapBatchRow(batchRow, createdTests);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateAdminTestBatch(
  batchId: number,
  payload: {
    title?: string;
    description?: string;
    examCategory?: string;
    examGroup?: string;
    exam_group?: string;
    unitCode?: string | null;
    unit_code?: string | null;
    unitNumber?: number | null;
    unit_number?: number | null;
    unitTitle?: string | null;
    unit_title?: string | null;
    unitTitleTa?: string | null;
    unit_title_ta?: string | null;
    orderIndex?: number;
    order_index?: number;
    medium?: string;
    status?: 'draft' | 'published';
  }
) {
  await ensureDemoTestBatchSeeded();
  const hasGroup =
    payload.examGroup !== undefined || payload.exam_group !== undefined || payload.examCategory !== undefined;
  const normGroup = hasGroup
    ? normalizeExamGroup(payload.examGroup ?? payload.exam_group ?? payload.examCategory)
    : null;
  const legacyCat = normGroup ? toLegacyExamCategory(normGroup) : null;

  const hasUnitCode = payload.unitCode !== undefined || payload.unit_code !== undefined;
  const hasUnitTitle = payload.unitTitle !== undefined || payload.unit_title !== undefined;
  const hasUnitNumber = payload.unitNumber !== undefined || payload.unit_number !== undefined;
  const hasUnitTitleTa = payload.unitTitleTa !== undefined || payload.unit_title_ta !== undefined;
  const hasOrder = payload.orderIndex !== undefined || payload.order_index !== undefined;

  const unitCodeVal = hasUnitCode ? (payload.unitCode ?? payload.unit_code ?? null) : null;
  const unitTitleVal = hasUnitTitle ? (payload.unitTitle ?? payload.unit_title ?? null) : null;
  const unitNumVal = hasUnitNumber
    ? (payload.unitNumber ?? payload.unit_number ?? null)
    : hasUnitCode
      ? parseUnitNumber(unitCodeVal)
      : null;

  const res = await pool.query(
    `UPDATE test_batches
     SET title = COALESCE($2, title),
         description = COALESCE($3, description),
         exam_category = COALESCE($4, exam_category),
         exam_group = COALESCE($5, exam_group),
         unit_code = CASE WHEN $6::boolean THEN $7 ELSE unit_code END,
         unit_number = CASE WHEN $8::boolean THEN $9::int ELSE unit_number END,
         unit_title = CASE WHEN $10::boolean THEN $11 ELSE unit_title END,
         unit_title_ta = CASE WHEN $12::boolean THEN $13 ELSE unit_title_ta END,
         order_index = COALESCE($14::int, order_index),
         medium = COALESCE($15, medium),
         status = COALESCE($16, status),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      batchId,
      payload.title !== undefined ? String(payload.title).trim() : null,
      payload.description !== undefined ? String(payload.description).trim() : null,
      legacyCat,
      normGroup,
      hasUnitCode,
      unitCodeVal ? String(unitCodeVal).trim() : null,
      hasUnitNumber || hasUnitCode,
      unitNumVal != null ? Number(unitNumVal) : null,
      hasUnitTitle,
      unitTitleVal ? String(unitTitleVal).trim() : null,
      hasUnitTitleTa,
      payload.unitTitleTa ?? payload.unit_title_ta ?? null,
      hasOrder ? Number(payload.orderIndex ?? payload.order_index ?? 0) : null,
      payload.medium !== undefined ? String(payload.medium).trim() : null,
      payload.status !== undefined ? (payload.status === 'published' ? 'published' : 'draft') : null,
    ]
  );
  if (res.rows.length === 0) return null;
  const testsRes = await pool.query(
    `SELECT * FROM test_batch_tests WHERE batch_id = $1 ORDER BY order_index ASC, id ASC`,
    [batchId]
  );
  return mapBatchRow(
    res.rows[0],
    testsRes.rows.map((r: any) => mapTestRow(r, true))
  );
}

export async function deleteAdminTestBatch(batchId: number): Promise<boolean> {
  await ensureDemoTestBatchSeeded();
  const res = await pool.query(`DELETE FROM test_batches WHERE id = $1 RETURNING id`, [batchId]);
  return res.rows.length > 0;
}

export async function addTestToAdminBatch(
  batchId: number,
  payload: {
    title: string;
    subject?: string;
    year?: number;
    medium?: string;
    durationMinutes?: number;
    marksPerQuestion?: number;
    unitCode?: string | null;
    unit_code?: string | null;
    unitNumber?: number | null;
    unit_number?: number | null;
    unitTitle?: string | null;
    unit_title?: string | null;
    orderIndex?: number;
    order_index?: number;
    status?: 'draft' | 'published';
    questions: unknown[];
  }
): Promise<TestBatchTestRecord | null> {
  await ensureDemoTestBatchSeeded();
  const bRes = await pool.query(
    `SELECT id, title, medium, unit_code, unit_number, unit_title FROM test_batches WHERE id = $1`,
    [batchId]
  );
  if (bRes.rows.length === 0) return null;
  const bRow = bRes.rows[0];
  const normalized = normalizeTestBatchQuestions(payload.questions);
  const mpq = Number(payload.marksPerQuestion) > 0 ? Number(payload.marksPerQuestion) : 1.5;
  const dur = Number(payload.durationMinutes) > 0 ? Number(payload.durationMinutes) : Math.max(15, normalized.length);
  const totalMarks = Math.round(normalized.length * mpq * 100) / 100;
  const hasTa = normalized.some((q) => Boolean(q.questionTa));

  const tUnit = resolveCanonicalUnit(
    payload.unitCode ?? payload.unit_code ?? bRow.unit_code,
    payload.unitTitle ?? payload.unit_title ?? bRow.unit_title,
    payload.subject,
    payload.unitNumber ?? payload.unit_number ?? bRow.unit_number
  );

  let orderIndex = Number(payload.orderIndex ?? payload.order_index);
  if (!Number.isFinite(orderIndex) || orderIndex <= 0) {
    const maxRes = await pool.query(
      `SELECT COALESCE(MAX(order_index), 0)::int AS max_idx FROM test_batch_tests WHERE batch_id = $1`,
      [batchId]
    );
    orderIndex = Number(maxRes.rows[0]?.max_idx || 0) + 1;
  }

  const tRes = await pool.query(
    `INSERT INTO test_batch_tests
       (batch_id, title, subject, year, medium, duration_minutes, marks_per_question, total_marks, total_questions,
        status, unit_code, unit_number, unit_title, order_index, source_type, questions)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'test_batch', $15::jsonb)
     RETURNING *`,
    [
      batchId,
      String(payload.title || `${bRow.title} - Practice Test`).trim(),
      String(payload.subject || 'General Studies').trim(),
      Number(payload.year) > 1990 ? Number(payload.year) : new Date().getFullYear(),
      String(payload.medium || (hasTa ? 'Bilingual' : bRow.medium || 'English')).trim(),
      dur,
      mpq,
      totalMarks,
      normalized.length,
      payload.status === 'draft' ? 'draft' : 'published',
      tUnit.unitCode,
      tUnit.unitNumber,
      tUnit.unitTitle,
      orderIndex,
      JSON.stringify(normalized),
    ]
  );
  await pool.query(`UPDATE test_batches SET updated_at = NOW() WHERE id = $1`, [batchId]);
  return mapTestRow(tRes.rows[0], true);
}

export async function updateAdminTestBatchTest(
  testId: number,
  payload: {
    title?: string;
    subject?: string;
    year?: number;
    medium?: string;
    durationMinutes?: number;
    marksPerQuestion?: number;
    unitCode?: string | null;
    unit_code?: string | null;
    unitNumber?: number | null;
    unit_number?: number | null;
    unitTitle?: string | null;
    unit_title?: string | null;
    orderIndex?: number;
    order_index?: number;
    status?: 'draft' | 'published';
    questions?: unknown[];
  }
): Promise<TestBatchTestRecord | null> {
  await ensureDemoTestBatchSeeded();
  const existingRes = await pool.query(`SELECT * FROM test_batch_tests WHERE id = $1`, [testId]);
  if (existingRes.rows.length === 0) return null;
  const cur = existingRes.rows[0];

  const normalized = payload.questions ? normalizeTestBatchQuestions(payload.questions) : cur.questions;
  const mpq =
    payload.marksPerQuestion !== undefined && Number(payload.marksPerQuestion) > 0
      ? Number(payload.marksPerQuestion)
      : Number(cur.marks_per_question || 1.5);
  const qCount = Array.isArray(normalized) ? normalized.length : 0;
  const totalMarks = Math.round(qCount * mpq * 100) / 100;

  const hasUnitCode = payload.unitCode !== undefined || payload.unit_code !== undefined;
  const hasUnitTitle = payload.unitTitle !== undefined || payload.unit_title !== undefined;
  const hasUnitNumber = payload.unitNumber !== undefined || payload.unit_number !== undefined;
  const hasOrder = payload.orderIndex !== undefined || payload.order_index !== undefined;

  const updRes = await pool.query(
    `UPDATE test_batch_tests
     SET title = COALESCE($2, title),
         subject = COALESCE($3, subject),
         year = COALESCE($4, year),
         medium = COALESCE($5, medium),
         duration_minutes = COALESCE($6, duration_minutes),
         marks_per_question = $7,
         total_marks = $8,
         total_questions = $9,
         status = COALESCE($10, status),
         questions = $11::jsonb,
         unit_code = CASE WHEN $12::boolean THEN $13 ELSE unit_code END,
         unit_number = CASE WHEN $14::boolean THEN $15::int ELSE unit_number END,
         unit_title = CASE WHEN $16::boolean THEN $17 ELSE unit_title END,
         order_index = COALESCE($18::int, order_index),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      testId,
      payload.title !== undefined ? String(payload.title).trim() : null,
      payload.subject !== undefined ? String(payload.subject).trim() : null,
      payload.year !== undefined ? Number(payload.year) : null,
      payload.medium !== undefined ? String(payload.medium).trim() : null,
      payload.durationMinutes !== undefined ? Number(payload.durationMinutes) : null,
      mpq,
      totalMarks,
      qCount,
      payload.status !== undefined ? (payload.status === 'draft' ? 'draft' : 'published') : null,
      JSON.stringify(normalized),
      hasUnitCode,
      hasUnitCode ? (payload.unitCode ?? payload.unit_code ?? null) : null,
      hasUnitNumber,
      hasUnitNumber ? Number(payload.unitNumber ?? payload.unit_number) : null,
      hasUnitTitle,
      hasUnitTitle ? (payload.unitTitle ?? payload.unit_title ?? null) : null,
      hasOrder ? Number(payload.orderIndex ?? payload.order_index) : null,
    ]
  );
  return mapTestRow(updRes.rows[0], true);
}

export async function deleteAdminTestBatchTest(testId: number): Promise<boolean> {
  await ensureDemoTestBatchSeeded();
  const res = await pool.query(`DELETE FROM test_batch_tests WHERE id = $1 RETURNING id`, [testId]);
  return res.rows.length > 0;
}
