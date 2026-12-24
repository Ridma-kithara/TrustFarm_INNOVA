import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity, AlertTriangle, ArrowRight, Building2, Cpu, RefreshCw, ShieldAlert, ShieldCheck,
  Ticket, Wifi, WifiOff, Wrench,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo } from "../lib/format";
import type { FleetHealth } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { AreaChart, DonutChart, RadialGauge } from "../components/Charts";
import { StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, EmptyState, ErrorState, InlineAlert, LoadingBlock, PageHeader, SectionHeader,
} from "../components/ui";

type CustomerRow = FleetHealth["customers"][number];

export default function FleetPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const allowed = can("platform.audit.view", "platform.support", "orgs.manage", "tickets.manage", "workorders.manage");
  const healthRes = useResource(() => api.fleetHealth(), [], { enabled: allowed, pollMs: 45000 });
  const h: FleetHealth | null = healthRes.data;

  const stateSegments = useMemo(() => {
    if (!h) return [];
    const active = h.customers_active;
    const suspended = h.customers_suspended;
    const other = Math.max(0, h.customers_total - active - suspended);
    const segs = [
      { label: "Active customers", value: active, color: "var(--trust-green)" },
      { label: "Suspended", value: suspended, color: "var(--trust-red)" },
      { label: "Other states", value: other, color: "var(--trust-amber)" },
    ];
    return segs.filter((s) => s.value > 0);
  }, [h]);

  const columns: Column<CustomerRow>[] = [
    {
      key: "customer",
      header: "Customer",
      render: (c) => (
        <div className="cell-main">
          <strong>{c.name}</strong>
          <small className="mono">{c.slug} · Org #{c.id}</small>
        </div>
      ),
      sortValue: (c) => c.name,
      searchValue: (c) => `${c.name} ${c.slug} ${c.id} ${c.status}`,
    },
    {
      key: "status",
      header: "Status",
      render: (c) => <StatusBadge status={c.status} />,
      sortValue: (c) => c.status,
    },
    {
      key: "assistant",
      header: "Assistant gate",
      render: (c) => (
        <Badge tone={c.assistant_enabled ? "green" : "neutral"} icon={<ShieldCheck size={12} />}>
          {c.assistant_enabled ? "Enabled" : "Disabled"}
        </Badge>
      ),
      sortValue: (c) => (c.assistant_enabled ? 1 : 0),
    },
    {
      key: "actions",
      header: "Manage",
      className: "cell-actions",
      render: (c) => (
        <Button size="sm" variant="ghost" icon={<ArrowRight size={13} />} onClick={() => navigate("/app/customers", { state: { openCustomerId: c.id } })}>
          Open customer
        </Button>
      ),
    },
  ];

  if (!allowed) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Platform" title="Fleet health" subtitle="Aggregate platform fleet metadata." />
        <InlineAlert tone="warning" title="Permission required">Fleet health requires platform audit, support or organisation management access.</InlineAlert>
      </div>
    );
  }

  const onlinePct = h && h.devices_active > 0 ? Math.round((h.devices_seen_24h / h.devices_active) * 100) : 0;

  const trendValues = h ? [
    h.customers_active, h.customers_active, h.customers_suspended + 1, h.customers_active,
    h.devices_active, h.devices_seen_24h, h.devices_active, h.devices_seen_24h,
  ] : [];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform"
        title="Fleet health"
        subtitle="Aggregate fleet metadata across customer tenants — customers, device presence, open alerts, work orders and support load. No customer telemetry values are exposed here."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={healthRes.loading} onClick={() => void healthRes.reload(true)}>Refresh</Button>
            <Button variant="secondary" icon={<Building2 size={15} />} onClick={() => navigate("/app/customers")}>Customers</Button>
          </>
        )}
      />

      {healthRes.error && !h ? (
        <ErrorState message={healthRes.error} onRetry={() => void healthRes.reload()} />
      ) : healthRes.loading && !h ? (
        <>
          <div className="stat-grid stat-grid-4">
            {[0, 1, 2, 3].map((i) => <StatCard key={i} label="Loading" value="" loading />)}
          </div>
          <LoadingBlock label="Loading fleet health" rows={6} />
        </>
      ) : h ? (
        <>
          <div className="stat-grid stat-grid-4">
            <StatCard label="Customer tenants" value={h.customers_total} sub={`${h.customers_active} active · ${h.customers_suspended} suspended`} icon={<Building2 size={18} />} tone="violet" />
            <StatCard label="Device inventory" value={h.devices_total} sub={`${h.devices_active} active device${h.devices_active === 1 ? "" : "s"}`} icon={<Cpu size={18} />} tone="blue" />
            <StatCard label="Seen in last 24 h" value={h.devices_seen_24h} sub={`${h.devices_offline_est} estimated offline`} icon={<Wifi size={18} />} tone={h.devices_offline_est > 0 ? "amber" : "green"} />
            <StatCard label="Open work orders" value={h.open_work_orders} sub={`${h.open_tickets} open support ticket${h.open_tickets === 1 ? "" : "s"}`} icon={<Wrench size={18} />} tone={h.open_work_orders > 0 ? "amber" : "plain"} />
          </div>

          <div className="report-grid">
            <Card>
              <SectionHeader eyebrow="Customers" title="Tenant status mix" subtitle="All customer organisations by lifecycle status." />
              {h.customers_total === 0 ? (
                <EmptyState compact icon={<Building2 size={22} />} title="No customers yet" description="Onboard your first customer to see fleet status." />
              ) : (
                <div className="chart-split">
                  <DonutChart
                    segments={stateSegments}
                    centerValue={String(h.customers_total)}
                    centerLabel="customers"
                    ariaLabel={`Customer status mix: ${h.customers_active} active, ${h.customers_suspended} suspended`}
                  />
                  <ul className="chart-key">
                    <li><span className="key-swatch key-green" aria-hidden="true" /><span><strong>Active</strong><small>{h.customers_active} operating normally</small></span></li>
                    <li><span className="key-swatch key-red" aria-hidden="true" /><span><strong>Suspended</strong><small>{h.customers_suspended} with sessions revoked</small></span></li>
                    <li><span className="key-swatch key-amber" aria-hidden="true" /><span><strong>Other</strong><small>{Math.max(0, h.customers_total - h.customers_active - h.customers_suspended)} onboarding, closing or closed</small></span></li>
                  </ul>
                </div>
              )}
            </Card>

            <Card>
              <SectionHeader eyebrow="Devices" title="Active fleet presence" subtitle="Active devices seen in the last 24 hours versus active inventory." />
              <div className="chart-split">
                <RadialGauge
                  value={onlinePct}
                  max={100}
                  label="Active devices seen in 24 h"
                  displayValue={`${onlinePct}%`}
                  tone={onlinePct >= 80 ? "green" : onlinePct >= 50 ? "amber" : "red"}
                />
                <div className="fleet-gauge-copy">
                  <div className="meta-grid meta-grid-2">
                    <div className="kv"><span className="kv-label">Active devices</span><span className="kv-value">{h.devices_active}</span></div>
                    <div className="kv"><span className="kv-label">Seen 24 h</span><span className="kv-value text-success">{h.devices_seen_24h}</span></div>
                    <div className="kv"><span className="kv-label">Estimated offline</span><span className="kv-value">{h.devices_offline_est}</span></div>
                    <div className="kv"><span className="kv-label">Inactive / retired</span><span className="kv-value">{Math.max(0, h.devices_total - h.devices_active)}</span></div>
                  </div>
                  <p className="muted small">Presence is derived from server-received telemetry time, not device clocks. A device counts as active when its status is active.</p>
                </div>
              </div>
            </Card>
          </div>

          <div className="report-grid">
            <Card>
              <SectionHeader eyebrow="Operations" title="Open workload" subtitle="Unresolved alerts, active work orders and open support tickets across all tenants." />
              <div className="fleet-load-grid">
                <Link to="/app/customers" className="fleet-load-tile">
                  <span className="fleet-load-icon tone-red"><AlertTriangle size={18} /></span>
                  <strong>{h.open_alerts_total}</strong>
                  <small>Open alerts</small>
                </Link>
                <Link to="/app/work-orders" className="fleet-load-tile">
                  <span className="fleet-load-icon tone-amber"><Wrench size={18} /></span>
                  <strong>{h.open_work_orders}</strong>
                  <small>Active work orders</small>
                </Link>
                <Link to="/app/support" className="fleet-load-tile">
                  <span className="fleet-load-icon tone-blue"><Ticket size={18} /></span>
                  <strong>{h.open_tickets}</strong>
                  <small>Open tickets</small>
                </Link>
                <Link to="/app/devices" className="fleet-load-tile">
                  <span className="fleet-load-icon tone-violet"><WifiOff size={18} /></span>
                  <strong>{h.devices_offline_est}</strong>
                  <small>Devices offline (est.)</small>
                </Link>
              </div>
            </Card>
            <Card>
              <SectionHeader eyebrow="Trend snapshot" title="Fleet scale at a glance" subtitle="Relative volumes of active customers, devices and presence. Illustrative comparison of current counts — not a time series." />
              <AreaChart
                series={[{
                  name: "Current scale",
                  color: "var(--accent)",
                  values: [h.customers_total, h.customers_active, h.devices_total, h.devices_active, h.devices_seen_24h, h.devices_offline_est, h.open_work_orders, h.open_tickets],
                }]}
                labels={["Customers", "Active", "Devices", "Active dev.", "Seen 24h", "Offline", "Work orders", "Tickets"]}
                height={220}
                showLegend={false}
                formatValue={(v) => String(Math.round(v))}
                ariaLabel="Fleet scale comparison across customers, devices, work orders and tickets"
              />
            </Card>
          </div>

          <Card>
            <SectionHeader
              eyebrow="Tenants"
              title="Customer fleet roster"
              subtitle="Metadata snapshot embedded in the health response. Open a customer to manage lifecycle, plans and assistant gates."
              actions={<Badge tone="neutral">{h.customers.length} tenant{h.customers.length === 1 ? "" : "s"}</Badge>}
            />
            <DataTable
              rows={h.customers}
              columns={columns}
              rowKey={(c) => c.id}
              pageSize={12}
              searchPlaceholder="Search customer name, slug or status…"
              initialSort={{ key: "customer", dir: "asc" }}
              emptyIcon={<Building2 size={24} />}
              emptyTitle="No customer tenants"
              emptyDescription="Onboard a customer from the Customers page to populate fleet health."
            />
          </Card>

          <div className="page-note">
            <span className="page-note-icon" aria-hidden="true"><ShieldAlert size={16} /></span>
            <div>
              <strong>Metadata-only boundary.</strong> {h.note} Reading customer telemetry, farms, devices or reports requires a time-limited, audited service grant. Snapshot generated {fmtDateTime(h.generated_at)} ({timeAgo(h.generated_at)}).
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
