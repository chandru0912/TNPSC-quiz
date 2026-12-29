import React from 'react';
import { BarChart3 } from 'lucide-react';
import './SourceComparisonBoxes.css';

export const SOURCE_ORDER = [
  'mcq_practice',
  'mock_test',
  'current_affairs',
  'previous_year_paper',
  'test_batch',
] as const;

export type CanonicalSourceKey = (typeof SOURCE_ORDER)[number];
export type SourceComparisonKey = 'samacheer' | 'mock_test' | 'current_affairs' | 'pyq' | 'test_batch';

export interface CanonicalSourceMeta {
  key: CanonicalSourceKey;
  backendKey: SourceComparisonKey;
  apiFilterKey: 'mcq_practice' | 'mock_test' | 'current_affairs' | 'previous_paper' | 'test_batch';
  label: string;
}

export const SOURCE_META_MAP: Record<CanonicalSourceKey, CanonicalSourceMeta> = {
  mcq_practice: {
    key: 'mcq_practice',
    backendKey: 'samacheer',
    apiFilterKey: 'mcq_practice',
    label: 'MCQ Practice',
  },
  mock_test: {
    key: 'mock_test',
    backendKey: 'mock_test',
    apiFilterKey: 'mock_test',
    label: 'Mock Test',
  },
  current_affairs: {
    key: 'current_affairs',
    backendKey: 'current_affairs',
    apiFilterKey: 'current_affairs',
    label: 'Current Affairs',
  },
  previous_year_paper: {
    key: 'previous_year_paper',
    backendKey: 'pyq',
    apiFilterKey: 'previous_paper',
    label: 'Previous Year Paper',
  },
  test_batch: {
    key: 'test_batch',
    backendKey: 'test_batch',
    apiFilterKey: 'test_batch',
    label: 'Test Batch',
  },
};

export function getCanonicalKeyFromBackend(backendKey: 'all' | SourceComparisonKey): 'all' | CanonicalSourceKey {
  if (backendKey === 'all') return 'all';
  const match = SOURCE_ORDER.find((key) => SOURCE_META_MAP[key].backendKey === backendKey);
  return match ?? 'all';
}

export interface SourceComparisonBoxData {
  sourceType: SourceComparisonKey;
  label: string;
  shortLabel?: string;
  testsCount?: number;
  totalAttempts: number;
  overallPercentage?: number;
  firstAttemptScore?: number | null;
  bestAttemptScore?: number | null;
  lastAttemptScore?: number | null;
  avgMarksObtained?: number;
  avgMaxMarks?: number;
  firstAttemptAverage?: number;
  bestAttemptAverage?: number;
  latestAttemptAverage?: number;
  averagePercentage?: number;
  bestPercentage?: number;
  latestPercentage?: number;
  accuracy?: number;
  improvement?: number;
  isOverlapping?: boolean;
  overlapCount?: number;
}

export function toSafeNumeric(value: unknown, decimals = 1): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(num * factor) / factor;
}

export const FIVE_DEFAULT_SOURCE_BOXES: SourceComparisonBoxData[] = SOURCE_ORDER.map((key) => {
  const meta = SOURCE_META_MAP[key];
  return {
    sourceType: meta.backendKey,
    label: meta.label,
    shortLabel: meta.label,
    testsCount: 0,
    totalAttempts: 0,
    overallPercentage: 0,
    firstAttemptScore: 0,
    bestAttemptScore: 0,
    lastAttemptScore: 0,
    avgMarksObtained: 0,
    avgMaxMarks: 0,
  };
});

export function normalizeFiveSourceBoxes(rows?: SourceComparisonBoxData[] | null): SourceComparisonBoxData[] {
  const byKey = new Map<SourceComparisonKey, SourceComparisonBoxData>();
  if (Array.isArray(rows)) {
    for (const r of rows) {
      if (r?.sourceType) byKey.set(r.sourceType, r);
    }
  }
  return FIVE_DEFAULT_SOURCE_BOXES.map((def) => {
    const found = byKey.get(def.sourceType);
    if (!found) return def;
    return {
      ...def,
      ...found,
      label: def.label,
    };
  });
}

interface SourceComparisonBoxesProps {
  boxes?: SourceComparisonBoxData[] | null;
  activeSource: 'all' | SourceComparisonKey;
  onSelectSource: (sourceType: 'all' | SourceComparisonKey) => void;
  title?: string;
  subtitle?: string;
}

export const SourceComparisonBoxes: React.FC<SourceComparisonBoxesProps> = ({
  boxes,
  activeSource,
  onSelectSource,
  title = 'Source-Wise Average Comparison',
  subtitle = 'First, Best, Last & Overall % across MCQ Practice, Mock Test, Current Affairs, Previous Year Paper, and Test Batch',
}) => {
  const normalized = normalizeFiveSourceBoxes(boxes);
  const hasOverlap = normalized.some((b) => Boolean(b.isOverlapping));

  return (
    <section className="src-boxes-panel glass" aria-label={title}>
      <div className="src-boxes-head">
        <div className="src-boxes-head-left">
          <BarChart3 size={18} style={{ color: '#fbbf24', flexShrink: 0 }} />
          <div>
            <h2 className="src-boxes-title">{title}</h2>
            <p className="src-boxes-sub">{subtitle}</p>
          </div>
        </div>
        {hasOverlap && (
          <span className="src-boxes-overlap-note">
            Test Batch includes plan-covered attempts (counted once in Overall totals)
          </span>
        )}
      </div>

      <div className="src-boxes-grid">
        {normalized.map((box) => {
          const isSelected = activeSource === box.sourceType;
          const attempts = Math.max(0, Math.trunc(toSafeNumeric(box.totalAttempts, 0)));
          const hasAttempts = attempts > 0;
          const overallPct = hasAttempts
            ? toSafeNumeric(box.overallPercentage ?? box.averagePercentage ?? box.latestAttemptAverage, 1)
            : 0;
          const firstPct = hasAttempts
            ? toSafeNumeric(box.firstAttemptScore ?? box.firstAttemptAverage, 1)
            : 0;
          const bestPct = hasAttempts
            ? toSafeNumeric(box.bestAttemptScore ?? box.bestAttemptAverage ?? box.bestPercentage, 1)
            : 0;
          const lastPct = hasAttempts
            ? toSafeNumeric(box.lastAttemptScore ?? box.latestAttemptAverage ?? box.latestPercentage, 1)
            : 0;
          const avgMarks = hasAttempts ? toSafeNumeric(box.avgMarksObtained, 1) : 0;
          const avgMax = hasAttempts ? toSafeNumeric(box.avgMaxMarks, 1) : 0;

          return (
            <button
              key={box.sourceType}
              type="button"
              aria-pressed={isSelected}
              className={`src-box-card ${isSelected ? 'active' : ''}`}
              onClick={() => onSelectSource(isSelected ? 'all' : box.sourceType)}
            >
              <div className="src-box-top">
                <div className="src-box-title-wrap">
                  <span className="src-box-name">{box.label}</span>
                  {box.isOverlapping && (
                    <span
                      className="src-box-overlap-pill"
                      title={`${toSafeNumeric(box.overlapCount, 0)} plan-covered attempt(s)`}
                    >
                      Bundled ({toSafeNumeric(box.overlapCount, 0)})
                    </span>
                  )}
                </div>
                <div className="src-box-overall-wrap">
                  <span className="src-box-overall-lbl">Overall %</span>
                  <span className="src-box-overall-val">{overallPct}%</span>
                </div>
              </div>

              <div className="src-box-bar-bg">
                <div
                  className="src-box-bar-fill"
                  style={{ width: `${Math.min(100, Math.max(0, overallPct))}%` }}
                />
              </div>

              <div className="src-box-metrics-row">
                <div className="src-box-metric">
                  <span className="src-box-metric-lbl">First Attempt</span>
                  <strong className="src-box-metric-val">{firstPct}%</strong>
                </div>
                <div className="src-box-metric">
                  <span className="src-box-metric-lbl">Best Attempt</span>
                  <strong className="src-box-metric-val best">{bestPct}%</strong>
                </div>
                <div className="src-box-metric">
                  <span className="src-box-metric-lbl">Last Attempt</span>
                  <strong className="src-box-metric-val">{lastPct}%</strong>
                </div>
              </div>

              <div className="src-box-footer">
                <span>
                  {attempts} {attempts === 1 ? 'attempt' : 'attempts'}
                </span>
                <span>
                  Avg Marks: {avgMarks} / {avgMax}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};

export default SourceComparisonBoxes;
