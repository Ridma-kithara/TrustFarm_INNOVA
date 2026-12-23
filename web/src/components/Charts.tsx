import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Point } from "../api";

type Series = {
  key: "soil1" | "soil2" | "temp" | "batt_soc" | "gen_w" | "load_w";
  name: string;
  color: string;
  fill?: boolean;
};

const W = 600;
const H = 220;
const PAD = { left: 42, right: 14, top: 14, bottom: 28 };

function smoothPath(pts: { x: number; y: number }[]) {
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

function TrendChart({
  title,
  subtitle,
  icon,
  data,
  series,
  unit,
  domain,
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  data: (Point & { t: string })[];
  series: Series[];
  unit: string;
  domain?: [number, number];
}) {
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const { points, xLabels, yTicks } = useMemo(() => {
    const all = data.flatMap((p) => series.map((s) => p[s.key])).filter((v) => typeof v === "number" && Number.isFinite(v));
    let lo = domain ? domain[0] : Math.min(...all);
    let hi = domain ? domain[1] : Math.max(...all);
    if (!all.length) {
      lo = 0;
      hi = 1;
    }
    if (!domain) {
      if (hi === lo) {
        hi += 1;
        lo -= 1;
      }
      const pad = (hi - lo) * 0.12;
      lo = Math.max(0, lo - pad);
      hi += pad;
    }
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const n = Math.max(1, data.length - 1);
    const pointsBySeries = series.map((s) =>
      data.map((p, i) => ({
        x: PAD.left + (i / n) * plotW,
        y: PAD.top + (1 - ((p[s.key] - lo) / (hi - lo || 1))) * plotH,
      }))
    );
    const labelCount = Math.min(5, data.length);
    const labels = Array.from({ length: labelCount }, (_, i) => {
      const idx = labelCount === 1 ? 0 : Math.round((i / (labelCount - 1)) * (data.length - 1));
      return { idx, text: data[idx]?.t ?? "" };
    });
    const ticks = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
    return { points: pointsBySeries, xLabels: labels, yTicks: ticks };
  }, [data, series, domain]);

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const n = Math.max(1, data.length - 1);

  return (
    <section className="glass-card chart-card">
      <header className="chart-head">
        <div className="chart-icon">{icon}</div>
        <div>
          <h3>{title}</h3>
          <p>{subtitle}</p>
        </div>
        {series.length > 1 ? (
          <div className="chart-legend">
            {series.map((s) => (
              <span key={s.key}><i style={{ background: s.color }} />{s.name}</span>
            ))}
          </div>
        ) : null}
      </header>

      {data.length === 0 ? (
        <div className="chart-empty">No readings recorded yet. Start a simulator or sensor node to populate this trend.</div>
      ) : (
        <div className="chart-wrap" ref={wrapRef}>
          <svg
            className="trend-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`${title} chart`}
            onMouseLeave={() => setHover(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const x = ((e.clientX - rect.left) / rect.width) * W;
              const idx = Math.round(((x - PAD.left) / plotW) * n);
              setHover(Math.max(0, Math.min(data.length - 1, idx)));
            }}
          >
            <defs>
              {series.map((s, si) =>
                s.fill ? (
                  <linearGradient id={`grad-${uid}-${si}`} key={s.key} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity="0.34" />
                    <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
                  </linearGradient>
                ) : null
              )}
            </defs>

            {yTicks.map((tick, i) => {
              const y = PAD.top + (1 - i / 3) * plotH;
              return (
                <g key={i}>
                  <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray="3 6" />
                  <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="chart-tick">
                    {Math.abs(tick) >= 100 ? tick.toFixed(0) : tick.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {xLabels.map((l, i) => {
              const x = PAD.left + (l.idx / n) * plotW;
              return (
                <text key={i} x={x} y={H - 8} textAnchor={i === 0 ? "start" : i === xLabels.length - 1 ? "end" : "middle"} className="chart-tick">
                  {l.text}
                </text>
              );
            })}

            {series.map((s, si) => {
              const path = smoothPath(points[si]);
              const areaPath = `${path} L ${points[si][points[si].length - 1]?.x ?? PAD.left} ${PAD.top + plotH} L ${points[si][0]?.x ?? PAD.left} ${PAD.top + plotH} Z`;
              return (
                <g key={s.key}>
                  {s.fill ? <path d={areaPath} fill={`url(#grad-${uid}-${si})`} /> : null}
                  <path d={path} fill="none" stroke={s.color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
                </g>
              );
            })}

            {hover !== null && (
              <g>
                <line
                  x1={PAD.left + (hover / n) * plotW}
                  x2={PAD.left + (hover / n) * plotW}
                  y1={PAD.top}
                  y2={PAD.top + plotH}
                  stroke="var(--muted)"
                  strokeOpacity="0.35"
                  strokeDasharray="3 4"
                />
                {series.map((s, si) => {
                  const p = points[si][hover];
                  return p ? <circle key={s.key} cx={p.x} cy={p.y} r={4.5} fill={s.color} stroke="var(--surface-strong)" strokeWidth={2} /> : null;
                })}
              </g>
            )}
          </svg>

          {hover !== null && data[hover] ? (
            <div
              className="chart-tooltip"
              style={{
                left: `${Math.min(82, Math.max(18, ((PAD.left + (hover / n) * plotW) / W) * 100))}%`,
                top: 30,
              }}
            >
              <div className="chart-tooltip-label">{data[hover].t}</div>
              {series.map((s) => (
                <div className="chart-tooltip-row" key={s.key}>
                  <span className="tooltip-dot" style={{ background: s.color }} />
                  <span>{s.name}</span>
                  <b>{Number(data[hover][s.key]).toFixed(1)}{unit}</b>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

export default function Charts({ points }: { points: Point[] }) {
  const data = points.map((p) => ({
    ...p,
    t: new Date(p.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  }));

  return (
    <div className="chart-grid">
      <TrendChart
        title="Soil moisture"
        subtitle="Dual-probe volumetric moisture · last 24 hours"
        icon={<span aria-hidden>💧</span>}
        data={data}
        unit="%"
        domain={[0, 100]}
        series={[
          { key: "soil1", name: "Probe 1", color: "#16a36a" },
          { key: "soil2", name: "Probe 2", color: "#4b8bf5" },
        ]}
      />
      <TrendChart
        title="Microclimate"
        subtitle="Ambient temperature at the root zone"
        icon={<span aria-hidden>🌡️</span>}
        data={data}
        unit="°C"
        series={[{ key: "temp", name: "Temperature", color: "#f59e0b", fill: true }]}
      />
      <TrendChart
        title="Battery state of charge"
        subtitle="Available energy reserve · %"
        icon={<span aria-hidden>🔋</span>}
        data={data}
        unit="%"
        domain={[0, 100]}
        series={[{ key: "batt_soc", name: "State of charge", color: "#16a36a", fill: true }]}
      />
      <TrendChart
        title="Generation vs load"
        subtitle="Instantaneous power balance · watts"
        icon={<span aria-hidden>⚡</span>}
        data={data}
        unit=" W"
        series={[
          { key: "gen_w", name: "Generation", color: "#8b5cf6" },
          { key: "load_w", name: "Load", color: "#64748b" },
        ]}
      />
    </div>
  );
}
