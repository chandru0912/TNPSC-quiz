export interface CurrentAffairsTopic {
  key: string;
  label: string;
  unitNumber: number | null;
  unitTitle: string;
  description: string;
  dailyTarget: number;
}

export interface CurrentAffairsDay {
  id: number;
  date: string;
  coverageDate?: string;
  title: string;
  summary: string;
  status: 'staging' | 'published' | 'archived';
  publishAt: string | null;
  publishedAt: string | null;
  itemCount: number;
  publishedItemCount: number;
  access?: {
    isFuture: boolean;
    isFree: boolean;
    isPremium: boolean;
    locked: boolean;
    freeFrom: string;
  };
}

export interface CurrentAffairsItem {
  id: number;
  dayId: number;
  date?: string;
  topicKey: string;
  topicLabel: string;
  unitNumber: number | null;
  unitTitle: string;
  headline: string;
  note: string;
  questionText: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
  sourceName: string;
  sourceUrl: string;
  eventDate: string | null;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  displayOrder: number;
  status: 'staging' | 'published' | 'archived';
}

export const FALLBACK_CURRENT_AFFAIRS_TOPICS: CurrentAffairsTopic[] = [
  { key: 'tamil-nadu-government-schemes', label: 'Tamil Nadu Government & Schemes', unitNumber: 5, unitTitle: 'Indian Economy & Tamil Nadu Administration', description: 'TN schemes, welfare measures, budgets and state initiatives.', dailyTarget: 3 },
  { key: 'tamil-nadu-culture-heritage', label: 'Tamil Nadu Culture, Districts & Heritage', unitNumber: 6, unitTitle: 'Tamil Society, Culture and Heritage', description: 'Districts, heritage, festivals, literature and archaeology.', dailyTarget: 2 },
  { key: 'indian-polity-governance', label: 'Indian Polity & Governance', unitNumber: 4, unitTitle: 'Indian Polity', description: 'Constitution, Parliament, judiciary, elections and commissions.', dailyTarget: 2 },
  { key: 'indian-economy-budget', label: 'Indian Economy, Budget & Banking', unitNumber: 5, unitTitle: 'Indian Economy & Tamil Nadu Administration', description: 'Budgets, RBI, banking, inflation and economic indicators.', dailyTarget: 2 },
  { key: 'science-technology-space', label: 'Science, Technology & Space', unitNumber: 1, unitTitle: 'General Science', description: 'ISRO, defence technology, inventions and discoveries.', dailyTarget: 2 },
  { key: 'environment-geography-climate', label: 'Environment, Geography & Climate', unitNumber: 2, unitTitle: 'Geography', description: 'Climate, cyclones, rivers, protected areas and disasters.', dailyTarget: 1 },
  { key: 'history-culture-awards', label: 'History, Culture & Awards', unitNumber: 3, unitTitle: 'History & Culture of India and Indian National Movement', description: 'Awards, commemorations, museums and cultural recognition.', dailyTarget: 1 },
  { key: 'sports-persons-appointments', label: 'Sports, Persons & Appointments', unitNumber: null, unitTitle: 'Cross-cutting Current Affairs', description: 'Sports, appointments and persons in the news.', dailyTarget: 1 },
  { key: 'reports-indices-international', label: 'Reports, Indices & International Affairs', unitNumber: null, unitTitle: 'Cross-cutting Current Affairs', description: 'Reports, rankings, summits and international developments.', dailyTarget: 1 },
  { key: 'tnpsc-exam-updates', label: 'TNPSC & Tamil Nadu Exam Updates', unitNumber: null, unitTitle: 'Exam Updates', description: 'TNPSC notifications, pattern changes, results and notices.', dailyTarget: 0 },
];

export function getTodayInIndia(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function formatCurrentAffairsDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${date}T00:00:00.000Z`));
}

export function shiftDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}
