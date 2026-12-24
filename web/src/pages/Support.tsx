import { useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle, CheckCircle2, Clock, LifeBuoy, MessageSquare, Plus, RefreshCw, Send, ShieldAlert,
  Ticket, Timer, UserCheck,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo, timeUntil } from "../lib/format";
import type { Organization, PlatformStaff, SupportTicket } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { PriorityBadge, StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, ErrorState, Field, InlineAlert, Input, LoadingBlock, Modal,
  PageHeader, SectionHeader, Select, Textarea, Toggle, useToast,
} from "../components/ui";

const SLA_INFO: Record<string, { first: string; resolve: string; label: string }> = {
  P1: { first: "15 min", resolve: "4 h", label: "Critical — service down or data integrity at risk" },
  P2: { first: "1 h", resolve: "8 h", label: "High — major feature blocked" },
  P3: { first: "4 h", resolve: "24 h", label: "Normal — question or non-urgent issue" },
  P4: { first: "8 h", resolve: "72 h", label: "Low — cosmetic or request" },
};

function slaDue(due: string | null, done: string | null): { text: string; tone: "green" | "amber" | "red" | "neutral"; overdue: boolean } {
  if (!due) return { text: "No target", tone: "neutral", overdue: false };
  if (done) return { text: `Met · ${timeAgo(done)}`, tone: "green", overdue: false };
  const t = new Date(due).getTime();
  if (Number.isNaN(t)) return { text: "—", tone: "neutral", overdue: false };
  if (t <= Date.now()) {
    const mins = Math.max(1, Math.round((Date.now() - t) / 60000));
    const txt = mins < 60 ? `${mins}m overdue` : mins < 1440 ? `${Math.floor(mins / 60)}h overdue` : `${Math.floor(mins / 1440)}d overdue`;
    return { text: txt, tone: "red", overdue: true };
  }
  return { text: timeUntil(due), tone: "amber", overdue: false };
}

function SlaCell({ due, done, label }: { due: string | null; done: string | null; label: string }) {
  const s = slaDue(due, done);
  return (
    <div className="sla-cell">
      <span className="sla-label">{label}</span>
      <Badge tone={s.tone} icon={s.tone === "red" ? <AlertTriangle size={11} /> : s.tone === "green" ? <CheckCircle2 size={11} /> : <Clock size={11} />}>
        {s.text}
      </Badge>
      {due && <small className="muted">{fmtDateTime(due)}</small>}
    </div>
  );
}

function isBreached(t: SupportTicket): boolean {
  if (t.breached_at) return true;
  const now = Date.now();
  if (!t.first_responded_at && t.first_response_due_at && new Date(t.first_response_due_at).getTime() < now && !["resolved", "closed"].includes(t.status)) return true;
  if (!t.resolved_at && t.resolution_due_at && new Date(t.resolution_due_at).getTime() < now && !["resolved", "closed"].includes(t.status)) return true;
  return false;
}

/* ================================================================== */
/* Customer support                                                    */
/* ================================================================== */
export function CustomerSupportPage() {
  const { me, can } = useAuth();
  const toast = useToast();
  const canView = can("tickets.view", "tickets.create", "tickets.manage");
  const canCreate = can("tickets.create", "tickets.manage");
  const canClose = (me?.membership_role === "owner" || me?.membership_role === "admin");

  const ticketsRes = useResource(() => api.supportTickets(), [], { enabled: canView, pollMs: 30000 });
  const tickets: SupportTicket[] = ticketsRes.data || [];

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ subject: "", description: "", category: "general", priority: "P3" });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [detail, setDetail] = useState<SupportTicket | null>(null);
  const [closeTarget, setCloseTarget] = useState<SupportTicket | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);

  const openCreate = () => {
    setForm({ subject: "", description: "", category: "general", priority: "P3" });
    setFormError(null);
    setCreateOpen(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (form.subject.trim().length < 3) { setFormError("Subject must be at least 3 characters."); return; }
    if (form.description.trim().length < 5) { setFormError("Describe the issue in at least 5 characters."); return; }
    setBusy(true);
    try {
      const created = await api.createTicket({
        subject: form.subject.trim(),
        description: form.description.trim(),
        category: form.category,
        priority: form.priority,
      });
      toast.push(`Ticket #${created.id} opened — first response target ${SLA_INFO[form.priority]?.first || ""}`, "success");
      setCreateOpen(false);
      await ticketsRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not open support ticket");
    } finally {
      setBusy(false);
    }
  };

  const doClose = async () => {
    if (!closeTarget || closeBusy) return;
    setCloseBusy(true);
    try {
      const updated = await api.updateTicket(closeTarget.id, { status: "closed" });
      toast.push(`Ticket #${updated.id} closed`, "success");
      setCloseTarget(null);
      await ticketsRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not close ticket", "error");
    } finally {
      setCloseBusy(false);
    }
  };

  const openCount = tickets.filter((t) => !["resolved", "closed"].includes(t.status)).length;
  const waitingCount = tickets.filter((t) => t.status === "waiting_customer").length;
  const breachedCount = tickets.filter(isBreached).length;

  const columns: Column<SupportTicket>[] = [
    {
      key: "subject",
      header: "Ticket",
      render: (t) => (
        <div className="cell-main">
          <strong>{t.subject}</strong>
          <small>#{t.id} · {humanize(t.category)} · opened {timeAgo(t.created_at)}</small>
        </div>
      ),
      sortValue: (t) => t.subject,
      searchValue: (t) => `${t.id} ${t.subject} ${t.description} ${t.category} ${t.status} ${t.priority}`,
    },
    {
      key: "priority",
      header: "Priority",
      render: (t) => (
        <div className="cell-stack">
          <PriorityBadge priority={t.priority} />
          <small className="muted">Target {SLA_INFO[t.priority]?.resolve || "—"}</small>
        </div>
      ),
      sortValue: (t) => t.priority,
    },
    {
      key: "status",
      header: "Status",
      render: (t) => (
        <div className="cell-stack">
          <StatusBadge status={t.status} />
          {t.pause_reason && <small className="muted">{t.pause_reason}</small>}
        </div>
      ),
      sortValue: (t) => t.status,
    },
    {
      key: "first",
      header: "First response",
      render: (t) => <SlaCell due={t.first_response_due_at} done={t.first_responded_at} label="First response" />,
      sortValue: (t) => new Date(t.first_response_due_at || 0).getTime(),
    },
    {
      key: "resolution",
      header: "Resolution target",
      render: (t) => <SlaCell due={t.resolution_due_at} done={t.resolved_at} label="Resolution" />,
      sortValue: (t) => new Date(t.resolution_due_at || 0).getTime(),
    },
    {
      key: "actions",
      header: "Actions",
      className: "cell-actions",
      render: (t) => (
        <div className="row-actions">
          <Button size="sm" variant="secondary" onClick={() => setDetail(t)}>Details</Button>
          {canClose && ["resolved", "waiting_customer"].includes(t.status) && (
            <Button size="sm" variant="ghost" onClick={() => setCloseTarget(t)}>Close</Button>
          )}
        </div>
      ),
    },
  ];

  if (!canView) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Workspace" title="Support" subtitle="Get help from the TrustFarm service desk." />
        <InlineAlert tone="warning" title="Support is not available for your role">Ask your organisation owner or administrator to raise a ticket on your behalf.</InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Workspace"
        title="Support tickets"
        subtitle="Raise issues with the TrustFarm service desk. Priority targets are shown for first response and resolution."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={ticketsRes.loading} onClick={() => void ticketsRes.reload(true)}>Refresh</Button>
            {canCreate && <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>New ticket</Button>}
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Open tickets" value={openCount} sub={`${tickets.length} total ticket${tickets.length === 1 ? "" : "s"}`} icon={<LifeBuoy size={18} />} tone={openCount > 0 ? "blue" : "plain"} loading={ticketsRes.loading && !ticketsRes.data} />
        <StatCard label="Waiting on you" value={waitingCount} sub="Support needs your reply" icon={<MessageSquare size={18} />} tone={waitingCount > 0 ? "amber" : "plain"} loading={ticketsRes.loading && !ticketsRes.data} />
        <StatCard label="SLA at risk" value={breachedCount} sub="Past a response or resolution target" icon={<ShieldAlert size={18} />} tone={breachedCount > 0 ? "red" : "green"} loading={ticketsRes.loading && !ticketsRes.data} />
        <StatCard label="Resolved or closed" value={tickets.filter((t) => ["resolved", "closed"].includes(t.status)).length} sub="Completed tickets" icon={<CheckCircle2 size={18} />} tone="green" loading={ticketsRes.loading && !ticketsRes.data} />
      </div>

      <InlineAlert tone="info" title="How support works">
        Tickets are visible to your organisation's owners and administrators and to the platform support team. When support marks a ticket <strong>waiting on customer</strong>, reply through your account manager or the support channel you were given. Owners and administrators can close a ticket once it is resolved or waiting on you.
      </InlineAlert>

      <Card>
        <SectionHeader
          eyebrow="Service desk"
          title="Your tickets"
          subtitle="SLAs: P1 15 min / 4 h · P2 1 h / 8 h · P3 4 h / 24 h · P4 8 h / 72 h."
          actions={canCreate ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Open ticket</Button> : undefined}
        />
        <DataTable
          rows={tickets}
          columns={columns}
          rowKey={(t) => t.id}
          loading={ticketsRes.loading}
          error={ticketsRes.error}
          onRetry={() => void ticketsRes.reload()}
          pageSize={10}
          searchPlaceholder="Search subject, category, status or priority…"
          emptyIcon={<Ticket size={24} />}
          emptyTitle="No support tickets"
          emptyDescription={canCreate ? "Open a ticket when you need help with devices, data, assistant enablement or your account." : "Tickets raised by your organisation will appear here."}
          emptyAction={canCreate ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Open first ticket</Button> : undefined}
        />
      </Card>

      <Modal
        open={createOpen}
        onClose={() => { if (!busy) setCreateOpen(false); }}
        title="Open a support ticket"
        description="Describe the issue. Include device serials or zone names where relevant — never include passwords or API keys."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<Send size={15} />} onClick={(e) => void submit(e as unknown as FormEvent)}>Submit ticket</Button>
          </>
        )}
      >
        {formError && <InlineAlert tone="danger" title="Could not open ticket">{formError}</InlineAlert>}
        <form className="form-grid" onSubmit={submit}>
          <Field label="Subject" htmlFor="tk-subject" required className="span-2">
            <Input id="tk-subject" data-autofocus value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="Short summary of the issue" maxLength={200} />
          </Field>
          <Field label="Category" htmlFor="tk-category">
            <Select id="tk-category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="general">General</option>
              <option value="device">Device or telemetry</option>
              <option value="account">Account or people</option>
              <option value="data">Data or reports</option>
              <option value="assistant">Farm assistant</option>
              <option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Priority" htmlFor="tk-priority" required hint={SLA_INFO[form.priority]?.label}>
            <Select id="tk-priority" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              <option value="P1">P1 — Critical (15 min / 4 h)</option>
              <option value="P2">P2 — High (1 h / 8 h)</option>
              <option value="P3">P3 — Normal (4 h / 24 h)</option>
              <option value="P4">P4 — Low (8 h / 72 h)</option>
            </Select>
          </Field>
          <Field label="Description" htmlFor="tk-desc" required className="span-2" hint="What happened, when it started, which farm or zone is affected and what you expected.">
            <Textarea id="tk-desc" rows={5} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Describe the issue in detail…" maxLength={5000} />
          </Field>
          <InlineAlert tone="warning" className="span-2">
            Never include passwords, MFA codes, MQTT device credentials, invitation links or API keys in a support ticket.
          </InlineAlert>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail ? detail.subject : "Ticket details"}
        description={detail ? `Ticket #${detail.id} · ${humanize(detail.category)} · opened ${fmtDateTime(detail.created_at)}` : undefined}
        size="lg"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setDetail(null)}>Close</Button>
            {detail && canClose && ["resolved", "waiting_customer"].includes(detail.status) && (
              <Button variant="primary" onClick={() => { setCloseTarget(detail); setDetail(null); }}>Close ticket</Button>
            )}
          </>
        )}
      >
        {detail && (
          <div className="stack-gap">
            <div className="row wrap gap-sm">
              <StatusBadge status={detail.status} />
              <PriorityBadge priority={detail.priority} />
              {detail.pause_reason && <Badge tone="amber" icon={<Clock size={12} />}>{detail.pause_reason}</Badge>}
              {detail.complaint_flag && <Badge tone="red" icon={<AlertTriangle size={12} />}>Complaint logged</Badge>}
              {isBreached(detail) && <Badge tone="red" icon={<ShieldAlert size={12} />}>SLA breached</Badge>}
            </div>
            <div className="ticket-desc">
              <span className="eyebrow">Description</span>
              <p>{detail.description}</p>
            </div>
            <div className="meta-grid meta-grid-2">
              <div className="kv"><span className="kv-label">First response</span><span className="kv-value"><SlaCell due={detail.first_response_due_at} done={detail.first_responded_at} label="Target" /></span></div>
              <div className="kv"><span className="kv-label">Resolution</span><span className="kv-value"><SlaCell due={detail.resolution_due_at} done={detail.resolved_at} label="Target" /></span></div>
              <div className="kv"><span className="kv-label">Resolved</span><span className="kv-value">{detail.resolved_at ? fmtDateTime(detail.resolved_at) : "Not yet"}</span></div>
              <div className="kv"><span className="kv-label">Breached at</span><span className="kv-value">{detail.breached_at ? fmtDateTime(detail.breached_at) : "No breach recorded"}</span></div>
              {detail.root_cause_code && <div className="kv"><span className="kv-label">Root cause code</span><span className="kv-value">{detail.root_cause_code}</span></div>}
              {detail.complaint_outcome && <div className="kv"><span className="kv-label">Complaint outcome</span><span className="kv-value">{detail.complaint_outcome}</span></div>}
            </div>
            <p className="muted small">Support updates appear here when you refresh. Ticket status, priority and assignment are managed by the platform service desk. Your organisation's owner or administrator can close a ticket after it is resolved.</p>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={closeTarget !== null}
        onClose={() => { if (!closeBusy) setCloseTarget(null); }}
        onConfirm={() => void doClose()}
        busy={closeBusy}
        title="Close this support ticket?"
        confirmLabel="Close ticket"
      >
        <p>Ticket #{closeTarget?.id} — <strong>{closeTarget?.subject}</strong> will be marked closed. If the issue returns, open a new ticket and reference this one.</p>
      </ConfirmDialog>
    </div>
  );
}

/* ================================================================== */
/* Platform support inbox                                              */
/* ================================================================== */
export function PlatformSupportPage() {
  const { can } = useAuth();
  const toast = useToast();
  const allowed = can("tickets.manage");

  const ticketsRes = useResource(() => api.supportTickets(), [], { enabled: allowed, pollMs: 30000 });
  const staffRes = useResource(() => api.platformStaff(), [], { enabled: allowed });
  const orgsRes = useResource(() => api.platformCustomers(), [], { enabled: allowed });

  const tickets: SupportTicket[] = ticketsRes.data || [];
  const staff: PlatformStaff[] = staffRes.data || [];
  const orgs: Organization[] = orgsRes.data || [];
  const orgName = useMemo(() => new Map(orgs.map((o) => [o.id, o.name])), [orgs]);
  const staffName = useMemo(() => new Map(staff.map((s) => [s.user_id, s.name || s.email || `User #${s.user_id}`])), [staff]);

  const [selected, setSelected] = useState<SupportTicket | null>(null);
  const [edit, setEdit] = useState({
    status: "open", priority: "P3", assigned_to: "", complaint_flag: false,
    complaint_outcome: "", root_cause_code: "", pause_reason: "",
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const openEdit = (t: SupportTicket) => {
    setSelected(t);
    setEdit({
      status: t.status, priority: t.priority, assigned_to: t.assigned_to ? String(t.assigned_to) : "",
      complaint_flag: Boolean(t.complaint_flag), complaint_outcome: t.complaint_outcome || "",
      root_cause_code: t.root_cause_code || "", pause_reason: t.pause_reason || "",
    });
    setEditError(null);
  };

  const submitEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || editBusy) return;
    setEditError(null);
    if (edit.status === "waiting_customer" && edit.pause_reason.trim().length < 2) {
      setEditError("Add a short pause reason when waiting on the customer (e.g. awaiting re-test)."); return;
    }
    if (edit.complaint_flag && edit.complaint_outcome.trim().length === 0 && (edit.status === "resolved" || edit.status === "closed")) {
      setEditError("Record a complaint outcome before resolving or closing a flagged complaint."); return;
    }
    setEditBusy(true);
    try {
      const body: Record<string, unknown> = {
        status: edit.status,
        priority: edit.priority,
        complaint_flag: edit.complaint_flag,
      };
      if (edit.assigned_to) body.assigned_to = Number(edit.assigned_to);
      if (edit.complaint_outcome.trim()) body.complaint_outcome = edit.complaint_outcome.trim();
      if (edit.root_cause_code.trim()) body.root_cause_code = edit.root_cause_code.trim();
      if (edit.status === "waiting_customer") body.pause_reason = edit.pause_reason.trim();
      const updated = await api.updateTicket(selected.id, body);
      toast.push(`Ticket #${updated.id} updated`, "success");
      setSelected(null);
      await ticketsRes.reload(true);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Could not update ticket");
    } finally {
      setEditBusy(false);
    }
  };

  const [statusFilter, setStatusFilter] = useState("active");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [breachOnly, setBreachOnly] = useState(false);

  const openCount = tickets.filter((t) => !["resolved", "closed"].includes(t.status)).length;
  const unassignedCount = tickets.filter((t) => !t.assigned_to && !["resolved", "closed"].includes(t.status)).length;
  const breachedCount = tickets.filter(isBreached).length;
  const complaints = tickets.filter((t) => t.complaint_flag).length;

  const columns: Column<SupportTicket>[] = [
    {
      key: "ticket",
      header: "Ticket",
      render: (t) => (
        <div className="cell-main">
          <strong>{t.subject}</strong>
          <small>#{t.id} · {orgName.get(t.org_id) || `Org #${t.org_id}`} · {humanize(t.category)}</small>
        </div>
      ),
      sortValue: (t) => t.id,
      searchValue: (t) => `${t.id} ${t.subject} ${t.description} ${orgName.get(t.org_id) || t.org_id} ${t.category}`,
    },
    {
      key: "priority",
      header: "Priority",
      render: (t) => <PriorityBadge priority={t.priority} />,
      sortValue: (t) => t.priority,
    },
    {
      key: "status",
      header: "Status",
      render: (t) => (
        <div className="cell-stack">
          <StatusBadge status={t.status} />
          {t.pause_reason && <small className="muted">{t.pause_reason}</small>}
        </div>
      ),
      sortValue: (t) => t.status,
    },
    {
      key: "assignee",
      header: "Assignee",
      render: (t) => t.assigned_to ? <span>{staffName.get(t.assigned_to) || `User #${t.assigned_to}`}</span> : <Badge tone="amber">Unassigned</Badge>,
      sortValue: (t) => (t.assigned_to ? staffName.get(t.assigned_to) || "" : "zzz"),
    },
    {
      key: "sla",
      header: "SLA",
      render: (t) => (
        <div className="cell-stack">
          <SlaCell due={t.first_response_due_at} done={t.first_responded_at} label="First response" />
          {isBreached(t) && <Badge tone="red" icon={<ShieldAlert size={11} />}>Breached</Badge>}
        </div>
      ),
      sortValue: (t) => new Date(t.first_response_due_at || 0).getTime(),
    },
    {
      key: "flags",
      header: "Flags",
      render: (t) => (
        <div className="chip-wrap">
          {t.complaint_flag && <Badge tone="red" icon={<AlertTriangle size={11} />}>Complaint</Badge>}
          {t.root_cause_code && <Badge tone="outline">{t.root_cause_code}</Badge>}
          {!t.complaint_flag && !t.root_cause_code && <span className="muted">—</span>}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      className: "cell-actions",
      render: (t) => (
        <Button size="sm" variant="secondary" onClick={() => openEdit(t)}>Manage</Button>
      ),
    },
  ];

  if (!allowed) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Platform" title="Support inbox" subtitle="Customer service desk tickets." />
        <InlineAlert tone="warning" title="Support inbox permission required">Your platform role does not include tickets.manage.</InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform"
        title="Support inbox"
        subtitle="Triage customer tickets, assign owners, track SLA targets and record complaint outcomes. Support metadata is minimal and audited."
        actions={<Button variant="ghost" icon={<RefreshCw size={15} />} loading={ticketsRes.loading} onClick={() => void ticketsRes.reload(true)}>Refresh</Button>}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Active tickets" value={openCount} sub={`${tickets.length} total loaded`} icon={<Ticket size={18} />} tone={openCount > 0 ? "blue" : "plain"} loading={ticketsRes.loading && !ticketsRes.data} />
        <StatCard label="Unassigned" value={unassignedCount} sub="Active tickets without an owner" icon={<UserCheck size={18} />} tone={unassignedCount > 0 ? "amber" : "green"} loading={ticketsRes.loading && !ticketsRes.data} />
        <StatCard label="SLA breached or at risk" value={breachedCount} sub="Computed from response and resolution targets" icon={<Timer size={18} />} tone={breachedCount > 0 ? "red" : "green"} loading={ticketsRes.loading && !ticketsRes.data} />
        <StatCard label="Complaints logged" value={complaints} sub="Flagged tickets requiring outcome" icon={<AlertTriangle size={18} />} tone={complaints > 0 ? "amber" : "plain"} loading={ticketsRes.loading && !ticketsRes.data} />
      </div>

      <Card>
        <SectionHeader eyebrow="Service desk" title="All customer tickets" subtitle="SLA targets: P1 15 min / 4 h · P2 1 h / 8 h · P3 4 h / 24 h · P4 8 h / 72 h." />
        <DataTable
          rows={tickets}
          columns={columns}
          rowKey={(t) => t.id}
          loading={ticketsRes.loading}
          error={ticketsRes.error}
          onRetry={() => void ticketsRes.reload()}
          pageSize={12}
          searchPlaceholder="Search ticket, customer, category or description…"
          filter={(t) => {
            if (statusFilter === "active" && ["resolved", "closed"].includes(t.status)) return false;
            if (!["all", "active"].includes(statusFilter) && t.status !== statusFilter) return false;
            if (priorityFilter !== "all" && t.priority !== priorityFilter) return false;
            if (breachOnly && !isBreached(t)) return false;
            return true;
          }}
          toolbarExtra={(
            <>
              <label className="inline-select"><span>Status</span>
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter tickets by status">
                  <option value="active">Active (not resolved/closed)</option>
                  <option value="all">All statuses</option>
                  <option value="open">Open</option>
                  <option value="in_progress">In progress</option>
                  <option value="waiting_customer">Waiting customer</option>
                  <option value="resolved">Resolved</option>
                  <option value="closed">Closed</option>
                </Select>
              </label>
              <label className="inline-select"><span>Priority</span>
                <Select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} aria-label="Filter tickets by priority">
                  <option value="all">All priorities</option>
                  <option value="P1">P1 Critical</option>
                  <option value="P2">P2 High</option>
                  <option value="P3">P3 Normal</option>
                  <option value="P4">P4 Low</option>
                </Select>
              </label>
              <label className="inline-check">
                <input type="checkbox" checked={breachOnly} onChange={(e) => setBreachOnly(e.target.checked)} />
                <span>Breached only</span>
              </label>
            </>
          )}
          initialSort={{ key: "priority", dir: "asc" }}
          emptyIcon={<Ticket size={24} />}
          emptyTitle="No tickets match"
          emptyDescription="Adjust filters or wait for customers to raise support tickets."
        />
      </Card>

      <Modal
        open={selected !== null}
        onClose={() => { if (!editBusy) setSelected(null); }}
        title={selected ? `Manage ticket #${selected.id}` : "Manage ticket"}
        description={selected ? `${selected.subject} · ${orgName.get(selected.org_id) || `Org #${selected.org_id}`} · opened ${fmtDateTime(selected.created_at)}` : undefined}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={editBusy} onClick={() => setSelected(null)}>Cancel</Button>
            <Button variant="primary" loading={editBusy} icon={<CheckCircle2 size={15} />} onClick={(e) => void submitEdit(e as unknown as FormEvent)}>Save ticket</Button>
          </>
        )}
      >
        {selected && (
          <>
            {editError && <InlineAlert tone="danger" title="Could not update ticket">{editError}</InlineAlert>}
            <div className="ticket-desc">
              <span className="eyebrow">Customer description</span>
              <p>{selected.description}</p>
            </div>
            <div className="meta-grid meta-grid-3">
              <div className="kv"><span className="kv-label">First response</span><span className="kv-value"><SlaCell due={selected.first_response_due_at} done={selected.first_responded_at} label="Target" /></span></div>
              <div className="kv"><span className="kv-label">Resolution</span><span className="kv-value"><SlaCell due={selected.resolution_due_at} done={selected.resolved_at} label="Target" /></span></div>
              <div className="kv"><span className="kv-label">Breach</span><span className="kv-value">{selected.breached_at ? fmtDateTime(selected.breached_at) : "Not breached"}</span></div>
            </div>
            <form className="form-grid" onSubmit={submitEdit}>
              <Field label="Status" htmlFor="pu-status" required>
                <Select id="pu-status" data-autofocus value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
                  <option value="open">Open</option>
                  <option value="in_progress">In progress</option>
                  <option value="waiting_customer">Waiting on customer</option>
                  <option value="resolved">Resolved</option>
                  <option value="closed">Closed</option>
                </Select>
              </Field>
              <Field label="Priority" htmlFor="pu-priority" required hint={SLA_INFO[edit.priority]?.label}>
                <Select id="pu-priority" value={edit.priority} onChange={(e) => setEdit({ ...edit, priority: e.target.value })}>
                  <option value="P1">P1 — Critical</option>
                  <option value="P2">P2 — High</option>
                  <option value="P3">P3 — Normal</option>
                  <option value="P4">P4 — Low</option>
                </Select>
              </Field>
              <Field label="Assign to" htmlFor="pu-assignee" hint="Only active platform staff can be assigned." className="span-2">
                <Select id="pu-assignee" value={edit.assigned_to} onChange={(e) => setEdit({ ...edit, assigned_to: e.target.value })}>
                  <option value="">Unassigned</option>
                  {staff.map((s) => <option key={s.user_id} value={s.user_id}>{s.name || s.email} — {s.role_label}</option>)}
                  {selected.assigned_to && !staff.some((s) => s.user_id === selected.assigned_to) && (
                    <option value={selected.assigned_to}>Current assignee (#{selected.assigned_to})</option>
                  )}
                </Select>
              </Field>
              {edit.status === "waiting_customer" && (
                <Field label="Pause reason" htmlFor="pu-pause" required className="span-2" hint="Recorded in the ticket timeline while waiting on the customer.">
                  <Input id="pu-pause" value={edit.pause_reason} onChange={(e) => setEdit({ ...edit, pause_reason: e.target.value })} placeholder="e.g. Awaiting customer re-test after device reboot" maxLength={300} />
                </Field>
              )}
              <div className="span-2">
                <Toggle
                  checked={edit.complaint_flag}
                  onChange={(v) => setEdit({ ...edit, complaint_flag: v })}
                  label="Complaint flag"
                  description="Mark this ticket as a formal complaint. Record an outcome before resolving or closing."
                />
              </div>
              {edit.complaint_flag && (
                <Field label="Complaint outcome" htmlFor="pu-outcome" hint="e.g. Upheld, Partially upheld, Not upheld.">
                  <Input id="pu-outcome" value={edit.complaint_outcome} onChange={(e) => setEdit({ ...edit, complaint_outcome: e.target.value })} placeholder="Outcome" maxLength={200} />
                </Field>
              )}
              <Field label="Root cause code" htmlFor="pu-root" hint="Short taxonomy code, e.g. sensor_fault, wifi, config.">
                <Input id="pu-root" value={edit.root_cause_code} onChange={(e) => setEdit({ ...edit, root_cause_code: e.target.value })} placeholder="Optional root cause code" maxLength={80} />
              </Field>
              <InlineAlert tone="info" className="span-2">
                Saving writes <code>ticket.updated</code> to the customer's audit trail. First response time is stamped when a ticket moves to in-progress, waiting-customer or is assigned.
              </InlineAlert>
              <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
            </form>
          </>
        )}
      </Modal>
    </div>
  );
}

export default function SupportRoute() {
  const { isPlatform } = useAuth();
  return isPlatform ? <PlatformSupportPage /> : <CustomerSupportPage />;
}
