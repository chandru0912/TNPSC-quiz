import crypto from 'crypto';
import pool from '../db';
import { getStudentSubscriptionStatus } from './subscriptionPlansService';
import { submitAssessmentAttempt } from './markListService';
import { calculateAttemptAward, type AwardType } from './awardService';

export const CURRENT_AFFAIRS_TIME_ZONE = 'Asia/Kolkata';
export const CURRENT_AFFAIRS_FREE_DAYS = 7;

export interface CurrentAffairsTopic {
  key: string;
  label: string;
  unitNumber: number | null;
  unitTitle: string;
  description: string;
  dailyTarget: number;
}

/**
 * TNPSC-aligned Current Affairs taxonomy.
 *
 * The first six topics map to the General Studies units already used by the
 * syllabus catalog. Cross-cutting topics cover the appointments, awards,
 * sports, reports and exam notices that TNPSC regularly asks about but that do
 * not belong to one school-book unit.
 */
export const CURRENT_AFFAIRS_TOPICS: CurrentAffairsTopic[] = [
  {
    key: 'tamil-nadu-government-schemes',
    label: 'Tamil Nadu Government & Schemes',
    unitNumber: 5,
    unitTitle: 'Indian Economy & Tamil Nadu Administration',
    description: 'TN Government schemes, welfare measures, budgets, departments and state initiatives.',
    dailyTarget: 3,
  },
  {
    key: 'tamil-nadu-culture-heritage',
    label: 'Tamil Nadu Culture, Districts & Heritage',
    unitNumber: 6,
    unitTitle: 'Tamil Society, Culture and Heritage',
    description: 'Districts, heritage sites, festivals, literature, archaeology and Tamil cultural developments.',
    dailyTarget: 2,
  },
  {
    key: 'indian-polity-governance',
    label: 'Indian Polity & Governance',
    unitNumber: 4,
    unitTitle: 'Indian Polity',
    description: 'Constitutional developments, Parliament, judiciary, elections, commissions and governance.',
    dailyTarget: 2,
  },
  {
    key: 'indian-economy-budget',
    label: 'Indian Economy, Budget & Banking',
    unitNumber: 5,
    unitTitle: 'Indian Economy & Tamil Nadu Administration',
    description: 'Union/TN budgets, RBI, banking, inflation, fiscal policy and economic indicators.',
    dailyTarget: 2,
  },
  {
    key: 'science-technology-space',
    label: 'Science, Technology & Space',
    unitNumber: 1,
    unitTitle: 'General Science',
    description: 'ISRO, defence technology, inventions, health science, AI and recent discoveries.',
    dailyTarget: 2,
  },
  {
    key: 'environment-geography-climate',
    label: 'Environment, Geography & Climate',
    unitNumber: 2,
    unitTitle: 'Geography',
    description: 'Climate summits, cyclones, rivers, protected areas, disasters and infrastructure geography.',
    dailyTarget: 1,
  },
  {
    key: 'history-culture-awards',
    label: 'History, Culture & Awards',
    unitNumber: 3,
    unitTitle: 'History & Culture of India and Indian National Movement',
    description: 'Padma/Nobel/literary awards, commemorations, museums and cultural recognition.',
    dailyTarget: 1,
  },
  {
    key: 'sports-persons-appointments',
    label: 'Sports, Persons & Appointments',
    unitNumber: null,
    unitTitle: 'Cross-cutting Current Affairs',
    description: 'Sports results, new appointments, resignations and persons in the news.',
    dailyTarget: 1,
  },
  {
    key: 'reports-indices-international',
    label: 'Reports, Indices & International Affairs',
    unitNumber: null,
    unitTitle: 'Cross-cutting Current Affairs',
    description: 'Important reports, rankings, summits, agreements and international developments.',
    dailyTarget: 1,
  },
  {
    key: 'tnpsc-exam-updates',
    label: 'TNPSC & Tamil Nadu Exam Updates',
    unitNumber: null,
    unitTitle: 'Exam Updates',
    description: 'TNPSC notifications, syllabus/pattern changes, results and official examination notices.',
    dailyTarget: 0,
  },
];

const TOPIC_BY_KEY = new Map(CURRENT_AFFAIRS_TOPICS.map((topic) => [topic.key, topic]));

export type CurrentAffairsStatus = 'staging' | 'published' | 'archived';

export interface CurrentAffairsItemInput {
  topicKey: string;
  headline: string;
  note: string;
  questionText: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
  sourceName: string;
  sourceUrl: string;
  eventDate?: string | null;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  displayOrder?: number;
  status?: CurrentAffairsStatus;
}

let schemaPromise: Promise<void> | null = null;

export function ensureCurrentAffairsSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS current_affairs_days (
          id SERIAL PRIMARY KEY,
          affairs_date DATE NOT NULL UNIQUE,
          title TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          status VARCHAR(20) NOT NULL DEFAULT 'staging'
            CHECK (status IN ('staging', 'published', 'archived')),
          publish_at TIMESTAMP WITH TIME ZONE,
          published_at TIMESTAMP WITH TIME ZONE,
          created_by VARCHAR(150),
          created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS current_affairs_items (
          id SERIAL PRIMARY KEY,
          day_id INT NOT NULL REFERENCES current_affairs_days(id) ON DELETE CASCADE,
          topic_key VARCHAR(100) NOT NULL,
          topic_label VARCHAR(180) NOT NULL,
          unit_number INT,
          unit_title VARCHAR(180) NOT NULL DEFAULT '',
          headline TEXT NOT NULL,
          note TEXT NOT NULL,
          question_text TEXT NOT NULL,
          options JSONB NOT NULL,
          correct_answer INT NOT NULL CHECK (correct_answer >= 0 AND correct_answer <= 3),
          explanation TEXT NOT NULL,
          source_name VARCHAR(180) NOT NULL,
          source_url TEXT NOT NULL,
          event_date DATE,
          difficulty VARCHAR(20) NOT NULL DEFAULT 'Medium'
            CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
          display_order INT NOT NULL DEFAULT 0,
          status VARCHAR(20) NOT NULL DEFAULT 'staging'
            CHECK (status IN ('staging', 'published', 'archived')),
          content_hash VARCHAR(64) NOT NULL,
          created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_current_affairs_day_content UNIQUE (day_id, content_hash)
        );

        CREATE TABLE IF NOT EXISTS current_affairs_attempts (
          id SERIAL PRIMARY KEY,
          student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          day_id INT NOT NULL REFERENCES current_affairs_days(id) ON DELETE CASCADE,
          score INT NOT NULL DEFAULT 0,
          total_questions INT NOT NULL DEFAULT 0,
          answers JSONB NOT NULL DEFAULT '{}'::jsonb,
          completed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_current_affairs_days_status_date
          ON current_affairs_days (status, affairs_date DESC);
        CREATE INDEX IF NOT EXISTS idx_current_affairs_items_day_order
          ON current_affairs_items (day_id, status, display_order, id);
        CREATE INDEX IF NOT EXISTS idx_current_affairs_items_topic
          ON current_affairs_items (topic_key, status);
        CREATE INDEX IF NOT EXISTS idx_current_affairs_attempts_student_day
          ON current_affairs_attempts (student_id, day_id, completed_at DESC);
      `);
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

function httpError(message: string, statusCode = 400): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode });
}

export function getTodayInIndia(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CURRENT_AFFAIRS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function normalizeDate(value: unknown, field = 'date'): string {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw httpError(`${field} must use YYYY-MM-DD format.`);
  }
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw httpError(`${field} is not a valid calendar date.`);
  }
  return raw;
}

export function normalizeMonth(value: unknown): string {
  const raw = String(value || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) {
    throw httpError('month must use YYYY-MM format.');
  }
  return raw;
}

export function shiftDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

const addDays = shiftDate;

/**
 * Format PostgreSQL DATE values without UTC off-by-one shift.
 * node-pg materializes DATE columns using local midnight (`new Date(y, m - 1, d)`),
 * so calling `.toISOString().slice(0, 10)` in IST (+05:30) shifts the date backward by 1 day.
 */
export function formatPgDate(value: unknown): string {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(value ?? '').slice(0, 10);
}

function formatDateLabel(date: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function defaultDayTitle(date: string): string {
  return `${formatDateLabel(date)} Current Affairs`;
}

function cleanText(value: unknown, field: string, maxLength: number, required = true): string {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (required && !text) throw httpError(`${field} is required.`);
  if (text.length > maxLength) throw httpError(`${field} must be ${maxLength} characters or fewer.`);
  return text;
}

function cleanLongText(value: unknown, field: string, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (!text) throw httpError(`${field} is required.`);
  if (text.length > maxLength) throw httpError(`${field} must be ${maxLength} characters or fewer.`);
  return text;
}

function normalizeStatus(value: unknown, fallback: CurrentAffairsStatus = 'staging'): CurrentAffairsStatus {
  const status = String(value || fallback).trim().toLowerCase();
  if (status !== 'staging' && status !== 'published' && status !== 'archived') {
    throw httpError('status must be staging, published, or archived.');
  }
  return status;
}

export function validateCurrentAffairsItem(raw: any): CurrentAffairsItemInput {
  if (!raw || typeof raw !== 'object') throw httpError('Each Current Affairs item must be an object.');

  const topicKey = cleanText(raw.topicKey ?? raw.topic_key ?? raw.category, 'topicKey', 100);
  if (!TOPIC_BY_KEY.has(topicKey)) {
    throw httpError(`Unknown Current Affairs topic: ${topicKey}.`);
  }

  const rawOptions = Array.isArray(raw.options)
    ? raw.options
    : [raw.optionA ?? raw.option_a, raw.optionB ?? raw.option_b, raw.optionC ?? raw.option_c, raw.optionD ?? raw.option_d];
  const options = rawOptions.map((option: unknown, index: number) =>
    cleanText(option, `options[${index}]`, 500)
  );
  if (options.length !== 4) throw httpError('Exactly four options are required.');
  if (new Set(options.map((option: string) => option.toLowerCase())).size !== 4) {
    throw httpError('All four options must be different.');
  }

  let correctAnswer = raw.correctAnswer ?? raw.correct_answer ?? raw.answer;
  if (typeof correctAnswer === 'string' && /^[A-Da-d]$/.test(correctAnswer.trim())) {
    correctAnswer = correctAnswer.trim().toUpperCase().charCodeAt(0) - 65;
  }
  correctAnswer = Number(correctAnswer);
  if (!Number.isInteger(correctAnswer) || correctAnswer < 0 || correctAnswer > 3) {
    throw httpError('correctAnswer must be 0, 1, 2, 3, or A-D.');
  }

  const sourceUrl = cleanText(raw.sourceUrl ?? raw.source_url, 'sourceUrl', 2000);
  let parsedSource: URL;
  try {
    parsedSource = new URL(sourceUrl);
  } catch {
    throw httpError('sourceUrl must be a valid URL.');
  }
  if (parsedSource.protocol !== 'https:' && parsedSource.protocol !== 'http:') {
    throw httpError('sourceUrl must start with http:// or https://.');
  }

  const difficultyRaw = String(raw.difficulty || 'Medium').trim();
  const difficulty = (difficultyRaw.charAt(0).toUpperCase() + difficultyRaw.slice(1).toLowerCase()) as
    | 'Easy'
    | 'Medium'
    | 'Hard';
  if (!['Easy', 'Medium', 'Hard'].includes(difficulty)) {
    throw httpError('difficulty must be Easy, Medium, or Hard.');
  }

  const eventDateRaw = raw.eventDate ?? raw.event_date;
  const displayOrder = Number(raw.displayOrder ?? raw.display_order ?? 0);

  return {
    topicKey,
    headline: cleanText(raw.headline ?? raw.title, 'headline', 300),
    note: cleanLongText(raw.note ?? raw.summary ?? raw.fact, 'note', 4000),
    questionText: cleanLongText(raw.questionText ?? raw.question_text ?? raw.question, 'questionText', 2000),
    options,
    correctAnswer,
    explanation: cleanLongText(raw.explanation, 'explanation', 4000),
    sourceName: cleanText(raw.sourceName ?? raw.source_name ?? raw.source, 'sourceName', 180),
    sourceUrl,
    eventDate: eventDateRaw ? normalizeDate(eventDateRaw, 'eventDate') : null,
    difficulty,
    displayOrder: Number.isFinite(displayOrder) ? Math.trunc(displayOrder) : 0,
    status: normalizeStatus(raw.status, 'staging'),
  };
}

function contentHash(item: CurrentAffairsItemInput): string {
  return crypto
    .createHash('sha256')
    .update(`${item.topicKey}|${item.headline.toLowerCase()}|${item.questionText.toLowerCase()}`)
    .digest('hex');
}

function mapDay(row: any, itemCount = 0, publishedItemCount = 0) {
  const date = formatPgDate(row.affairs_date);
  return {
    id: Number(row.id),
    date,
    coverageDate: addDays(date, -1),
    title: String(row.title || defaultDayTitle(date)),
    summary: String(row.summary || ''),
    status: String(row.status),
    publishAt: row.publish_at ? new Date(row.publish_at).toISOString() : null,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    itemCount,
    publishedItemCount,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

function mapItem(row: any) {
  return {
    id: Number(row.id),
    dayId: Number(row.day_id),
    topicKey: String(row.topic_key),
    topicLabel: String(row.topic_label),
    unitNumber: row.unit_number === null || row.unit_number === undefined ? null : Number(row.unit_number),
    unitTitle: String(row.unit_title || ''),
    headline: String(row.headline),
    note: String(row.note),
    questionText: String(row.question_text),
    options: Array.isArray(row.options) ? row.options.map(String) : [],
    correctAnswer: Number(row.correct_answer),
    explanation: String(row.explanation),
    sourceName: String(row.source_name),
    sourceUrl: String(row.source_url),
    eventDate: row.event_date ? formatPgDate(row.event_date) : null,
    difficulty: String(row.difficulty || 'Medium'),
    displayOrder: Number(row.display_order || 0),
    status: String(row.status),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export async function ensureCurrentAffairsDay(dateInput: unknown, createdBy?: string | null) {
  await ensureCurrentAffairsSchema();
  const date = normalizeDate(dateInput, 'date');
  const result = await pool.query(
    `INSERT INTO current_affairs_days (affairs_date, title, created_by)
     VALUES ($1::date, $2, $3)
     ON CONFLICT (affairs_date) DO UPDATE
       SET updated_at = current_affairs_days.updated_at
     RETURNING *`,
    [date, defaultDayTitle(date), createdBy || null]
  );
  return mapDay(result.rows[0]);
}

async function getDayRow(date: string) {
  await ensureCurrentAffairsSchema();
  const result = await pool.query(
    `SELECT d.*,
            COUNT(i.id)::int AS item_count,
            COUNT(i.id) FILTER (WHERE i.status = 'published')::int AS published_item_count
       FROM current_affairs_days d
       LEFT JOIN current_affairs_items i ON i.day_id = d.id
      WHERE d.affairs_date = $1::date
      GROUP BY d.id`,
    [date]
  );
  return result.rows[0] || null;
}

async function listItemsForDay(dayId: number, publishedOnly = false) {
  const result = await pool.query(
    `SELECT * FROM current_affairs_items
      WHERE day_id = $1 ${publishedOnly ? "AND status = 'published'" : ''}
      ORDER BY display_order ASC, id ASC`,
    [dayId]
  );
  return result.rows.map(mapItem);
}

export async function getAdminCurrentAffairsOverview(monthInput?: unknown) {
  await ensureCurrentAffairsSchema();
  const today = getTodayInIndia();
  const month = monthInput ? normalizeMonth(monthInput) : today.slice(0, 7);

  // Opening Current Affairs always creates today's draft shell. Tomorrow it
  // automatically creates the next date; yesterday remains in the archive.
  await ensureCurrentAffairsDay(today);

  const [daysResult, statsResult] = await Promise.all([
    pool.query(
      `SELECT d.*,
              COUNT(i.id)::int AS item_count,
              COUNT(i.id) FILTER (WHERE i.status = 'published')::int AS published_item_count
         FROM current_affairs_days d
         LEFT JOIN current_affairs_items i ON i.day_id = d.id
        WHERE to_char(d.affairs_date, 'YYYY-MM') = $1
        GROUP BY d.id
        ORDER BY d.affairs_date DESC`,
      [month]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total_days,
         COUNT(*) FILTER (WHERE status = 'published')::int AS published_days,
         COUNT(*) FILTER (WHERE status = 'staging')::int AS staging_days
       FROM current_affairs_days`
    ),
  ]);

  return {
    today,
    month,
    topics: CURRENT_AFFAIRS_TOPICS,
    days: daysResult.rows.map((row) => mapDay(row, Number(row.item_count || 0), Number(row.published_item_count || 0))),
    stats: {
      totalDays: Number(statsResult.rows[0]?.total_days || 0),
      publishedDays: Number(statsResult.rows[0]?.published_days || 0),
      stagingDays: Number(statsResult.rows[0]?.staging_days || 0),
    },
  };
}

export async function getAdminCurrentAffairsDay(dateInput: unknown, createdBy?: string | null) {
  const date = normalizeDate(dateInput, 'date');
  await ensureCurrentAffairsDay(date, createdBy);
  const row = await getDayRow(date);
  return {
    today: getTodayInIndia(),
    topics: CURRENT_AFFAIRS_TOPICS,
    day: mapDay(row, Number(row.item_count || 0), Number(row.published_item_count || 0)),
    items: await listItemsForDay(Number(row.id)),
  };
}

export async function updateCurrentAffairsDay(dateInput: unknown, raw: any, createdBy?: string | null) {
  const date = normalizeDate(dateInput, 'date');
  await ensureCurrentAffairsDay(date, createdBy);
  const title = raw?.title === undefined ? null : cleanText(raw.title, 'title', 240);
  const summary = raw?.summary === undefined ? null : String(raw.summary || '').trim().slice(0, 2000);
  const status = raw?.status === undefined ? null : normalizeStatus(raw.status);
  const publishAt = raw?.publishAt === undefined
    ? undefined
    : raw.publishAt
      ? new Date(raw.publishAt)
      : null;
  if (publishAt instanceof Date && Number.isNaN(publishAt.getTime())) {
    throw httpError('publishAt must be a valid date-time.');
  }

  const result = await pool.query(
    `UPDATE current_affairs_days
        SET title = COALESCE($2, title),
            summary = COALESCE($3, summary),
            status = COALESCE($4, status),
            publish_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE publish_at END,
            published_at = CASE
              WHEN $4 = 'published' AND published_at IS NULL THEN CURRENT_TIMESTAMP
              ELSE published_at
            END,
            updated_at = CURRENT_TIMESTAMP
      WHERE affairs_date = $1::date
      RETURNING *`,
    [date, title, summary, status, publishAt !== undefined, publishAt]
  );

  if (status === 'published') {
    await pool.query(
      `UPDATE current_affairs_items
          SET status = 'published', updated_at = CURRENT_TIMESTAMP
        WHERE day_id = $1 AND status = 'staging'`,
      [result.rows[0].id]
    );
  }

  return getAdminCurrentAffairsDay(date, createdBy);
}

async function upsertItem(dayId: number, item: CurrentAffairsItemInput) {
  const topic = TOPIC_BY_KEY.get(item.topicKey)!;
  const result = await pool.query(
    `INSERT INTO current_affairs_items (
       day_id, topic_key, topic_label, unit_number, unit_title, headline, note,
       question_text, options, correct_answer, explanation, source_name, source_url,
       event_date, difficulty, display_order, status, content_hash
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14::date,$15,$16,$17,$18)
     ON CONFLICT (day_id, content_hash) DO UPDATE SET
       topic_key = EXCLUDED.topic_key,
       topic_label = EXCLUDED.topic_label,
       unit_number = EXCLUDED.unit_number,
       unit_title = EXCLUDED.unit_title,
       headline = EXCLUDED.headline,
       note = EXCLUDED.note,
       question_text = EXCLUDED.question_text,
       options = EXCLUDED.options,
       correct_answer = EXCLUDED.correct_answer,
       explanation = EXCLUDED.explanation,
       source_name = EXCLUDED.source_name,
       source_url = EXCLUDED.source_url,
       event_date = EXCLUDED.event_date,
       difficulty = EXCLUDED.difficulty,
       display_order = EXCLUDED.display_order,
       status = EXCLUDED.status,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *, (xmax = 0) AS inserted`,
    [
      dayId,
      item.topicKey,
      topic.label,
      topic.unitNumber,
      topic.unitTitle,
      item.headline,
      item.note,
      item.questionText,
      JSON.stringify(item.options),
      item.correctAnswer,
      item.explanation,
      item.sourceName,
      item.sourceUrl,
      item.eventDate || null,
      item.difficulty,
      item.displayOrder || 0,
      item.status || 'staging',
      contentHash(item),
    ]
  );
  return { item: mapItem(result.rows[0]), inserted: Boolean(result.rows[0].inserted) };
}

export async function addCurrentAffairsItem(dateInput: unknown, raw: any, createdBy?: string | null) {
  const date = normalizeDate(dateInput, 'date');
  const day = await ensureCurrentAffairsDay(date, createdBy);
  const item = validateCurrentAffairsItem(raw);
  const saved = await upsertItem(day.id, item);
  return { date, ...saved };
}

export async function importCurrentAffairsItems(
  dateInput: unknown,
  rawItems: unknown,
  options: { publish?: boolean; title?: string; summary?: string } = {},
  createdBy?: string | null
) {
  const date = normalizeDate(dateInput, 'date');
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw httpError('items must be a non-empty JSON array.');
  }
  if (rawItems.length > 100) throw httpError('Import at most 100 Current Affairs items at a time.');

  const validated = rawItems.map((raw, index) => {
    try {
      const item = validateCurrentAffairsItem(raw);
      return {
        ...item,
        displayOrder: item.displayOrder || index + 1,
        status: options.publish ? ('published' as const) : item.status,
      };
    } catch (error: any) {
      throw httpError(`Item ${index + 1}: ${error.message}`);
    }
  });

  const day = await ensureCurrentAffairsDay(date, createdBy);
  let inserted = 0;
  let updated = 0;
  for (const item of validated) {
    const saved = await upsertItem(day.id, item);
    if (saved.inserted) inserted += 1;
    else updated += 1;
  }

  if (options.title || options.summary || options.publish) {
    await updateCurrentAffairsDay(
      date,
      {
        title: options.title,
        summary: options.summary,
        status: options.publish ? 'published' : undefined,
      },
      createdBy
    );
  }

  const refreshed = await getAdminCurrentAffairsDay(date, createdBy);
  return { inserted, updated, total: validated.length, ...refreshed };
}

/**
 * Copy the previous day's (D-1) Current Affairs items into target edition date.
 * Used when morning Current Affairs launches (e.g., 28th edition carries 27th's updates).
 */
export async function copyPreviousCurrentAffairsDay(
  targetDateInput: unknown,
  options: {
    sourceDate?: unknown;
    publish?: boolean;
    publishAt?: string | null;
    title?: string;
    summary?: string;
  } = {},
  createdBy?: string | null
) {
  const targetDate = normalizeDate(targetDateInput, 'date');
  const sourceDate = options.sourceDate
    ? normalizeDate(options.sourceDate, 'sourceDate')
    : addDays(targetDate, -1);

  if (sourceDate >= targetDate) {
    throw httpError('sourceDate must be earlier than the target Current Affairs date.');
  }

  const sourceRow = await getDayRow(sourceDate);
  if (!sourceRow) {
    throw httpError(`No Current Affairs set found for ${formatDateLabel(sourceDate)}.`, 404);
  }
  const sourceItems = await listItemsForDay(Number(sourceRow.id));
  if (sourceItems.length === 0) {
    throw httpError(`No Current Affairs items found for ${formatDateLabel(sourceDate)} to copy.`, 404);
  }

  const targetDay = await ensureCurrentAffairsDay(targetDate, createdBy);
  let inserted = 0;
  let updated = 0;

  for (let i = 0; i < sourceItems.length; i += 1) {
    const src = sourceItems[i];
    const saved = await upsertItem(targetDay.id, {
      topicKey: src.topicKey,
      headline: src.headline,
      note: src.note,
      questionText: src.questionText,
      options: src.options,
      correctAnswer: src.correctAnswer,
      explanation: src.explanation,
      sourceName: src.sourceName,
      sourceUrl: src.sourceUrl,
      eventDate: src.eventDate || sourceDate,
      difficulty: (src.difficulty as 'Easy' | 'Medium' | 'Hard') || 'Medium',
      displayOrder: src.displayOrder || i + 1,
      status: options.publish ? 'published' : (src.status as CurrentAffairsStatus),
    });
    if (saved.inserted) inserted += 1;
    else updated += 1;
  }

  const defaultSummary = `Covers ${formatDateLabel(sourceDate)} TNPSC Current Affairs updates.`;
  await updateCurrentAffairsDay(
    targetDate,
    {
      title: options.title || defaultDayTitle(targetDate),
      summary: options.summary !== undefined ? options.summary : defaultSummary,
      status: options.publish ? 'published' : undefined,
      publishAt: options.publishAt !== undefined ? options.publishAt : undefined,
    },
    createdBy
  );

  const refreshed = await getAdminCurrentAffairsDay(targetDate, createdBy);
  return {
    sourceDate,
    targetDate,
    inserted,
    updated,
    total: sourceItems.length,
    ...refreshed,
  };
}

export async function updateCurrentAffairsItem(itemIdInput: unknown, raw: any) {
  await ensureCurrentAffairsSchema();
  const itemId = Number(itemIdInput);
  if (!Number.isInteger(itemId) || itemId <= 0) throw httpError('Invalid item id.');
  const item = validateCurrentAffairsItem(raw);
  const topic = TOPIC_BY_KEY.get(item.topicKey)!;
  const result = await pool.query(
    `UPDATE current_affairs_items
        SET topic_key = $2, topic_label = $3, unit_number = $4, unit_title = $5,
            headline = $6, note = $7, question_text = $8, options = $9::jsonb,
            correct_answer = $10, explanation = $11, source_name = $12, source_url = $13,
            event_date = $14::date, difficulty = $15, display_order = $16, status = $17,
            content_hash = $18, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING *`,
    [
      itemId,
      item.topicKey,
      topic.label,
      topic.unitNumber,
      topic.unitTitle,
      item.headline,
      item.note,
      item.questionText,
      JSON.stringify(item.options),
      item.correctAnswer,
      item.explanation,
      item.sourceName,
      item.sourceUrl,
      item.eventDate || null,
      item.difficulty,
      item.displayOrder || 0,
      item.status || 'staging',
      contentHash(item),
    ]
  );
  if (!result.rows[0]) throw httpError('Current Affairs item not found.', 404);
  return mapItem(result.rows[0]);
}

export async function deleteCurrentAffairsItem(itemIdInput: unknown) {
  await ensureCurrentAffairsSchema();
  const itemId = Number(itemIdInput);
  if (!Number.isInteger(itemId) || itemId <= 0) throw httpError('Invalid item id.');
  const result = await pool.query('DELETE FROM current_affairs_items WHERE id = $1 RETURNING id', [itemId]);
  if (!result.rows[0]) throw httpError('Current Affairs item not found.', 404);
  return { deleted: true, id: itemId };
}

export async function hasCurrentAffairsPremium(studentId?: number | null): Promise<boolean> {
  if (!studentId) return false;
  try {
    const status = await getStudentSubscriptionStatus(studentId);
    return Boolean(status.entitlements.mcq_practice);
  } catch {
    return false;
  }
}

function accessForDate(date: string, today: string, premium: boolean) {
  const freeFrom = addDays(today, -(CURRENT_AFFAIRS_FREE_DAYS - 1));
  const isFuture = date > today;
  const isFree = !isFuture && date >= freeFrom;
  return {
    isFuture,
    isFree,
    isPremium: premium,
    locked: !isFuture && !isFree && !premium,
    freeFrom,
  };
}

async function studentDayPayload(date: string, studentId?: number | null) {
  await ensureCurrentAffairsSchema();
  const today = getTodayInIndia();
  const premium = await hasCurrentAffairsPremium(studentId);
  const access = accessForDate(date, today, premium);
  if (access.isFuture) throw httpError('This Current Affairs date is not available yet.', 404);

  const row = await getDayRow(date);
  if (!row || row.status !== 'published' || (row.publish_at && new Date(row.publish_at) > new Date())) {
    return {
      today,
      date,
      available: false,
      pending: date === today,
      access,
      day: null,
      items: [],
    };
  }

  const day = mapDay(row, Number(row.item_count || 0), Number(row.published_item_count || 0));
  if (access.locked) {
    return { today, date, available: true, pending: false, access, day, items: [] };
  }

  return {
    today,
    date,
    available: true,
    pending: false,
    access,
    day,
    items: await listItemsForDay(day.id, true),
  };
}

export async function getStudentCurrentAffairsToday(studentId?: number | null) {
  const today = getTodayInIndia();
  const payload = await studentDayPayload(today, studentId);
  if (payload.available) return { ...payload, isToday: true, latestAvailableDate: today };

  await ensureCurrentAffairsSchema();
  const latest = await pool.query(
    `SELECT affairs_date
       FROM current_affairs_days
      WHERE status = 'published'
        AND affairs_date <= $1::date
        AND (publish_at IS NULL OR publish_at <= CURRENT_TIMESTAMP)
      ORDER BY affairs_date DESC
      LIMIT 1`,
    [today]
  );
  const latestDate = latest.rows[0] ? formatPgDate(latest.rows[0].affairs_date) : null;

  if (!latestDate) return { ...payload, isToday: true, latestAvailableDate: null };
  const latestPayload = await studentDayPayload(latestDate, studentId);
  return {
    ...latestPayload,
    today,
    requestedDate: today,
    isToday: false,
    pendingToday: true,
    latestAvailableDate: latestDate,
  };
}

export async function getStudentCurrentAffairsDay(dateInput: unknown, studentId?: number | null) {
  const date = normalizeDate(dateInput, 'date');
  return studentDayPayload(date, studentId);
}

export async function getStudentCurrentAffairsArchive(monthInput: unknown, studentId?: number | null) {
  await ensureCurrentAffairsSchema();
  const today = getTodayInIndia();
  const month = monthInput ? normalizeMonth(monthInput) : today.slice(0, 7);
  const premium = await hasCurrentAffairsPremium(studentId);
  const result = await pool.query(
    `SELECT d.*,
            COUNT(i.id) FILTER (WHERE i.status = 'published')::int AS published_item_count
       FROM current_affairs_days d
       LEFT JOIN current_affairs_items i ON i.day_id = d.id
      WHERE to_char(d.affairs_date, 'YYYY-MM') = $1
        AND d.status = 'published'
        AND d.affairs_date <= $2::date
        AND (d.publish_at IS NULL OR d.publish_at <= CURRENT_TIMESTAMP)
      GROUP BY d.id
      ORDER BY d.affairs_date DESC`,
    [month, today]
  );

  return {
    today,
    month,
    premium,
    freeDays: CURRENT_AFFAIRS_FREE_DAYS,
    topics: CURRENT_AFFAIRS_TOPICS,
    days: result.rows.map((row) => {
      const day = mapDay(row, Number(row.published_item_count || 0), Number(row.published_item_count || 0));
      return { ...day, access: accessForDate(day.date, today, premium) };
    }),
  };
}

export async function getStudentCurrentAffairsMonth(monthInput: unknown, studentId?: number | null) {
  const archive = await getStudentCurrentAffairsArchive(monthInput, studentId);
  const unlockedDays = archive.days.filter((day) => !day.access.locked);
  const items: any[] = [];
  for (const day of unlockedDays) {
    const dayItems = await listItemsForDay(day.id, true);
    items.push(...dayItems.map((item) => ({ ...item, date: day.date })));
  }
  return {
    ...archive,
    items,
    lockedDayCount: archive.days.length - unlockedDays.length,
    totalPublishedItems: archive.days.reduce((sum, day) => sum + day.publishedItemCount, 0),
  };
}

export async function recordCurrentAffairsAttempt(
  dateInput: unknown,
  studentId: number,
  rawAnswers: unknown,
  timeSpentSeconds?: number
) {
  const date = normalizeDate(dateInput, 'date');
  const payload = await studentDayPayload(date, studentId);
  if (!payload.available || !payload.day) throw httpError('Current Affairs set is not available.', 404);
  if (payload.access.locked) throw httpError('Premium access is required for this archive date.', 403);
  if (!rawAnswers || typeof rawAnswers !== 'object' || Array.isArray(rawAnswers)) {
    throw httpError('answers must be an object keyed by item id.');
  }

  const answers = rawAnswers as Record<string, unknown>;
  let score = 0;
  let attemptedQuestions = 0;
  let incorrectAnswers = 0;
  const normalizedAnswers: Record<string, number> = {};
  const questionResponses: Array<{
    questionId: number;
    questionText: string;
    options: string[];
    subject: string;
    topic: string;
    explanation: string | null;
    selectedOption: number | null;
    correctAnswer: number;
    isCorrect: boolean;
  }> = [];

  for (const item of payload.items) {
    const rawVal = answers[String(item.id)];
    const parsed = rawVal !== undefined && rawVal !== null && rawVal !== '' ? Number(rawVal) : NaN;
    const isAttempted = Number.isInteger(parsed) && parsed >= 0 && parsed <= 3;
    const isCorrect = isAttempted && parsed === item.correctAnswer;
    if (isAttempted) {
      normalizedAnswers[String(item.id)] = parsed;
      attemptedQuestions += 1;
      if (isCorrect) score += 1;
      else incorrectAnswers += 1;
    }
    questionResponses.push({
      questionId: item.id,
      questionText: item.questionText || `Current Affairs Q${questionResponses.length + 1}`,
      options: Array.isArray(item.options) ? item.options : [],
      subject: 'Current Affairs',
      topic: item.topicLabel || item.topicKey || 'Current Affairs',
      explanation: item.explanation ? String(item.explanation) : null,
      selectedOption: isAttempted ? parsed : null,
      correctAnswer: Number(item.correctAnswer ?? 0),
      isCorrect,
    });
  }

  const result = await pool.query(
    `INSERT INTO current_affairs_attempts (student_id, day_id, score, total_questions, answers)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id, score, total_questions, completed_at`,
    [studentId, payload.day.id, score, payload.items.length, JSON.stringify(normalizedAnswers)]
  );

  const caAttemptId = Number(result.rows[0].id);
  const percentage = payload.items.length > 0 ? Math.round((score / payload.items.length) * 1000) / 10 : 0;
  let unifiedAttemptId: number | null = null;
  let awardType: AwardType = 'NONE';
  if (payload.items.length > 0 && attemptedQuestions > 0) {
    try {
      const outcome = await submitAssessmentAttempt(studentId, {
        testId: `ca-${date}`,
        testTitle: payload.day.title || `Daily Current Affairs (${date})`,
        category: 'current_affairs',
        subject: 'Current Affairs',
        assessmentType: 'current_affairs',
        sourceType: 'current_affairs',
        submissionToken: `ca_${caAttemptId}`,
        totalQuestions: payload.items.length,
        attemptedQuestions,
        correctAnswers: score,
        incorrectAnswers,
        unansweredQuestions: Math.max(0, payload.items.length - attemptedQuestions),
        score,
        maxScore: payload.items.length,
        timeSpentSeconds:
          timeSpentSeconds !== undefined && Number(timeSpentSeconds) > 0
            ? Number(timeSpentSeconds)
            : Math.max(1, attemptedQuestions * 15),
        responses: questionResponses,
        mockTestFormat: 'mcq_practice',
      });
      if (outcome.attemptId) unifiedAttemptId = outcome.attemptId;
      if (outcome.awardType) awardType = outcome.awardType;
    } catch (syncErr) {
      console.error('[CurrentAffairs] Mirror to unified attempts notice:', syncErr);
    }
  }
  if (awardType === 'NONE' && percentage > 0) {
    const derived = await calculateAttemptAward(percentage);
    awardType = derived.awardType;
  }

  return {
    id: caAttemptId,
    attemptId: unifiedAttemptId,
    date,
    score,
    totalQuestions: payload.items.length,
    percentage,
    awardType,
    completedAt: new Date(result.rows[0].completed_at).toISOString(),
  };
}
