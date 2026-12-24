import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

type Series = { name: string; color: string; values: Array<number | null> };

function extent(series: Series[]): [number, number] {
  const vals: number[] = [];
  for (const s of series) for (const v of s.values) if (typeof v === "number" && Number.isFinite(v)) vals.push(v);
  if (!vals.length) return [0, 1];
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12;
  return [lo - pad, hi + pad];
}

export function Sparkline({
  values, tone = "green", height = 38, ariaLabel,
}: { values: Array<number | null>; tone?: "green" | "blue" | "amber" | "red" | "violet"; height?: number; ariaLabel?: string }) {
  const id = useId();
  const nums = values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null));
  const valid = nums.filter((v): v is number => v !== null);
  if (valid.length < 2) {
    return <div className="sparkline sparkline-empty" style={{ height }} aria-label={ariaLabel ?? "Not enough data"}><span>No trend yet</span></div>;
  }
  const w = 140, h = 40;
  const lo = Math.min(...valid), hi = Math.max(...valid);
  const span = hi - lo || 1;
  const pts = nums.map((v, i) => {
    if (v === null) return null;
    const x = (i / (nums.length - 1)) * (w - 4) + 2;
    const y = h - 4 - ((v - lo) / span) * (h - 10);
    return [x, y] as const;
  }).filter((p): p is readonly [number, number] => p !== null);
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const area = `${line} L${pts[pts.length - 1][0].toFixed(1)},${h} L${pts[0][0].toFixed(1)},${h} Z`;
  return (
    <div className={`sparkline sparkline-${tone}`} style={{ height }} role="img" aria-label={ariaLabel ?? `${tone} trend sparkline`}>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true">
        <defs>
          <linearGradient id={`sp-${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#sp-${id})`} stroke="none" />
        <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

export function AreaChart({
  series, labels, height = 240, unit = "", formatValue, ariaLabel, yDomain, showLegend = true,
}: {
  series: Series[];
  labels: string[];
  height?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  ariaLabel?: string;
  yDomain?: [number, number];
  showLegend?: boolean;
}) {
  const id = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const W = 720, H = 260;
  const pad = { left: 44, right: 16, top: 16, bottom: 30 };
  const n = Math.max(labels.length, ...series.map((s) => s.values.length), 0);
  const [lo, hi] = useMemo(() => {
    if (yDomain) return yDomain;
    if (!series.length) return [0, 1];
    return extent(series);
  }, [series, yDomain]);
  const fmt = (v: number) => (formatValue ? formatValue(v) : `${Math.round(v * 10) / 10}${unit}`);
  const xAt = (i: number) => pad.left + (n <= 1 ? 0 : (i / (n - 1)) * (W - pad.left - pad.right));
  const yAt = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * (H - pad.top - pad.bottom);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + f * (hi - lo));
  const gridYs = [0, 0.25, 0.5, 0.75, 1].map((f) => pad.top + f * (H - pad.top - pad.bottom));
  const xTickIdx = n <= 1 ? [0] : Array.from(new Set([0, Math.floor((n - 1) * 0.25), Math.floor((n - 1) * 0.5), Math.floor((n - 1) * 0.75), n - 1]));

  const indexFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = wrapRef.current;
    if (!el || n < 2) return 0;
    const rect = el.getBoundingClientRect();
    const rel = (e.clientX - rect.left) / rect.width;
    const inner = Math.min(1, Math.max(0, (rel - pad.left / W) / (1 - (pad.left + pad.right) / W)));
    return Math.round(inner * (n - 1));
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!n) return;
    if (e.key === "ArrowRight") { e.preventDefault(); setActive((i) => Math.min(n - 1, (i ?? -1) + 1)); }
    if (e.key === "ArrowLeft") { e.preventDefault(); setActive((i) => Math.max(0, (i ?? n) - 1)); }
    if (e.key === "Home") { e.preventDefault(); setActive(0); }
    if (e.key === "End") { e.preventDefault(); setActive(n - 1); }
    if (e.key === "Escape") setActive(null);
  };

  const hasData = series.some((s) => s.values.some((v) => typeof v === "number" && Number.isFinite(v)));
  if (!hasData) {
    return <div className="chart-empty" style={{ height }} role="img" aria-label={ariaLabel ?? "No chart data"}><span>No validated readings in this window</span></div>;
  }

  const tipLeft = active === null ? 0 : Math.min(82, Math.max(4, (xAt(active) / W) * 100 - 12));

  return (
    <div className="chart-block">
      {showLegend && series.length > 0 && (
        <div className="chart-legend" aria-hidden="true">
          {series.map((s) => (
            <span key={s.name} className="legend-item"><i style={{ background: s.color }} />{s.name}</span>
          ))}
        </div>
      )}
      <div
        ref={wrapRef}
        className="chart-canvas"
        style={{ height }}
        tabIndex={0}
        role="img"
        aria-label={ariaLabel ?? `Line chart of ${series.map((s) => s.name).join(", ")}`}
        onPointerMove={(e) => setActive(indexFromPointer(e))}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true">
          <defs>
            {series.map((s, si) => (
              <linearGradient key={si} id={`area-${id}-${si}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={series.length > 1 ? 0.2 : 0.3} />
                <stop offset="100%" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          {gridYs.map((y, i) => (
            <g key={i}>
              <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} className="chart-grid-line" />
              <text x={pad.left - 8} y={y + 3.5} textAnchor="end" className="chart-axis-text">{fmt(ticks[ticks.length - 1 - i])}</text>
            </g>
          ))}
          {xTickIdx.map((idx) => (
            <text key={idx} x={xAt(idx)} y={H - 8} textAnchor={idx === 0 ? "start" : idx === n - 1 ? "end" : "middle"} className="chart-axis-text">
              {labels[idx] ?? ""}
            </text>
          ))}
          {series.map((s, si) => {
            // Split into contiguous runs so missing readings render as honest gaps
            // instead of being bridged by a misleading straight line.
            const segments: Array<Array<{ i: number; v: number }>> = [];
            let current: Array<{ i: number; v: number }> = [];
            s.values.forEach((v, i) => {
              if (typeof v === "number" && Number.isFinite(v)) current.push({ i, v });
              else if (current.length) { segments.push(current); current = []; }
            });
            if (current.length) segments.push(current);
            const lastSeg = segments[segments.length - 1];
            const last = lastSeg?.[lastSeg.length - 1];
            return (
              <g key={s.name}>
                {segments.map((seg, segIdx) => {
                  const line = seg.map((pt, i) => `${i === 0 ? "M" : "L"}${xAt(pt.i).toFixed(1)},${yAt(pt.v).toFixed(1)}`).join(" ");
                  const area = seg.length > 1
                    ? `${line} L${xAt(seg[seg.length - 1].i).toFixed(1)},${H - pad.bottom} L${xAt(seg[0].i).toFixed(1)},${H - pad.bottom} Z`
                    : "";
                  return (
                    <g key={segIdx}>
                      {si === 0 && area && <path d={area} fill={`url(#area-${id}-${si})`} />}
                      <path d={line} fill="none" stroke={s.color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                    </g>
                  );
                })}
                {last && (
                  <circle cx={xAt(last.i)} cy={yAt(last.v)} r="3.5" fill={s.color} stroke="var(--surface-solid)" strokeWidth="1.5" />
                )}
              </g>
            );
          })}
          {active !== null && (
            <line x1={xAt(active)} x2={xAt(active)} y1={pad.top} y2={H - pad.bottom} className="chart-cursor" />
          )}
          {active !== null && series.map((s) => {
            const v = s.values[active];
            if (typeof v !== "number" || !Number.isFinite(v)) return null;
            return <circle key={s.name} cx={xAt(active)} cy={yAt(v)} r="4.5" fill={s.color} stroke="var(--surface-solid)" strokeWidth="2" />;
          })}
        </svg>
        {active !== null && (
          <div className="chart-tooltip" style={{ left: `${tipLeft}%` }} role="status">
            <span className="chart-tooltip-label">{labels[active] ?? `Point ${active + 1}`}</span>
            {series.map((s) => (
              <span key={s.name} className="chart-tooltip-row">
                <i style={{ background: s.color }} />
                {s.name}
                <b>{typeof s.values[active] === "number" ? fmt(s.values[active] as number) : "—"}</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function BarChart({
  items, height = 220, formatValue, ariaLabel,
}: {
  items: Array<{ label: string; value: number; color?: string }>;
  height?: number;
  formatValue?: (v: number) => string;
  ariaLabel?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const fmt = formatValue ?? ((v: number) => String(Math.round(v * 10) / 10));
  if (!items.length || items.every((i) => i.value === 0)) {
    return <div className="chart-empty" style={{ height }} role="img" aria-label={ariaLabel ?? "No bar chart data"}><span>No data to plot yet</span></div>;
  }
  return (
    <div className="bar-chart" style={{ height }} role="img" aria-label={ariaLabel ?? `Bar chart: ${items.map((i) => `${i.label} ${fmt(i.value)}`).join(", ")}`}>
      {items.map((item) => (
        <div className="bar-col" key={item.label}>
          <span className="bar-value">{fmt(item.value)}</span>
          <div className="bar-track">
            <div className="bar-fill" style={{ height: `${Math.max(2, (item.value / max) * 100)}%`, background: item.color || "var(--accent)" }} />
          </div>
          <span className="bar-label">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

export function DonutChart({
  segments, size = 168, thickness = 16, centerValue, centerLabel, ariaLabel,
}: {
  segments: Array<{ label: string; value: number; color: string }>;
  size?: number;
  thickness?: number;
  centerValue?: string;
  centerLabel?: string;
  ariaLabel?: string;
}) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="donut-wrap" role="img" aria-label={ariaLabel ?? `${centerLabel ?? "Distribution"}: ${segments.map((s) => `${s.label} ${s.value}`).join(", ")}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--chart-track)" strokeWidth={thickness} />
        {total > 0 && segments.map((s) => {
          const frac = Math.max(0, s.value) / total;
          const len = frac * c;
          const dash = `${Math.max(0, len - 2)} ${c - Math.max(0, len - 2)}`;
          const el = (
            <circle
              key={s.label}
              cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={thickness}
              strokeDasharray={dash} strokeDashoffset={-offset} strokeLinecap="round"
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          );
          offset += len;
          return el;
        })}
      </svg>
      <div className="donut-center">
        <strong>{centerValue ?? total}</strong>
        {centerLabel && <span>{centerLabel}</span>}
      </div>
    </div>
  );
}

export function RadialGauge({
  value, max = 100, min = 0, label, displayValue, tone = "green", size = 132, thickness = 11,
}: {
  value: number | null | undefined; max?: number; min?: number; label?: string; displayValue?: string;
  tone?: "green" | "blue" | "amber" | "red" | "violet"; size?: number; thickness?: number;
}) {
  const v = typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : null;
  const r = (size - thickness) / 2;
  const c = Math.PI * r * 1.5; // 270deg arc
  const frac = v === null ? 0 : (v - min) / (max - min || 1);
  return (
    <div className={`gauge gauge-${tone}`} role="img" aria-label={`${label ?? "Gauge"}: ${v === null ? "no data" : displayValue ?? v}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--chart-track)" strokeWidth={thickness}
          strokeLinecap="round" strokeDasharray={`${c} ${2 * Math.PI * r}`} transform={`rotate(135 ${size / 2} ${size / 2})`}
        />
        {v !== null && (
          <circle
            cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={thickness}
            strokeLinecap="round" strokeDasharray={`${c * frac} ${2 * Math.PI * r}`} transform={`rotate(135 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <div className="gauge-center">
        <strong>{v === null ? "—" : displayValue ?? `${Math.round(v)}`}</strong>
        {label && <span>{label}</span>}
      </div>
    </div>
  );
}

export function MiniBars({ values, tone = "green" }: { values: number[]; tone?: "green" | "blue" | "amber" | "red" }) {
  if (!values.length) return <span className="muted">—</span>;
  const max = Math.max(1, ...values.map((v) => Math.abs(v)));
  return (
    <span className={`mini-bars mini-bars-${tone}`} aria-hidden="true">
      {values.map((v, i) => <i key={i} style={{ height: `${Math.max(8, (Math.abs(v) / max) * 100)}%` }} />)}
    </span>
  );
}
