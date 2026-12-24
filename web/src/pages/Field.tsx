import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Activity, AlertTriangle, BatteryCharging, CheckCircle2, CloudRain, Droplets, Gauge, Leaf,
  MapPin, Radio, RefreshCw, ShieldAlert, ShieldCheck, Sparkles, Sun, Thermometer, Waves, Zap,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import {
  fmtDateTime, fmtNum, fmtTime, humanize, timeAgo, trustMeaning, trustTone,
} from "../lib/format";
import type { Recommendation, Zone, ZoneReading, ZoneStatus as ZoneStatusType } from "../lib/types";
import { AreaChart, BarChart, RadialGauge, Sparkline } from "../components/Charts";
import TrustBadge from "../components/TrustBadge";
import DataTable, { type Column } from "../components/DataTable";
import { KeyValue, PageNote } from "../components/Bits";
import {
  Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader, SectionHeader, Tabs,
  useToast,
} from "../components/ui";

const RANGES = [
  { id: "6", label: "6h" }, { id: "24", label: "24h" }, { id: "72", label: "72h" }, { id: "168", label: "7d" },
];

function metricCard(label: string, value: string | null, icon: ReactNode, sub?: string, tone?: string) {
  return (
    <div className={`metric-card${tone ? ` metric-${tone}` : ""}`}>
      <span className="metric-icon" aria-hidden="true">{icon}</span>
      <span className="metric-label">{label}</span>
      <strong className="metric-value">{value ?? "—"}</strong>
      {sub && <span className="metric-sub">{sub}</span>}
    </div>
  );
}

export default function FieldPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const paramZone = Number(params.get("zone") || 0) || null;

  const zonesRes = useResource(() => api.allZones(), []);
  const zones: Zone[] = zonesRes.data || [];
  const [zoneId, setZoneId] = useState<number | null>(paramZone);
  const [range, setRange] = useState("24");

  useEffect(() => {
    if (zones.length === 0) return;
    if (zoneId && zones.some((z) => z.id === zoneId)) return;
    const fallback = paramZone && zones.some((z) => z.id === paramZone) ? paramZone : zones[0].id;
    setZoneId(fallback);
  }, [zones, zoneId, paramZone]);

  useEffect(() => {
    if (zoneId && zoneId !== paramZone) setParams({ zone: String(zoneId) }, { replace: true });
  }, [zoneId, paramZone, setParams]);

  const hours = Number(range);
  const zone = zones.find((z) => z.id === zoneId) || null;
  const enabled = Boolean(zoneId);

  const statusRes = useResource(() => api.zoneStatus(zoneId as number), [zoneId], { enabled, pollMs: 30000 });
  const readingsRes = useResource(() => api.zoneReadings(zoneId as number, hours), [zoneId, hours], { enabled, pollMs: 45000 });
  const trustRes = useResource(() => api.zoneTrustHistory(zoneId as number, hours), [zoneId, hours], { enabled, pollMs: 45000 });
  const recsRes = useResource(() => api.zoneRecommendations(zoneId as number, 20), [zoneId], { enabled, pollMs: 60000 });

  const readings: ZoneReading[] = readingsRes.data || [];
  const trustHistory = trustRes.data || [];
  const status: ZoneStatusType | null = statusRes.data;

  const refreshAll = () => {
    void zonesRes.reload(true);
    void statusRes.reload();
    void readingsRes.reload();
    void trustRes.reload();
    void recsRes.reload(true);
  };

  const labels = useMemo(
    () => readings.map((r) => (hours > 48 ? `${new Date(r.ts).toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${fmtTime(r.ts)}` : fmtTime(r.ts))),
    [readings, hours],
  );
  const soilSeries = useMemo(() => [
    { name: "Soil sensor 1", color: "#62e6a5", values: readings.map((r) => r.soil1) },
    { name: "Soil sensor 2", color: "#5cc8ff", values: readings.map((r) => r.soil2) },
  ], [readings]);
  const energySeries = useMemo(() => [
    { name: "Generation (W)", color: "#fbbf4a", values: readings.map((r) => r.gen_w) },
    { name: "Load (W)", color: "#fb7185", values: readings.map((r) => r.load_w) },
  ], [readings]);
  const trustLabels = useMemo(
    () => trustHistory.map((t) => (hours > 48 ? new Date(t.ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : fmtTime(t.ts))),
    [trustHistory, hours],
  );
  const trustSeries = useMemo(
    () => [{ name: "Trust score", color: "#62e6a5", values: trustHistory.map((t) => t.score) }],
    [trustHistory],
  );

  const recCols: Column<Recommendation>[] = [
    {
      key: "ts", header: "Time",
      render: (r) => <span title={fmtDateTime(r.ts)}>{fmtDateTime(r.ts)}</span>,
      sortValue: (r) => (r.ts ? new Date(r.ts).getTime() : 0),
    },
    { key: "need", header: "Need", render: (r) => <Badge tone={r.need === "high" ? "red" : r.need === "medium" ? "amber" : "green"}>{humanize(r.need || "none")}</Badge>, sortValue: (r) => r.need },
    {
      key: "irrigate", header: "Advisory",
      render: (r) => <Badge tone={r.irrigate ? "blue" : "neutral"} icon={r.irrigate ? <Droplets size={12} /> : undefined}>{r.irrigate ? "Consider irrigation" : "No irrigation advised"}</Badge>,
      sortValue: (r) => (r.irrigate ? 1 : 0),
    },
    { key: "forecast", header: "Forecast soil", render: (r) => <span className="mono">{fmtNum(r.forecast_soil)}</span>, sortValue: (r) => r.forecast_soil ?? -1 },
    { key: "advice", header: "Advice", className: "cell-wrap", render: (r) => <span className="cell-advice">{r.advice}</span> },
  ];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Operations"
        title="Field monitor"
        subtitle={zone ? `${zone.name} · ${zone.farm || "Farm"} · server-validated trust and advisory guidance.` : "Live zone trust, sensor readings and advisory guidance."}
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={statusRes.loading} onClick={refreshAll}>Refresh</Button>
            {can("assistant.use", "assistant.use_limited") && (
              <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => navigate("/app/assistant")}>Ask assistant</Button>
            )}
          </>
        )}
      />

      {zonesRes.error && zones.length === 0 ? (
        <ErrorState message={zonesRes.error} onRetry={() => void zonesRes.reload()} />
      ) : zonesRes.loading && zones.length === 0 ? (
        <LoadingBlock label="Loading zones" rows={3} />
      ) : zones.length === 0 ? (
        <Card>
          <EmptyState
            icon={<MapPin size={24} />}
            title="No zones to monitor yet"
            description="Create a farm and add at least one zone. Once a provisioned device reports validated telemetry, trust and advice will appear here."
            action={can("farms.manage", "zones.manage") ? <Button variant="primary" onClick={() => navigate("/app/farms")}>Open farms & zones</Button> : undefined}
          />
        </Card>
      ) : (
        <>
          <div className="field-controls">
            <div className="zone-switcher" role="group" aria-label="Select zone">
              {zones.map((z) => (
                <button
                  key={z.id}
                  type="button"
                  className={`zone-chip${zoneId === z.id ? " is-active" : ""}`}
                  onClick={() => setZoneId(z.id)}
                  aria-pressed={zoneId === z.id}
                >
                  <span className="zone-chip-icon"><Leaf size={14} aria-hidden="true" /></span>
                  <span><strong>{z.name}</strong><small>{z.farm || "Farm"}</small></span>
                </button>
              ))}
            </div>
            <div className="range-control" role="group" aria-label="Time range">
              {RANGES.map((r) => (
                <button key={r.id} type="button" className={range === r.id ? "is-active" : ""} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>{r.label}</button>
              ))}
            </div>
          </div>

          {statusRes.error && !status ? (
            <ErrorState message={statusRes.error} onRetry={() => void statusRes.reload()} />
          ) : statusRes.loading && !status ? (
            <LoadingBlock label="Loading zone status" rows={4} />
          ) : status ? (
            <>
              {!status.trust && (
                <PageNote icon={<AlertTriangle size={16} />}>
                  <strong>No trust result yet for this zone.</strong> Advice stays unavailable until a validated reading is processed. Onboard a device from the Devices page or check that the zone has an assigned sensor.
                </PageNote>
              )}
              <div className="field-hero-grid">
                <Card className={`trust-hero trust-hero-${trustTone(status.trust?.level)}`}>
                  <div className="trust-hero-head">
                    <div>
                      <p className="eyebrow">Trust gate</p>
                      <div className="row wrap gap-sm">
                        <TrustBadge level={status.trust?.level} score={status.trust?.score} size="lg" verbose flags={status.trust?.flags} />
                        {status.trust?.ts && <span className="muted small">Evaluated {timeAgo(status.trust.ts)}</span>}
                      </div>
                    </div>
                    <RadialGauge
                      value={status.trust?.score ?? null}
                      max={100}
                      label="Trust score"
                      tone={trustTone(status.trust?.level) === "green" ? "green" : trustTone(status.trust?.level) === "amber" ? "amber" : trustTone(status.trust?.level) === "red" ? "red" : "blue"}
                      size={116}
                    />
                  </div>
                  <p className="trust-meaning">{trustMeaning(status.trust?.level)}</p>
                  {status.trust?.flags && status.trust.flags.length > 0 && (
                    <ul className="flag-list" aria-label="Trust flags">
                      {status.trust.flags.map((f, i) => (
                        <li key={`${f.code}-${i}`}>
                          <AlertTriangle size={14} aria-hidden="true" />
                          <span><strong>{humanize(f.code)}</strong> · {f.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="trust-meta">
                    <KeyValue label="Freshness">{status.reading ? `${timeAgo(status.reading.ts)} · received ${timeAgo(status.reading.received_at)}` : "No validated reading"}</KeyValue>
                    <KeyValue label="Assigned device">
                      {status.device ? `${status.device.serial_uid} · ${humanize(status.device.status)} · last seen ${timeAgo(status.device.last_seen_at)}` : "No device assigned"}
                    </KeyValue>
                    <KeyValue label="Engine">{status.trust?.engine_version || "—"}</KeyValue>
                  </div>
                  <div className="advisory-strip">
                    <ShieldCheck size={15} aria-hidden="true" />
                    <span>Advisory only. TrustFarm never switches pumps, valves or equipment automatically. Always verify field conditions before acting.</span>
                  </div>
                </Card>

                <Card className="advice-hero">
                  <SectionHeader
                    eyebrow="Latest advisory"
                    title={status.recommendation ? (status.recommendation.irrigate ? "Irrigation may be needed" : "No irrigation advised") : "No advice yet"}
                    subtitle={status.recommendation ? `Generated ${timeAgo(status.recommendation.ts)} · ${status.recommendation.model_version || "model"}` : undefined}
                  />
                  {status.recommendation ? (
                    <>
                      <div className="advice-badge-row">
                        <Badge tone={status.recommendation.need === "high" ? "red" : status.recommendation.need === "medium" ? "amber" : "green"}>
                          {humanize(status.recommendation.need || "none")} need
                        </Badge>
                        <Badge tone={trustTone(status.trust?.level) === "green" ? "green" : trustTone(status.trust?.level) === "amber" ? "amber" : "red"}>
                          {status.trust?.level ? `${status.trust.level} trust` : "Untrusted"}
                        </Badge>
                      </div>
                      <p className="advice-text">{status.recommendation.advice}</p>
                      <p className="advice-reason">{status.recommendation.reason}</p>
                      {status.trust?.level && status.trust.level.toLowerCase() !== "green" && (
                        <div className="advisory-warn" role="status">
                          <ShieldAlert size={15} aria-hidden="true" />
                          <span>Advice is paused because this zone is not Green trust. Resolve the flagged issue first.</span>
                        </div>
                      )}
                      <div className="meta-cols">
                        <KeyValue label="Forecast soil">{fmtNum(status.recommendation.forecast_soil)}</KeyValue>
                        <KeyValue label="Model">{status.recommendation.model_version || "—"}</KeyValue>
                      </div>
                    </>
                  ) : (
                    <p className="muted">Advice is produced only after validated readings pass the trust gate. No recommendation is stored for this zone yet.</p>
                  )}
                </Card>
              </div>

              {status.reading && (
                <div className="metric-grid">
                  {metricCard("Soil sensor 1", fmtNum(status.reading.soil1), <Waves size={17} />, "Latest validated value", "green")}
                  {metricCard("Soil sensor 2", fmtNum(status.reading.soil2), <Waves size={17} />, "Latest validated value", "blue")}
                  {metricCard("Temperature", status.reading.temp !== null && status.reading.temp !== undefined ? `${fmtNum(status.reading.temp)}°C` : null, <Thermometer size={17} />, "Sensor reading", "amber")}
                  {metricCard("Humidity", status.reading.hum !== null && status.reading.hum !== undefined ? `${fmtNum(status.reading.hum, 0)}%` : null, <CloudRain size={17} />, "Relative humidity", "blue")}
                  {metricCard("Battery", status.reading.batt_soc !== null && status.reading.batt_soc !== undefined ? `${fmtNum(status.reading.batt_soc, 0)}%` : null, <BatteryCharging size={17} />, "State of charge", "green")}
                  {metricCard("Generation", status.reading.gen_w !== null && status.reading.gen_w !== undefined ? `${fmtNum(status.reading.gen_w, 0)} W` : null, <Sun size={17} />, "Solar generation", "amber")}
                  {metricCard("Load", status.reading.load_w !== null && status.reading.load_w !== undefined ? `${fmtNum(status.reading.load_w, 0)} W` : null, <Zap size={17} />, "Current load", "amber")}
                  {metricCard("Rain", fmtNum(status.reading.rain), <CloudRain size={17} />, "Rain sensor")}
                  {metricCard("Flow", fmtNum(status.reading.flow), <Droplets size={17} />, "Flow sensor")}
                </div>
              )}

              <div className="charts-grid">
                <Card>
                  <SectionHeader eyebrow={`Last ${range === "168" ? "7 days" : `${range}h`}`} title="Soil moisture trend" subtitle={`${readings.length} validated reading${readings.length === 1 ? "" : "s"} in this window`} />
                  {readingsRes.error ? (
                    <ErrorState message={readingsRes.error} onRetry={() => void readingsRes.reload()} />
                  ) : readingsRes.loading && readings.length === 0 ? (
                    <LoadingBlock label="Loading readings" rows={3} />
                  ) : (
                    <AreaChart
                      series={soilSeries}
                      labels={labels}
                      height={230}
                      ariaLabel={`Soil moisture trend with ${readings.length} readings`}
                      formatValue={(v) => fmtNum(v)}
                    />
                  )}
                </Card>
                <Card>
                  <SectionHeader eyebrow="Energy" title="Generation vs load" subtitle="Helps interpret irrigation and energy decisions." />
                  {energySeries.some((s) => s.values.some((v) => v !== null)) ? (
                    <AreaChart
                      series={energySeries}
                      labels={labels}
                      height={230}
                      ariaLabel={`Energy chart: generation and load for ${readings.length} readings`}
                      formatValue={(v) => `${Math.round(v)} W`}
                    />
                  ) : (
                    <p className="muted small">This zone does not report generation or load values yet.</p>
                  )}
                  {status.energy && (
                    <div className="energy-decision">
                      <span className="energy-icon"><Zap size={16} aria-hidden="true" /></span>
                      <div>
                        <strong>{humanize(status.energy.mode)}</strong>
                        <p>{status.energy.message}</p>
                        <small className="muted">
                          Load {fmtNum(status.energy.load_w, 0)} W · Gen {fmtNum(status.energy.gen_w, 0)} W · Battery {fmtNum(status.energy.batt_soc, 0)}%
                        </small>
                      </div>
                    </div>
                  )}
                </Card>
              </div>

              <div className="two-col">
                <Card>
                  <SectionHeader eyebrow="Trust history" title="Trust score over time" subtitle={`${trustHistory.length} trust evaluation${trustHistory.length === 1 ? "" : "s"} stored in this window`} />
                  {trustRes.error ? (
                    <ErrorState message={trustRes.error} onRetry={() => void trustRes.reload()} />
                  ) : trustRes.loading && trustHistory.length === 0 ? (
                    <LoadingBlock label="Loading trust history" rows={3} />
                  ) : (
                    <AreaChart
                      series={trustSeries}
                      labels={trustLabels}
                      height={210}
                      yDomain={[0, 100]}
                      ariaLabel="Trust score history from 0 to 100"
                      formatValue={(v) => `${Math.round(v)}`}
                    />
                  )}
                  {trustHistory.filter((t) => (t.flags || []).length > 0).slice(-4).reverse().map((t, i) => (
                    <div className="history-flag" key={`${t.ts}-${i}`}>
                      <TrustBadge level={t.level} score={t.score} size="sm" />
                      <div>
                        <strong>{fmtDateTime(t.ts)}</strong>
                        <p>{t.flags.map((f) => humanize(f.code)).join(", ")}</p>
                      </div>
                    </div>
                  ))}
                </Card>

                <Card>
                  <SectionHeader eyebrow="Advisory history" title="Recent recommendations" subtitle="Older advice in descending order; includes reason and forecast." />
                  <DataTable
                    rows={recsRes.data || []}
                    columns={recCols}
                    rowKey={(r) => r.id ?? `${r.ts}`}
                    loading={recsRes.loading}
                    error={recsRes.error}
                    onRetry={() => void recsRes.reload()}
                    pageSize={5}
                    searchable={false}
                    emptyIcon={<Gauge size={22} />}
                    emptyTitle="No recommendations stored"
                    emptyDescription="Recommendations appear after validated telemetry passes the trust gate."
                  />
                </Card>
              </div>

              {!zone?.farm_id && (
                <p className="muted small">This zone has no farm context yet.</p>
              )}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
