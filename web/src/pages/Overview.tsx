import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity, AlertTriangle, ArrowRight, BellRing, Building2, ClipboardList, Cpu, Gauge, Handshake,
  Leaf, Map, RefreshCw, ShieldCheck, Sparkles, Ticket, Users, Wrench,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtCompact, fmtCompact as _fc, fmtNum, greeting, humanize, roleLabel, timeAgo } from "../lib/format";
import type { Alert, OfficerZone } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { BarChart, DonutChart, RadialGauge } from "../components/Charts";
import TrustBadge from "../components/TrustBadge";
import { KeyValue, PageNote, SeverityBadge, StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, EmptyState, ErrorState, LoadingBlock, PageHeader, SectionHeader,
} from "../components/ui";

void _fc;

const TRUST_COLORS = { Green: "#62e6a5", Amber: "#fbbf4a", Red: "#fb7185" };

export function CustomerOverview() {
  const { me, can } = useAuth();
  const navigate = useNavigate();
  const enabledAlerts = can("alerts.view", "farm.view");
  const overview = useResource(() => api.reportOverview(), [], { pollMs: 45000 });
  const alerts = useResource(() => api.alerts({ status: "open", limit: 6 }), [], { pollMs: 30000, enabled: enabledAlerts });

  const o = overview.data;
  const trustSegments = useMemo(() => {
    const d = o?.trust_distribution;
    return [
      { label: "Green trust", value: d?.Green ?? 0, color: TRUST_COLORS.Green },
      { label: "Amber trust", value: d?.Amber ?? 0, color: TRUST_COLORS.Amber },
      { label: "Red trust", value: d?.Red ?? 0, color: TRUST_COLORS.Red },
    ];
  }, [o]);
  const totalTrust = trustSegments.reduce((s, x) => s + x.value, 0);
  const energyItems = useMemo(
    () => Object.entries(o?.energy_modes || {}).map(([k, v]) => ({ label: humanize(k).replace(/ /g, "\n"), value: Number(v) })),
    [o],
  );

  const zoneCols: Column<NonNullable<typeof o>["zone_summaries"][number]>[] = [
    {
      key: "zone", header: "Zone",
      render: (z) => (
        <div className="cell-main">
          <strong>{z.zone_name}</strong>
          <small>{z.farm_name || "Farm"} · Zone #{z.zone_id}</small>
        </div>
      ),
      sortValue: (z) => z.zone_name,
      searchValue: (z) => `${z.zone_name} ${z.farm_name || ""}`,
    },
    {
      key: "trust", header: "Trust gate",
      render: (z) => <TrustBadge level={z.trust_level} score={z.trust_score} />,
      sortValue: (z) => z.trust_score ?? -1,
    },
    {
      key: "soil", header: "Soil sensors",
      render: (z) => <span className="mono">{fmtNum(z.soil1)} <span className="muted">/</span> {fmtNum(z.soil2)}</span>,
      sortValue: (z) => z.soil1 ?? -1,
    },
    {
      key: "batt", header: "Battery",
      render: (z) => (z.batt_soc === null || z.batt_soc === undefined ? <span className="muted">—</span> : <span className="mono">{fmtNum(z.batt_soc, 0)}%</span>),
      sortValue: (z) => z.batt_soc ?? -1,
    },
    {
      key: "last", header: "Last reading",
      render: (z) => <span title={z.last_reading_at || undefined}>{timeAgo(z.last_reading_at)}</span>,
      sortValue: (z) => (z.last_reading_at ? new Date(z.last_reading_at).getTime() : 0),
    },
    {
      key: "advice", header: "Latest advice",
      className: "cell-wrap",
      render: (z) => <span className="cell-advice">{z.advice || <span className="muted">No validated advice yet</span>}</span>,
    },
  ];

  const name = (me?.name || me?.email || "").split(/[\s@]/)[0];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow={`${greeting()}, ${name}`}
        title="Field overview"
        subtitle={`${me?.active_org?.name} · ${roleLabel(me?.membership_role)} · live data refreshes automatically.`}
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={overview.loading} onClick={() => { void overview.reload(); void alerts.reload(true); }}>
              Refresh
            </Button>
            {can("farm.view", "telemetry.view") && (
              <Button variant="secondary" icon={<Map size={15} />} onClick={() => navigate("/app/field")}>Field monitor</Button>
            )}
            {can("assistant.use", "assistant.use_limited") && (
              <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => navigate("/app/assistant")}>Ask assistant</Button>
            )}
          </>
        )}
      />

      {overview.error && !o ? (
        <ErrorState message={overview.error} onRetry={() => void overview.reload()} />
      ) : overview.loading && !o ? (
        <>
          <div className="stat-grid stat-grid-4">
            {[0, 1, 2, 3].map((i) => <StatCard key={i} label="Loading" value="" loading />)}
          </div>
          <LoadingBlock label="Loading field overview" rows={5} />
        </>
      ) : o ? (
        <>
          {o.farms === 0 && (
            <Card className="onboard-card">
              <div>
                <Badge tone="amber">First-run setup</Badge>
                <h2 className="card-title">Set up your first farm</h2>
                <p className="muted">Create a farm and zone, invite your team, then provision a sensor device to start receiving trust-gated readings.</p>
              </div>
              <div className="onboard-steps">
                {[
                  { icon: Map, title: "1 · Create a farm", text: "Name the farm and add its first zone.", action: can("farms.manage") ? () => navigate("/app/farms") : undefined, label: "Open farms" },
                  { icon: Users, title: "2 · Invite your team", text: "Assign roles and farm access.", action: can("members.manage") ? () => navigate("/app/people") : undefined, label: "Open people" },
                  { icon: Cpu, title: "3 · Provision a device", text: "Generate a single-use provisioning token.", action: can("devices.manage") ? () => navigate("/app/devices") : undefined, label: "Open devices" },
                ].map((s) => {
                  const Icon = s.icon;
                  return (
                    <div className="onboard-step" key={s.title}>
                      <span className="onboard-icon"><Icon size={18} aria-hidden="true" /></span>
                      <div><strong>{s.title}</strong><p>{s.text}</p></div>
                      {s.action && <Button size="sm" variant="ghost" onClick={s.action}>{s.label} <ArrowRight size={13} /></Button>}
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          <div className="stat-grid stat-grid-4">
            <StatCard label="Open alerts" value={o.open_alerts} sub={`${o.unresolved_critical} critical unresolved`} icon={<AlertTriangle size={18} />} tone={o.unresolved_critical > 0 ? "red" : o.open_alerts > 0 ? "amber" : "green"} />
            <StatCard label="Zones" value={o.zones} sub={`${o.farms} farm${o.farms === 1 ? "" : "s"} · ${o.devices} assigned device${o.devices === 1 ? "" : "s"}`} icon={<Leaf size={18} />} tone="green" />
            <StatCard label="Validated readings · 24h" value={fmtCompact(o.readings_24h)} sub="Server-validated sensor submissions" icon={<Activity size={18} />} tone="blue" />
            <StatCard label="Open tasks" value={o.tasks_open} sub="Open or in progress" icon={<ClipboardList size={18} />} tone={o.tasks_open > 0 ? "amber" : "plain"} />
          </div>

          <div className="overview-grid">
            <Card className="overview-trust">
              <SectionHeader
                eyebrow="Trust distribution"
                title="Zone trust right now"
                subtitle={totalTrust ? `${totalTrust} zone${totalTrust === 1 ? "" : "s"} with a trust result in the last 24h` : "No trust results yet"}
              />
              <div className="trust-overview-body">
                <DonutChart
                  segments={trustSegments}
                  centerValue={String(totalTrust)}
                  centerLabel="zones scored"
                  ariaLabel={`Trust distribution: ${trustSegments.map((s) => `${s.label} ${s.value}`).join(", ")}`}
                />
                <ul className="trust-legend">
                  {trustSegments.map((s, i) => (
                    <li key={s.label}>
                      <i style={{ background: s.color }} aria-hidden="true" />
                      <span>{s.label}</span>
                      <b>{s.value}</b>
                      <small>{totalTrust ? `${Math.round((s.value / totalTrust) * 100)}%` : "—"}</small>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="card-footnote">Colour is never the only signal — every zone row carries an icon, label and numeric score.</p>
            </Card>

            <Card className="overview-energy">
              <SectionHeader eyebrow="Energy decisions" title="Recent energy modes" subtitle="Counts from stored energy decisions per zone." />
              {energyItems.length ? (
                <BarChart items={energyItems} height={190} formatValue={(v) => String(Math.round(v))} ariaLabel={`Energy modes: ${energyItems.map((e) => `${e.label.replace(/\n/g, " ")} ${e.value}`).join(", ")}`} />
              ) : (
                <EmptyState compact icon={<Activity size={20} />} title="No energy decisions yet" description="Energy modes are stored when zones report battery, generation and load values." />
              )}
            </Card>
          </div>

          <div className="two-col-wide">
            <Card>
              <SectionHeader
                eyebrow="Live zones"
                title="Zones at a glance"
                subtitle="Click a zone to open its field monitor, trust history and advice."
                actions={<Button size="sm" variant="ghost" icon={<Map size={14} />} onClick={() => navigate("/app/field")}>Open field monitor</Button>}
              />
              <DataTable
                rows={o.zone_summaries}
                columns={zoneCols}
                rowKey={(z) => z.zone_id}
                pageSize={8}
                searchPlaceholder="Search zones or farms…"
                initialSort={{ key: "trust", dir: "asc" }}
                emptyIcon={<Leaf size={22} />}
                emptyTitle="No zones yet"
                emptyDescription={can("zones.manage") ? "Add a farm and its first zone to start monitoring." : "Ask an owner or administrator to add zones to this workspace."}
                onRowClick={can("farm.view", "telemetry.view") ? (z) => navigate(`/app/field?zone=${z.zone_id}`) : undefined}
              />
            </Card>

            <div className="stack-gap">
              <Card>
                <SectionHeader
                  eyebrow="Needs attention"
                  title="Open alerts"
                  actions={<Button size="sm" variant="ghost" onClick={() => navigate("/app/alerts")}>All alerts <ArrowRight size={13} /></Button>}
                />
                {alerts.loading && !alerts.data ? (
                  <LoadingBlock label="Loading open alerts" rows={3} />
                ) : alerts.error && !alerts.data ? (
                  <p className="muted small">{alerts.error}</p>
                ) : alerts.data && alerts.data.length > 0 ? (
                  <ul className="mini-list">
                    {alerts.data.slice(0, 5).map((a: Alert) => (
                      <li key={a.id} className="mini-list-item">
                        <SeverityBadge severity={a.severity} />
                        <div className="mini-list-copy">
                          <strong>{a.message}</strong>
                          <small>{a.zone_id ? `Zone #${a.zone_id}` : "Organisation"} · {timeAgo(a.ts)} · {humanize(a.status)}</small>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState compact icon={<ShieldCheck size={20} />} title="No open alerts" description="New anomalies and device issues will appear here." />
                )}
              </Card>

              <Card>
                <SectionHeader eyebrow="Workspace" title="Quick links" />
                <div className="quick-links">
                  {can("assistant.use", "assistant.use_limited") && (
                    <button type="button" className="quick-link" onClick={() => navigate("/app/assistant")}>
                      <span className="quick-icon violet"><Sparkles size={17} /></span>
                      <span><strong>Farm assistant</strong><small>Advisory-only answers from your live zone data</small></span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  )}
                  {can("reports.view", "exports.create") && (
                    <button type="button" className="quick-link" onClick={() => navigate("/app/reports")}>
                      <span className="quick-icon blue"><Gauge size={17} /></span>
                      <span><strong>Reports & exports</strong><small>Operational overview and audited data exports</small></span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  )}
                  {can("chat.use", "chat.use_readonly") && (
                    <button type="button" className="quick-link" onClick={() => navigate("/app/chat")}>
                      <span className="quick-icon green"><BellRing size={17} /></span>
                      <span><strong>Team chat</strong><small>Coordinate with your farm team</small></span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  )}
                  {can("audit.view", "org.manage") && (
                    <button type="button" className="quick-link" onClick={() => navigate("/app/audit")}>
                      <span className="quick-icon amber"><ShieldCheck size={17} /></span>
                      <span><strong>Audit trail</strong><small>Review who changed what and when</small></span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </Card>
            </div>
          </div>
          <p className="page-updated muted small">Overview generated {timeAgo(o.generated_at)} · advisory-only platform — no automatic irrigation or equipment control.</p>
        </>
      ) : null}
    </div>
  );
}

export function PlatformOverview() {
  const { me, can } = useAuth();
  const navigate = useNavigate();
  const fleet = useResource(() => api.fleetHealth(), [], { pollMs: 60000 });
  const workOrders = useResource(() => api.workOrders(), [], { enabled: can("workorders.manage") });
  const tickets = useResource(() => api.supportTickets(), [], { enabled: can("tickets.manage", "orgs.manage", "support.metadata") });
  const f = fleet.data;

  const customerCols: Column<{ id: number; name: string; slug: string; status: string; assistant_enabled: boolean }>[] = [
    {
      key: "name", header: "Customer",
      render: (c) => <div className="cell-main"><strong>{c.name}</strong><small>{c.slug}</small></div>,
      sortValue: (c) => c.name,
    },
    { key: "status", header: "Status", render: (c) => <StatusBadge status={c.status} />, sortValue: (c) => c.status },
    {
      key: "assistant", header: "Assistant gate",
      render: (c) => <Badge tone={c.assistant_enabled ? "green" : "neutral"} dot>{c.assistant_enabled ? "Enabled" : "Disabled by default"}</Badge>,
      sortValue: (c) => (c.assistant_enabled ? 1 : 0),
    },
  ];

  const openWork = (workOrders.data || []).filter((w) => ["open", "scheduled", "in_progress"].includes(w.status));
  const openTickets = (tickets.data || []).filter((t) => ["open", "in_progress", "waiting_customer"].includes(t.status));

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow={`${greeting()}, ${(me?.name || me?.email || "").split(/[\s@]/)[0]}`}
        title="Platform fleet overview"
        subtitle={`${me?.active_org?.name} · ${roleLabel(me?.membership_role)} · customer metadata and operational queues.`}
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={fleet.loading} onClick={() => { void fleet.reload(); void workOrders.reload(true); void tickets.reload(true); }}>
              Refresh
            </Button>
            {can("orgs.manage") && <Button variant="primary" icon={<Building2 size={15} />} onClick={() => navigate("/app/customers")}>Manage customers</Button>}
          </>
        )}
      />

      <PageNote icon={<ShieldCheck size={16} />}>
        <strong>Fleet metadata only.</strong> Customer telemetry and farm data are not visible in the platform workspace; access requires an explicit, audited service grant or grant-scoped workspace entry.
      </PageNote>

      {fleet.error && !f ? (
        <ErrorState message={fleet.error} onRetry={() => void fleet.reload()} />
      ) : fleet.loading && !f ? (
        <div className="stat-grid stat-grid-4">
          {[0, 1, 2, 3].map((i) => <StatCard key={i} label="Loading" value="" loading />)}
        </div>
      ) : f ? (
        <>
          <div className="stat-grid stat-grid-4">
            <StatCard
              label="Customers"
              value={f.customers_total}
              sub={`${f.customers_active} active · ${f.customers_suspended} suspended`}
              icon={<Building2 size={18} />}
              tone={f.customers_suspended > 0 ? "amber" : "green"}
            />
            <StatCard
              label="Devices"
              value={f.devices_total}
              sub={`${f.devices_active} active · ${f.devices_seen_24h} seen in 24h`}
              icon={<Cpu size={18} />}
              tone="blue"
            />
            <StatCard
              label="Open alerts · all tenants"
              value={f.open_alerts_total}
              sub={`${f.devices_offline_est} active device${f.devices_offline_est === 1 ? "" : "s"} estimated offline`}
              icon={<AlertTriangle size={18} />}
              tone={f.open_alerts_total > 0 ? "amber" : "green"}
            />
            <StatCard
              label="Service queues"
              value={f.open_work_orders + f.open_tickets}
              sub={`${f.open_work_orders} work orders · ${f.open_tickets} support tickets`}
              icon={<Ticket size={18} />}
              tone={f.open_work_orders + f.open_tickets > 0 ? "violet" : "plain"}
            />
          </div>

          <div className="two-col-wide">
            <Card>
              <SectionHeader
                eyebrow="Customer directory"
                title="Customer organisations"
                subtitle="Status, assistant gate and lifecycle. Open Customers for plans, closure and grant-scoped entry."
                actions={<Button size="sm" variant="secondary" onClick={() => navigate("/app/customers")}>Open customers</Button>}
              />
              <DataTable
                rows={f.customers}
                columns={customerCols}
                rowKey={(c) => c.id}
                pageSize={8}
                searchPlaceholder="Search customers…"
                emptyIcon={<Building2 size={22} />}
                emptyTitle="No customers yet"
                emptyDescription="Onboard your first customer organisation from the Customers page."
                onRowClick={can("orgs.manage", "platform.support", "tickets.manage") ? (c) => navigate(`/app/customers?customer=${c.id}`) : undefined}
              />
            </Card>

            <div className="stack-gap">
              <div className="stat-grid stat-grid-2">
                <button type="button" className="nav-tile" onClick={() => navigate("/app/fleet")}>
                  <span className="quick-icon blue"><Activity size={18} /></span>
                  <strong>Fleet health</strong>
                  <small>Devices, customers, queues</small>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
                <button type="button" className="nav-tile" onClick={() => navigate("/app/customers")}>
                  <span className="quick-icon green"><Building2 size={18} /></span>
                  <strong>Customers</strong>
                  <small>Onboard, plans, lifecycle</small>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
                {can("workorders.manage") && (
                  <button type="button" className="nav-tile" onClick={() => navigate("/app/work-orders")}>
                    <span className="quick-icon amber"><Wrench size={18} /></span>
                    <strong>Work orders</strong>
                    <small>{openWork.length} open or scheduled</small>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                )}
                {can("tickets.manage", "orgs.manage", "support.metadata") && (
                  <button type="button" className="nav-tile" onClick={() => navigate("/app/support")}>
                    <span className="quick-icon violet"><Ticket size={18} /></span>
                    <strong>Support inbox</strong>
                    <small>{openTickets.length} open tickets</small>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                )}
                {can("platform.support", "orgs.manage", "workorders.manage") && (
                  <button type="button" className="nav-tile" onClick={() => navigate("/app/grants")}>
                    <span className="quick-icon green"><Handshake size={18} /></span>
                    <strong>Service grants</strong>
                    <small>Time-bound, audited access</small>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                )}
                {can("platform.devices", "orgs.manage") && (
                  <button type="button" className="nav-tile" onClick={() => navigate("/app/dead-letters")}>
                    <span className="quick-icon red"><AlertTriangle size={18} /></span>
                    <strong>Dead letters</strong>
                    <small>Triage rejected telemetry</small>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                )}
              </div>

              <Card>
                <SectionHeader eyebrow="Operations" title="Needs attention" />
                {can("tickets.manage", "orgs.manage", "support.metadata") && openTickets.length > 0 && (
                  <ul className="mini-list">
                    {openTickets.slice(0, 3).map((t) => (
                      <li key={t.id} className="mini-list-item">
                        <Badge tone="violet">{t.priority}</Badge>
                        <div className="mini-list-copy"><strong>{t.subject}</strong><small>Ticket #{t.id} · {humanize(t.status)} · {timeAgo(t.created_at)}</small></div>
                      </li>
                    ))}
                  </ul>
                )}
                {can("workorders.manage") && openWork.length > 0 && (
                  <ul className="mini-list">
                    {openWork.slice(0, 3).map((w) => (
                      <li key={w.id} className="mini-list-item">
                        <Badge tone="amber">{humanize(w.type)}</Badge>
                        <div className="mini-list-copy"><strong>Work order #{w.id} · {w.farm_name || "Farm"}</strong><small>{humanize(w.status)} · {timeAgo(w.created_at)}</small></div>
                      </li>
                    ))}
                  </ul>
                )}
                {openTickets.length === 0 && openWork.length === 0 && (
                  <EmptyState compact icon={<ShieldCheck size={20} />} title="Queues are clear" description="No open support tickets or work orders in your visible scope." />
                )}
              </Card>
            </div>
          </div>
          <p className="page-updated muted small">Fleet health generated {timeAgo(f.generated_at)}. {f.note}</p>
        </>
      ) : null}
    </div>
  );
}
