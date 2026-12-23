import { useCallback, useEffect, useMemo, useState } from "react";
import { api, OfficerZone } from "../api";
import { AlertIcon, BatteryIcon, RefreshIcon, ShieldIcon, WifiIcon } from "../components/Icons";
import TrustBadge from "../components/TrustBadge";

function fmtLast(ts: string | null) {
  if (!ts) return "Never reported";
  const diff = Date.now() - new Date(ts).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function Officer() {
  const [rows, setRows] = useState<OfficerZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (silent = false) => {
    silent ? setRefreshing(true) : setLoading(true);
    try {
      setRows(await api.officerZones());
      setError("");
    } catch (e: any) {
      setError(e?.message || "Unable to load officer data");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = window.setInterval(() => load(true), 20000);
    return () => window.clearInterval(t);
  }, [load]);

  const summary = useMemo(() => {
    const total = rows.length;
    const green = rows.filter((r) => r.trust === "Green").length;
    const amber = rows.filter((r) => r.trust === "Amber").length;
    const red = rows.filter((r) => r.trust === "Red").length;
    const lowBattery = rows.filter((r) => r.batt_soc != null && r.batt_soc < 40).length;
    return { total, green, amber, red, lowBattery };
  }, [rows]);

  return (
    <div className="stack">
      <section className="page-head">
        <div>
          <p className="page-kicker">Field supervision</p>
          <h2 className="page-heading">Every zone, one trusted view</h2>
          <p className="page-sub">Monitor sensor freshness, data trust and energy health across the estate.</p>
        </div>
        <div className="page-actions">
          <button type="button" className={`ghost-btn${refreshing ? " is-busy" : ""}`} onClick={() => load(true)} disabled={refreshing || loading}>
            <RefreshIcon size={17} />
            Refresh
          </button>
        </div>
      </section>

      {error && (
        <div className="banner error-banner" role="alert">
          <AlertIcon size={18} />
          <span>{error}</span>
          <button type="button" onClick={() => load()}>Retry</button>
        </div>
      )}

      <section className="metric-grid officer-stats">
        <article className="glass-card metric-card">
          <div className="metric-icon tone-blue"><WifiIcon size={21} /></div>
          <div className="metric-copy"><span>Monitored zones</span><strong>{loading ? "—" : summary.total}</strong><small>Assigned to the estate</small></div>
        </article>
        <article className="glass-card metric-card">
          <div className="metric-icon tone-green"><ShieldIcon size={21} /></div>
          <div className="metric-copy"><span>Trusted</span><strong>{loading ? "—" : summary.green}</strong><small>{summary.amber} need a check · {summary.red} faulted</small></div>
        </article>
        <article className="glass-card metric-card">
          <div className="metric-icon tone-amber"><BatteryIcon size={21} /></div>
          <div className="metric-copy"><span>Low battery</span><strong>{loading ? "—" : summary.lowBattery}</strong><small>Zones below 40% reserve</small></div>
        </article>
      </section>

      <section className="glass-card table-card">
        <header className="table-head">
          <div>
            <p className="page-kicker">Zone roster</p>
            <h3>Sensor health</h3>
          </div>
          <span className="section-note">{rows.length} zones</span>
        </header>

        {loading ? (
          <div className="table-loading">{[1, 2, 3].map((i) => <div className="skeleton skeleton-row" key={i} />)}</div>
        ) : rows.length === 0 ? (
          <div className="empty-state compact">
            <div className="empty-icon"><ShieldIcon size={26} /></div>
            <h3>No zones to supervise yet</h3>
            <p>Zones will appear here as soon as they are registered in the farm database.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>Last seen</th>
                  <th>Data trust</th>
                  <th>Battery</th>
                  <th>Active flags</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.zone_id}>
                    <td>
                      <div className="zone-cell">
                        <span className="zone-avatar">{r.zone.slice(0, 1).toUpperCase()}</span>
                        <div><b>{r.zone}</b><small>Zone #{r.zone_id}</small></div>
                      </div>
                    </td>
                    <td><span className={r.last_seen ? "" : "muted"}>{fmtLast(r.last_seen)}</span></td>
                    <td><TrustBadge level={r.trust} score={r.score} compact /></td>
                    <td>
                      <div className="battery-cell">
                        <div className="battery-track"><span style={{ width: `${Math.max(0, Math.min(100, r.batt_soc ?? 0))}%` }} /></div>
                        <span>{r.batt_soc != null ? `${r.batt_soc.toFixed(0)}%` : "—"}</span>
                      </div>
                    </td>
                    <td>
                      {r.flags?.length ? (
                        <div className="flag-list compact">
                          {r.flags.slice(0, 2).map((f, i) => <span key={i} className="flag-chip">{f.message}</span>)}
                          {r.flags.length > 2 ? <span className="flag-more">+{r.flags.length - 2}</span> : null}
                        </div>
                      ) : (
                        <span className="ok-label">No issues</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
