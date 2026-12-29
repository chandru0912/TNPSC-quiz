import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileJson,
  Newspaper,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../../utils/api';
import {
  FALLBACK_CURRENT_AFFAIRS_TOPICS,
  formatCurrentAffairsDate,
  getTodayInIndia,
  shiftDate,
  type CurrentAffairsDay,
  type CurrentAffairsItem,
  type CurrentAffairsTopic,
} from '../../data/currentAffairs';
import './CurrentAffairsManager.css';

interface CurrentAffairsManagerProps {
  token: string | null;
}

interface ItemForm {
  topicKey: string;
  headline: string;
  note: string;
  questionText: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
  sourceName: string;
  sourceUrl: string;
  eventDate: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  displayOrder: number;
  status: 'staging' | 'published' | 'archived';
}

const emptyForm = (date: string): ItemForm => ({
  topicKey: FALLBACK_CURRENT_AFFAIRS_TOPICS[0].key,
  headline: '',
  note: '',
  questionText: '',
  options: ['', '', '', ''],
  correctAnswer: 0,
  explanation: '',
  sourceName: '',
  sourceUrl: '',
  eventDate: shiftDate(date, -1),
  difficulty: 'Medium',
  displayOrder: 0,
  status: 'staging',
});

async function readJson(response: Response) {
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.status !== 'success') {
    throw new Error(json?.message || `Request failed (${response.status})`);
  }
  return json.data;
}

export const CurrentAffairsManager: React.FC<CurrentAffairsManagerProps> = ({ token }) => {
  const today = useMemo(() => getTodayInIndia(), []);
  const [selectedDate, setSelectedDate] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [topics, setTopics] = useState<CurrentAffairsTopic[]>(FALLBACK_CURRENT_AFFAIRS_TOPICS);
  const [days, setDays] = useState<CurrentAffairsDay[]>([]);
  const [day, setDay] = useState<CurrentAffairsDay | null>(null);
  const [items, setItems] = useState<CurrentAffairsItem[]>([]);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [form, setForm] = useState<ItemForm>(() => emptyForm(today));
  const [editingId, setEditingId] = useState<number | null>(null);
  const [bulkJson, setBulkJson] = useState('');
  const [bulkPublish, setBulkPublish] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const headers = useCallback(
    () => ({
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token]
  );

  const loadOverview = useCallback(
    async (monthToLoad: string) => {
      const data = await readJson(
        await apiFetch(`/api/admin/current-affairs/overview?month=${encodeURIComponent(monthToLoad)}`, {
          headers: headers(),
        })
      );
      setTopics(data.topics || FALLBACK_CURRENT_AFFAIRS_TOPICS);
      setDays(data.days || []);
      return data;
    },
    [headers]
  );

  const loadDay = useCallback(
    async (date: string) => {
      const data = await readJson(
        await apiFetch(`/api/admin/current-affairs/days/${date}`, { headers: headers() })
      );
      setTopics(data.topics || FALLBACK_CURRENT_AFFAIRS_TOPICS);
      setDay(data.day);
      setItems(data.items || []);
      setTitle(data.day?.title || '');
      setSummary(data.day?.summary || '');
      setForm((current) => ({ ...current, eventDate: current.eventDate || date }));
      return data;
    },
    [headers]
  );

  const refresh = useCallback(
    async (date = selectedDate, monthToLoad = month) => {
      setLoading(true);
      try {
        await Promise.all([loadOverview(monthToLoad), loadDay(date)]);
      } catch (error: any) {
        setMessage({ type: 'error', text: error.message || 'Failed to load Current Affairs.' });
      } finally {
        setLoading(false);
      }
    },
    [loadDay, loadOverview, month, selectedDate]
  );

  useEffect(() => {
    void refresh(today, today.slice(0, 7));
    // Initial load only; date/month changes load explicitly below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectDate = async (date: string) => {
    if (!date) return;
    setSelectedDate(date);
    setMonth(date.slice(0, 7));
    setEditingId(null);
    setForm(emptyForm(date));
    await refresh(date, date.slice(0, 7));
  };

  const copyPreviousDay = async (publishNow = false, scheduleSixAm = false) => {
    setSaving(true);
    setMessage(null);
    const previousDate = shiftDate(selectedDate, -1);
    const publishAt = scheduleSixAm ? `${selectedDate}T06:00:00+05:30` : undefined;
    try {
      const data = await readJson(
        await apiFetch(`/api/admin/current-affairs/days/${selectedDate}/copy-previous`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            sourceDate: previousDate,
            publish: publishNow,
            publishAt,
          }),
        })
      );
      setDay(data.day);
      setItems(data.items || []);
      setTitle(data.day?.title || '');
      setSummary(data.day?.summary || '');
      await loadOverview(month);
      setMessage({
        type: 'success',
        text: publishNow
          ? `Copied ${data.total} item(s) from ${formatCurrentAffairsDate(previousDate)} and published for ${formatCurrentAffairsDate(selectedDate)}${scheduleSixAm ? ' (6:00 AM IST)' : ''}.`
          : `Copied ${data.total} item(s) from ${formatCurrentAffairsDate(previousDate)} into ${formatCurrentAffairsDate(selectedDate)}.`,
      });
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message || 'Failed to copy previous day update.' });
    } finally {
      setSaving(false);
    }
  };

  const saveDayMeta = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const data = await readJson(
        await apiFetch(`/api/admin/current-affairs/days/${selectedDate}`, {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({ title, summary }),
        })
      );
      setDay(data.day);
      setItems(data.items || []);
      await loadOverview(month);
      setMessage({ type: 'success', text: `${formatCurrentAffairsDate(selectedDate)} details saved.` });
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const setPublished = async (publish: boolean, publishAt: string | null = null) => {
    setSaving(true);
    setMessage(null);
    try {
      const data = await readJson(
        await apiFetch(`/api/admin/current-affairs/days/${selectedDate}/${publish ? 'publish' : 'unpublish'}`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ publishAt }),
        })
      );
      setDay(data.day);
      setItems(data.items || []);
      await loadOverview(month);
      setMessage({
        type: 'success',
        text: publish
          ? `${formatCurrentAffairsDate(selectedDate)} Current Affairs ${publishAt ? 'scheduled for 6:00 AM IST' : 'published to students'}.`
          : `${formatCurrentAffairsDate(selectedDate)} moved back to staging.`,
      });
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const submitItem = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const payload = { ...form, displayOrder: form.displayOrder || items.length + 1 };
      if (editingId) {
        await readJson(
          await apiFetch(`/api/admin/current-affairs/items/${editingId}`, {
            method: 'PUT',
            headers: headers(),
            body: JSON.stringify(payload),
          })
        );
      } else {
        await readJson(
          await apiFetch(`/api/admin/current-affairs/days/${selectedDate}/items`, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(payload),
          })
        );
      }
      setEditingId(null);
      setForm(emptyForm(selectedDate));
      await refresh(selectedDate, month);
      setMessage({ type: 'success', text: editingId ? 'Current Affairs item updated.' : 'Current Affairs item added.' });
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const editItem = (item: CurrentAffairsItem) => {
    setEditingId(item.id);
    setForm({
      topicKey: item.topicKey,
      headline: item.headline,
      note: item.note,
      questionText: item.questionText,
      options: [...item.options],
      correctAnswer: item.correctAnswer,
      explanation: item.explanation,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      eventDate: item.eventDate || selectedDate,
      difficulty: item.difficulty,
      displayOrder: item.displayOrder,
      status: item.status,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const deleteItem = async (item: CurrentAffairsItem) => {
    if (!window.confirm(`Delete “${item.headline}”?`)) return;
    setSaving(true);
    try {
      await readJson(
        await apiFetch(`/api/admin/current-affairs/items/${item.id}`, {
          method: 'DELETE',
          headers: headers(),
        })
      );
      await refresh(selectedDate, month);
      setMessage({ type: 'success', text: 'Current Affairs item deleted.' });
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const importBulk = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const parsed = JSON.parse(bulkJson);
      const importItems = Array.isArray(parsed) ? parsed : parsed.items;
      if (!Array.isArray(importItems)) throw new Error('JSON must be an array or an object with an items array.');
      const data = await readJson(
        await apiFetch(`/api/admin/current-affairs/days/${selectedDate}/import`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ items: importItems, publish: bulkPublish, title, summary }),
        })
      );
      setDay(data.day);
      setItems(data.items || []);
      await loadOverview(month);
      setMessage({
        type: 'success',
        text: `Imported ${data.total} items (${data.inserted} new, ${data.updated} updated) for ${formatCurrentAffairsDate(selectedDate)}.`,
      });
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message || 'Invalid JSON.' });
    } finally {
      setSaving(false);
    }
  };

  const onBulkFile = async (file?: File) => {
    if (!file) return;
    setBulkJson(await file.text());
  };

  const coverage = useMemo(() => {
    const counts = new Map<string, number>();
    items.forEach((item) => counts.set(item.topicKey, (counts.get(item.topicKey) || 0) + 1));
    return counts;
  }, [items]);

  return (
    <section className="ca-admin">
      <div className="ca-admin-toolbar">
        <div>
          <span className="ca-admin-kicker"><Newspaper size={15} /> Date-wise archive · D-1 Update Model</span>
          <h2>{formatCurrentAffairsDate(selectedDate)}</h2>
          <p>
            Edition <strong>{formatCurrentAffairsDate(selectedDate)}</strong> carries previous day’s
            (<strong>{formatCurrentAffairsDate(shiftDate(selectedDate, -1))}</strong>) update.
            Tomorrow gets a new date set; previous dates stay in the archive.
          </p>
        </div>
        <div className="ca-admin-date-controls">
          <button type="button" onClick={() => void selectDate(shiftDate(selectedDate, -1))} aria-label="Previous date">
            <ChevronLeft size={18} />
          </button>
          <input type="date" value={selectedDate} onChange={(event) => void selectDate(event.target.value)} />
          <button type="button" onClick={() => void selectDate(shiftDate(selectedDate, 1))} aria-label="Next date">
            <ChevronRight size={18} />
          </button>
          <button type="button" className="ca-admin-today-btn" onClick={() => void selectDate(today)}>
            Today
          </button>
          <button
            type="button"
            onClick={() => void copyPreviousDay(true, false)}
            disabled={saving}
            title={`Upload ${formatCurrentAffairsDate(shiftDate(selectedDate, -1))} update into ${formatCurrentAffairsDate(selectedDate)}`}
          >
            <Upload size={16} /> Upload {shiftDate(selectedDate, -1).slice(8)}→{selectedDate.slice(8)} (D-1)
          </button>
          <button type="button" onClick={() => void refresh()} aria-label="Refresh">
            <RefreshCw size={17} className={loading ? 'ca-spin' : ''} />
          </button>
        </div>
      </div>

      {message && (
        <div className={`ca-admin-message ${message.type}`}>
          {message.type === 'success' ? <CheckCircle2 size={17} /> : <X size={17} />}
          <span>{message.text}</span>
        </div>
      )}

      <div className="ca-admin-summary-grid">
        <div className="ca-admin-card">
          <span>Selected date status</span>
          <strong>{day?.status || 'staging'}</strong>
          <small>{items.length} items · {items.filter((item) => item.status === 'published').length} published</small>
        </div>
        <div className="ca-admin-card">
          <span>Daily TNPSC target</span>
          <strong>15 facts + MCQs</strong>
          <small>TN, polity, economy, science, environment and cross-cutting topics</small>
        </div>
        <div className="ca-admin-card">
          <span>Student access</span>
          <strong>Today + last 7 days free</strong>
          <small>Older archive is included with MCQ Practice / Test Batch</small>
        </div>
      </div>

      <div className="ca-admin-layout">
        <div className="ca-admin-main">
          <div className="ca-admin-panel">
            <div className="ca-admin-panel-head">
              <h3><CalendarDays size={18} /> Day details</h3>
              <div className="ca-admin-actions">
                <button type="button" onClick={() => void saveDayMeta()} disabled={saving}>
                  <Save size={16} /> Save
                </button>
                {day?.status === 'published' ? (
                  <button type="button" onClick={() => void setPublished(false)} disabled={saving}>Unpublish</button>
                ) : (
                  <>
                    <button type="button" onClick={() => void setPublished(true, `${selectedDate}T06:00:00+05:30`)} disabled={saving || items.length === 0}>
                      Schedule 6:00 AM IST
                    </button>
                    <button type="button" className="primary" onClick={() => void setPublished(true)} disabled={saving || items.length === 0}>
                      Publish date
                    </button>
                  </>
                )}
              </div>
            </div>
            <label>
              Title
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label>
              Short summary
              <textarea value={summary} onChange={(event) => setSummary(event.target.value)} rows={2} />
            </label>
          </div>

          <form className="ca-admin-panel" onSubmit={submitItem}>
            <div className="ca-admin-panel-head">
              <h3>{editingId ? <Pencil size={18} /> : <Plus size={18} />} {editingId ? 'Edit item' : 'Add Current Affairs item'}</h3>
              {editingId && (
                <button type="button" onClick={() => { setEditingId(null); setForm(emptyForm(selectedDate)); }}>
                  Cancel edit
                </button>
              )}
            </div>

            <div className="ca-admin-form-grid">
              <label>
                TNPSC topic
                <select value={form.topicKey} onChange={(event) => setForm({ ...form, topicKey: event.target.value })}>
                  {topics.map((topic) => (
                    <option key={topic.key} value={topic.key}>
                      {topic.label}{topic.unitNumber ? ` · Unit ${topic.unitNumber}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Event date
                <input type="date" value={form.eventDate} onChange={(event) => setForm({ ...form, eventDate: event.target.value })} />
              </label>
              <label className="wide">
                Headline
                <input required value={form.headline} onChange={(event) => setForm({ ...form, headline: event.target.value })} />
              </label>
              <label className="wide">
                Short note / fact
                <textarea required rows={3} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
              </label>
              <label className="wide">
                MCQ question
                <textarea required rows={2} value={form.questionText} onChange={(event) => setForm({ ...form, questionText: event.target.value })} />
              </label>
              {form.options.map((option, index) => (
                <label key={index}>
                  Option {String.fromCharCode(65 + index)}
                  <input
                    required
                    value={option}
                    onChange={(event) => {
                      const options = [...form.options];
                      options[index] = event.target.value;
                      setForm({ ...form, options });
                    }}
                  />
                </label>
              ))}
              <label>
                Correct answer
                <select value={form.correctAnswer} onChange={(event) => setForm({ ...form, correctAnswer: Number(event.target.value) })}>
                  {[0, 1, 2, 3].map((index) => <option key={index} value={index}>{String.fromCharCode(65 + index)}</option>)}
                </select>
              </label>
              <label>
                Difficulty
                <select value={form.difficulty} onChange={(event) => setForm({ ...form, difficulty: event.target.value as ItemForm['difficulty'] })}>
                  <option>Easy</option><option>Medium</option><option>Hard</option>
                </select>
              </label>
              <label className="wide">
                Explanation
                <textarea required rows={3} value={form.explanation} onChange={(event) => setForm({ ...form, explanation: event.target.value })} />
              </label>
              <label>
                Source name
                <input required placeholder="PIB / TN Government / ISRO" value={form.sourceName} onChange={(event) => setForm({ ...form, sourceName: event.target.value })} />
              </label>
              <label>
                Source URL
                <input required type="url" placeholder="https://…" value={form.sourceUrl} onChange={(event) => setForm({ ...form, sourceUrl: event.target.value })} />
              </label>
              <label>
                Item status
                <select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value as ItemForm['status'] })}>
                  <option value="staging">Staging</option>
                  <option value="published">Published</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
              <label>
                Display order
                <input type="number" value={form.displayOrder} onChange={(event) => setForm({ ...form, displayOrder: Number(event.target.value) })} />
              </label>
            </div>
            <button type="submit" className="ca-admin-submit" disabled={saving}>
              {editingId ? 'Update item' : 'Add item to this date'}
            </button>
          </form>

          <div className="ca-admin-panel">
            <div className="ca-admin-panel-head">
              <h3><FileJson size={18} /> Bulk JSON import</h3>
              <button type="button" onClick={() => fileInputRef.current?.click()}>
                <Upload size={16} /> Choose JSON file
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(event) => void onBulkFile(event.target.files?.[0])}
              />
            </div>
            <p className="ca-admin-help">
              Paste an array of items with topicKey, headline, note, questionText, options,
              correctAnswer, explanation, sourceName and sourceUrl. Re-importing the same
              headline/question updates it instead of duplicating it.
            </p>
            <textarea
              className="ca-admin-json"
              rows={9}
              value={bulkJson}
              onChange={(event) => setBulkJson(event.target.value)}
              placeholder='[{"topicKey":"tamil-nadu-government-schemes","headline":"…","note":"…","questionText":"…","options":["…","…","…","…"],"correctAnswer":0,"explanation":"…","sourceName":"TN Government","sourceUrl":"https://…"}]'
            />
            <div className="ca-admin-bulk-actions">
              <label className="ca-admin-check">
                <input type="checkbox" checked={bulkPublish} onChange={(event) => setBulkPublish(event.target.checked)} />
                Publish this date after import
              </label>
              <button type="button" className="primary" onClick={() => void importBulk()} disabled={saving || !bulkJson.trim()}>
                Import to {formatCurrentAffairsDate(selectedDate)}
              </button>
            </div>
          </div>
        </div>

        <aside className="ca-admin-side">
          <div className="ca-admin-panel">
            <h3>TNPSC topic coverage</h3>
            <div className="ca-topic-coverage">
              {topics.map((topic) => (
                <div key={topic.key}>
                  <span>{topic.label}</span>
                  <strong>{coverage.get(topic.key) || 0}{topic.dailyTarget ? ` / ${topic.dailyTarget}` : ''}</strong>
                </div>
              ))}
            </div>
          </div>

          <div className="ca-admin-panel">
            <div className="ca-admin-panel-head">
              <h3>Archive</h3>
              <input
                type="month"
                value={month}
                onChange={(event) => {
                  setMonth(event.target.value);
                  void loadOverview(event.target.value).catch((error) => setMessage({ type: 'error', text: error.message }));
                }}
              />
            </div>
            <div className="ca-archive-list">
              {days.length === 0 && <p>No date sets stored for this month yet.</p>}
              {days.map((archiveDay) => (
                <button
                  type="button"
                  key={archiveDay.id}
                  className={archiveDay.date === selectedDate ? 'active' : ''}
                  onClick={() => void selectDate(archiveDay.date)}
                >
                  <span>{formatCurrentAffairsDate(archiveDay.date)}</span>
                  <small>{archiveDay.status} · {archiveDay.itemCount} items</small>
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>

      <div className="ca-admin-panel">
        <h3>Items stored for {formatCurrentAffairsDate(selectedDate)} ({items.length})</h3>
        {loading ? (
          <p>Loading Current Affairs…</p>
        ) : items.length === 0 ? (
          <p>No items yet. Add manually or bulk-import the daily JSON set.</p>
        ) : (
          <div className="ca-admin-items">
            {items.map((item, index) => (
              <article key={item.id}>
                <div>
                  <span>{index + 1}. {item.topicLabel}</span>
                  <strong>{item.headline}</strong>
                  <p>{item.questionText}</p>
                  <small>
                    Answer {String.fromCharCode(65 + item.correctAnswer)} · {item.status} · {item.sourceName}
                  </small>
                </div>
                <div className="ca-admin-item-actions">
                  <a href={item.sourceUrl} target="_blank" rel="noreferrer" aria-label="Open source"><ExternalLink size={16} /></a>
                  <button type="button" onClick={() => editItem(item)} aria-label="Edit item"><Pencil size={16} /></button>
                  <button type="button" onClick={() => void deleteItem(item)} aria-label="Delete item"><Trash2 size={16} /></button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
