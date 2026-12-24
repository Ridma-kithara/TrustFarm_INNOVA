import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle, BellRing, Check, CheckCheck, Clock, MapPin, RefreshCw, ShieldAlert, UserCheck,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo } from "../lib/format";
import type { Alert, Member, Zone } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { SeverityBadge, StatCard, StatusBadge } from "../components/Bits";
import {
  Button, Card, Field, InlineAlert, Modal, PageHeader, Select, Textarea, useToast,
} from "../components/ui";

export default function AlertsPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const canManage = can("alerts.manage");
  const canAssign = can("members.manage");

  const alertsRes = useResource(() => api.alerts({ limit: 200 }), [], { pollMs: 30000 });
  const zonesRes = useResource(() => api.allZones(), [], { enabled: can("farm.view", "telemetry.view") });
  const membersRes = useResource(() => api.members(), [], { enabled: canManage && canAssign });

  const alerts = alertsRes.data || [];
  const zoneMap = useMemo(() => {
    const m = new Map<number, Zone>();
    for (const z of zonesRes.data || []) m.set(z.id, z);
    return m;
  }, [zonesRes.data]);

  const [statusFilter, setStatusFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [busyId, setBusyId] = useState<number | null>(null);

  const [resolveTarget, setResolveTarget] = useState<Alert | null>(null);
  const [resolveNote, setResolveNote] = useState("");
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolveBusy, setResolveBusy] = useState(false);

  const [assignTarget, setAssignTarget] = useState<Alert | null>(null);
  const [assignMemberId, setAssignMemberId] = useState("");
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignBusy, setAssignBusy] = useState(false);

  const open = alerts.filter((a) => a.status === "open").length;
  const ack = alerts.filter((a) => a.status === "acknowledged").length;
  const resolved = alerts.filter((a) => a.status === "resolved").length;
  const criticalOpen = alerts.filter((a) => a.severity === "critical" && a.status !== "resolved").length;

  const acknowledge = async (a: Alert) => {
    if (busyId) return;
    setBusyId(a.id);
    try {
      await api.ackAlert(a.id);
      toast.push(`Alert acknowledged`, "success");
      await alertsRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not acknowledge alert", "error");
    } finally {
      setBusyId(null);
    }
  };

  const submitResolve = async () => {
    if (!resolveTarget || resolveBusy) return;
    setResolveError(null);
    setResolveBusy(true);
    try {
      await api.resolveAlert(resolveTarget.id, resolveNote.trim() || undefined);
      toast.push("Alert resolved", "success");
      setResolveTarget(null);
      setResolveNote("");
      await alertsRes.reload(true);
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : "Could not resolve alert");
    } finally {
      setResolveBusy(false);
    }
  };

  const submitAssign = async () => {
    if (!assignTarget || assignBusy) return;
    setAssignError(null);
    setAssignBusy(true);
    try {
      await api.assignAlert(assignTarget.id, assignMemberId ? Number(assignMemberId) : null);
      toast.push("Alert assignment updated", "success");
      setAssignTarget(null);
      setAssignMemberId("");
      await alertsRes.reload(true);
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : "Could not assign alert");
    } finally {
      setAssignBusy(false);
    }
  };

  const columns: Column<Alert>[] = [
    {
      key: "severity", header: "Severity",
      render: (a) => <SeverityBadge severity={a.severity} />,
      sortValue: (a) => (a.severity === "critical" ? 3 : a.severity === "warning" ? 2 : 1),
    },
    {
      key: "message", header: "Alert",
      render: (a) => (
        <div className="cell-main">
          <strong>{a.message}</strong>
          <small className="mono">{a.code} · Alert #{a.id}</small>
        </div>
      ),
      sortValue: (a) => a.message,
      searchValue: (a) => `${a.message} ${a.code} ${a.severity} ${a.status}`,
    },
    {
      key: "zone", header: "Location",
      render: (a) => {
        const z = a.zone_id ? zoneMap.get(a.zone_id) : null;
        return z ? (
          <div className="cell-main"><strong>{z.name}</strong><small>{z.farm || "Farm"}</small></div>
        ) : (
          <span className="muted">{a.zone_id ? `Zone #${a.zone_id}` : "Organisation-wide"}</span>
        );
      },
      sortValue: (a) => zoneMap.get(a.zone_id || -1)?.name || "",
    },
    {
      key: "ts", header: "Raised",
      render: (a) => <span title={fmtDateTime(a.ts)}>{timeAgo(a.ts)}</span>,
      sortValue: (a) => new Date(a.ts).getTime(),
    },
    {
      key: "status", header: "Status",
      render: (a) => (
        <div className="cell-stack">
          <StatusBadge status={a.status} />
          {a.assigned_to && <small className="muted">Assigned to user #{a.assigned_to}</small>}
          {a.acknowledged_at && <small className="muted">Ack {timeAgo(a.acknowledged_at)}</small>}
        </div>
      ),
      sortValue: (a) => a.status,
    },
    ...(canManage ? [{
      key: "actions", header: "Actions", className: "cell-actions",
      render: (a: Alert) => (
        <div className="row-actions">
          {a.status === "open" && (
            <Button size="sm" variant="secondary" icon={<Check size={13} />} loading={busyId === a.id} disabled={a.status !== "open"} onClick={() => void acknowledge(a)}>
              Acknowledge
            </Button>
          )}
          {a.status !== "resolved" && (
            <Button size="sm" variant="primary" icon={<CheckCheck size={13} />} onClick={() => { setResolveTarget(a); setResolveNote(""); setResolveError(null); }}>
              Resolve
            </Button>
          )}
          {canAssign && a.status !== "resolved" && (
            <Button size="sm" variant="ghost" icon={<UserCheck size={13} />} onClick={() => { setAssignTarget(a); setAssignMemberId(a.assigned_to ? String(a.assigned_to) : ""); setAssignError(null); }}>
              Assign
            </Button>
          )}
          {a.status === "resolved" && <span className="muted small">Closed {timeAgo(a.resolved_at)}</span>}
        </div>
      ),
    } satisfies Column<Alert>] : []),
  ];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Operations"
        title="Alerts"
        subtitle="Acknowledge anomalies, assign follow-up and record resolutions. Alerts never trigger equipment automatically."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={alertsRes.loading} onClick={() => void alertsRes.reload()}>Refresh</Button>
            {can("farm.view", "telemetry.view") && <Button variant="secondary" icon={<MapPin size={15} />} onClick={() => navigate("/app/field")}>Field monitor</Button>}
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Open" value={open} sub="Awaiting acknowledgement" icon={<BellRing size={18} />} tone={open > 0 ? "amber" : "green"} loading={alertsRes.loading && !alertsRes.data} />
        <StatCard label="Acknowledged" value={ack} sub="Being investigated" icon={<Clock size={18} />} tone="blue" loading={alertsRes.loading && !alertsRes.data} />
        <StatCard label="Critical unresolved" value={criticalOpen} sub="Requires immediate review" icon={<ShieldAlert size={18} />} tone={criticalOpen > 0 ? "red" : "green"} loading={alertsRes.loading && !alertsRes.data} />
        <StatCard label="Resolved" value={resolved} sub="Kept for audit history" icon={<CheckCheck size={18} />} tone="plain" loading={alertsRes.loading && !alertsRes.data} />
      </div>

      <Card>
        <DataTable
          rows={alerts}
          columns={columns}
          rowKey={(a) => a.id}
          loading={alertsRes.loading}
          error={alertsRes.error}
          onRetry={() => void alertsRes.reload()}
          pageSize={10}
          searchPlaceholder="Search alerts by message, code or status…"
          filter={(a) => (statusFilter === "all" || a.status === statusFilter) && (severityFilter === "all" || a.severity === severityFilter)}
          initialSort={{ key: "ts", dir: "desc" }}
          emptyIcon={<ShieldAlert size={24} />}
          emptyTitle="No alerts in this view"
          emptyDescription="Alerts are raised from validated telemetry anomalies, device health issues and workflow escalations."
          toolbarExtra={(
            <>
              <label className="inline-select">
                <span>Status</span>
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
                  <option value="all">All statuses</option>
                  <option value="open">Open</option>
                  <option value="acknowledged">Acknowledged</option>
                  <option value="resolved">Resolved</option>
                </Select>
              </label>
              <label className="inline-select">
                <span>Severity</span>
                <Select value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value)} aria-label="Filter by severity">
                  <option value="all">All severities</option>
                  <option value="critical">Critical</option>
                  <option value="warning">Warning</option>
                  <option value="info">Info</option>
                </Select>
              </label>
            </>
          )}
        />
      </Card>

      {!canManage && (
        <InlineAlert tone="info">Your role can view alerts but not acknowledge, resolve or assign them.</InlineAlert>
      )}

      <Modal
        open={resolveTarget !== null}
        onClose={() => { if (!resolveBusy) setResolveTarget(null); }}
        title="Resolve alert"
        description={resolveTarget ? `${resolveTarget.message} · Alert #${resolveTarget.id}` : undefined}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={resolveBusy} onClick={() => setResolveTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={resolveBusy} icon={<CheckCheck size={15} />} onClick={() => void submitResolve()}>Mark resolved</Button>
          </>
        )}
      >
        {resolveError && <InlineAlert tone="danger" title="Could not resolve alert">{resolveError}</InlineAlert>}
        <div className="stack-gap">
          <p className="muted">Resolving closes the alert for your team but keeps it in history. If the underlying field condition may persist, verify it before resolving.</p>
          <Field label="Resolution note" htmlFor="resolve-note" hint="Optional, up to 1000 characters. Recorded in the audit trail.">
            <Textarea id="resolve-note" data-autofocus rows={4} value={resolveNote} onChange={(e) => setResolveNote(e.target.value)} placeholder="e.g. Inspected probe, reset sensor cable and confirmed reading" maxLength={1000} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={assignTarget !== null}
        onClose={() => { if (!assignBusy) setAssignTarget(null); }}
        title="Assign alert"
        description={assignTarget ? `${assignTarget.message} · Alert #${assignTarget.id}` : undefined}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={assignBusy} onClick={() => setAssignTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={assignBusy} onClick={() => void submitAssign()}>Save assignment</Button>
          </>
        )}
      >
        {assignError && <InlineAlert tone="danger" title="Could not assign alert">{assignError}</InlineAlert>}
        <Field label="Assign to team member" htmlFor="assign-member" hint="Only active members of this organisation are listed. Leave unassigned to clear.">
          <Select id="assign-member" data-autofocus value={assignMemberId} onChange={(e) => setAssignMemberId(e.target.value)}>
            <option value="">Unassigned</option>
            {(membersRes.data || []).filter((m: Member) => m.status === "active").map((m) => (
              <option key={m.id} value={m.user_id}>{m.name || m.email} · {humanize(m.role)}</option>
            ))}
          </Select>
        </Field>
        {membersRes.error && <p className="form-error">{membersRes.error}</p>}
      </Modal>
    </div>
  );
}
