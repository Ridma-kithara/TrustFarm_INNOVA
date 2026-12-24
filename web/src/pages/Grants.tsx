import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Ban, CalendarClock, CheckCircle2, Clock, Handshake, Plus, RefreshCw, ShieldCheck, UserCheck,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeUntil } from "../lib/format";
import type { Organization, PlatformFarmRef, PlatformStaff, ServiceGrant } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { StatCard } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, ErrorState, Field, InlineAlert, Input, LoadingBlock, Modal,
  PageHeader, SectionHeader, Select, Textarea, useToast,
} from "../components/ui";

const SCOPES = [
  { value: "read", label: "Read — view customer farms and data in scope", hint: "Read-only customer workspace access. No writes." },
  { value: "write", label: "Write — read plus operate tasks and records", hint: "Read and write customer records within the grant scope." },
  { value: "support", label: "Support — troubleshoot the customer workspace", hint: "Support access to investigate and resolve customer issues." },
  { value: "work_order", label: "Work order — perform scheduled field work", hint: "Field work linked to a work order. Completing the work order revokes the grant." },
];

function grantTone(g: ServiceGrant): "green" | "amber" | "red" | "neutral" {
  if (g.active) return "green";
  if (g.status === "revoked" || g.revoked_at) return "red";
  if (g.status === "active" && g.ends_at && new Date(g.ends_at).getTime() <= Date.now()) return "amber";
  return "neutral";
}

function grantStateLabel(g: ServiceGrant): string {
  if (g.active) return "Active";
  if (g.status === "revoked" || g.revoked_at) return "Revoked";
  if (g.status === "expired" || (g.ends_at && new Date(g.ends_at).getTime() <= Date.now())) return "Expired";
  return humanize(g.status);
}

export default function GrantsPage() {
  const { isPlatform, can, me } = useAuth();
  const toast = useToast();
  const canView = isPlatform
    ? can("platform.support", "workorders.manage", "orgs.manage")
    : can("grants.manage", "org.manage");
  const canManage = isPlatform && can("platform.support", "workorders.manage", "orgs.manage");

  const grantsRes = useResource(() => api.serviceGrants(), [], { enabled: canView, pollMs: 45000 });
  const grants: ServiceGrant[] = grantsRes.data || [];
  const staffRes = useResource(() => api.platformStaff(), [], { enabled: canView && isPlatform });
  const customersRes = useResource(() => api.platformCustomers(), [], { enabled: canView && isPlatform });
  const staff: PlatformStaff[] = staffRes.data || [];
  const customers: Organization[] = customersRes.data || [];

  const orgName = useMemo(() => new Map(customers.map((c) => [c.id, c.name])), [customers]);
  const staffName = useMemo(() => new Map(staff.map((s) => [s.user_id, s.name || s.email || `User #${s.user_id}`])), [staff]);

  const active = grants.filter((g) => g.active);
  const expired = grants.filter((g) => !g.active && !g.revoked_at && g.ends_at && new Date(g.ends_at).getTime() <= Date.now());
  const revoked = grants.filter((g) => g.status === "revoked" || Boolean(g.revoked_at));

  /* Create grant */
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    org_id: "", user_id: "", farm_id: "", scope: "read", reason: "", hours: "2",
  });
  const [orgFarms, setOrgFarms] = useState<PlatformFarmRef[]>([]);
  const [farmsLoading, setFarmsLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!createOpen || !form.org_id) { setOrgFarms([]); return; }
    let cancelled = false;
    setFarmsLoading(true);
    api.platformCustomerFarms(Number(form.org_id))
      .then((rows) => { if (!cancelled) setOrgFarms(rows); })
      .catch(() => { if (!cancelled) setOrgFarms([]); })
      .finally(() => { if (!cancelled) setFarmsLoading(false); });
    return () => { cancelled = true; };
  }, [createOpen, form.org_id]);

  const openCreate = () => {
    setForm({
      org_id: customers[0] ? String(customers[0].id) : "", user_id: me?.id ? String(me.id) : "",
      farm_id: "", scope: "read", reason: "", hours: "2",
    });
    setOrgFarms([]);
    setFormError(null);
    setCreateOpen(true);
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.org_id) { setFormError("Select the customer organisation."); return; }
    const hours = Number(form.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) { setFormError("Duration must be a whole number of hours between 1 and 168 (7 days)."); return; }
    if (form.reason.trim().length < 5) { setFormError("Record a business reason of at least 5 characters."); return; }
    setBusy(true);
    try {
      await api.createGrant({
        org_id: Number(form.org_id),
        ...(form.user_id ? { user_id: Number(form.user_id) } : {}),
        ...(form.farm_id ? { farm_id: Number(form.farm_id) } : {}),
        scope: form.scope,
        reason: form.reason.trim(),
        hours,
      });
      toast.push("Service grant created — time-limited and audited", "success");
      setCreateOpen(false);
      await grantsRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create service grant");
    } finally {
      setBusy(false);
    }
  };

  /* Revoke grant */
  const [revokeTarget, setRevokeTarget] = useState<ServiceGrant | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const doRevoke = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeBusy(true);
    try {
      await api.revokeGrant(revokeTarget.id);
      toast.push(`Grant #${revokeTarget.id} revoked`, "success");
      setRevokeTarget(null);
      await grantsRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not revoke grant", "error");
    } finally {
      setRevokeBusy(false);
    }
  };

  const columns: Column<ServiceGrant>[] = [
    {
      key: "grant",
      header: isPlatform ? "Customer & grantee" : "Grant",
      render: (g) => (
        <div className="cell-main">
          <strong>#{g.id} · {isPlatform ? (orgName.get(g.org_id) || `Customer org #${g.org_id}`) : `Grant #${g.id}`}</strong>
          <small>
            {isPlatform ? `${staffName.get(g.user_id) || g.user_email || `User #${g.user_id}`}` : `For ${g.user_email || `user #${g.user_id}`}`}
            {g.user_id === me?.id ? " · you" : ""}
            {g.work_order_id ? ` · work order #${g.work_order_id}` : ""}
          </small>
        </div>
      ),
      sortValue: (g) => g.id,
      searchValue: (g) => `${g.id} ${g.org_id} ${orgName.get(g.org_id) || ""} ${g.user_id} ${g.user_email || ""} ${staffName.get(g.user_id) || ""} ${g.reason} ${g.scope}`,
    },
    {
      key: "scope",
      header: "Scope",
      render: (g) => (
        <div className="cell-stack">
          <Badge tone="violet" icon={<Handshake size={12} />}>{humanize(g.scope)}</Badge>
          <small className="muted">{g.farm_id ? `Farm #${g.farm_id}` : "Whole organisation"}</small>
        </div>
      ),
      sortValue: (g) => g.scope,
    },
    {
      key: "state",
      header: "State",
      render: (g) => (
        <div className="cell-stack">
          <Badge tone={grantTone(g)}>{grantStateLabel(g)}</Badge>
          {g.active && g.ends_at && <small className="muted">Ends {timeUntil(g.ends_at)}</small>}
          {g.active && g.farm_id === null && <small className="muted">All farms in tenant</small>}
        </div>
      ),
      sortValue: (g) => (g.active ? 0 : 1),
    },
    {
      key: "window",
      header: "Validity",
      render: (g) => (
        <div className="cell-stack">
          <span>{fmtDateTime(g.starts_at)}</span>
          <small className="muted">→ {fmtDateTime(g.ends_at)}</small>
        </div>
      ),
      sortValue: (g) => new Date(g.ends_at).getTime(),
    },
    {
      key: "reason",
      header: "Reason",
      className: "cell-wrap",
      render: (g) => <span className="cell-advice">{g.reason}</span>,
      searchValue: (g) => g.reason,
    },
    {
      key: "revoked",
      header: "Revoked",
      render: (g) => g.revoked_at ? <span>{fmtDateTime(g.revoked_at)}</span> : <span className="muted">—</span>,
      sortValue: (g) => (g.revoked_at ? new Date(g.revoked_at).getTime() : 0),
    },
    ...(canManage ? [{
      key: "actions",
      header: "Actions",
      className: "cell-actions",
      render: (g: ServiceGrant) => g.active
        ? <Button size="sm" variant="ghost" icon={<Ban size={13} />} onClick={() => setRevokeTarget(g)}>Revoke</Button>
        : <span className="muted small">—</span>,
    } satisfies Column<ServiceGrant>] : []),
  ];

  if (!canView) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow={isPlatform ? "Platform" : "Workspace"} title="Service grants" subtitle="Time-limited cross-tenant access grants." />
        <InlineAlert tone="warning" title={isPlatform ? "Permission required" : "Not available for your role"}>
          {isPlatform
            ? "Service grant management requires platform.support, workorders.manage or orgs.manage."
            : "Only organisation owners and administrators with grants.manage can review service grants for this organisation."}
        </InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow={isPlatform ? "Governance" : "Workspace"}
        title="Service grants"
        subtitle={isPlatform
          ? "Time-bound, explicitly reasoned access for platform staff to customer workspaces. Grants are scoped to a tenant and optionally one farm, expire automatically and are audited."
          : "Time-limited access your organisation has granted to platform staff or technicians. Access ends automatically at the expiry time and every action is audited."}
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={grantsRes.loading} onClick={() => void grantsRes.reload(true)}>Refresh</Button>
            {canManage && <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>New service grant</Button>}
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Active grants" value={active.length} sub="Currently valid, time-limited access" icon={<ShieldCheck size={18} />} tone={active.length > 0 ? "violet" : "plain"} loading={grantsRes.loading && !grantsRes.data} />
        <StatCard label="Expired" value={expired.length} sub="Reached their expiry time" icon={<Clock size={18} />} tone={expired.length > 0 ? "amber" : "plain"} loading={grantsRes.loading && !grantsRes.data} />
        <StatCard label="Revoked" value={revoked.length} sub="Ended early by an operator" icon={<Ban size={18} />} tone={revoked.length > 0 ? "red" : "plain"} loading={grantsRes.loading && !grantsRes.data} />
        <StatCard label="Total recorded" value={grants.length} sub="Up to the most recent 100 grants in scope" icon={<Handshake size={18} />} tone="plain" loading={grantsRes.loading && !grantsRes.data} />
      </div>

      <InlineAlert tone="info" title={isPlatform ? "Least-privilege support access" : "What service grants mean"}>
        {isPlatform
          ? "Platform staff cannot read customer farms, devices, telemetry or reports without an active grant. Create a grant with the narrowest scope and duration needed, record why, and revoke it as soon as the work is done. Grants are checked on every request."
          : "Platform staff can only open your workspace through an active grant. You can see who has access, which scope and farm they are limited to, why it was granted and when it expires. If something looks wrong, contact TrustFarm support or your account manager immediately."}
      </InlineAlert>

      <Card>
        <SectionHeader
          eyebrow="Cross-tenant access"
          title="Grant register"
          subtitle="Active, expired and revoked grants in this scope. Active grants automatically stop working at their end time."
        />
        {grantsRes.error && !grantsRes.data ? (
          <ErrorState message={grantsRes.error} onRetry={() => void grantsRes.reload()} />
        ) : grantsRes.loading && !grantsRes.data ? (
          <LoadingBlock label="Loading service grants" rows={5} />
        ) : (
          <DataTable
            rows={grants}
            columns={columns}
            rowKey={(g) => g.id}
            pageSize={10}
            searchPlaceholder="Search grants by customer, staff, scope, reason or state…"
            initialSort={{ key: "grant", dir: "desc" }}
            emptyIcon={<Handshake size={24} />}
            emptyTitle="No service grants recorded"
            emptyDescription={isPlatform ? "Create a grant when platform staff need time-limited access to a customer workspace." : "Your organisation has not granted any platform service access."}
            emptyAction={canManage ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Create first grant</Button> : undefined}
          />
        )}
      </Card>

      <Modal
        open={createOpen}
        onClose={() => { if (!busy) setCreateOpen(false); }}
        title="New service grant"
        description="Grant time-limited, audited access for a platform staff member to one customer organisation."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<ShieldCheck size={15} />} onClick={(e) => void submitCreate(e as unknown as FormEvent)}>Create grant</Button>
          </>
        )}
      >
        {formError && <InlineAlert tone="danger" title="Could not create grant">{formError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitCreate}>
          <Field label="Customer organisation" htmlFor="gr-org" required className="span-2">
            <Select id="gr-org" data-autofocus value={form.org_id} onChange={(e) => setForm({ ...form, org_id: e.target.value, farm_id: "" })}>
              <option value="">Select a customer…</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({humanize(c.status)})</option>)}
            </Select>
          </Field>
          <Field label="Grant to" htmlFor="gr-user" hint="Leave as yourself or choose another platform staff member.">
            <Select id="gr-user" value={form.user_id} onChange={(e) => setForm({ ...form, user_id: e.target.value })}>
              <option value="">Myself ({me?.name || me?.email})</option>
              {staff.filter((s) => s.user_id !== me?.id).map((s) => (
                <option key={s.user_id} value={s.user_id}>{s.name || s.email} — {s.role_label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Farm scope" htmlFor="gr-farm" hint={farmsLoading ? "Loading customer farms…" : "Whole organisation is broader — prefer a single farm where possible."}>
            <Select id="gr-farm" value={form.farm_id} disabled={farmsLoading || !form.org_id} onChange={(e) => setForm({ ...form, farm_id: e.target.value })}>
              <option value="">Whole organisation (all farms)</option>
              {orgFarms.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.zone_count} zones)</option>)}
            </Select>
          </Field>
          <Field label="Scope" htmlFor="gr-scope" required hint={SCOPES.find((s) => s.value === form.scope)?.hint}>
            <Select id="gr-scope" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
              {SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </Select>
          </Field>
          <Field label="Duration (hours)" htmlFor="gr-hours" required hint="1 to 168 hours (7 days). Shorter is safer.">
            <Input id="gr-hours" type="number" min={1} max={168} step={1} value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} />
          </Field>
          <div className="form-divider span-2"><span>Reason &amp; approval</span></div>
          <Field label="Reason for access" htmlFor="gr-reason" required className="span-2" hint="At least 5 characters. Recorded in both platform and customer audit trails.">
            <Textarea id="gr-reason" rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Investigating sensor gateway outage on Farm A — ticket #123" maxLength={500} />
          </Field>
          <InlineAlert tone="warning" className="span-2">
            Service grants are powerful. The grantee is bound by the chosen scope and farm limit, every workspace action is attributed to their platform account, and the grant can be revoked here at any time. Completing a linked work order revokes work-order grants automatically.
          </InlineAlert>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      <ConfirmDialog
        open={revokeTarget !== null}
        onClose={() => { if (!revokeBusy) setRevokeTarget(null); }}
        onConfirm={() => void doRevoke()}
        busy={revokeBusy}
        title="Revoke this service grant?"
        confirmLabel="Revoke grant"
      >
        <p>
          Grant <strong>#{revokeTarget?.id}</strong> for <strong>{revokeTarget ? orgName.get(revokeTarget.org_id) || `customer org #${revokeTarget.org_id}` : ""}</strong> will stop working immediately.
          {revokeTarget?.user_id === me?.id
            ? " If you are currently in that customer workspace, you will lose access on your next request."
            : " The grantee's customer workspace access ends immediately."}
          {" "}The revocation is audited and cannot be undone.
        </p>
      </ConfirmDialog>
    </div>
  );
}

void CalendarClock;
void CheckCircle2;
void UserCheck;
