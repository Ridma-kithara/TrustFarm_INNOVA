import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, api, Point, Status, Zone } from "../api";
import Charts from "../components/Charts";
import {
  ActivityIcon,
  AlertIcon,
  BatteryIcon,
  DropletIcon,
  RefreshIcon,
  ThermometerIcon,
  WifiIcon,
  ZapIcon,
} from "../components/Icons";
import TrustBadge, { FlagList } from "../components/TrustBadge";

const LEVEL_COLOR: Record<string, string> = { Green: "#16a36a", Amber: "#e09a00", Red: "#dd4b4b" };

function fmtTime(ts?: string | null) {
  if (!ts) return "No readings yet";
  return new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Metric({
  icon,
  label,
  value,
  sub,
  tone = "green",
}: {
  icon: ReactNode;
  label: string;
  value: string;
  sub: string;
  tone?: "green" | "blue" | "amber" | "violet" | "red";
}) {
  return (
    <article className="glass-card metric-card">
      <div className={`metric-icon tone-${tone}`}>{icon}</div>
      <div className="metric-copy">
        <span>{label}</span>
        <strong>{value}</strong>
        <small>{sub}</small>
      </div>
    </article>
  );
}

export default function Dashboard() {
  const [zones, setZones] = useState<Zone[]>([]);
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [points, setPoints] = useState<Point[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [loadingZones, setLoadingZones] = useState(true);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState<Date | null>(null);

  useEffect(() => {
    api
      .zones()
      .then((z) => {
        setZones(z);
        if (z.length) setZoneId(z[0].id);
      })
      .catch((e) => setError(e.message || "Unable to load zones"))
      .finally(() => setLoadingZones(false));
  }, []);

  const load = useCallback(
    async (zone: number, silent = false) => {
      if (!silent) setLoading(true);
      if (silent) setRefreshing(true);
      try {
        const [s, p, a] = await Promise.all([api.status(zone), api.readings(zone, 24), api.alerts()]);
        setStatus(s);
        setPoints(p);
        setAlerts(a);
        setError("");
        setUpdated(new Date());
      } catch (e: any) {
        setError(e?.message || "Unable to load live telemetry");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    if (zoneId === null) return;
    setStatus(null);
    setPoints([]);
    load(zoneId);
    const timer = window.setInterval(() => load(zoneId, true), 15000);
    return () => window.clearInterval(timer);
  }, [zoneId, load]);

  const selectedZone = zones.find((z) => z.id === zoneId) ?? null;
  const r = status?.reading;
  const rec = status?.recommendation;
  const tr = status?.trust;
  const en = status?.energy;
  const level = tr?.level ?? "Green";
  const levelColor = LEVEL_COLOR[level] ?? "#16a36a";
  const soil = r ? (r.soil1 + r.soil2) / 2 : null;
  const score = tr ? Math.max(0, Math.min(100, tr.score)) : 0;
  const flagCount = tr?.flags?.length ?? 0;

  const zoneAlerts = useMemo(() => {
    if (!zoneId) return alerts;
    const scoped = alerts.filter((a) => a.zone_id === zoneId);
    return (scoped.length ? scoped : alerts).slice(0, 5);
  }, [alerts, zoneId]);

  if (loadingZones) {
    return (
      <div className="stack">
        <div className="skeleton skeleton-hero" />
        <div className="metric-grid">
          {[1, 2, 3, 4].map((i) => <div key={i} className="skeleton skeleton-metric" />)}
        </div>
      </div>
    );
  }

  if (!zones.length) {
    return (
      <div className="glass-card empty-state">
        <div className="empty-icon"><WifiIcon size={28} /></div>
        <h2>No zones are available for this account</h2>
        <p>Ask an administrator to assign your account to a farm, or seed a farm and zones in the database.</p>
      </div>
    );
  }

  return (
    <div className="stack">
      <section className="page-head">
        <div>
          <p className="page-kicker">Decision brief</p>
          <h2 className="page-heading">{selectedZone ? `${selectedZone.farm} · ${selectedZone.name}` : "Select a zone"}</h2>
          <p className="page-sub">
            {selectedZone?.crop ? `${selectedZone.crop} crop` : "Field zone"} · {updated ? `Updated ${updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "Syncing…"}
          </p>
        </div>
        <div className="page-actions">
          <div className="select-pill">
            <span>Zone</span>
            <select value={zoneId ?? ""} onChange={(e) => setZoneId(Number(e.target.value))} aria-label="Select field zone">
              {zones.map((z) => (
                <option key={z.id} value={z.id}>{z.farm} – {z.name}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className={`ghost-btn${refreshing ? " is-busy" : ""}`}
            onClick={() => zoneId !== null && load(zoneId, true)}
            disabled={refreshing || loading}
          >
            <RefreshIcon size={17} />
            Refresh
          </button>
        </div>
      </section>

      {error && (
        <div className="banner error-banner" role="alert">
          <AlertIcon size={18} />
          <span>{error}</span>
          <button type="button" onClick={() => zoneId !== null && load(zoneId)}>Retry</button>
        </div>
      )}

      {loading && !status ? (
        <>
          <div className="skeleton skeleton-hero" />
          <div className="metric-grid">{[1, 2, 3, 4].map((i) => <div key={i} className="skeleton skeleton-metric" />)}</div>
          <div className="skeleton skeleton-chart" />
        </>
      ) : (
        <>
          <section className={`hero-card glass-panel level-${level.toLowerCase()}`} style={{ ["--trust-color" as string]: levelColor }}>
            <div className="hero-main">
              <div className="hero-top">
                <span className="hero-label"><span className="pulse-dot" /> Irrigation guidance</span>
                <TrustBadge level={tr?.level} score={tr?.score} />
              </div>
              <h2>{rec?.advice ?? "Waiting for the first telemetry reading"}</h2>
              <p className="hero-reason">
                {rec?.reason || "Once a sensor node or simulator publishes to this zone, the Trust Engine will verify the data and issue a recommendation."}
              </p>
              {tr?.flags?.length ? <FlagList flags={tr.flags} /> : null}
              <div className="hero-meta">
                <span><b>Need</b>{rec?.need ?? "—"}</span>
                <span><b>3 h forecast</b>{rec?.forecast_soil != null ? `${rec.forecast_soil}%` : "—"}</span>
                <span><b>Energy mode</b>{en?.mode ?? "—"}</span>
                <span><b>Last reading</b>{fmtTime(r?.ts)}</span>
              </div>
            </div>
            <div className="trust-ring-wrap" aria-label={tr ? `Trust score ${Math.round(score)} out of 100` : "No trust score"}>
              <div
                className="trust-ring"
                style={{
                  background: `conic-gradient(${levelColor} ${score * 3.6}deg, var(--ring-track) 0deg)`,
                }}
              >
                <div className="trust-ring-inner">
                  <span>{tr ? Math.round(score) : "—"}</span>
                  <small>trust score</small>
                </div>
              </div>
              <p>{tr ? `${flagCount} active ${flagCount === 1 ? "flag" : "flags"}` : "No evaluation yet"}</p>
            </div>
          </section>

          <section className="metric-grid" aria-label="Live field metrics">
            <Metric
              icon={<DropletIcon size={21} />}
              label="Soil moisture"
              value={soil != null ? `${soil.toFixed(1)}%` : "—"}
              sub={r ? `Probe 1 ${r.soil1.toFixed(1)}% · Probe 2 ${r.soil2.toFixed(1)}%` : "Awaiting readings"}
              tone="blue"
            />
            <Metric
              icon={<BatteryIcon size={21} />}
              label="Battery reserve"
              value={r?.batt_soc != null ? `${r.batt_soc.toFixed(0)}%` : "—"}
              sub={en?.message || (r?.batt_v != null ? `${r.batt_v.toFixed(1)} V terminal` : "No battery data")}
              tone={(r?.batt_soc ?? 100) < 40 ? "amber" : "green"}
            />
            <Metric
              icon={<ZapIcon size={21} />}
              label="Generation / load"
              value={r ? `${r.gen_w.toFixed(0)} W` : "—"}
              sub={r ? `Load ${r.load_w.toFixed(0)} W · surplus ${en?.surplus_w != null ? en.surplus_w.toFixed(0) : (r.gen_w - r.load_w).toFixed(0)} W` : "Awaiting power data"}
              tone="violet"
            />
            <Metric
              icon={<ThermometerIcon size={21} />}
              label="Canopy climate"
              value={r?.temp != null ? `${r.temp.toFixed(1)}°C` : "—"}
              sub={r?.hum != null ? `${r.hum.toFixed(0)}% relative humidity` : "Awaiting climate data"}
              tone="amber"
            />
          </section>

          <section className="section-head">
            <div>
              <p className="page-kicker">Telemetry</p>
              <h3>Field trends</h3>
            </div>
            <span className="section-note"><ActivityIcon size={16} /> {points.length} readings · 24 h window</span>
          </section>
          <Charts points={points} />

          <section className="glass-card alerts-card">
            <header className="alerts-head">
              <div className="chart-icon"><AlertIcon size={20} /></div>
              <div>
                <h3>Field alerts</h3>
                <p>Latest sensor, trust and energy events</p>
              </div>
              <span className="count-pill">{zoneAlerts.length}</span>
            </header>
            {zoneAlerts.length === 0 ? (
              <div className="inline-empty">
                <span className="ok-dot" /> All clear — no alerts recorded for this zone.
              </div>
            ) : (
              <div className="alert-list">
                {zoneAlerts.map((a) => (
                  <div className={`alert-row severity-${a.severity}`} key={a.id}>
                    <span className="alert-sev">{a.severity}</span>
                    <div>
                      <p>{a.message}</p>
                      <small>{new Date(a.ts).toLocaleString()}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
