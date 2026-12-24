import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CalendarClock, CheckCircle2, ClipboardList, Clock, Edit3, MapPin, Plus, RefreshCw, ShieldAlert,
  UserCheck, Wrench,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo } from "../lib/format";
import type { Farm, Organization, PlatformFarmRef, PlatformStaff, WorkOrder } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { PriorityBadge, StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, ErrorState, Field, InlineAlert, Input, LoadingBlock, Modal,
  PageHeader, SectionHeader, Select, Textarea, useToast,
} from "../components/ui";

const WO_TYPES = [
  { value: "inspect", label: "Inspection" },
  { value: "repair", label: "Repair" },
  { value: "replace", label: "Replacement" },
  { value: "install", label: "Installation" },
];

const WO_STATUSES = ["open", "scheduled", "in_progress", "completed", "cancelled"];

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(v: string): string | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function statusTone(s: string): "green" | "amber" | "red" | "blue" | "neutral" {
  if (s === "completed") return "green";
  if (s === "cancelled") return "red";
  if (s === "in_progress" || s === "scheduled") return "blue";
  if (s === "open") return "amber";
  return "neutral";
}

function ChecklistView({ items }: { items: unknown[] }) {
  if (!items || items.length === 0) return <span className="muted small">No checklist items</span>;
  return (
    <ul className="wo-checklist">
      {items.map((item, i) => {
        if (typeof item === "string") return <li key={i}>{item}</li>;
        if (item && typeof item === "object") {
          const o = item as Record<string, unknown>;
          const label = String(o.label ?? o.title ?? o.text ?? o.task ?? JSON.stringify(o));
          return <li key={i}>{label}</li>;
        }
        return <li key={i}>{String(item)}</li>;
      })}
    </ul>
  );
}

/* ================================================================== */
/* Customer work orders                                                */
/* ================================================================== */
export function CustomerWorkOrders() {
  const { can } = useAuth();
  const toast = useToast();
  const canView = can("workorders.request", "farm.view", "workorders.manage");
  const canRequest = can("workorders.request");

  const ordersRes = useResource(() => api.workOrders(), [], { enabled: canView, pollMs: 45000 });
  const farmsRes = useResource(() => api.farms(), [], { enabled: canView });
  const orders: WorkOrder[] = ordersRes.data || [];
  const farms: Farm[] = farmsRes.data || [];

  const openCount = orders.filter((o) => !["completed", "cancelled"].includes(o.status)).length;
  const activeScheduled = orders.filter((o) => ["scheduled", "in_progress"].includes(o.status)).length;
  const completedCount = orders.filter((o) => o.status === "completed").length;

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ farm_id: "", type: "inspect", notes: "", scheduled_for: "", checklist: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<WorkOrder | null>(null);

  const openCreate = () => {
    setForm({ farm_id: farms[0] ? String(farms[0].id) : "", type: "inspect", notes: "", scheduled_for: "", checklist: "" });
    setFormError(null);
    setCreateOpen(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.farm_id) { setFormError("Select the farm that needs this work."); return; }
    if (form.notes.trim().length > 0 && form.notes.trim().length < 5) { setFormError("Notes should describe the request in at least 5 characters."); return; }
    const checklist = form.checklist.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 25);
    setBusy(true);
    try {
      const created = await api.createWorkOrder({
        farm_id: Number(form.farm_id),
        type: form.type,
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        ...(form.scheduled_for ? { scheduled_for: fromLocalInput(form.scheduled_for) } : {}),
        ...(checklist.length ? { checklist } : {}),
      });
      toast.push(`Work order #${created.id} requested — platform technicians will triage it`, "success");
      setCreateOpen(false);
      await ordersRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create work order");
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<WorkOrder>[] = [
    {
      key: "order",
      header: "Work order",
      render: (w) => (
        <div className="cell-main">
          <strong>#{w.id} · {humanize(w.type)}</strong>
          <small>{w.farm_name || `Farm #${w.farm_id}`} · requested {timeAgo(w.created_at)}</small>
        </div>
      ),
      sortValue: (w) => w.id,
      searchValue: (w) => `${w.id} ${w.type} ${w.farm_name || ""} ${w.notes || ""} ${w.assignee_name || ""}`,
    },
    {
      key: "status",
      header: "Status",
      render: (w) => (
        <div className="cell-stack">
          <StatusBadge status={w.status} />
          {w.completed_at && <small className="muted">{fmtDateTime(w.completed_at)}</small>}
        </div>
      ),
      sortValue: (w) => w.status,
    },
    {
      key: "scheduled",
      header: "Scheduled / requested",
      render: (w) => w.scheduled_for
        ? <span>{fmtDateTime(w.scheduled_for)}</span>
        : <span className="muted">Awaiting platform scheduling</span>,
      sortValue: (w) => (w.scheduled_for ? new Date(w.scheduled_for).getTime() : 0),
    },
    {
      key: "assignee",
      header: "Technician",
      render: (w) => w.assignee_name ? <span>{w.assignee_name}</span> : <Badge tone="neutral">Not assigned</Badge>,
      sortValue: (w) => w.assignee_name || "",
    },
    {
      key: "actions",
      header: "Details",
      className: "cell-actions",
      render: (w) => <Button size="sm" variant="secondary" onClick={() => setDetail(w)}>View</Button>,
    },
  ];

  if (!canView) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Operations" title="Tasks & work orders" subtitle="Request installation, inspection or repair work." />
        <InlineAlert tone="warning" title="Not available for your role">Your role can view tasks but cannot view work orders.</InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <div className="section-head">
        <SectionHeader
          eyebrow="Maintenance"
          title="Work orders"
          subtitle="Requests for platform technicians to inspect, repair, replace or install equipment and sensors. Customers can request work; the platform team schedules and completes it."
          actions={canRequest ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Request work order</Button> : undefined}
        />
      </div>

      <div className="stat-grid stat-grid-4">
        <StatCard label="Active work orders" value={openCount} sub={`${orders.length} total request${orders.length === 1 ? "" : "s"}`} icon={<Wrench size={18} />} tone={openCount > 0 ? "blue" : "plain"} loading={ordersRes.loading && !ordersRes.data} />
        <StatCard label="Scheduled / in progress" value={activeScheduled} sub="Technician assigned or underway" icon={<CalendarClock size={18} />} tone={activeScheduled > 0 ? "amber" : "plain"} loading={ordersRes.loading && !ordersRes.data} />
        <StatCard label="Completed" value={completedCount} sub="Finished work orders" icon={<CheckCircle2 size={18} />} tone="green" loading={ordersRes.loading && !ordersRes.data} />
        <StatCard label="Farms covered" value={new Set(orders.map((o) => o.farm_id)).size} sub="With at least one work order" icon={<MapPin size={18} />} tone="plain" loading={ordersRes.loading && !ordersRes.data} />
      </div>

      <Card>
        <SectionHeader
          eyebrow="Requests"
          title="Your work orders"
          subtitle="Platform technicians triage requests, assign an active technician and update status. Customers cannot edit work orders directly."
        />
        <DataTable
          rows={orders}
          columns={columns}
          rowKey={(w) => w.id}
          loading={ordersRes.loading}
          error={ordersRes.error}
          onRetry={() => void ordersRes.reload()}
          pageSize={10}
          searchPlaceholder="Search work orders by type, farm, status or technician…"
          initialSort={{ key: "order", dir: "desc" }}
          emptyIcon={<Wrench size={24} />}
          emptyTitle="No work orders yet"
          emptyDescription={canRequest ? "Request installation, inspection or repair work when a sensor, gateway or equipment needs attention." : "Work orders requested by your team will appear here."}
          emptyAction={canRequest && farms.length > 0 ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Request first work order</Button> : undefined}
        />
      </Card>

      <div className="page-note">
        <span className="page-note-icon" aria-hidden="true"><ShieldAlert size={16} /></span>
        <div>
          Work orders coordinate people — they do not trigger any physical actuation. Completing a work order automatically revokes any active service grants linked to it.
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={() => { if (!busy) setCreateOpen(false); }}
        title="Request a work order"
        description="Tell the platform team what needs attention. They will schedule a technician."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<Plus size={15} />} onClick={(e) => void submit(e as unknown as FormEvent)}>Submit request</Button>
          </>
        )}
      >
        {formError && <InlineAlert tone="danger" title="Could not request work order">{formError}</InlineAlert>}
        {farms.length === 0 ? (
          <InlineAlert tone="warning" title="No farms available">Create a farm first, or ask your organisation owner to grant you farm access.</InlineAlert>
        ) : (
          <form className="form-grid" onSubmit={submit}>
            <Field label="Farm" htmlFor="cwo-farm" required>
              <Select id="cwo-farm" data-autofocus value={form.farm_id} onChange={(e) => setForm({ ...form, farm_id: e.target.value })}>
                {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </Select>
            </Field>
            <Field label="Work type" htmlFor="cwo-type" required>
              <Select id="cwo-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {WO_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            </Field>
            <Field label="Preferred date (optional)" htmlFor="cwo-date" hint="The platform team confirms the final schedule.">
              <Input id="cwo-date" type="datetime-local" value={form.scheduled_for} onChange={(e) => setForm({ ...form, scheduled_for: e.target.value })} />
            </Field>
            <Field label="Requested checklist (optional)" htmlFor="cwo-check" hint="One checklist item per line, up to 25 items.">
              <Textarea id="cwo-check" rows={3} value={form.checklist} onChange={(e) => setForm({ ...form, checklist: e.target.value })} placeholder={"Inspect sensor probe\nCheck gateway signal"} />
            </Field>
            <Field label="Describe the issue" htmlFor="cwo-notes" className="span-2" hint="Include zone names, device serials and what you observed. Never include passwords or keys.">
              <Textarea id="cwo-notes" rows={4} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="What needs attention, when it started and which zones are affected…" maxLength={2000} />
            </Field>
            <InlineAlert tone="info" className="span-2">
              Work orders are reviewed by platform staff. You will be notified through the platform when the status changes.
            </InlineAlert>
            <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
          </form>
        )}
      </Modal>

      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail ? `Work order #${detail.id}` : "Work order"}
        description={detail ? `${humanize(detail.type)} · ${detail.farm_name || `Farm #${detail.farm_id}`} · requested ${fmtDateTime(detail.created_at)}` : undefined}
        size="lg"
        footer={<Button variant="secondary" onClick={() => setDetail(null)}>Close</Button>}
      >
        {detail && (
          <div className="stack-gap">
            <div className="row wrap gap-sm">
              <StatusBadge status={detail.status} />
              <Badge tone={statusTone(detail.status)} icon={<Wrench size={12} />}>{humanize(detail.type)}</Badge>
              {detail.assignee_name ? <Badge tone="blue" icon={<UserCheck size={12} />}>{detail.assignee_name}</Badge> : <Badge tone="neutral">Unassigned</Badge>}
            </div>
            <div className="meta-grid meta-grid-2">
              <div className="kv"><span className="kv-label">Farm</span><span className="kv-value">{detail.farm_name || `Farm #${detail.farm_id}`}</span></div>
              <div className="kv"><span className="kv-label">Scheduled for</span><span className="kv-value">{detail.scheduled_for ? fmtDateTime(detail.scheduled_for) : "Not scheduled yet"}</span></div>
              <div className="kv"><span className="kv-label">Requested</span><span className="kv-value">{fmtDateTime(detail.created_at)}</span></div>
              <div className="kv"><span className="kv-label">Completed</span><span className="kv-value">{detail.completed_at ? fmtDateTime(detail.completed_at) : "Not completed"}</span></div>
            </div>
            <div className="ticket-desc">
              <span className="eyebrow">Notes</span>
              <p>{detail.notes || "No notes provided."}</p>
            </div>
            <div>
              <span className="eyebrow">Checklist</span>
              <ChecklistView items={detail.checklist} />
            </div>
            <p className="muted small">Status, scheduling and technician assignment are managed by the platform team. Updates appear when you refresh.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ================================================================== */
/* Platform work orders                                                */
/* ================================================================== */
export function PlatformWorkOrders() {
  const { can } = useAuth();
  const toast = useToast();
  const allowed = can("workorders.manage");

  const ordersRes = useResource(() => api.workOrders(), [], { enabled: allowed, pollMs: 45000 });
  const staffRes = useResource(() => api.platformStaff(), [], { enabled: allowed });
  const customersRes = useResource(() => api.platformCustomers(), [], { enabled: allowed });
  const orders: WorkOrder[] = ordersRes.data || [];
  const staff: PlatformStaff[] = staffRes.data || [];
  const customers: Organization[] = customersRes.data || [];
  const technicians = useMemo(() => staff.filter((s) => s.role === "technician"), [staff]);
  const orgName = useMemo(() => new Map(customers.map((c) => [c.id, c.name])), [customers]);

  const activeOrders = orders.filter((o) => !["completed", "cancelled"].includes(o.status));
  const unassigned = activeOrders.filter((o) => !o.assignee_user_id).length;
  const inProgress = orders.filter((o) => o.status === "in_progress").length;
  const completed = orders.filter((o) => o.status === "completed").length;

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    org_id: "", farm_id: "", type: "inspect", assignee_user_id: "", scheduled_for: "", notes: "", checklist: "",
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
      .then((rows) => { if (!cancelled) { setOrgFarms(rows); setForm((prev) => ({ ...prev, farm_id: rows[0] ? String(rows[0].id) : "" })); } })
      .catch((err) => { if (!cancelled) { setOrgFarms([]); setFormError(err instanceof Error ? err.message : "Could not load customer farms"); } })
      .finally(() => { if (!cancelled) setFarmsLoading(false); });
    return () => { cancelled = true; };
  }, [createOpen, form.org_id]);

  const openCreate = () => {
    setForm({
      org_id: customers[0] ? String(customers[0].id) : "", farm_id: "", type: "inspect",
      assignee_user_id: "", scheduled_for: "", notes: "", checklist: "",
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
    if (!form.farm_id) { setFormError("Select the farm for this work order."); return; }
    const checklist = form.checklist.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 40);
    const scheduled = fromLocalInput(form.scheduled_for);
    setBusy(true);
    try {
      const created = await api.createWorkOrder({
        farm_id: Number(form.farm_id),
        type: form.type,
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        ...(form.assignee_user_id ? { assignee_user_id: Number(form.assignee_user_id) } : {}),
        ...(scheduled ? { scheduled_for: scheduled } : {}),
        ...(checklist.length ? { checklist } : {}),
      });
      toast.push(`Work order #${created.id} created`, "success");
      setCreateOpen(false);
      await ordersRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create work order");
    } finally {
      setBusy(false);
    }
  };

  const [editTarget, setEditTarget] = useState<WorkOrder | null>(null);
  const [editForm, setEditForm] = useState({
    status: "open", assignee_user_id: "", scheduled_for: "", notes: "", checklist: "",
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<Record<string, unknown> | null>(null);

  const openEdit = (w: WorkOrder) => {
    setEditTarget(w);
    setEditForm({
      status: w.status,
      assignee_user_id: w.assignee_user_id ? String(w.assignee_user_id) : "",
      scheduled_for: toLocalInput(w.scheduled_for),
      notes: w.notes || "",
      checklist: (w.checklist || []).map((item) => typeof item === "string" ? item : String((item as Record<string, unknown>)?.label ?? JSON.stringify(item))).join("\n"),
    });
    setEditError(null);
  };

  const applyEdit = async (payload: Record<string, unknown>) => {
    if (!editTarget || editBusy) return;
    setEditBusy(true);
    setEditError(null);
    try {
      const updated = await api.updateWorkOrder(editTarget.id, payload);
      toast.push(`Work order #${updated.id} updated`, "success");
      setEditTarget(null);
      setPendingPayload(null);
      setConfirmComplete(false);
      setConfirmCancel(false);
      await ordersRes.reload(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not update work order";
      setEditError(msg);
      toast.push(msg, "error");
      setConfirmComplete(false);
      setConfirmCancel(false);
    } finally {
      setEditBusy(false);
    }
  };

  const submitEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget || editBusy) return;
    setEditError(null);
    if (editForm.status === "completed" && editTarget.status !== "completed") {
      setPendingPayload(buildEditPayload());
      setConfirmComplete(true);
      return;
    }
    if (editForm.status === "cancelled" && editTarget.status !== "cancelled") {
      setPendingPayload(buildEditPayload());
      setConfirmCancel(true);
      return;
    }
    void applyEdit(buildEditPayload());
  };

  const buildEditPayload = (): Record<string, unknown> => {
    const payload: Record<string, unknown> = { status: editForm.status };
    if (editForm.assignee_user_id) payload.assignee_user_id = Number(editForm.assignee_user_id);
    const scheduled = fromLocalInput(editForm.scheduled_for);
    if (scheduled) payload.scheduled_for = scheduled;
    payload.notes = editForm.notes.trim() || null;
    payload.checklist = editForm.checklist.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 40);
    return payload;
  };

  const columns: Column<WorkOrder>[] = [
    {
      key: "order",
      header: "Work order",
      render: (w) => (
        <div className="cell-main">
          <strong>#{w.id} · {humanize(w.type)}</strong>
          <small>{orgName.get(w.org_id) || `Org #${w.org_id}`} · {w.farm_name || `Farm #${w.farm_id}`}{w.notes ? ` · ${w.notes.slice(0, 48)}${w.notes.length > 48 ? "…" : ""}` : ""}</small>
        </div>
      ),
      sortValue: (w) => w.id,
      searchValue: (w) => `${w.id} ${w.type} ${w.notes || ""} ${w.farm_name || ""} ${orgName.get(w.org_id) || ""} ${w.assignee_name || ""}`,
    },
    {
      key: "status",
      header: "Status",
      render: (w) => (
        <div className="cell-stack">
          <StatusBadge status={w.status} />
          {w.completed_at && <small className="muted">Completed {fmtDateTime(w.completed_at)}</small>}
        </div>
      ),
      sortValue: (w) => w.status,
    },
    {
      key: "assignee",
      header: "Technician",
      render: (w) => w.assignee_name ? <span>{w.assignee_name}</span> : <Badge tone="amber">Unassigned</Badge>,
      sortValue: (w) => w.assignee_name || "zzz",
    },
    {
      key: "scheduled",
      header: "Scheduled",
      render: (w) => w.scheduled_for ? <span>{fmtDateTime(w.scheduled_for)}</span> : <span className="muted">Not scheduled</span>,
      sortValue: (w) => (w.scheduled_for ? new Date(w.scheduled_for).getTime() : 0),
    },
    {
      key: "checklist",
      header: "Checklist",
      render: (w) => <Badge tone="outline">{w.checklist?.length || 0} item{(w.checklist?.length || 0) === 1 ? "" : "s"}</Badge>,
      sortValue: (w) => w.checklist?.length || 0,
    },
    {
      key: "actions",
      header: "Manage",
      className: "cell-actions",
      render: (w) => <Button size="sm" variant="secondary" icon={<Edit3 size={13} />} onClick={() => openEdit(w)}>Manage</Button>,
    },
  ];

  if (!allowed) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Platform" title="Work orders" subtitle="Schedule and complete customer work orders." />
        <InlineAlert tone="warning" title="Permission required">Work order management requires the workorders.manage permission.</InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform"
        title="Work orders"
        subtitle="Schedule customer installation, inspection and repair work, assign active platform technicians and track completion. Completing an order revokes linked service grants."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={ordersRes.loading} onClick={() => void ordersRes.reload(true)}>Refresh</Button>
            <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>New work order</Button>
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Active work orders" value={activeOrders.length} sub={`${orders.length} total in scope`} icon={<Wrench size={18} />} tone={activeOrders.length > 0 ? "blue" : "plain"} loading={ordersRes.loading && !ordersRes.data} />
        <StatCard label="Unassigned" value={unassigned} sub="Active orders without a technician" icon={<UserCheck size={18} />} tone={unassigned > 0 ? "amber" : "green"} loading={ordersRes.loading && !ordersRes.data} />
        <StatCard label="In progress" value={inProgress} sub="Technician working on site" icon={<Clock size={18} />} tone={inProgress > 0 ? "violet" : "plain"} loading={ordersRes.loading && !ordersRes.data} />
        <StatCard label="Completed" value={completed} sub="Closed out with audit trail" icon={<CheckCircle2 size={18} />} tone="green" loading={ordersRes.loading && !ordersRes.data} />
      </div>

      {ordersRes.error && !ordersRes.data ? (
        <ErrorState message={ordersRes.error} onRetry={() => void ordersRes.reload()} />
      ) : ordersRes.loading && !ordersRes.data ? (
        <LoadingBlock label="Loading work orders" rows={6} />
      ) : (
        <Card>
          <SectionHeader
            eyebrow="Field service"
            title="All customer work orders"
            subtitle="Assign only active platform technicians. Completion stamps the completion time and revokes linked service grants."
          />
          <DataTable
            rows={orders}
            columns={columns}
            rowKey={(w) => w.id}
            pageSize={12}
            searchPlaceholder="Search work orders by customer, farm, technician, type or status…"
            initialSort={{ key: "order", dir: "desc" }}
            emptyIcon={<Wrench size={24} />}
            emptyTitle="No customer work orders"
            emptyDescription="Create a work order for a customer farm, or wait for a customer to request one."
            emptyAction={<Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Create work order</Button>}
          />
        </Card>
      )}

      <Modal
        open={createOpen}
        onClose={() => { if (!busy) setCreateOpen(false); }}
        title="New work order"
        description="Schedule installation, inspection, repair or replacement work on a customer farm."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<Plus size={15} />} onClick={(e) => void submitCreate(e as unknown as FormEvent)}>Create work order</Button>
          </>
        )}
      >
        {formError && <InlineAlert tone="danger" title="Could not create work order">{formError}</InlineAlert>}
        <form className="form-grid" onSubmit={submitCreate}>
          <Field label="Customer organisation" htmlFor="pwo-org" required className="span-2">
            <Select id="pwo-org" data-autofocus value={form.org_id} onChange={(e) => { setForm({ ...form, org_id: e.target.value, farm_id: "" }); setFormError(null); }}>
              <option value="">Select a customer…</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({humanize(c.status)})</option>)}
            </Select>
          </Field>
          <Field label="Farm" htmlFor="pwo-farm" required hint={farmsLoading ? "Loading farms…" : undefined}>
            <Select id="pwo-farm" value={form.farm_id} onChange={(e) => setForm({ ...form, farm_id: e.target.value })} disabled={farmsLoading || !form.org_id}>
              {orgFarms.length === 0 && <option value="">{farmsLoading ? "Loading…" : "No farms available"}</option>}
              {orgFarms.map((f) => <option key={f.id} value={f.id}>{f.name}{f.location ? ` — ${f.location}` : ""} ({f.zone_count} zones)</option>)}
            </Select>
          </Field>
          <Field label="Work type" htmlFor="pwo-type" required>
            <Select id="pwo-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {WO_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="Assign technician (optional)" htmlFor="pwo-tech" hint="Only active platform technicians can be assigned.">
            <Select id="pwo-tech" value={form.assignee_user_id} onChange={(e) => setForm({ ...form, assignee_user_id: e.target.value })}>
              <option value="">Unassigned</option>
              {technicians.map((s) => <option key={s.user_id} value={s.user_id}>{s.name || s.email} ({s.email})</option>)}
            </Select>
          </Field>
          <Field label="Scheduled for (optional)" htmlFor="pwo-sched">
            <Input id="pwo-sched" type="datetime-local" value={form.scheduled_for} onChange={(e) => setForm({ ...form, scheduled_for: e.target.value })} />
          </Field>
          <Field label="Checklist (optional)" htmlFor="pwo-check" className="span-2" hint="One checklist item per line.">
            <Textarea id="pwo-check" rows={3} value={form.checklist} onChange={(e) => setForm({ ...form, checklist: e.target.value })} placeholder={"Inspect sensor probe\nCheck gateway signal\nVerify reading arrives"} />
          </Field>
          <Field label="Notes" htmlFor="pwo-notes" className="span-2">
            <Textarea id="pwo-notes" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Access instructions, symptoms, parts needed…" maxLength={2000} />
          </Field>
          <InlineAlert tone="info" className="span-2">
            The work order is written to the customer's audit trail. Creating a work order does not grant access to customer telemetry — service grants are managed separately.
          </InlineAlert>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      <Modal
        open={editTarget !== null}
        onClose={() => { if (!editBusy) setEditTarget(null); }}
        title={editTarget ? `Manage work order #${editTarget.id}` : "Manage work order"}
        description={editTarget ? `${humanize(editTarget.type)} · ${editTarget.farm_name || `Farm #${editTarget.farm_id}`} · requested ${fmtDateTime(editTarget.created_at)}` : undefined}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={editBusy} onClick={() => setEditTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={editBusy} icon={<CheckCircle2 size={15} />} onClick={(e) => submitEdit(e as unknown as FormEvent)}>Save changes</Button>
          </>
        )}
      >
        {editTarget && (
          <>
            {editError && <InlineAlert tone="danger" title="Could not update work order">{editError}</InlineAlert>}
            <div className="row wrap gap-sm">
              <Badge tone={statusTone(editTarget.status)}><StatusBadge status={editTarget.status} /></Badge>
              <Badge tone="outline">Org #{editTarget.org_id}</Badge>
              <Badge tone="outline">{editTarget.farm_name || `Farm #${editTarget.farm_id}`}</Badge>
            </div>
            <form className="form-grid" onSubmit={submitEdit}>
              <Field label="Status" htmlFor="ewo-status" required>
                <Select id="ewo-status" data-autofocus value={editForm.status} onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
                  {WO_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
                </Select>
              </Field>
              <Field label="Assign technician" htmlFor="ewo-tech" hint="Existing assignee remains if left blank only when no technician is selected.">
                <Select id="ewo-tech" value={editForm.assignee_user_id} onChange={(e) => setEditForm({ ...editForm, assignee_user_id: e.target.value })}>
                  <option value="">Keep current / unassigned</option>
                  {technicians.map((s) => <option key={s.user_id} value={s.user_id}>{s.name || s.email} ({s.email})</option>)}
                  {editTarget.assignee_user_id && !technicians.some((s) => s.user_id === editTarget.assignee_user_id) && (
                    <option value={editTarget.assignee_user_id}>Current assignee (#{editTarget.assignee_user_id})</option>
                  )}
                </Select>
              </Field>
              <Field label="Scheduled for" htmlFor="ewo-sched" hint="Leave blank to keep the current schedule.">
                <Input id="ewo-sched" type="datetime-local" value={editForm.scheduled_for} onChange={(e) => setEditForm({ ...editForm, scheduled_for: e.target.value })} />
              </Field>
              <Field label="Notes" htmlFor="ewo-notes">
                <Textarea id="ewo-notes" rows={3} value={editForm.notes} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} maxLength={2000} />
              </Field>
              <Field label="Checklist" htmlFor="ewo-check" className="span-2" hint="One item per line. Saving replaces the checklist.">
                <Textarea id="ewo-check" rows={4} value={editForm.checklist} onChange={(e) => setEditForm({ ...editForm, checklist: e.target.value })} />
              </Field>
              {editForm.status === "completed" && editTarget.status !== "completed" && (
                <InlineAlert tone="warning" className="span-2" title="Completing revokes linked service grants">
                  Any active service grants created from this work order will be revoked immediately when the status is saved as completed.
                </InlineAlert>
              )}
              <InlineAlert tone="info" className="span-2">
                Status changes, assignment, scheduling and notes are recorded in the customer's audit trail and notification inbox.
              </InlineAlert>
              <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
            </form>
          </>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmComplete}
        onClose={() => { if (!editBusy) { setConfirmComplete(false); setPendingPayload(null); } }}
        onConfirm={() => { if (pendingPayload) void applyEdit(pendingPayload); }}
        busy={editBusy}
        title="Mark work order completed?"
        confirmLabel="Complete work order"
      >
        <p>Work order <strong>#{editTarget?.id}</strong> will be marked completed with the current timestamp. Active service grants linked to this work order are revoked immediately. The customer is notified and the action is audited.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => { if (!editBusy) { setConfirmCancel(false); setPendingPayload(null); } }}
        onConfirm={() => { if (pendingPayload) void applyEdit(pendingPayload); }}
        busy={editBusy}
        title="Cancel work order?"
        confirmLabel="Cancel work order"
      >
        <p>Work order <strong>#{editTarget?.id}</strong> will be marked cancelled. This is visible to the customer and recorded in the audit trail.</p>
      </ConfirmDialog>
    </div>
  );
}

export default function WorkOrdersPage() {
  const { isPlatform } = useAuth();
  return isPlatform ? <PlatformWorkOrders /> : <CustomerWorkOrders />;
}

void ClipboardList;
void PriorityBadge;
