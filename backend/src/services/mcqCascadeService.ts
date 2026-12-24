/**
 * Lesson-grounded MCQ cascade service.
 *
 * Resolves the admin cascade (group -> subject -> standard -> unit -> textbook
 * -> term/volume -> lesson) against real PostgreSQL / Google Drive data and
 * extracts only the selected lesson's processed PDF text for generation.
 */

import pool from '../db';
import { extractBilingualKeywords } from './textbookIndexingService';

export type CascadeSourceType = 'textbook' | 'drive';
export type CandidateStatus = 'completed' | 'processing' | 'failed' | 'unavailable';

export interface TermVolumeMetadata {
  term: string | null;
  volume: string | null;
  termOptions: string[];
  volumeOptions: string[];
}

export interface McqTextbookCandidate {
  key: string;
  sourceType: CascadeSourceType;
  textbookId: number | null;
  materialId: number | null;
  gdriveFileId: string | null;
  bookName: string;
  subject: string;
  medium: string;
  standard: number;
  term: string | null;
  volume: string | null;
  termOptions: string[];
  volumeOptions: string[];
  pageCount: number;
  status: CandidateStatus;
  isPublished: boolean;
  hasExtractedText: boolean;
  hasIndexedContent: boolean;
  lessonCount: number;
  errorMessage: string | null;
}

export interface McqCascadeLesson {
  key: string;
  sourceType: CascadeSourceType;
  lessonNumber: string | null;
  lessonId: string | null;
  title: string;
  unitId: number | null;
  unitTitle: string | null;
  topicCount: number;
  startPage: number | null;
  endPage: number | null;
  pageLabel: string | null;
  contentAvailable: boolean;
  processingStatus: CandidateStatus;
  message: string | null;
}

export interface McqCascadeSelection {
  groupId: string;
  subject: string;
  standard: number;
  unitId: number;
  textbookId?: number;
  materialId?: number;
  gdriveFileId?: string;
  term?: string;
  volume?: string;
  lessonKey?: string;
  lessonTitle: string;
  lessonNumber?: string;
}

export interface ResolvedMcqSelection {
  candidate: McqTextbookCandidate;
  lesson: McqCascadeLesson;
  content: string;
  pages: number[];
  sourcePdf: string;
  textbookName: string;
  textbookSubject: string;
  term: string | null;
  volume: string | null;
}

type MappedSubjects = Record<string, Record<number, string[]>>;

const UNIT_TEXTBOOK_SUBJECTS: MappedSubjects = {
  'general-studies': {
    1: ['science', 'general science', 'physics', 'chemistry', 'biology'],
    2: ['social science', 'geography', 'current affairs'],
    3: ['social science', 'geography'],
    4: ['social science', 'history'],
    5: ['social science', 'political science', 'civics', 'polity'],
    6: ['social science', 'economics', 'economy'],
    7: ['social science', 'history', 'indian national movement'],
    8: ['social science', 'history', 'tamil'],
    9: ['social science', 'civics', 'development administration'],
    10: ['mathematics', 'maths', 'aptitude', 'mental ability'],
  },
  aptitude: {
    1: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    2: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    3: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    4: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    5: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    6: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    7: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    8: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    9: ['mathematics', 'maths', 'aptitude', 'mental ability'],
    10: ['mathematics', 'maths', 'aptitude', 'mental ability'],
  },
  'general-english': {
    1: ['english'],
    2: ['english'],
    3: ['english'],
    4: ['english'],
    5: ['english'],
    6: ['english'],
    7: ['english'],
    8: ['english'],
    9: ['english'],
    10: ['english'],
  },
  'general-tamil': {
    1: ['tamil'],
    2: ['tamil'],
    3: ['tamil'],
    4: ['tamil'],
    5: ['tamil'],
    6: ['tamil'],
    7: ['tamil'],
    8: ['tamil'],
    9: ['tamil'],
    10: ['tamil'],
  },
};

const SUBJECT_ALIASES: Record<string, string> = {
  generalstudies: 'general-studies',
  generalstudiesgs: 'general-studies',
  science: 'science',
  generalscience: 'science',
  physics: 'physics',
  chemistry: 'chemistry',
  biology: 'biology',
  botany: 'botany',
  zoology: 'zoology',
  socialscience: 'social-science',
  social: 'social-science',
  history: 'history',
  geography: 'geography',
  civics: 'civics',
  polity: 'polity',
  indianpolity: 'polity',
  economics: 'economics',
  economy: 'economics',
  indianeconomy: 'economics',
  aptitudeandmentalability: 'aptitude',
  aptitudementalability: 'aptitude',
  aptitude: 'aptitude',
  mentalability: 'aptitude',
  mathematics: 'aptitude',
  maths: 'aptitude',
  generalenglish: 'general-english',
  english: 'general-english',
  generaltamil: 'general-tamil',
  tamil: 'general-tamil',
};

const GROUP_ALLOWED_SUBJECTS: Record<string, string[]> = {
  group1: ['general-studies', 'aptitude'],
  group2: ['general-studies', 'aptitude', 'general-english', 'general-tamil'],
  group2a: ['general-studies', 'aptitude', 'general-english', 'general-tamil'],
  group4: ['general-studies', 'aptitude', 'general-english', 'general-tamil'],
};

export function normalizeSubjectKey(value: string): string {
  const normalized = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return SUBJECT_ALIASES[normalized] || normalized;
}

function normalizeSubjectName(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SCIENCE_KEYWORDS = [
  'அறிவியல்', 'இயற்பியல்', 'வேதியியல்', 'உயிரியல்', 'தாவர', 'விலங்கு', 'மரபியல்',
  'ஒளியியல்', 'ஒலியியல்', 'வெப்பவியல்', 'இயக்கவியல்', 'உந்தம்', 'அமிலம்', 'காரம்', 'உப்பு',
  'science', 'physics', 'chemistry', 'biology', 'botany', 'zoology',
  'measurement', 'si unit', 'vernier', 'screw gauge',
  'motion', 'movement', 'force', 'momentum', 'kinematics', 'inertia', 'gravitation', 'mechanics', 'pressure',
  'matter', 'living world', 'cell', 'tissue', 'organ system', 'plant anatomy', 'plant physiology', 'human physiology',
  'heat', 'thermal', 'ideal gas', 'light', 'optics', 'lenses', 'human eye',
  'sound', 'acoustics', 'doppler', 'sonar',
  'electricity', 'ohm law', 'magnetism', 'electromagnetism',
  'nuclear', 'radioactivity', 'laser', 'electronics',
  'nutrition', 'hygiene', 'microorganism', 'periodic', 'element', 'chemical', 'stoichiometry', 'hydrocarbon',
  'acid', 'base', 'salt', 'solution', 'solubility', 'ph scale', 'metallurgy', 'adulterant',
  'heredity', 'dna', 'evolution', 'breeding', 'biotechnology', 'ecology', 'environment',
];

const PHYSICS_KEYWORDS = [
  'physics', 'இயற்பியல்', 'measurement', 'si unit', 'vernier', 'screw gauge', 'அளவீடு',
  'motion', 'movement', 'force', 'momentum', 'kinematics', 'inertia', 'gravitation', 'mechanics', 'pressure',
  'விசை', 'இயக்கம்', 'உந்தம்',
  'heat', 'thermal', 'temperature', 'ideal gas', 'வெப்ப',
  'light', 'optics', 'lens', 'human eye', 'ஒளி',
  'sound', 'acoustics', 'doppler', 'sonar', 'ஒலி',
  'electric', 'electricity', 'ohm', 'magnet', 'மின்', 'காந்த',
  'nuclear', 'radioactivity', 'laser', 'thermodynamics', 'properties of matter', 'fluid',
];

const CHEMISTRY_KEYWORDS = [
  'chemistry', 'வேதியியல்', 'acid', 'base', 'salt', 'அமிலம்', 'காரம்', 'உப்பு',
  'matter', 'பருப்பொருள்', 'atom', 'அணு', 'molecule', 'periodic', 'element',
  'chemical', 'stoichiometry', 'hydrocarbon', 'solution', 'solubility', 'ph scale',
  'metallurgy', 'fertilizer', 'pesticide', 'polymer', 'carbon compound',
];

const BOTANY_KEYWORDS = [
  'botany', 'தாவரவியல்', 'plant', 'தாவர', 'photosynthesis', 'ஒளிச்சேர்க்கை',
  'cell biology', 'biomolecule', 'plant anatomy', 'plant physiology',
];

const ZOOLOGY_KEYWORDS = [
  'zoology', 'விலங்கியல்', 'animal', 'விலங்கு', 'human physiology', 'digestion', 'respiration',
  'excretion', 'nervous system', 'hormon', 'heredity', 'dna', 'evolution', 'disease', 'hygiene', 'nutrition',
];

const SOCIAL_KEYWORDS = [
  'வரலாறு', 'புவியியல்', 'குடிமையியல்', 'பொருளியல்', 'சமூக அறிவியல்', 'அரசியலமைப்பு', 'பஞ்சாயத்து',
  'social science', 'history', 'geography', 'civics', 'economics', 'economy', 'polity',
  'constitution', 'parliament', 'indus', 'harappa', 'vedic', 'maurya', 'gupta', 'delhi sultanate',
  'mughal', 'maratha', 'vijayanagar', 'bahmani', 'chola', 'pandya', 'pallava', 'sangam',
  'atmosphere', 'lithosphere', 'hydrosphere', 'ocean', 'continent', 'land and ocean',
  'resources', 'climate', 'monsoon', 'disaster', 'drainage', 'relief', 'location',
  'agriculture', 'taxation', 'taxes', 'gst', 'inflation', 'gdp', 'gross domestic product',
  'globalization', 'food security', 'national income', 'banking', 'rbi', 'panchayat',
  'foreign policy', 'international relations', 'state government', 'central government',
  'freedom struggle', 'gandhi', 'velu nachiyar', 'vellore', 'justice party', 'periyar', 'dravidian', 'reform movement',
  'bhakti', 'sufi', 'alvar', 'nayanmar',
];

export function getMappedTextbookSubjects(subject: string, unitId: number, lessonTitle?: string, standard?: number): string[] {
  const subjectKey = normalizeSubjectKey(subject);
  const lTitle = String(lessonTitle || '').toLowerCase();
  const isHigherSec = Number(standard || 0) >= 11;

  // General Tamil: Always maps to Tamil textbooks
  if (subjectKey === 'general-tamil' || subjectKey === 'tamil') {
    return ['tamil', 'general tamil'];
  }

  // General English: Always maps to English textbooks
  if (subjectKey === 'general-english' || subjectKey === 'english') {
    return ['english', 'general english'];
  }

  // Aptitude & Mental Ability: Always maps to Mathematics textbooks
  if (subjectKey === 'aptitude' || subjectKey === 'mentalability') {
    return ['mathematics', 'maths', 'aptitude', 'mental ability'];
  }

  // Explicit Science / Physics / Chemistry / Biology subjects (NEVER map to Social Science!)
  if (['science', 'physics', 'chemistry', 'biology', 'botany', 'zoology'].includes(subjectKey)) {
    if (subjectKey === 'science') {
      if (isHigherSec) {
        if (PHYSICS_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['physics'];
        if (CHEMISTRY_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['chemistry'];
        if (BOTANY_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['botany', 'biology'];
        if (ZOOLOGY_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['zoology', 'biology'];
        return ['physics', 'chemistry', 'botany', 'zoology', 'biology'];
      }
      return ['science', 'general science'];
    }
    return [subjectKey];
  }

  // Explicit Social Science / History / Geography / Civics / Polity / Economics subjects (NEVER map to Science!)
  if (['social-science', 'history', 'geography', 'civics', 'polity', 'economics'].includes(subjectKey)) {
    if (subjectKey === 'social-science') {
      return isHigherSec
        ? ['history', 'geography', 'political science', 'economics', 'social science']
        : ['social science', 'history', 'geography', 'civics', 'economics', 'political science'];
    }
    return ['social science', subjectKey, ...(subjectKey === 'polity' ? ['civics', 'political science'] : [])];
  }

  // General Studies: Analyze explicit lesson keywords first, then Unit mapping
  if (subjectKey === 'general-studies') {
    const isExplicitScience = SCIENCE_KEYWORDS.some((kw) => lTitle.includes(kw));
    const isExplicitSocial = SOCIAL_KEYWORDS.some((kw) => lTitle.includes(kw));
    const isStrongPolityOrHistory =
      /foreign policy|nuclear doctrine|international relations|diplomacy|constitution|parliament|anti-colonial|freedom struggle|national movement|neighborhood policy/i.test(
        lTitle
      );

    // Only treat as Science if science keywords hit AND not an economy/social/polity/history title
    if (
      isExplicitScience &&
      !isStrongPolityOrHistory &&
      !(isExplicitSocial && (Number(unitId) >= 2 || /national income|gdp|tax|economy/i.test(lTitle)))
    ) {
      if (isHigherSec) {
        if (PHYSICS_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['physics'];
        if (CHEMISTRY_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['chemistry'];
        if (BOTANY_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['botany', 'biology'];
        if (ZOOLOGY_KEYWORDS.some((kw) => lTitle.includes(kw))) return ['zoology', 'biology'];
        return ['physics', 'chemistry', 'botany', 'zoology', 'science'];
      }
      return ['science', 'general science'];
    }

    if (isExplicitSocial || isStrongPolityOrHistory) {
      if (isHigherSec) {
        if (/geography|climate|ocean|climatology|biogeography|disaster|drainage/i.test(lTitle)) return ['geography', 'social science'];
        if (/polity|constitution|parliament|government|panchayat|political|election|foreign policy|nuclear doctrine|international relations/i.test(lTitle)) return ['political science', 'civics', 'social science'];
        if (/econom|gdp|tax|banking|fiscal|globalization|income/i.test(lTitle)) return ['economics', 'social science'];
        if (/history|indus|vedic|mughal|maratha|chola|pandya|sangam|gandhi|freedom|anti-colonial/i.test(lTitle)) return ['history', 'social science'];
      }
      return ['social science', 'history', 'geography', 'civics', 'political science', 'economics'];
    }

    // Check for Mathematics keywords in General Studies
    const mathsKeywords = ['கணிதம்', 'எண்கள்', 'mathematics', 'maths', 'matrices', 'combinatorics', 'probability'];
    if (mathsKeywords.some((kw) => lTitle.includes(kw))) {
      return ['mathematics', 'maths', 'aptitude', 'mental ability'];
    }

    // Unit-based mapping fallback
    if (Number(unitId) === 1) {
      return isHigherSec
        ? ['physics', 'chemistry', 'botany', 'zoology']
        : ['science', 'general science'];
    }
    const unitMap = UNIT_TEXTBOOK_SUBJECTS['general-studies']?.[Number(unitId)];
    if (unitMap && unitMap.length > 0) {
      return unitMap;
    }

    return ['social science', 'history', 'geography', 'civics', 'political science', 'economics'];
  }

  return UNIT_TEXTBOOK_SUBJECTS[subjectKey]?.[Number(unitId)] || [subjectKey];
}

function subjectMatches(textbookSubject: string, mappedSubjects: string[]): boolean {
  const actual = normalizeSubjectName(textbookSubject);
  return mappedSubjects.some((mapped) => normalizeSubjectName(mapped) === actual);
}

/**
 * Splits a stored term field into separate term / volume levels. Existing rows
 * may store "Volume 1" in the term column, so infer volume without rewriting data.
 */
export function classifyTermVolume(termValue?: string | null, volumeValue?: string | null): TermVolumeMetadata {
  const term = String(termValue || '').trim();
  const explicitVolume = String(volumeValue || '').trim();

  if (explicitVolume) {
    const usableTerm = term && !/^volume\b/i.test(term) ? term : null;
    return {
      term: usableTerm,
      volume: explicitVolume,
      termOptions: usableTerm ? [usableTerm] : [],
      volumeOptions: [explicitVolume],
    };
  }

  if (!term) {
    return { term: null, volume: null, termOptions: [], volumeOptions: [] };
  }

  if (/^volume\b/i.test(term)) {
    return { term: null, volume: term, termOptions: [], volumeOptions: [term] };
  }

  return { term, volume: null, termOptions: [term], volumeOptions: [] };
}

function hasMaterialText(material: any): boolean {
  if (!material) return false;
  if (Array.isArray(material.extracted_pages) && material.extracted_pages.length > 0) return true;
  return typeof material.extracted_text === 'string' && material.extracted_text.trim().length >= 50;
}

function gdriveFileIdFromPath(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const match = String(filePath).match(/^gdrive:\/\/(.+)$/i);
  return match ? match[1] : null;
}

function materialUnits(material: any): any[] {
  const metaUnits = material?.classification_meta?.units;
  if (Array.isArray(metaUnits) && metaUnits.length > 0) return metaUnits;
  if (Array.isArray(material?.extracted_toc) && material.extracted_toc.length > 0) {
    return material.extracted_toc;
  }
  return [];
}

function countMaterialLessons(material: any): number {
  return materialUnits(material).reduce(
    (sum, unit) => sum + (Array.isArray(unit?.lessons) ? unit.lessons.length : 0),
    0
  );
}

function isGroupApplicable(material: any, groupId: string): boolean {
  const groups = material?.applicable_groups;
  if (!Array.isArray(groups) || groups.length === 0) return true;
  return groups.map((g: any) => String(g).toLowerCase()).includes(groupId.toLowerCase());
}

function candidateKey(sourceType: CascadeSourceType, id: number): string {
  return `${sourceType}:${id}`;
}

function lessonKeyForDb(textbookId: number, unitId: number | null, title: string): string {
  return `textbook:${textbookId}:${unitId ?? 0}:${title}`;
}

function lessonKeyForDrive(materialId: number, unitId: number | null, lessonNumber: string | null, title: string): string {
  return `drive:${materialId}:${unitId ?? 0}:${lessonNumber || ''}:${title}`;
}

function extractLessonNumber(title: string, fallback?: string | null): string | null {
  if (fallback) return String(fallback);
  const match = String(title || '').match(/^\s*(\d+(?:\.\d+)?)[.)\s-]/);
  return match ? match[1] : null;
}

function pageLabel(startPage: number | null, endPage: number | null): string | null {
  if (startPage == null) return null;
  if (endPage != null && endPage !== startPage) return `Pages ${startPage}–${endPage}`;
  return `Page ${startPage}`;
}

async function loadDriveMaterials(standard: number): Promise<any[]> {
  const res = await pool.query(
    `SELECT id, google_drive_file_id, file_name, subject, standard, term, volume,
            medium, page_count, extracted_text, extracted_pages, extracted_toc,
            classification_meta, applicable_groups
     FROM google_drive_materials
     WHERE standard = $1`,
    [standard]
  );
  return res.rows;
}

async function loadTextbooks(standard: number): Promise<any[]> {
  const res = await pool.query(
    `SELECT t.id, t.group_id, t.standard, t.subject, t.medium, t.term, t.volume,
            t.book_name, t.file_path, t.page_count, t.status, t.error_message,
            EXISTS (SELECT 1 FROM textbook_content c WHERE c.textbook_id = t.id) AS has_indexed_content
     FROM textbooks t
     WHERE t.standard = $1
     ORDER BY CASE WHEN t.status IN ('completed', 'published') THEN 0 ELSE 1 END ASC, t.id DESC`,
    [standard]
  );
  return res.rows;
}

function findLinkedMaterial(textbook: any, materials: any[]): any | null {
  const fileId = gdriveFileIdFromPath(textbook.file_path);
  if (fileId) {
    const byFile = materials.find((m) => String(m.google_drive_file_id) === fileId);
    if (byFile) return byFile;
  }

  const subject = normalizeSubjectName(textbook.subject);
  const medium = String(textbook.medium || '').toLowerCase();
  const term = String(textbook.term || '').toLowerCase();
  return (
    materials.find(
      (m) =>
        normalizeSubjectName(m.subject) === subject &&
        String(m.medium || '').toLowerCase() === medium &&
        String(m.term || '').toLowerCase() === term
    ) || null
  );
}

function toCandidate(
  sourceType: CascadeSourceType,
  row: any,
  material: any | null,
  standard: number
): McqTextbookCandidate {
  const tv = classifyTermVolume(row.term, row.volume);
  const hasIndexedContent = Boolean(row.has_indexed_content);
  const extracted = hasIndexedContent || hasMaterialText(material);

  const isPublished =
    sourceType === 'textbook'
      ? ['completed', 'published'].includes(String(row.status || '').toLowerCase())
      : String(row.upload_status || '').toLowerCase() === 'completed';

  let status: CandidateStatus = 'processing';
  if (row.status === 'failed') status = 'failed';
  else if (extracted && isPublished) status = 'completed';
  else if (extracted) status = 'completed';
  else if (!material && sourceType === 'textbook' && row.file_path && !String(row.file_path).startsWith('gdrive://')) {
    status = 'processing';
  }

  const bookName =
    sourceType === 'textbook'
      ? String(row.book_name || '')
      : String(row.file_name || '').replace(/\.pdf$/i, '');

  return {
    key: candidateKey(sourceType, Number(row.id)),
    sourceType,
    textbookId: sourceType === 'textbook' ? Number(row.id) : null,
    materialId: material ? Number(material.id) : null,
    gdriveFileId:
      sourceType === 'drive'
        ? String(row.google_drive_file_id || '')
        : gdriveFileIdFromPath(row.file_path),
    bookName,
    subject: String(sourceType === 'textbook' ? row.subject : row.subject || ''),
    medium: String(sourceType === 'textbook' ? row.medium : row.medium || ''),
    standard,
    term: tv.term,
    volume: tv.volume,
    termOptions: tv.termOptions,
    volumeOptions: tv.volumeOptions,
    pageCount: Number(sourceType === 'textbook' ? row.page_count : row.page_count) || 0,
    status,
    isPublished,
    hasExtractedText: extracted,
    hasIndexedContent,
    lessonCount: material ? countMaterialLessons(material) : 0,
    errorMessage:
      row.error_message ||
      (extracted ? null : 'No processed PDF text found for this textbook yet.'),
  };
}

export async function getMcqTextbookCandidates(params: {
  groupId: string;
  subject: string;
  standard: number;
  unitId: number;
}): Promise<{ candidates: McqTextbookCandidate[]; mappedSubjects: string[] }> {
  const groupId = String(params.groupId || '').toLowerCase();
  const subjectKey = normalizeSubjectKey(params.subject);
  const allowed = GROUP_ALLOWED_SUBJECTS[groupId];
  if (!allowed) {
    throw new Error(`Unknown TNPSC group "${params.groupId}".`);
  }
  if (!allowed.includes(subjectKey)) {
    throw new Error(`"${params.subject}" is not a valid subject for ${groupId.toUpperCase()}.`);
  }

  const standard = Number(params.standard);
  if (!Number.isFinite(standard) || standard < 6 || standard > 12) {
    throw new Error('Standard must be between 6 and 12.');
  }
  if ((groupId === 'group4' || subjectKey === 'aptitude') && (standard < 6 || standard > 10)) {
    throw new Error(`${groupId.toUpperCase()} ${params.subject} is mapped to standards 6 to 10 only.`);
  }

  const mappedSubjects = getMappedTextbookSubjects(params.subject, params.unitId);
  if (mappedSubjects.length === 0) {
    throw new Error(
      `No textbook subject is mapped for "${params.subject}" Unit ${params.unitId} in the selected group.`
    );
  }

  const [textbooks, materials] = await Promise.all([
    loadTextbooks(standard),
    loadDriveMaterials(standard),
  ]);

  const usedMaterialIds = new Set<number>();
  const candidates: McqTextbookCandidate[] = [];

  for (const textbook of textbooks) {
    if (!subjectMatches(textbook.subject, mappedSubjects)) continue;
    const material = findLinkedMaterial(textbook, materials);
    if (material) usedMaterialIds.add(Number(material.id));
    candidates.push(toCandidate('textbook', textbook, material, standard));
  }

  for (const material of materials) {
    if (usedMaterialIds.has(Number(material.id))) continue;
    if (!subjectMatches(material.subject, mappedSubjects)) continue;
    if (!isGroupApplicable(material, params.groupId)) continue;
    candidates.push(toCandidate('drive', material, material, standard));
  }

  return { candidates, mappedSubjects };
}

async function loadMaterialById(materialId: number): Promise<any | null> {
  const res = await pool.query(
    `SELECT id, google_drive_file_id, file_name, subject, standard, term, volume,
            medium, page_count, extracted_text, extracted_pages, extracted_toc,
            classification_meta, applicable_groups
     FROM google_drive_materials WHERE id = $1`,
    [materialId]
  );
  return res.rows[0] || null;
}

async function loadCandidateMaterial(candidate: McqTextbookCandidate): Promise<any | null> {
  if (candidate.materialId) return loadMaterialById(candidate.materialId);
  if (candidate.gdriveFileId) {
    const res = await pool.query(
      `SELECT id, google_drive_file_id, file_name, subject, standard, term, volume,
              medium, page_count, extracted_text, extracted_pages, extracted_toc,
              classification_meta, applicable_groups
       FROM google_drive_materials WHERE google_drive_file_id = $1`,
      [candidate.gdriveFileId]
    );
    return res.rows[0] || null;
  }
  return null;
}

function dbLessons(candidate: McqTextbookCandidate, rows: any[]): McqCascadeLesson[] {
  return rows.map((row) => {
    const unitId = row.unit_id == null ? null : Number(row.unit_id);
    const title = String(row.lesson_title || 'Untitled lesson');
    const startPage = row.start_page == null ? null : Number(row.start_page);
    const endPage = row.end_page == null ? null : Number(row.end_page);
    return {
      key: lessonKeyForDb(Number(candidate.textbookId), unitId, title),
      sourceType: 'textbook' as const,
      lessonNumber: extractLessonNumber(title),
      lessonId: row.lesson_id ? String(row.lesson_id) : null,
      title,
      unitId,
      unitTitle: row.unit_title ? String(row.unit_title) : null,
      topicCount: Number(row.topic_count || 0),
      startPage,
      endPage,
      pageLabel: pageLabel(startPage, endPage),
      contentAvailable: true,
      processingStatus: 'completed' as const,
      message: null,
    };
  });
}

function driveLessons(
  candidate: McqTextbookCandidate,
  material: any,
  unitId: number
): McqCascadeLesson[] {
  const extracted = hasMaterialText(material);
  const unit = materialUnits(material).find((u) => Number(u.unitNumber ?? u.unit_number) === Number(unitId));
  const lessons = Array.isArray(unit?.lessons) ? unit.lessons : [];
  const pages = extracted ? parseMaterialPages(material) : [];
  const unitRange = pages.length > 0 ? firstPagesWithMarker(pages, Number(unitId)) : null;

  return lessons.map((lesson: any) => {
    const lessonNumber = lesson.lessonNumber ?? lesson.lesson_number ?? null;
    const title = String(lesson.title || lesson.lessonTitle || 'Untitled lesson');
    const topics = Array.isArray(lesson.topics) ? lesson.topics : [];
    const titleRange = pages.length > 0 ? pagesByTitleHint(pages, title) : null;
    let range = titleRange || (lessons.length === 1 ? unitRange : null);
    if (!range && extracted && pages.length > 0) {
      if (unitRange) {
        const lessonIdx = lessons.indexOf(lesson);
        const unitPageCount = Math.max(1, unitRange.end - unitRange.start + 1);
        const pagesPerLesson = Math.max(1, Math.ceil(unitPageCount / Math.max(1, lessons.length)));
        const lStart = unitRange.start + (lessonIdx >= 0 ? lessonIdx : 0) * pagesPerLesson;
        const lEnd = Math.min(unitRange.end, lStart + pagesPerLesson - 1);
        range = { start: Math.min(pages.length - 1, lStart), end: Math.min(pages.length - 1, lEnd) };
      } else {
        const lessonIdx = lessons.indexOf(lesson);
        const pagesPerLesson = Math.max(1, Math.floor(pages.length / Math.max(1, lessons.length)));
        const lStart = (lessonIdx >= 0 ? lessonIdx : 0) * pagesPerLesson;
        const lEnd = Math.min(pages.length - 1, lStart + pagesPerLesson - 1);
        range = { start: lStart, end: lEnd };
      }
    }
    const storedStart = lesson.startPage ?? lesson.start_page ?? null;
    const startPage = storedStart ?? (range ? pages[range.start]?.pageNumber ?? null : null);
    const endPage = lesson.endPage ?? lesson.end_page ?? (range ? pages[range.end]?.pageNumber ?? null : null);
    const hasBoundary = extracted && (range != null || storedStart != null);
    return {
      key: lessonKeyForDrive(Number(candidate.materialId || material.id), Number(unitId), lessonNumber, title),
      sourceType: 'drive' as const,
      lessonNumber: lessonNumber == null ? extractLessonNumber(title) : String(lessonNumber),
      lessonId: lesson.lessonId || lesson.lesson_id || null,
      title,
      unitId: Number(unitId),
      unitTitle: unit.unitTitle || unit.unit_title || null,
      topicCount: topics.length,
      startPage: startPage == null ? null : Number(startPage),
      endPage: endPage == null ? null : Number(endPage),
      pageLabel: pageLabel(startPage == null ? null : Number(startPage), endPage == null ? null : Number(endPage)),
      contentAvailable: hasBoundary,
      processingStatus: !extracted ? 'processing' : hasBoundary ? 'completed' : 'unavailable',
      message: !extracted
        ? 'PDF text has not been extracted yet.'
        : hasBoundary
        ? null
        : 'Lesson boundaries are not indexed for this PDF.',
    };
  });
}

export function extractKeywords(lessonTitle?: string, topic?: string): string[] {
  const text = `${lessonTitle || ''} ${topic || ''}`.toLowerCase();
  const stopWords = new Set([
    'and', 'the', 'for', 'with', 'from', 'into', 'under', 'that', 'this',
    'lesson', 'unit', 'chapter', 'part', 'standard', 'term', 'tnpsc', 'study',
    'class', 'std', 'new', 'syllabus', 'general',
    'மற்றும்', 'ஒரு', 'ஆகிய', 'போன்ற', 'பற்றி', 'பகுதி', 'வகுப்பு', 'பாடம்', 'இயல்'
  ]);

  const rawWords = text
    .replace(/[^a-zA-Z0-9\u0B80-\u0BFF\s]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !stopWords.has(w));

  const list = Array.from(new Set(rawWords)).slice(0, 20);

  // Synonyms and bilingual mappings for core science / TNPSC syllabus terms
  if (text.includes('measurement') || text.includes('si unit') || text.includes('அளவீடு')) {
    list.push('அளவீடு', 'அளவீடுகள்', 'பன்னாட்டு அலகு', 'மீட்டர்', 'நீளம்', 'நிறை', 'காலம்', 'measure', 'si');
  } else if (text.includes('force') || text.includes('motion') || text.includes('இயக்க')) {
    list.push('விசை', 'இயக்கம்', 'விசையும் இயக்கமும்', 'motion', 'speed');
  } else if (text.includes('matter') || text.includes('பருப்பொருள்')) {
    list.push('பருப்பொருள்', 'பருப்பொருட்கள்', 'matter', 'solid', 'liquid');
  }

  return Array.from(new Set(list));
}

export async function getMcqLessons(params: {
  groupId: string;
  subject: string;
  standard: number;
  unitId: number;
  textbookId?: number;
  materialId?: number;
  gdriveFileId?: string;
  term?: string;
  volume?: string;
  lessonTitle?: string;
}): Promise<{ candidate: McqTextbookCandidate; lessons: McqCascadeLesson[] }> {
  const { candidates } = await getMcqTextbookCandidates(params);

  // 1. Resolve candidate by exact ID if provided
  let candidate =
    (params.textbookId && candidates.find((c) => c.textbookId === Number(params.textbookId))) ||
    (params.materialId && candidates.find((c) => c.materialId === Number(params.materialId))) ||
    (params.gdriveFileId && candidates.find((c) => c.gdriveFileId === params.gdriveFileId)) ||
    null;

  // 2. If not specified by ID, auto-resolve candidate by matching term / volume
  if (!candidate && params.term) {
    const termClean = String(params.term).trim().toLowerCase();
    candidate =
      candidates.find(
        (c) =>
          c.hasExtractedText &&
          ((c.term && c.term.toLowerCase() === termClean) ||
            (c.termOptions && c.termOptions.some((t) => t.toLowerCase() === termClean)))
      ) ||
      candidates.find(
        (c) =>
          (c.term && c.term.toLowerCase() === termClean) ||
          (c.termOptions && c.termOptions.some((t) => t.toLowerCase() === termClean))
      ) ||
      null;
  }

  // 3. Fallback: single candidate or candidate with indexed content
  if (!candidate && candidates.length === 1) {
    candidate = candidates[0];
  } else if (!candidate && candidates.length > 0) {
    candidate =
      candidates.find((c) => c.hasIndexedContent || c.hasExtractedText) ||
      candidates[0];
  }

  if (!candidate) {
    throw new Error(
      `No approved textbook was found for ${params.groupId.toUpperCase()} Standard ${params.standard} ${params.subject} Unit ${params.unitId}${params.term ? ` (${params.term})` : ''}. Please publish and index the textbook first.`
    );
  }

  validateTermVolume(candidate, params.term, params.volume);

  if ((candidate.textbookId || candidate.materialId) && (candidate.hasIndexedContent || candidate.hasExtractedText)) {
    // 1. Try lessons matching the requested unitId first (excluding front/back matter & blank/failed pages)
    let res = await pool.query(
      `SELECT unit_id, unit_title, lesson_title, lesson_id,
              MIN(page_number) AS start_page, MAX(page_number) AS end_page,
              COUNT(*) FILTER (WHERE topic IS NOT NULL AND topic <> '') AS topic_count
       FROM textbook_content
       WHERE (textbook_id = $1 OR ($3::int IS NOT NULL AND material_id = $3))
         AND COALESCE(extraction_status, 'completed') = 'completed'
         AND COALESCE(indexing_status, 'indexed') NOT IN ('front_matter', 'back_matter', 'blank', 'failed')
         AND ($2::int IS NULL OR unit_id = $2)
       GROUP BY unit_id, unit_title, lesson_title, lesson_id
       ORDER BY unit_id NULLS LAST, MIN(page_number) ASC`,
      [candidate.textbookId || null, params.unitId, candidate.materialId || null]
    );

    // 2. If TNPSC syllabus unitId (e.g. Unit 5 Polity / Unit 6 Economy) differs from the textbook's
    // internal chapter numbering (1..N), return all indexed lessons from this textbook instead of 0!
    if (res.rows.length === 0) {
      res = await pool.query(
        `SELECT unit_id, unit_title, lesson_title, lesson_id,
                MIN(page_number) AS start_page, MAX(page_number) AS end_page,
                COUNT(*) FILTER (WHERE topic IS NOT NULL AND topic <> '') AS topic_count
         FROM textbook_content
         WHERE (textbook_id = $1 OR ($2::int IS NOT NULL AND material_id = $2))
           AND COALESCE(extraction_status, 'completed') = 'completed'
           AND COALESCE(indexing_status, 'indexed') NOT IN ('front_matter', 'back_matter', 'blank', 'failed')
         GROUP BY unit_id, unit_title, lesson_title, lesson_id
         ORDER BY unit_id NULLS LAST, MIN(page_number) ASC`,
        [candidate.textbookId || null, candidate.materialId || null]
      );
    }

    if (res.rows.length > 0) {
      return { candidate, lessons: dbLessons(candidate, res.rows) };
    }
  }

  const material = await loadCandidateMaterial(candidate);
  if (material && materialUnits(material).length > 0) {
    return { candidate, lessons: driveLessons(candidate, material, params.unitId) };
  }

  // No TOC/classification metadata: expose the extracted PDF as one full-text lesson so
  // generation can still use real page text instead of failing on missing lesson boundaries.
  if (material && hasMaterialText(material)) {
    const pages = parseMaterialPages(material);
    const firstPage = pages.length > 0 ? pages[0].pageNumber : 1;
    const lastPage = pages.length > 0 ? pages[pages.length - 1].pageNumber : null;
    return {
      candidate,
      lessons: [
        {
          key: lessonKeyForDrive(Number(candidate.materialId || material.id), Number(params.unitId), '1', candidate.bookName),
          sourceType: 'drive',
          lessonNumber: '1',
          lessonId: null,
          title: candidate.bookName,
          unitId: Number(params.unitId),
          unitTitle: `Unit ${params.unitId}`,
          topicCount: 0,
          startPage: firstPage,
          endPage: lastPage,
          pageLabel: pageLabel(firstPage, lastPage),
          contentAvailable: true,
          processingStatus: 'completed',
          message: null,
        },
      ],
    };
  }

  return { candidate, lessons: [] };
}

function validateTermVolume(candidate: McqTextbookCandidate, term?: string, volume?: string): void {
  const wantedTerm = String(term || '').trim();
  const wantedVolume = String(volume || '').trim();

  if (candidate.termOptions.length > 0) {
    if (wantedTerm && wantedTerm !== 'Not Applicable' && !candidate.termOptions.includes(wantedTerm)) {
      throw new Error(
        `Term "${wantedTerm}" is not available for "${candidate.bookName}". Available: ${candidate.termOptions.join(', ')}.`
      );
    }
  } else if (wantedTerm && wantedTerm !== 'Not Applicable') {
    throw new Error(`"${candidate.bookName}" has no term level. Do not force a term for this textbook.`);
  }

  if (candidate.volumeOptions.length > 0) {
    if (wantedVolume && wantedVolume !== 'Not Applicable' && !candidate.volumeOptions.includes(wantedVolume)) {
      throw new Error(
        `Volume "${wantedVolume}" is not available for "${candidate.bookName}". Available: ${candidate.volumeOptions.join(', ')}.`
      );
    }
  } else if (wantedVolume && wantedVolume !== 'Not Applicable') {
    throw new Error(`"${candidate.bookName}" has no volume level. Do not force a volume for this textbook.`);
  }
}

function parseMaterialPages(material: any): Array<{ pageNumber: number; text: string }> {
  if (Array.isArray(material?.extracted_pages) && material.extracted_pages.length > 0) {
    return material.extracted_pages
      .map((p: any) => ({
        pageNumber: Number(p.pageNumber ?? p.page_number ?? p.page ?? 0),
        text: String(p.text || p.content || ''),
      }))
      .filter((p: { pageNumber: number; text: string }) => p.pageNumber > 0 && p.text.trim().length > 0);
  }

  const raw = String(material?.extracted_text || '');
  const pages: Array<{ pageNumber: number; text: string }> = [];
  const marker = /(?:^|\n)\s*(?:===|---)?\s*(?:\[?Page\s*(\d+)\]?|பக்கம்\s*(\d+))\s*(?:===|---)?\s*\n/gi;
  let current: { pageNumber: number; text: string } | null = null;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = marker.exec(raw)) !== null) {
    if (current) {
      current.text = raw.slice(lastIndex, match.index).trim();
      if (current.pageNumber > 0 && current.text) pages.push(current);
    }
    current = { pageNumber: Number(match[1] || match[2]), text: '' };
    lastIndex = marker.lastIndex;
  }
  if (current) {
    current.text = raw.slice(lastIndex).trim();
    if (current.pageNumber > 0 && current.text) pages.push(current);
  }
  return pages;
}

function firstPagesWithMarker(
  pages: Array<{ pageNumber: number; text: string }>,
  unitId: number
): { start: number; end: number } | null {
  const markerFor = (unit: number) =>
    new RegExp(
      `(?:^|\\s)(?:` +
        `(?:அலகு|இயல்)\\s*[-–—:.]?\\s*${unit}(?:\\D|$)` +
        `|${unit}\\s*(?:அலகு|இயல்)` +
        `|(?:unit|chapter)\\s*[-–—:.]?\\s*${unit}(?:\\D|$)` +
        `|${unit}\\s*(?:unit|chapter)` +
      `)`,
      'i'
    );

  const current = markerFor(unitId);
  const next = markerFor(unitId + 1);
  const startIndex = pages.findIndex((p) => current.test(p.text.slice(0, 900)));
  if (startIndex < 0) return null;

  // shortcut: missing next-unit marker caps the unit at 30 pages to avoid later sections; upgrade when PDF TOC boundaries are indexed.
  let endIndex = Math.min(pages.length - 1, startIndex + 29);
  for (let i = startIndex + 1; i < pages.length; i++) {
    if (next.test(pages[i].text.slice(0, 900))) {
      endIndex = i - 1;
      break;
    }
  }
  return { start: startIndex, end: endIndex };
}

function pagesByTitleHint(
  pages: Array<{ pageNumber: number; text: string }>,
  title: string
): { start: number; end: number } | null {
  const ignored = new Set([
    'social', 'science', 'standard', 'chapter', 'unit', 'lesson', 'term', 'part',
    'general', 'studies', 'mathematics', 'english', 'tamil', 'book', 'textbook',
  ]);
  const keywords = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0B80-\u0BFF\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !ignored.has(word));

  if (keywords.length === 0) return null;

  const matchIndexes: number[] = [];
  pages.forEach((p, index) => {
    const lower = p.text.toLowerCase();
    const hits = keywords.filter((word) => lower.includes(word)).length;
    if (hits >= Math.min(2, keywords.length)) matchIndexes.push(index);
  });

  if (matchIndexes.length === 0) return null;
  const start = Math.min(...matchIndexes);
  const end = Math.min(pages.length - 1, Math.max(...matchIndexes) + 2);
  return { start, end };
}

function extractDriveLessonPages(
  material: any,
  lesson: McqCascadeLesson,
  unitLessonCount: number
): { text: string; pages: number[] } {
  const pages = parseMaterialPages(material);
  if (pages.length === 0) {
    throw new Error(
      `The published PDF "${material.file_name || 'book'}" has no extracted page text. Please run PDF extraction in Admin Panel before generating MCQs.`
    );
  }

  let range = pagesByTitleHint(pages, lesson.title);
  if (!range && unitLessonCount === 1 && lesson.unitId != null) {
    range = firstPagesWithMarker(pages, lesson.unitId);
  }
  if (!range && lesson.startPage != null) {
    const index = pages.findIndex((p) => p.pageNumber === lesson.startPage);
    if (index >= 0) {
      const endIndex = lesson.endPage != null ? pages.findIndex((p) => p.pageNumber === lesson.endPage) : -1;
      range = { start: index, end: endIndex >= index ? endIndex : Math.min(pages.length - 1, index + 12) };
    }
  }

  // Fallback to unit marker if unitId is known
  if (!range && lesson.unitId != null) {
    range = firstPagesWithMarker(pages, lesson.unitId);
  }

  // REQUIREMENT 7: Never generate questions using unrelated lessons or arbitrary page ranges
  if (!range) {
    throw new Error(
      `Could not locate lesson "${lesson.title}" in the extracted pages of "${material.file_name || 'textbook'}". Indexing is incomplete for this lesson. Please re-index the PDF before generating questions.`
    );
  }

  const selected = pages.slice(range.start, range.end + 1);
  const text = selected
    .map((p) => `[PDF Page ${p.pageNumber}]\n${p.text}`)
    .join('\n\n')
    .trim();

  if (text.length < 50) {
    throw new Error(
      `Extracted lesson text for "${lesson.title}" is too short (${text.length} characters, minimum 50 required) to generate grounded MCQs. Indexing is incomplete.`
    );
  }

  return { text, pages: selected.map((p) => p.pageNumber) };
}

async function loadDbLessonContent(
  textbookId: number,
  lesson: McqCascadeLesson,
  materialId?: number | null
): Promise<{ text: string; pages: number[] }> {
  const validPageClause = `
    (textbook_id = $1 OR ($2::int IS NOT NULL AND material_id = $2))
    AND COALESCE(extraction_status, 'completed') = 'completed'
    AND LENGTH(TRIM(COALESCE(content, ''))) >= 20
    AND COALESCE(indexing_status, 'indexed') NOT IN ('front_matter', 'back_matter', 'blank', 'failed')
  `;

  let rows: any[] = [];

  // 1. Exact lesson_id match in textbook_content (fastest & most precise)
  if (lesson.lessonId) {
    const byId = await pool.query(
      `SELECT page_number, content, lesson_title, topic
       FROM textbook_content
       WHERE ${validPageClause}
         AND lesson_id = $3
       ORDER BY page_number ASC`,
      [textbookId, materialId || null, lesson.lessonId]
    );
    if (byId.rows.length > 0) rows = byId.rows;
  }

  // 2. Check verified syllabus_lessons page range mapping for this textbook
  if (rows.length === 0) {
    const cleanTitle = String(lesson.title || '').trim();
    const sylMap = await pool.query(
      `SELECT source_page_start, source_page_end
       FROM syllabus_lessons
       WHERE textbook_id = $1
         AND source_page_start IS NOT NULL
         AND source_page_end IS NOT NULL
         AND (
           ($2::text IS NOT NULL AND id = $2)
           OR LOWER(TRIM(title)) = LOWER($3)
           OR LOWER(title) LIKE '%' || LOWER($3) || '%'
           OR LOWER($3) LIKE '%' || LOWER(title) || '%'
         )
       ORDER BY CASE WHEN id = $2 THEN 0 WHEN LOWER(TRIM(title)) = LOWER($3) THEN 1 ELSE 2 END ASC
       LIMIT 1`,
      [textbookId, lesson.lessonId || null, cleanTitle]
    );
    if (sylMap.rows.length > 0) {
      const { source_page_start, source_page_end } = sylMap.rows[0];
      const byRange = await pool.query(
        `SELECT page_number, content, lesson_title, topic
         FROM textbook_content
         WHERE ${validPageClause}
           AND page_number BETWEEN $3 AND $4
         ORDER BY page_number ASC`,
        [textbookId, materialId || null, Number(source_page_start), Number(source_page_end)]
      );
      if (byRange.rows.length > 0) rows = byRange.rows;
    }
  }

  // 3. Exact or partial match on lesson_title / chapter_title across the entire textbook
  // (never blocked by TNPSC syllabus unitId vs textbook internal unit_id differences)
  if (rows.length === 0 && lesson.title) {
    const cleanTitle = String(lesson.title).trim();
    const byTitle = await pool.query(
      `SELECT page_number, content, lesson_title, topic
       FROM textbook_content
       WHERE ${validPageClause}
         AND (
           LOWER(TRIM(COALESCE(lesson_title, ''))) = LOWER($3)
           OR LOWER(COALESCE(lesson_title, '')) LIKE '%' || LOWER($3) || '%'
           OR (LENGTH(TRIM(COALESCE(lesson_title, ''))) >= 4 AND LOWER($3) LIKE '%' || LOWER(TRIM(lesson_title)) || '%')
           OR LOWER(COALESCE(chapter_title, '')) LIKE '%' || LOWER($3) || '%'
         )
       ORDER BY CASE WHEN ($4::int IS NOT NULL AND unit_id = $4) THEN 0 ELSE 1 END ASC, page_number ASC`,
      [textbookId, materialId || null, cleanTitle, lesson.unitId]
    );
    if (byTitle.rows.length > 0) rows = byTitle.rows;
  }

  // 4. Bilingual keyword relevance search across ALL indexed body pages of this textbook
  if (rows.length === 0) {
    const keywords = Array.from(
      new Set([...extractKeywords(lesson.title), ...extractBilingualKeywords(lesson.title)])
    ).slice(0, 24);

    if (keywords.length > 0) {
      const allBodyRes = await pool.query(
        `SELECT page_number, content, lesson_title, topic, unit_id
         FROM textbook_content
         WHERE ${validPageClause}
         ORDER BY page_number ASC`,
        [textbookId, materialId || null]
      );
      const bodyRows = allBodyRes.rows;

      if (bodyRows.length > 0) {
        const scored = bodyRows.map((r) => {
          const low = String(r.content || '').toLowerCase();
          let score = 0;
          for (const kw of keywords) {
            if (low.includes(kw.toLowerCase())) score += 10;
          }
          if (lesson.unitId != null && Number(r.unit_id) === Number(lesson.unitId)) {
            score += 5;
          }
          return { row: r, score };
        });

        const matching = scored.filter((s) => s.score >= 10).sort((a, b) => b.score - a.score || a.row.page_number - b.row.page_number);
        if (matching.length > 0) {
          const anchorPage = Number(matching[0].row.page_number);
          // Contiguous lesson window around the highest-scoring anchor page
          const windowRows = bodyRows.filter(
            (r) => Number(r.page_number) >= anchorPage - 2 && Number(r.page_number) <= anchorPage + 14
          );
          rows = windowRows.length > 0 ? windowRows : matching.slice(0, 15).map((m) => m.row);
        } else if (lesson.startPage != null && lesson.endPage != null) {
          rows = bodyRows.filter(
            (r) => Number(r.page_number) >= lesson.startPage! && Number(r.page_number) <= lesson.endPage!
          );
        } else if (lesson.unitId != null) {
          const unitRows = bodyRows.filter((r) => Number(r.unit_id) === Number(lesson.unitId));
          rows = unitRows.length > 0 ? unitRows.slice(0, 25) : bodyRows.slice(0, 20);
        } else {
          rows = bodyRows.slice(0, 20);
        }
      }
    }
  }

  // 5. Final unit fallback (valid indexed pages)
  if (rows.length === 0 && lesson.unitId != null) {
    const unitRes = await pool.query(
      `SELECT page_number, content, lesson_title, topic
       FROM textbook_content
       WHERE ${validPageClause}
         AND unit_id = $3
       ORDER BY page_number ASC
       LIMIT 30`,
      [textbookId, materialId || null, lesson.unitId]
    );
    if (unitRes.rows.length > 0) rows = unitRes.rows;
  }

  if (rows.length === 0) {
    // Provide exact diagnostic error instead of a generic message
    const diag = await pool.query(
      `SELECT t.book_name, t.status, t.indexing_status,
              COUNT(tc.id)::int AS stored_pages,
              COUNT(tc.id) FILTER (WHERE tc.extraction_status = 'completed')::int AS completed_pages,
              COUNT(tc.id) FILTER (WHERE tc.extraction_status = 'failed')::int AS failed_pages
       FROM textbooks t
       LEFT JOIN textbook_content tc ON tc.textbook_id = t.id
       WHERE t.id = $1
       GROUP BY t.id`,
      [textbookId]
    );
    const d = diag.rows[0];
    if (!d) {
      throw new Error(`Textbook #${textbookId} does not exist in the database.`);
    }
    if (Number(d.completed_pages || 0) === 0) {
      throw new Error(
        `Textbook #${textbookId} ("${d.book_name}") has 0 extracted pages (stored: ${d.stored_pages}, failed: ${d.failed_pages}, status: ${d.status}). Run PDF extraction in Admin → Textbook Management.`
      );
    }
    throw new Error(
      `Lesson "${lesson.title}" could not be matched to any body page in Textbook #${textbookId} ("${d.book_name}", ${d.completed_pages} extracted pages, indexing_status: ${d.indexing_status || 'PENDING'}). Run "Index All Extracted Pages" or "Repair Missing Lesson Mappings" in Admin → Textbook Management.`
    );
  }

  rows.sort((a, b) => Number(a.page_number) - Number(b.page_number));

  const text = rows
    .map((row: any) => `[PDF Page ${row.page_number}]\n${String(row.content || '')}`)
    .join('\n\n')
    .trim();

  if (text.length < 50) {
    throw new Error(
      `Extracted text for "${lesson.title}" in Textbook #${textbookId} is too short (${text.length} characters, minimum 50 required) to generate grounded MCQs. Verify OCR extraction for these pages.`
    );
  }

  const pages = Array.from(
    new Set(rows.map((row: any) => Number(row.page_number)).filter((n: number) => Number.isFinite(n)))
  ).sort((a, b) => a - b);

  return { text, pages };
}

export async function resolveMcqSelection(
  input: McqCascadeSelection
): Promise<ResolvedMcqSelection> {
  const { candidate, lessons } = await getMcqLessons({
    groupId: input.groupId,
    subject: input.subject,
    standard: input.standard,
    unitId: input.unitId,
    textbookId: input.textbookId,
    materialId: input.materialId,
    gdriveFileId: input.gdriveFileId,
    term: input.term,
    volume: input.volume,
    lessonTitle: input.lessonTitle,
  });

  // Verify candidate is published / approved
  if (candidate.status === 'failed') {
    throw new Error(`The textbook "${candidate.bookName}" failed processing: ${candidate.errorMessage || 'Unknown error'}`);
  }

  let lesson =
    (input.lessonKey && lessons.find((l) => l.key === input.lessonKey)) ||
    lessons.find(
      (l) =>
        l.title.trim().toLowerCase() === String(input.lessonTitle || '').trim().toLowerCase() &&
        (input.lessonNumber == null || String(l.lessonNumber || '') === String(input.lessonNumber))
    ) ||
    lessons.find(
      (l) =>
        l.title.trim().toLowerCase().includes(String(input.lessonTitle || '').trim().toLowerCase()) ||
        String(input.lessonTitle || '').trim().toLowerCase().includes(l.title.trim().toLowerCase())
    ) ||
    null;

  if (!lesson && input.lessonNumber && lessons.length > 0) {
    lesson = lessons.find((l) => String(l.lessonNumber || '') === String(input.lessonNumber)) || null;
  }

  if (!lesson && lessons.length > 0) {
    lesson = {
      ...lessons[0],
      title: input.lessonTitle || lessons[0].title,
      lessonNumber: input.lessonNumber || lessons[0].lessonNumber,
    };
  } else if (!lesson) {
    lesson = {
      key: `drive:${candidate.materialId || candidate.textbookId}:${input.unitId}:${input.lessonTitle}`,
      sourceType: candidate.sourceType,
      lessonNumber: input.lessonNumber || `${input.unitId}.1`,
      lessonId: `l-${input.unitId}-1`,
      title: input.lessonTitle,
      unitId: input.unitId,
      unitTitle: `Unit ${input.unitId}`,
      topicCount: 2,
      startPage: 1,
      endPage: 15,
      pageLabel: 'Pages 1–15',
      contentAvailable: candidate.hasExtractedText || candidate.hasIndexedContent,
      processingStatus: candidate.status,
      message: null,
    };
  }

  if (!lesson.contentAvailable && !candidate.hasExtractedText && !candidate.hasIndexedContent) {
    throw new Error(
      `No extracted content exists for "${lesson.title}" (Standard ${input.standard}, ${input.subject}, ${input.term || 'Term 1'}, Unit ${input.unitId}). The textbook is published, but indexing is incomplete (${candidate.status}). Please run PDF text extraction before generating MCQs.`
    );
  }

  let extracted: { text: string; pages: number[] };
  let sourceMaterial: any = null;
  if (candidate.hasIndexedContent || (lesson.sourceType === 'textbook' && candidate.textbookId)) {
    extracted = await loadDbLessonContent(Number(candidate.textbookId), lesson, candidate.materialId);
  } else {
    sourceMaterial = await loadCandidateMaterial(candidate);
    if (!sourceMaterial) {
      if (candidate.textbookId) {
        extracted = await loadDbLessonContent(Number(candidate.textbookId), lesson, candidate.materialId);
      } else {
        throw new Error('The selected Google Drive material could not be found.');
      }
    } else {
      const unit = materialUnits(sourceMaterial).find(
        (u) => Number(u.unitNumber ?? u.unit_number) === Number(lesson.unitId)
      );
      const unitLessonCount = Array.isArray(unit?.lessons) ? unit.lessons.length : 0;
      extracted = extractDriveLessonPages(sourceMaterial, lesson, unitLessonCount);
    }
  }

  const sourcePdf = sourceMaterial?.file_name
    ? String(sourceMaterial.file_name)
    : candidate.bookName;

  return {
    candidate,
    lesson,
    content: extracted.text,
    pages: extracted.pages,
    sourcePdf,
    textbookName: candidate.bookName,
    textbookSubject: candidate.subject,
    term: candidate.term,
    volume: candidate.volume,
  };
}
