import { apiFetch } from './api';
import { type NormalizedPaperQuestion } from './previousPaperRunnerUtils';

export interface TestBatchTestItem {
  id: number | string;
  batchId: number | string;
  title: string;
  subject: string;
  year: number;
  medium: string;
  durationMinutes: number;
  marksPerQuestion: number;
  totalMarks: number;
  totalQuestions: number;
  status: 'draft' | 'published';
  unitCode?: string | null;
  unitNumber?: number | null;
  unitTitle?: string | null;
  orderIndex?: number;
  legacyMockTestId?: number | null;
  legacyMockTestSlug?: string | null;
  sourceType?: string;
  standard?: string | null;
  lesson?: string | null;
  createdAt?: string;
  updatedAt?: string;
  questions?: NormalizedPaperQuestion[];
}

export interface TestBatchItem {
  id: number | string;
  title: string;
  description: string;
  examCategory: 'group1' | 'group2_2a' | 'group4' | 'all';
  examGroup?: 'group_1' | 'group_2_2a' | 'group_4' | 'all';
  unitCode?: string | null;
  unitNumber?: number | null;
  unitTitle?: string | null;
  unitTitleTa?: string | null;
  orderIndex?: number;
  medium: string;
  status: 'draft' | 'published';
  isDemo?: boolean;
  createdAt?: string;
  updatedAt?: string;
  tests: TestBatchTestItem[];
}

const TEST_BATCHES_CACHE_KEY = 'tnpsc_test_batches_v1';

export const FALLBACK_DEMO_BATCHES: TestBatchItem[] = [
  {
    id: 9001,
    title: 'Unit VIII: History, Culture & Heritage of TN',
    description:
      'Realistic preloaded sample batch for TNPSC Group 4 & VAO preparation covering Pothu Tamil, General Studies, Indian Polity, Science, and Aptitude.',
    examCategory: 'group4',
    examGroup: 'group_4',
    unitCode: 'Unit VIII',
    unitNumber: 8,
    unitTitle: 'History, Culture & Heritage of TN',
    unitTitleTa: 'தமிழ்நாட்டின் வரலாறு, மரபு, பண்பாடு',
    orderIndex: 8,
    medium: 'Bilingual',
    status: 'published',
    isDemo: true,
    tests: [
      {
        id: 900101,
        batchId: 9001,
        title: 'Demo Test 1: Pothu Tamil & Heritage Sample',
        subject: 'Pothu Tamil & Tamil Heritage',
        year: 2025,
        medium: 'Bilingual',
        durationMinutes: 15,
        marksPerQuestion: 1.5,
        totalMarks: 7.5,
        totalQuestions: 5,
        status: 'published',
        unitCode: 'Unit VIII',
        unitNumber: 8,
        unitTitle: 'History, Culture & Heritage of TN',
        orderIndex: 1,
        sourceType: 'test_batch',
        questions: [
          {
            id: 101,
            questionNumber: 1,
            subject: 'Tamil Heritage',
            topic: 'Thirukkural',
            questionText: 'How many Adhikarams (chapters) and Kurals (couplets) are contained in Thirukkural?',
            questionTa: 'திருக்குறளில் எத்தனை அதிகாரங்களும் எத்தனை குறட்பாக்களும் உள்ளன?',
            options: ['100 chapters, 1000 couplets', '133 chapters, 1330 couplets', '120 chapters, 1200 couplets', '130 chapters, 1300 couplets'],
            optionsTa: ['100 அதிகாரங்கள், 1000 குறள்கள்', '133 அதிகாரங்கள், 1330 குறள்கள்', '120 அதிகாரங்கள், 1200 குறள்கள்', '130 அதிகாரங்கள், 1300 குறள்கள்'],
            correctAnswer: 1,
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
            correctAnswer: 2,
            explanation: 'Agananuru is called Nedunthokai because its poems range from 13 to 31 lines.',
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
            correctAnswer: 1,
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
            correctAnswer: 1,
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
            correctAnswer: 1,
            explanation: 'Chera prince Ilango Adigal authored Silappathikaram.',
            explanationTa: 'சேர இளவரசர் இளங்கோவடிகள் சிலப்பதிகாரத்தை இயற்றினார்.',
          },
        ],
      },
      {
        id: 900102,
        batchId: 9001,
        title: 'Demo Test 2: General Studies, Polity & Aptitude Sample',
        subject: 'General Studies & Aptitude',
        year: 2025,
        medium: 'Bilingual',
        durationMinutes: 15,
        marksPerQuestion: 1.5,
        totalMarks: 7.5,
        totalQuestions: 5,
        status: 'published',
        unitCode: 'Unit VIII',
        unitNumber: 8,
        unitTitle: 'History, Culture & Heritage of TN',
        orderIndex: 2,
        sourceType: 'test_batch',
        questions: [
          {
            id: 201,
            questionNumber: 1,
            subject: 'Indian Polity',
            topic: 'Fundamental Rights',
            questionText: 'Which Article of the Indian Constitution guarantees Equality Before Law?',
            questionTa: 'சட்டத்தின் முன் அனைவரும் சமம் என்பதை உறுதி செய்யும் இந்திய அரசியலமைப்புச் சட்டப்பிரிவு எது?',
            options: ['Article 14', 'Article 17', 'Article 21', 'Article 32'],
            optionsTa: ['சட்டப்பிரிவு 14', 'சட்டப்பிரிவு 17', 'சட்டப்பிரிவு 21', 'சட்டப்பிரிவு 32'],
            correctAnswer: 0,
            explanation: 'Article 14 under Fundamental Rights ensures equality before the law.',
            explanationTa: 'அடிப்படை உரிமைகளில் உள்ள சட்டப்பிரிவு 14 சட்டத்தின் முன் சமத்துவத்தை வழங்குகிறது.',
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
            correctAnswer: 1,
            explanation: 'C. Rajagopalachari led volunteers from Tiruchirappalli to Vedaranyam in April 1930.',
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
            correctAnswer: 2,
            explanation: 'Thamirabarani originates in Pothigai/Agasthyamalai hills and flows into the Gulf of Mannar.',
            explanationTa: 'தாமிரபரணி அகத்தியமலையில் தோன்றி மன்னார் வளைகுடாவில் கலக்கும் வற்றாத நதியாகும்.',
          },
          {
            id: 204,
            questionNumber: 4,
            subject: 'General Science',
            topic: 'SI Units',
            questionText: 'What is the SI unit of luminous intensity?',
            questionTa: 'ஒளிச்செறிவின் SI அலகு யாது?',
            options: ['Kelvin', 'Candela', 'Mole', 'Lux'],
            optionsTa: ['கெல்வின்', 'கேண்டிலா', 'மோல்', 'லக்ஸ்'],
            correctAnswer: 1,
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
            correctAnswer: 2,
            explanation: 'Total parts = 8, 1 part = 20, larger number = 5 × 20 = 100.',
            explanationTa: 'மொத்தப் பங்குகள் = 8, ஒரு பங்கு = 20, பெரிய எண் = 5 × 20 = 100.',
          },
        ],
      },
    ],
  },
];

export function loadLocalTestBatches(): TestBatchItem[] {
  if (typeof window === 'undefined') return FALLBACK_DEMO_BATCHES;
  try {
    const raw = localStorage.getItem(TEST_BATCHES_CACHE_KEY);
    if (!raw) {
      localStorage.setItem(TEST_BATCHES_CACHE_KEY, JSON.stringify(FALLBACK_DEMO_BATCHES));
      return FALLBACK_DEMO_BATCHES;
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // Ignore storage read errors
  }
  return FALLBACK_DEMO_BATCHES;
}

export function saveLocalTestBatches(batches: TestBatchItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(TEST_BATCHES_CACHE_KEY, JSON.stringify(batches));
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchPublishedTestBatches(filters?: {
  examGroup?: string;
  unit?: string;
}): Promise<TestBatchItem[]> {
  try {
    const params = new URLSearchParams();
    if (filters?.examGroup && filters.examGroup !== 'all') {
      params.set('exam_group', filters.examGroup);
    }
    if (filters?.unit && filters.unit !== 'all') {
      params.set('unit', filters.unit);
    }
    const qs = params.toString();
    const res = await apiFetch(`/api/test-batches${qs ? `?${qs}` : ''}`, { cache: 'no-store' });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.status === 'success' && Array.isArray(json.data)) {
      return json.data;
    }
  } catch {
    // Fallback to localStorage below
  }
  return loadLocalTestBatches().filter((b) => b.status === 'published');
}

export function findLocalTestBatchTest(testId: string | number): {
  batch: TestBatchItem;
  test: TestBatchTestItem;
} | null {
  const all = loadLocalTestBatches();
  for (const batch of all) {
    const found = batch.tests.find((t) => String(t.id) === String(testId));
    if (found) return { batch, test: found };
  }
  return null;
}
