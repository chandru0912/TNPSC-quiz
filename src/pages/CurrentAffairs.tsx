import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Award,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crown,
  ExternalLink,
  Globe2,
  GraduationCap,
  IndianRupee,
  Landmark,
  Layers,
  Leaf,
  ListChecks,
  Lock,
  Newspaper,
  Palette,
  RefreshCw,
  Rocket,
  Scale,
  Sparkles,
  Trophy,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import DateCalendarPopover from '../components/DateCalendarPopover';
import { apiFetch } from '../utils/api';
import { notifyStudentSync } from '../utils/studentSync';
import { useStudentAuth } from '../context/StudentAuthContext';
import { useStudyMaterialsLanguage } from '../context/StudyMaterialsLanguageContext';
import {
  FALLBACK_CURRENT_AFFAIRS_TOPICS,
  formatCurrentAffairsDate,
  getTodayInIndia,
  shiftDate,
  type CurrentAffairsDay,
  type CurrentAffairsItem,
  type CurrentAffairsTopic,
} from '../data/currentAffairs';
import './CurrentAffairs.css';

interface DayPayload {
  today: string;
  date: string;
  requestedDate?: string;
  isToday?: boolean;
  pendingToday?: boolean;
  latestAvailableDate?: string | null;
  available: boolean;
  pending?: boolean;
  access: {
    isFuture: boolean;
    isFree: boolean;
    isPremium: boolean;
    locked: boolean;
    freeFrom: string;
  };
  day: CurrentAffairsDay | null;
  items: CurrentAffairsItem[];
}

async function readJson(response: Response) {
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.status !== 'success') {
    throw new Error(json?.message || `Request failed (${response.status})`);
  }
  return json.data;
}

const TOPIC_ICONS: Record<string, LucideIcon> = {
  'tamil-nadu-government-schemes': Landmark,
  'tamil-nadu-culture-heritage': Palette,
  'indian-polity-governance': Scale,
  'indian-economy-budget': IndianRupee,
  'science-technology-space': Rocket,
  'environment-geography-climate': Leaf,
  'history-culture-awards': Award,
  'sports-persons-appointments': Trophy,
  'reports-indices-international': Globe2,
  'tnpsc-exam-updates': GraduationCap,
};

function notePoints(note: string) {
  return note
    .split(/\r?\n|(?<=[.!?])\s+(?=[A-Z][A-Za-z /&-]{2,40}:)/)
    .map((point) => point.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}

const CurrentAffairs = () => {
  const { isAuthenticated } = useStudentAuth();
  const { translateTextsBatch } = useStudyMaterialsLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const today = useMemo(() => getTodayInIndia(), []);
  const initialDate = searchParams.get('date') || today;
  const [selectedDate, setSelectedDate] = useState(initialDate > today ? today : initialDate);
  const [month, setMonth] = useState(selectedDate.slice(0, 7));
  const [payload, setPayload] = useState<DayPayload | null>(null);
  const [archiveDays, setArchiveDays] = useState<CurrentAffairsDay[]>([]);
  const [topics, setTopics] = useState<CurrentAffairsTopic[]>(FALLBACK_CURRENT_AFFAIRS_TOPICS);
  const [topicFilter, setTopicFilter] = useState('all');
  const [mode, setMode] = useState<'notes' | 'quiz'>('notes');
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const [monthMode, setMonthMode] = useState(false);
  const [monthItems] = useState<CurrentAffairsItem[]>([]);
  const [lockedDayCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attemptSaved, setAttemptSaved] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const touchStartX = useRef<number | null>(null);
  const quizStartedAtRef = useRef<number>(Date.now());
  const loadRequestIdRef = useRef(0);
  const lastLoadedDateRef = useRef<string | null>(null);

  const loadArchive = useCallback(async (monthToLoad: string) => {
    const data = await readJson(
      await apiFetch(`/api/current-affairs/archive?month=${encodeURIComponent(monthToLoad)}`)
    );
    setArchiveDays(data.days || []);
    setTopics(data.topics || FALLBACK_CURRENT_AFFAIRS_TOPICS);
    return data;
  }, []);

  const loadDate = useCallback(
    async (date: string, useTodayEndpoint = false, syncUrlOnResolve = false) => {
      const requestId = ++loadRequestIdRef.current;
      lastLoadedDateRef.current = date;
      setLoading(true);
      setError(null);
      setSubmitted(false);
      setAnswers({});
      setAttemptSaved(false);
      setMonthMode(false);
      setActiveSlide(0);
      try {
        const data = await readJson(
          await apiFetch(useTodayEndpoint ? '/api/current-affairs/today' : `/api/current-affairs/days/${date}`)
        );
        if (requestId !== loadRequestIdRef.current) return;
        setPayload(data);
        const actualDate = data.date || date;
        lastLoadedDateRef.current = actualDate;
        setSelectedDate(actualDate);
        setMonth(actualDate.slice(0, 7));
        if (syncUrlOnResolve && actualDate !== date) {
          setSearchParams({ date: actualDate }, { replace: true });
        }
        await loadArchive(actualDate.slice(0, 7));
      } catch (loadError: any) {
        if (requestId !== loadRequestIdRef.current) return;
        setError(loadError.message || 'Unable to load Current Affairs.');
      } finally {
        if (requestId === loadRequestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [loadArchive, setSearchParams]
  );

  useEffect(() => {
    const requestedDate = searchParams.get('date');
    const safeInitialDate = requestedDate && requestedDate <= today ? requestedDate : today;
    setSelectedDate(safeInitialDate);
    setMonth(safeInitialDate.slice(0, 7));
    void loadDate(safeInitialDate, !requestedDate, !requestedDate);
    // Load once on entry; external URL history changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Calendar week-view details reuse the archive days this page already
  // loads — no extra endpoint. Navigating the calendar to another month
  // loads that month through the same existing archive fetch.
  const calendarDateDetails = useMemo(() => {
    const details: Record<string, { label: string; sublabel?: string }> = {};
    archiveDays.forEach((archiveDay) => {
      details[archiveDay.date] = {
        label: 'Current Affairs available',
        sublabel:
          `${archiveDay.publishedItemCount} ${archiveDay.publishedItemCount === 1 ? 'question' : 'questions'}` +
          (archiveDay.access?.locked
            ? ' · Premium'
            : archiveDay.access?.isFree
              ? ' · Free'
              : ''),
      };
    });
    return details;
  }, [archiveDays]);

  const handleCalendarMonthChange = useCallback(
    (monthToLoad: string) => {
      void loadArchive(monthToLoad).catch(() => undefined);
    },
    [loadArchive]
  );

  useEffect(() => {
    const urlDate = searchParams.get('date');
    if (urlDate && urlDate <= today && lastLoadedDateRef.current && urlDate !== lastLoadedDateRef.current) {
      setSelectedDate(urlDate);
      setMonth(urlDate.slice(0, 7));
      void loadDate(urlDate, false, false);
    }
  }, [loadDate, searchParams, today]);

  const selectDate = (date: string, options?: { useTodayEndpoint?: boolean }) => {
    if (!date || date > today) return;
    lastLoadedDateRef.current = date;
    setSelectedDate(date);
    setMonth(date.slice(0, 7));
    setSearchParams({ date });
    void loadDate(date, Boolean(options?.useTodayEndpoint), Boolean(options?.useTodayEndpoint));
  };


  const visibleItems = useMemo(() => {
    const source = monthMode ? monthItems : payload?.items || [];
    return topicFilter === 'all' ? source : source.filter((item) => item.topicKey === topicFilter);
  }, [monthItems, monthMode, payload?.items, topicFilter]);

  useEffect(() => {
    setActiveSlide((current) => Math.min(current, Math.max(visibleItems.length - 1, 0)));
  }, [visibleItems.length]);

  // Prewarm Tamil translations in the background so the தமிழ் toggle is a
  // local-cache hit (near-instant) instead of waiting on AI translation.
  useEffect(() => {
    const items = payload?.items || [];
    if (!items.length) return;
    const timer = window.setTimeout(() => {
      const texts = new Set<string>();
      for (const item of items) {
        texts.add(item.headline);
        texts.add(item.topicLabel);
        texts.add(item.unitTitle);
        texts.add(item.questionText);
        texts.add(item.explanation);
        texts.add(item.sourceName);
        for (const option of item.options || []) texts.add(option);
        for (const point of notePoints(item.note || '')) {
          const colon = point.indexOf(':');
          if (colon > 0 && colon < 60) {
            texts.add(point.slice(0, colon + 1));
            texts.add(point.slice(colon + 1).trim());
          } else {
            texts.add(point);
          }
        }
      }
      void translateTextsBatch(Array.from(texts).filter(Boolean), 'ui', { silent: true });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [payload?.items, translateTextsBatch]);

  const goToSlide = (index: number) => {
    setActiveSlide(Math.max(0, Math.min(index, Math.max(visibleItems.length - 1, 0))));
  };

  const handleSlideTouchStart = (event: React.TouchEvent) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };

  const handleSlideTouchEnd = (event: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const endX = event.changedTouches[0]?.clientX ?? touchStartX.current;
    const delta = endX - touchStartX.current;
    if (Math.abs(delta) > 48) goToSlide(activeSlide + (delta < 0 ? 1 : -1));
    touchStartX.current = null;
  };

  const topicCounts = useMemo(() => {
    const counts = new Map<string, number>();
    (monthMode ? monthItems : payload?.items || []).forEach((item) => {
      counts.set(item.topicKey, (counts.get(item.topicKey) || 0) + 1);
    });
    return counts;
  }, [monthItems, monthMode, payload?.items]);

  const totalItemCount = monthMode ? monthItems.length : payload?.items.length || 0;

  const score = visibleItems.reduce(
    (total, item) => total + (answers[item.id] === item.correctAnswer ? 1 : 0),
    0
  );

  const submitQuiz = async () => {
    setSubmitted(true);
    if (!isAuthenticated || monthMode || !payload?.day) return;
    const timeSpentSeconds = Math.max(1, Math.round((Date.now() - quizStartedAtRef.current) / 1000));
    try {
      await readJson(
        await apiFetch(`/api/current-affairs/days/${payload.date}/attempt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answers, timeSpentSeconds }),
        })
      );
      setAttemptSaved(true);
      notifyStudentSync();
    } catch {
      setAttemptSaved(false);
    }
  };

  useEffect(() => {
    if (mode === 'quiz') {
      quizStartedAtRef.current = Date.now();
    }
  }, [mode, selectedDate]);

  const isLocked = Boolean(payload?.access?.locked && !monthMode);
  const coverageDate = payload?.day?.coverageDate || shiftDate(selectedDate, -1);
  const displayTitle = monthMode
    ? `${new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${month}-01T00:00:00.000Z`)
      )} Compilation`
    : payload?.day?.title || `${formatCurrentAffairsDate(selectedDate)} Current Affairs`;

  return (
    <main className="ca-student">
      <section className="ca-student-hero">
        <div>
          <h1 className="ca-student-title">
            <Newspaper size={32} />
            <span>
              TNPSC Daily <span className="gradient-text">Current Affairs</span>
            </span>
          </h1>
          <div className="ca-hero-meta-row">
            <div className="ca-hero-date-box">
              <CalendarDays size={15} />
              <span>{displayTitle}</span>
            </div>
            {!monthMode && (
              <div className="ca-hero-coverage-pill">
                <Sparkles size={14} />
                <span>Covers {formatCurrentAffairsDate(coverageDate)} update (D-1)</span>
              </div>
            )}
          </div>
          <p>
            Date-wise TNPSC facts and MCQs across Tamil Nadu schemes, polity, economy,
            science, environment, awards, sports and exam updates.
          </p>
          {payload?.pendingToday && (
            <div className="ca-student-notice">
              <Sparkles size={16} />
              Today’s set is being prepared. Showing the latest published date:
              {' '}{payload.latestAvailableDate ? formatCurrentAffairsDate(payload.latestAvailableDate) : '—'}.
            </div>
          )}
        </div>
      </section>

      <section className="ca-student-controls">
        <div className="ca-date-nav">
          <button type="button" onClick={() => selectDate(shiftDate(selectedDate, -1))} aria-label="Previous date">
            <ChevronLeft size={19} />
          </button>
          <DateCalendarPopover
            value={selectedDate}
            maxDate={today}
            onSelect={selectDate}
            solidBackground
            dateDetails={calendarDateDetails}
            onVisibleMonthChange={handleCalendarMonthChange}
          />
          <button
            type="button"
            disabled={selectedDate >= today}
            onClick={() => selectDate(shiftDate(selectedDate, 1))}
            aria-label="Next date"
          >
            <ChevronRight size={19} />
          </button>
        </div>

        <div className="ca-mode-toggle" role="tablist" aria-label="Current Affairs view">
          <button type="button" className={mode === 'notes' ? 'active' : ''} onClick={() => { setMode('notes'); setActiveSlide(0); }}>
            <BookOpen size={16} /> Notes
          </button>
          <button type="button" className={mode === 'quiz' ? 'active' : ''} onClick={() => { setMode('quiz'); setActiveSlide(0); }}>
            <ListChecks size={16} /> Quiz
          </button>
        </div>

        <div className="ca-control-actions">
          <button
            type="button"
            className="ca-open-today-button"
            onClick={() => selectDate(today, { useTodayEndpoint: true })}
          >
            Open today
          </button>
          <button
            type="button"
            className="ca-refresh-button"
            onClick={() => void loadDate(selectedDate, false)}
            aria-label="Refresh"
          >
            <RefreshCw size={16} className={loading ? 'ca-spin' : ''} />
          </button>
        </div>
      </section>

      {error && <div className="ca-student-error">{error}</div>}

      <section className="ca-student-layout">
        <div className="ca-student-main">
          <section className="ca-topic-profiles" aria-label="Current Affairs topics">
            <button
              type="button"
              className={`ca-topic-profile ${topicFilter === 'all' ? 'active' : ''}`}
              onClick={() => { setTopicFilter('all'); setActiveSlide(0); }}
              aria-pressed={topicFilter === 'all'}
            >
              <span className="ca-topic-avatar">
                <span className="ca-topic-avatar-inner"><Layers size={25} /></span>
              </span>
              <span className="ca-topic-name" title={`All Topics · ${totalItemCount}`}>All Topics</span>
              <span className="ca-topic-count">{totalItemCount} questions</span>
            </button>

            {topics
              .filter((topic) => (topicCounts.get(topic.key) || 0) > 0)
              .map((topic) => {
                const TopicIcon = TOPIC_ICONS[topic.key] || Newspaper;
                return (
                  <button
                    type="button"
                    key={topic.key}
                    className={`ca-topic-profile ${topicFilter === topic.key ? 'active' : ''}`}
                    onClick={() => { setTopicFilter(topic.key); setActiveSlide(0); }}
                    aria-pressed={topicFilter === topic.key}
                  >
                    <span className="ca-topic-avatar">
                      <span className="ca-topic-avatar-inner"><TopicIcon size={25} /></span>
                    </span>
                    <span
                      className="ca-topic-name"
                      title={`${topic.label} · ${topicCounts.get(topic.key)}`}
                    >
                      {topic.label}
                    </span>
                    <span className="ca-topic-count">
                      {topicCounts.get(topic.key)} {topicCounts.get(topic.key) === 1 ? 'question' : 'questions'}
                    </span>
                  </button>
                );
              })}
          </section>

          {loading ? (
            <div className="ca-student-empty">Loading Current Affairs…</div>
          ) : isLocked ? (
            <div className="ca-student-locked">
              <Lock size={34} />
              <h2>This archive date is Premium</h2>
              <p>
                Today and the last 7 days are free. Full date archive and monthly compilations
                are included with MCQ Practice and Test Batch.
              </p>
              <Link to="/dashboard/subscription"><Crown size={17} /> View subscription plans</Link>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="ca-student-empty">
              <Newspaper size={34} />
              <h2>No published Current Affairs for this selection yet</h2>
              <p>
                {selectedDate === today
                  ? 'Today’s verified set will appear here after publishing.'
                  : 'Choose another archive date or open today’s set.'}
              </p>
              <button type="button" onClick={() => selectDate(today, { useTodayEndpoint: true })}>Open today</button>
            </div>
          ) : (
            <>
              {monthMode && lockedDayCount > 0 && (
                <div className="ca-student-notice">
                  <Lock size={16} /> {lockedDayCount} older day(s) in this month are Premium and are not included below.
                </div>
              )}

              {mode === 'notes' && (
                <div className="ca-slide-controls" aria-label="Topic slides">
                  <button
                    type="button"
                    onClick={() => goToSlide(activeSlide - 1)}
                    disabled={activeSlide === 0}
                    aria-label="Previous topic slide"
                  >
                    <ChevronLeft size={18} /> Previous
                  </button>
                  <strong className="ca-slide-count">
                    {activeSlide + 1} / {visibleItems.length} topics
                  </strong>
                  <button
                    type="button"
                    onClick={() => goToSlide(activeSlide + 1)}
                    disabled={activeSlide >= visibleItems.length - 1}
                    aria-label="Next topic slide"
                  >
                    Next <ChevronRight size={18} />
                  </button>
                </div>
              )}

              <div
                className={`ca-student-items${mode === 'notes' ? ' ca-slide-stage' : ''}`}
                onTouchStart={mode === 'notes' ? handleSlideTouchStart : undefined}
                onTouchEnd={mode === 'notes' ? handleSlideTouchEnd : undefined}
              >
                {(mode === 'notes'
                  ? visibleItems.slice(activeSlide, activeSlide + 1)
                  : visibleItems
                ).map((item, renderedIndex) => {
                  const index = mode === 'notes' ? activeSlide : renderedIndex;
                  const selected = answers[item.id];
                  const isCorrect = selected === item.correctAnswer;
                  return (
                    <article
                      key={`${item.date || selectedDate}-${item.id}-${mode === 'notes' ? activeSlide : 'quiz'}`}
                      className={`ca-student-item${mode === 'notes' ? ' ca-topic-slide' : ''}`}
                    >
                      {mode === 'notes' ? (
                        <>
                          <div className="ca-student-item-meta">
                            <span>{index + 1}. {item.topicLabel}</span>
                            <small>
                              {item.date ? `${formatCurrentAffairsDate(item.date)} · ` : ''}
                              {item.unitNumber ? `Unit ${item.unitNumber} · ` : ''}{item.difficulty}
                            </small>
                          </div>
                          <h2>{item.headline}</h2>
                          <ul className="ca-student-note-points">
                            {notePoints(item.note).map((point, pointIndex) => {
                              const separator = point.indexOf(':');
                              const hasLabel = separator > 0 && separator < 72;
                              const isTip = point.startsWith('Prelims Strategy Tip:');
                              return (
                                <li
                                  key={`${item.id}-point-${pointIndex}`}
                                  className={isTip ? 'ca-prelims-tip' : ''}
                                >
                                  {hasLabel ? (
                                    <>
                                      <strong>{point.slice(0, separator + 1)}</strong>
                                      <span>{point.slice(separator + 1).trim()}</span>
                                    </>
                                  ) : <span>{point}</span>}
                                </li>
                              );
                            })}
                          </ul>
                        </>
                      ) : (
                        <div className="ca-student-item-meta ca-quiz-meta">
                          <span>Question {index + 1}</span>
                          <small>{item.difficulty}</small>
                        </div>
                      )}

                      {mode === 'quiz' && (
                        <div className="ca-student-quiz">
                          <h3>{item.questionText}</h3>
                          <div className="ca-student-options">
                            {item.options.map((option, optionIndex) => {
                              const isSelected = selected === optionIndex;
                              const showCorrect = submitted && optionIndex === item.correctAnswer;
                              const showWrong = submitted && isSelected && !isCorrect;
                              return (
                                <button
                                  type="button"
                                  key={optionIndex}
                                  className={`${isSelected ? 'selected' : ''} ${showCorrect ? 'correct' : ''} ${showWrong ? 'wrong' : ''}`}
                                  disabled={submitted}
                                  onClick={() => setAnswers((current) => ({ ...current, [item.id]: optionIndex }))}
                                >
                                  <strong>{String.fromCharCode(65 + optionIndex)}</strong>
                                  <span>{option}</span>
                                  {showCorrect && <CheckCircle2 size={18} />}
                                  {showWrong && <XCircle size={18} />}
                                </button>
                              );
                            })}
                          </div>
                          {submitted && (
                            <div className={`ca-student-explanation ${isCorrect ? 'correct' : 'wrong'}`}>
                              <strong>{isCorrect ? 'Correct' : `Correct answer: ${String.fromCharCode(65 + item.correctAnswer)}`}</strong>
                              <p>{item.explanation}</p>
                            </div>
                          )}
                        </div>
                      )}

                      {(mode === 'notes' || submitted) && (
                        <a className="ca-student-source" href={item.sourceUrl} target="_blank" rel="noreferrer">
                          Source: {item.sourceName} <ExternalLink size={14} />
                        </a>
                      )}
                    </article>
                  );
                })}
              </div>

              {mode === 'quiz' && (
                <div className="ca-student-submit-bar">
                  {submitted ? (
                    <>
                      <strong>Score: {score} / {visibleItems.length}</strong>
                      <span>{attemptSaved ? 'Attempt saved to your account.' : 'Review the explanations above.'}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setAnswers({});
                          setSubmitted(false);
                          setAttemptSaved(false);
                        }}
                      >
                        Retry
                      </button>
                    </>
                  ) : (
                    <>
                      <span>{Object.keys(answers).length} of {visibleItems.length} answered</span>
                      <button type="button" onClick={() => void submitQuiz()}>Submit quiz</button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <aside className="ca-student-side">
          <div className="ca-student-panel">
            <h2><CalendarDays size={18} /> Date archive</h2>
            <p>Every published date stays stored here.</p>
            <div className="ca-student-archive">
              {archiveDays.length === 0 && <span>No published dates in this month yet.</span>}
              {archiveDays.map((archiveDay) => (
                <button
                  type="button"
                  key={archiveDay.id}
                  className={archiveDay.date === selectedDate && !monthMode ? 'active' : ''}
                  onClick={() => selectDate(archiveDay.date)}
                >
                  <span>{formatCurrentAffairsDate(archiveDay.date)}</span>
                  <small>
                    {archiveDay.publishedItemCount} {archiveDay.publishedItemCount === 1 ? 'question' : 'questions'}
                    {archiveDay.access?.locked ? ' · Premium' : archiveDay.access?.isFree ? ' · Free' : ''}
                  </small>
                  {archiveDay.access?.locked && <Lock size={15} />}
                </button>
              ))}
            </div>
          </div>

          <div className="ca-student-panel">
            <h2><Crown size={18} /> Free + Premium</h2>
            <p><strong>Free:</strong> today + last 7 days.</p>
            <p><strong>Premium:</strong> full archive and month compilations with MCQ Practice / Test Batch.</p>
            <Link to="/dashboard/subscription">Check my plan</Link>
          </div>

          <div className="ca-student-panel">
            <h2>TNPSC topics covered</h2>
            <ul>
              {topics.map((topic) => (
                <li key={topic.key}>{topic.label}</li>
              ))}
            </ul>
          </div>
        </aside>
      </section>
    </main>
  );
};

export default CurrentAffairs;
