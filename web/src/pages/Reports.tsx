import { useMemo, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, BarChart3, CalendarClock, Download, FileBarChart2,
  FileJson, FileSpreadsheet, Plus, RefreshCw, ShieldCheck, TrendingUp,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtCompact, fmtDateTime, fmtNum, humanize, timeAgo, timeUntil } from "../lib/format";
import type { ExportJob, Farm, ReportOverview } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { BarChart, DonutChart } from "../components/Charts";
import TrustBadge from "../components/TrustBadge";
import { StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, CopyButton, ErrorState, Field, InlineAlert, Input, LoadingBlock,
  Modal, PageHeader, SectionHeader, Select, Toggle, useToast,
} from "../components/ui";

const EXPORT_TYPES = [
  { value: "telemetry", label: "Telemetry readings" },
  { value: "alerts", label: "Alerts" },
  { value: "tasks", label: "Tasks" },
  { value: "full", label: "Full organisation snapshot" },
];

export default function ReportsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const canCreate = can("exports.create", "org.manage");
  const canView = can("reports.view", "farm.view", "org.manage");

  const overviewRes = useResource(() => api.reportOverview(), [], { enabled: canView });
  const exportsRes = useResource(() => api.exports(), [], { enabled: can("exports.create", "org.manage", "reports.view") });
  const farmsRes = useResource(() => api.farms(), [], { enabled: canCreate });

  const overview: ReportOverview | null = overviewRes.data;
  const exportsList: ExportJob[] = exportsRes.data || [];
  const farms: Farm[] = farmsRes.data || [];

  const trust = overview?.trust_distribution || { Green: 0, Amber: 0, Red: 0 };
  const totalTrusted = trust.Green + trust.Amber + trust.Red;
  const zoneSummaries = overview?.zone_summaries || [];
  const energyItems = useMemo(
    () => Object.entries(overview?.energy_modes || {}).map(([label, value]) => ({ label: humanize(label), value })),
    [overview],
  );

  /* ---------------- export creation ---------------- */
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ type: "telemetry", format: "csv", farm_id: "", hours: "168", include_audit: true });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createdJob, setCreatedJob] = useState<ExportJob | null>(null);
  const [downloading, setDownloading] = useState<number | null>(null);

  const openExport = () => {
    setForm({ type: "telemetry", format: "csv", farm_id: "", hours: "168", include_audit: true });
    setFormError(null);
    setCreatedJob(null);
    setModalOpen(true);
  };

  const submitExport = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    const hours = Number(form.hours);
    if (!Number.isFinite(hours) || !Number.isInteger(hours) || hours < 1 || hours > 24 * 366) {
      setFormError("Time window must be a whole number of hours between 1 and 8,784 (366 days).");
      return;
    }
    setBusy(true);
    try {
      const farmIds = form.farm_id ? [Number(form.farm_id)] : undefined;
      const job = await api.createExport({
        type: form.type,
        format: form.format,
        hours,
        include_audit: form.include_audit,
        ...(farmIds ? { farm_ids: farmIds } : {}),
      });
      setCreatedJob(job);
      toast.push("Export generated. Download before it expires.", "success");
      await exportsRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create export");
    } finally {
      setBusy(false);
    }
  };

  const download = async (job: ExportJob) => {
    if (downloading !== null) return;
    setDownloading(job.id);
    try {
      await api.downloadExport(job);
      toast.push("Download started", "success");
      await exportsRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Download failed", "error");
    } finally {
      setDownloading(null);
    }
  };

  const zoneColumns: Column<ReportOverview["zone_summaries"][number]>[] = [
    {
      key: "zone",
      header: "Zone",
      render: (z) => (
        <div className="cell-main">
          <strong>{z.zone_name}</strong>
          <small>{z.farm_name || `Farm #${z.farm_id}`}</small>
        </div>
      ),
      sortValue: (z) => z.zone_name,
      searchValue: (z) => `${z.zone_name} ${z.farm_name || ""} ${z.advice || ""}`,
    },
    {
      key: "soil",
      header: "Soil moisture",
      render: (z) => (
        <span className="mono">
          {fmtNum(z.soil1, 0)} <span className="muted">/</span> {fmtNum(z.soil2, 0)}
        </span>
      ),
      sortValue: (z) => z.soil1 ?? -1,
    },
    {
      key: "batt",
      header: "Battery",
      render: (z) => (z.batt_soc === null ? <span className="muted">—</span> : <span className="mono">{fmtNum(z.batt_soc, 0)}%</span>),
      sortValue: (z) => z.batt_soc ?? -1,
    },
    {
      key: "trust",
      header: "Trust",
      render: (z) => <TrustBadge level={z.trust_level} score={z.trust_score} size="sm" />,
      sortValue: (z) => z.trust_level || "",
    },
    {
      key: "reading",
      header: "Last reading",
      render: (z) => (z.last_reading_at ? <span title={fmtDateTime(z.last_reading_at)}>{timeAgo(z.last_reading_at)}</span> : <span className="muted">Never</span>),
      sortValue: (z) => new Date(z.last_reading_at || 0).getTime(),
    },
    {
      key: "advice",
      header: "Latest advice",
      className: "cell-wrap",
      render: (z) => <span className="cell-advice">{z.advice || <span className="muted">No advice yet</span>}</span>,
    },
  ];

  const exportColumns: Column<ExportJob>[] = [
    {
      key: "job",
      header: "Export",
      render: (j) => (
        <div className="cell-main">
          <strong>#{j.id} · {humanize(String((j.scope as Record<string, unknown> | undefined)?.type || "export"))}</strong>
          <small>{fmtDateTime(j.created_at)}{j.scope && (j.scope as Record<string, unknown>).farm_ids ? " · farm-filtered" : " · all accessible farms"}</small>
        </div>
      ),
      sortValue: (j) => j.id,
      searchValue: (j) => `${j.id} ${j.format} ${j.status} ${JSON.stringify(j.scope || {})}`,
    },
    {
      key: "format",
      header: "Format",
      render: (j) => (
        <Badge tone={j.format === "json" ? "violet" : "blue"} icon={j.format === "json" ? <FileJson size={12} /> : <FileSpreadsheet size={12} />}>
          {j.format.toUpperCase()}
        </Badge>
      ),
      sortValue: (j) => j.format,
    },
    {
      key: "rows",
      header: "Rows",
      render: (j) => <span className="mono">{fmtCompact(j.row_count)}</span>,
      sortValue: (j) => j.row_count,
    },
    {
      key: "status",
      header: "Status",
      render: (j) => (
        <div className="cell-stack">
          <StatusBadge status={j.expires_at && new Date(j.expires_at).getTime() < Date.now() ? "expired" : j.status} />
          <small className="muted">{j.expires_at ? `Expires ${timeUntil(j.expires_at)}` : "No expiry recorded"}</small>
        </div>
      ),
      sortValue: (j) => j.status,
    },
    {
      key: "checksum",
      header: "Checksum",
      render: (j) => (
        <span className="mono small" title={j.checksum}>{j.checksum ? `${j.checksum.slice(0, 12)}…` : "—"}</span>
      ),
      searchValue: (j) => j.checksum || "",
    },
    {
      key: "actions",
      header: "Download",
      className: "cell-actions",
      render: (j) => {
        const expired = Boolean(j.expires_at && new Date(j.expires_at).getTime() < Date.now());
        return canCreate ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<Download size={13} />}
            loading={downloading === j.id}
            disabled={expired || downloading !== null}
            onClick={() => void download(j)}
          >
            {expired ? "Expired" : "Download"}
          </Button>
        ) : <span className="muted small">Export permission required</span>;
      },
    },
  ];

  if (!canView && !canCreate) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Intelligence" title="Reports & exports" subtitle="Operational reporting and audited exports." />
        <InlineAlert tone="warning" title="Reporting is not available for your role">
          Your role can still view live operations from the Field monitor and Alerts pages.
        </InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Intelligence"
        title="Reports & exports"
        subtitle="Operational overview across the farms you can access, plus audited, expiring exports of telemetry, alerts, tasks and audit excerpts."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={overviewRes.loading || exportsRes.loading} onClick={() => { void overviewRes.reload(true); void exportsRes.reload(true); }}>Refresh</Button>
            {canCreate && <Button variant="primary" icon={<Plus size={15} />} onClick={openExport}>New export</Button>}
          </>
        )}
      />

      {overviewRes.error && !overview ? (
        <ErrorState message={overviewRes.error} onRetry={() => void overviewRes.reload()} />
      ) : overviewRes.loading && !overview ? (
        <LoadingBlock label="Building operational overview" rows={6} />
      ) : overview ? (
        <>
          <div className="stat-grid stat-grid-4">
            <StatCard label="Farms in scope" value={overview.farms} sub={`${overview.zones} active zone${overview.zones === 1 ? "" : "s"}`} icon={<BarChart3 size={18} />} tone="green" />
            <StatCard label="Sensor devices" value={overview.devices} sub="Active assignments in scope" icon={<Activity size={18} />} tone="blue" />
            <StatCard label="Readings · 24 h" value={fmtCompact(overview.readings_24h)} sub={`Snapshot ${fmtDateTime(overview.generated_at)}`} icon={<TrendingUp size={18} />} tone="plain" />
            <StatCard label="Open alerts" value={overview.open_alerts} sub={`${overview.unresolved_critical} critical unresolved`} icon={<AlertTriangle size={18} />} tone={overview.unresolved_critical > 0 ? "red" : overview.open_alerts > 0 ? "amber" : "green"} />
          </div>

          <div className="report-grid">
            <Card>
              <SectionHeader eyebrow="Trust gate" title="Zone trust distribution" subtitle="Latest trust level per in-scope zone. Colour is always paired with text and score." />
              <div className="chart-split">
                <DonutChart
                  segments={[
                    { label: "Green", value: trust.Green, color: "var(--trust-green)" },
                    { label: "Amber", value: trust.Amber, color: "var(--trust-amber)" },
                    { label: "Red", value: trust.Red, color: "var(--trust-red)" },
                  ]}
                  centerValue={String(totalTrusted)}
                  centerLabel="zones"
                  ariaLabel={`Trust distribution: ${trust.Green} Green, ${trust.Amber} Amber, ${trust.Red} Red`}
                />
                <ul className="chart-key">
                  <li><span className="key-swatch key-green" aria-hidden="true" /><span><strong>Green</strong><small>Sensors agree and readings are fresh — {trust.Green} zone{trust.Green === 1 ? "" : "s"}</small></span></li>
                  <li><span className="key-swatch key-amber" aria-hidden="true" /><span><strong>Amber</strong><small>Anomaly detected — inspect before acting · {trust.Amber} zone{trust.Amber === 1 ? "" : "s"}</small></span></li>
                  <li><span className="key-swatch key-red" aria-hidden="true" /><span><strong>Red</strong><small>Reading blocked by trust gate · {trust.Red} zone{trust.Red === 1 ? "" : "s"}</small></span></li>
                </ul>
              </div>
            </Card>

            <Card>
              <SectionHeader eyebrow="Energy" title="Advisory energy decisions · 24 h" subtitle="Counts of energy-mode decisions recorded for in-scope zones." />
              <BarChart
                items={energyItems}
                height={210}
                ariaLabel="Energy modes recorded in last 24 hours"
                formatValue={(v) => String(Math.round(v))}
              />
            </Card>
          </div>

          <Card>
            <SectionHeader
              eyebrow="Zones"
              title="Zone summaries"
              subtitle="Latest validated reading, trust level and irrigation advice for each zone you can access."
              actions={<Badge tone="neutral">{zoneSummaries.length} zone{zoneSummaries.length === 1 ? "" : "s"}</Badge>}
            />
            <DataTable
              rows={zoneSummaries}
              columns={zoneColumns}
              rowKey={(z) => z.zone_id}
              pageSize={10}
              searchPlaceholder="Search zone, farm or advice…"
              emptyIcon={<BarChart3 size={24} />}
              emptyTitle="No zones with data yet"
              emptyDescription="Once farms and zones are created and devices report validated telemetry, summaries appear here."
            />
          </Card>
        </>
      ) : null}

      <Card>
        <SectionHeader
          eyebrow="Exports"
          title="Audited exports"
          subtitle="Exports are generated server-side, scoped to your organisation, checksummed and expire automatically. Downloads are written to the audit trail."
          actions={canCreate ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openExport}>Create export</Button> : undefined}
        />
        {exportsRes.error && !exportsRes.data ? (
          <ErrorState message={exportsRes.error} onRetry={() => void exportsRes.reload()} />
        ) : (
          <DataTable
            rows={exportsList}
            columns={exportColumns}
            rowKey={(j) => j.id}
            loading={exportsRes.loading}
            error={exportsRes.error}
            onRetry={() => void exportsRes.reload()}
            pageSize={8}
            searchPlaceholder="Search exports by type, format or status…"
            emptyIcon={<FileBarChart2 size={24} />}
            emptyTitle="No exports generated yet"
            emptyDescription={canCreate ? "Create an export of telemetry, alerts, tasks or a full snapshot. Files are held only for a limited retention window." : "Exports created by your organisation's managers or owners will appear here."}
            emptyAction={canCreate ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openExport}>Create first export</Button> : undefined}
          />
        )}
        <p className="page-updated muted small"><ShieldCheck size={12} aria-hidden="true" /> Export access requires the exports.create or org.manage permission. Tenant isolation and farm scope are enforced server-side.</p>
      </Card>

      <Card className="guide-card">
        <SectionHeader eyebrow="How it works" title="What is included in an export" />
        <div className="meta-grid meta-grid-3">
          <div className="kv"><span className="kv-label">Telemetry</span><span className="kv-value">Validated readings for in-scope zones within the chosen hour window, with trust results.</span></div>
          <div className="kv"><span className="kv-label">Alerts &amp; tasks</span><span className="kv-value">Alert events, acknowledgements, resolutions and task records for accessible farms.</span></div>
          <div className="kv"><span className="kv-label">Full snapshot</span><span className="kv-value">Organisation, farm, zone, device and member data plus audit excerpts when include-audit is on.</span></div>
        </div>
      </Card>

      <Modal
        open={modalOpen}
        onClose={() => { if (!busy) setModalOpen(false); }}
        title={createdJob ? "Export ready" : "Create export"}
        description={createdJob ? `Export #${createdJob.id} was generated and is ready to download before it expires.` : "Choose what to include. The server enforces tenant, farm and permission scope."}
        size="lg"
        footer={createdJob ? (
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)}>Close</Button>
            <Button variant="primary" icon={<Download size={15} />} loading={downloading === createdJob.id} onClick={() => void download(createdJob)}>Download export</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<FileBarChart2 size={15} />} onClick={(e) => void submitExport(e as unknown as FormEvent)}>Generate export</Button>
          </>
        )}
      >
        {createdJob ? (
          <div className="stack-gap">
            <InlineAlert tone="success" title="Export generated">
              {fmtCompact(createdJob.row_count)} rows in {createdJob.format.toUpperCase()} format.
              {createdJob.expires_at ? ` Download before ${fmtDateTime(createdJob.expires_at)} (${timeUntil(createdJob.expires_at)}).` : ""}
            </InlineAlert>
            <div className="meta-grid meta-grid-2">
              <div className="kv"><span className="kv-label">Rows</span><span className="kv-value mono">{createdJob.row_count}</span></div>
              <div className="kv"><span className="kv-label">Checksum</span><span className="kv-value mono small">{createdJob.checksum || "—"}</span></div>
              <div className="kv"><span className="kv-label">Format</span><span className="kv-value">{createdJob.format.toUpperCase()}</span></div>
              <div className="kv"><span className="kv-label">Expires</span><span className="kv-value">{fmtDateTime(createdJob.expires_at)}</span></div>
            </div>
            {createdJob.checksum && (
              <div className="row wrap gap-sm">
                <CopyButton value={createdJob.checksum} label="Copy checksum" />
              </div>
            )}
          </div>
        ) : (
          <>
            {formError && <InlineAlert tone="danger" title="Could not create export">{formError}</InlineAlert>}
            <form className="form-grid" onSubmit={submitExport}>
              <Field label="Export type" htmlFor="ex-type" required>
                <Select id="ex-type" data-autofocus value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  {EXPORT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </Select>
              </Field>
              <Field label="Format" htmlFor="ex-format" required>
                <Select id="ex-format" value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value })}>
                  <option value="csv">CSV — spreadsheet friendly</option>
                  <option value="json">JSON — structured data</option>
                </Select>
              </Field>
              <Field label="Farm scope" htmlFor="ex-farm" hint="Leave as all accessible farms or narrow to one farm.">
                <Select id="ex-farm" value={form.farm_id} onChange={(e) => setForm({ ...form, farm_id: e.target.value })}>
                  <option value="">All farms I can access</option>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </Select>
              </Field>
              <Field label="Time window (hours)" htmlFor="ex-hours" required hint="1 to 8,784 hours (up to 366 days). Telemetry and alerts use this window.">
                <Input id="ex-hours" type="number" min={1} max={8784} step={1} value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} />
              </Field>
              <div className="span-2">
                <Toggle
                  checked={form.include_audit}
                  onChange={(v) => setForm({ ...form, include_audit: v })}
                  label="Include audit excerpts"
                  description="Adds relevant audit entries to full snapshots. Audit contains actor IDs and action metadata."
                />
              </div>
              <InlineAlert tone="info" className="span-2">
                Exports are scoped to your organisation and farms you can access. They are checksummed, expire automatically and every download is audited. Handle exported files according to your organisation's data policy.
              </InlineAlert>
              <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
            </form>
          </>
        )}
      </Modal>

      {overview && overview.zones === 0 && (
        <InlineAlert tone="info" title="No operational data yet">
          Reports fill in as farms, zones, devices and validated sensor readings are added. Check back after devices are provisioned and reporting.
        </InlineAlert>
      )}
    </div>
  );
}
