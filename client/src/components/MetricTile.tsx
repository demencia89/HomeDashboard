import { createContext, useContext, useEffect, useState } from 'react';
import type { SystemMetrics } from '../types';

export const ShowMetricTrends = createContext(false);

export function MetricTile({ label, value, detail, progress, accent, sample }: { sample?: SystemMetrics; label: string; value: string; detail?: string; progress: number; accent: string }) {
  const clampedProgress = Math.max(0, Math.min(100, Math.round(progress)));

  return (
    <div className={`metric-tile ${accent}`} data-high={clampedProgress >= 90 || undefined}>
      <GaugeArc progress={clampedProgress} sample={sample} size="large">
        <strong className="metric-value">{value}</strong>
      </GaugeArc>
      <span className="metric-label">{label}</span>
      {detail && <small className="metric-detail">{detail}</small>}
    </div>
  );
}

function GaugeArc({ children, progress, size, sample }: {
  children: React.ReactNode;
  progress: number;
  size: 'large';
  sample?: SystemMetrics;
}) {
  const showTrends = useContext(ShowMetricTrends);
  const clampedProgress = Math.max(0, Math.min(100, Math.round(progress)));

  return (
    <span className={`gauge-arc ${size}`} style={{ '--gauge-progress': clampedProgress } as React.CSSProperties}>
      <svg viewBox="0 0 160 94" aria-hidden="true">
        <path className="gauge-track" d="M 27 80 A 53 53 0 0 1 133 80" pathLength="100" />
        <path className="gauge-fill" d="M 27 80 A 53 53 0 0 1 133 80" pathLength="100" />
      </svg>
      {showTrends && sample?.online && <MetricTrend sample={sample} percent={clampedProgress} />}
      <span className="gauge-center">{children}</span>
    </span>
  );
}

function MetricTrend({ sample, percent }: { sample: SystemMetrics; percent: number }) {
  const [history, setHistory] = useState<number[]>([]);
  useEffect(() => {
    setHistory(values => [...values.slice(-19), percent]);
  }, [sample, percent]);
  // A steady reading would draw a horizontal rule beneath the value.
  const low = Math.min(...history);
  const range = Math.max(...history) - low;
  if (history.length < 5 || range < 4) return null;
  const points = history.map((value, index) => `${index * 100 / (history.length - 1)},${92 - 84 * (value - low) / range}`).join(' ');
  return (
    <svg className="glass-trend" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
