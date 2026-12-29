import React from 'react';
import { BarChart3 } from 'lucide-react';
import './SourceComparisonBoxes.css';

export type SourceComparisonKey = 'samacheer' | 'mock_test' | 'current_affairs' | 'pyq' | 'test_batch';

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

export const FIVE_DEFAULT_SOURCE_BOXES: SourceComparisonBoxData[] = [
  {
    sourceType: 'samacheer',
    label: 'MCQ Practice',
    shortLabel: 'MCQ Practice',
    testsCount: 0,
    totalAttempts: 0,
    overallPercentage: 0,
    firstAttemptScore: null,
    bestAttemptScore: null,
    lastAttemptScore: null,
    avgMarksObtained: 0,
    avgMaxMarks: 0,
  },
  {
    sourceType: 'mock_test',
    label: 'Mock Test',
    shortLabel: 'Mock Test',
    testsCount: 0,
    totalAttempts: 0,
    overallPercentage: 0,
    firstAttemptScore: null,
    bestAttemptScore: null,
    lastAttemptScore: null,
    avgMarksObtained: 0,
    avgMaxMarks: 0,
  },
  {
    sourceType: 'current_affairs',
    label: 'Current Affairs',
    shortLabel: 'Current Affairs',
    testsCount: 0,
    totalAttempts: 0,
    overallPercentage: 0,
    firstAttemptScore: null,
    bestAttemptScore: null,
    lastAttemptScore: null,
    avgMarksObtained: 0,
    avgMaxMarks: 0,
  },
  {
    sourceType: 'pyq',
    label: 'Previous Year Paper',
    shortLabel: 'Previous Year',
    testsCount: 0,
    totalAttempts: 0,
    overallPercentage: 0,
    firstAttemptScore: null,
    bestAttemptScore: null,
    lastAttemptScore: null,
    avgMarksObtained: 0,
    avgMaxMarks: 0,
  },
  {
    sourceType: 'test_batch',
    label: 'Test Batch',
    shortLabel: 'Test Batch',
    testsCount: 0,
    totalAttempts: 0,
    overallPercentage: 0,
    firstAttemptScore: null,
    bestAttemptScore: null,
    lastAttemptScore: null,
    avgMarksObtained: 0,
    avgMaxMarks: 0,
  },
];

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
      label: found.label || def.label,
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
          const attempts = Number(box.totalAttempts || 0);
          const hasAttempts = attempts > 0;
          const overallPct = Math.round(
            Number(box.overallPercentage ?? box.averagePercentage ?? box.latestAttemptAverage ?? 0) * 10
          ) / 10;
          const firstVal =
            hasAttempts && box.firstAttemptScore !== undefined && box.firstAttemptScore !== null
              ? `${box.firstAttemptScore}%`
              : hasAttempts && (box.firstAttemptAverage ?? 0) > 0
                ? `${box.firstAttemptAverage}%`
                : '—';
          const bestVal =
            hasAttempts && box.bestAttemptScore !== undefined && box.bestAttemptScore !== null
              ? `${box.bestAttemptScore}%`
              : hasAttempts && (box.bestAttemptAverage ?? box.bestPercentage ?? 0) > 0
                ? `${box.bestAttemptAverage ?? box.bestPercentage}%`
                : '—';
          const lastVal =
            hasAttempts && box.lastAttemptScore !== undefined && box.lastAttemptScore !== null
              ? `${box.lastAttemptScore}%`
              : hasAttempts && (box.latestAttemptAverage ?? box.latestPercentage ?? 0) > 0
                ? `${box.latestAttemptAverage ?? box.latestPercentage}%`
                : '—';
          const avgMarksLabel =
            hasAttempts && (box.avgMaxMarks ?? 0) > 0
              ? `${box.avgMarksObtained ?? 0} / ${box.avgMaxMarks}`
              : '—';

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
                      title={`${box.overlapCount || 0} plan-covered attempt(s)`}
                    >
                      Bundled ({box.overlapCount})
                    </span>
                  )}
                </div>
                <div className="src-box-overall-wrap">
                  <span className="src-box-overall-lbl">Overall</span>
                  <span className="src-box-overall-val">{hasAttempts ? `${overallPct}%` : '0%'}</span>
                </div>
              </div>

              <div className="src-box-bar-bg">
                <div
                  className="src-box-bar-fill"
                  style={{ width: `${hasAttempts ? Math.min(100, Math.max(0, overallPct)) : 0}%` }}
                />
              </div>

              <div className="src-box-metrics-row">
                <div className="src-box-metric">
                  <span className="src-box-metric-lbl">First Attempt</span>
                  <strong className="src-box-metric-val">{firstVal}</strong>
                </div>
                <div className="src-box-metric">
                  <span className="src-box-metric-lbl">Best Attempt</span>
                  <strong className="src-box-metric-val best">{bestVal}</strong>
                </div>
                <div className="src-box-metric">
                  <span className="src-box-metric-lbl">Last Attempt</span>
                  <strong className="src-box-metric-val">{lastVal}</strong>
                </div>
              </div>

              <div className="src-box-footer">
                <span>
                  {attempts} {attempts === 1 ? 'attempt' : 'attempts'}
                </span>
                <span>Avg Marks: {avgMarksLabel}</span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};

export default SourceComparisonBoxes;
