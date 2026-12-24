import { useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  CalendarClock, CheckCircle2, ClipboardList, Clock, MapPin, MessageSquarePlus, Pencil, Play,
  Plus, RefreshCw, RotateCcw, Send, Wrench, XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo } from "../lib/format";
import type { Farm, Member, Task, TaskUpdate, WorkOrder, Zone } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { PageNote, PriorityBadge, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, EmptyState, Field, InlineAlert, Input, Modal, PageHeader, SectionHeader,
  Select, Tabs, Textarea, useToast,
} from "../components/ui";

function isoToLocalInput(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const EMPTY_TASK = { farm_id: "", zone_id: "", title: "", description: "", priority: "normal", assignee_membership_id: "", due_at: "" };

export default function TasksPage() {
  const { me, can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const canManage = can("tasks.manage");
  const canComplete = can("tasks.complete");
  const canRequestWork = can("workorders.request");
  const [tab, setTab] = useState("tasks");

  const tasksRes = useResource(() => api.tasks(), [], { pollMs: 45000 });
  const workOrdersRes = useResource(() => api.workOrders(), [], { enabled: tab === "work-orders" });
  const farmsRes = useResource(() => api.farms(), []);
  const membersRes = useResource(() => api.members(), [], { enabled: canManage });
  const [zoneFarmId, setZoneFarmId] = useState<number | null>(null);
  const zonesRes = useResource(() => (zoneFarmId ? api.farmZones(zoneFarmId) : Promise.resolve([])), [zoneFarmId], { enabled: Boolean(zoneFarmId) });

  const tasks = tasksRes.data || [];
  const farms: Farm[] = farmsRes.data || [];
  const members: Member[] = membersRes.data || [];

  const [statusFilter, setStatusFilter] = useState("active");
  const [taskModal, setTaskModal] = useState<{ mode: "create" } | { mode: "edit"; task: Task } | null>(null);
  const [form, setForm] = useState(EMPTY_TASK);
  const [formError, setFormError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [detail, setDetail] = useState<Task | null>(null);
  const [updateBody, setUpdateBody] = useState("");
  const [updateBusy, setUpdateBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const updatesRes = useResource(
    () => (detail ? api.taskUpdates(detail.id) : Promise.resolve([] as TaskUpdate[])),
    [detail?.id],
    { enabled: Boolean(detail) },
  );

  const formZones = useResource(
    () => (form.farm_id ? api.farmZones(Number(form.farm_id)) : Promise.resolve([] as Zone[])),
    [form.farm_id],
    { enabled: Boolean(form.farm_id) && taskModal !== null },
  );
  void zonesRes;

  // Keep the selected task in sync with refreshed list data.
  const activeDetail = detail ? tasks.find((t) => t.id === detail.id) || detail : null;

  const openCreate = () => {
    setForm(EMPTY_TASK);
    setFormError(null);
    setTaskModal({ mode: "create" });
  };
  const openEdit = (task: Task) => {
    setForm({
      farm_id: String(task.farm_id),
      zone_id: task.zone_id ? String(task.zone_id) : "",
      title: task.title,
      description: task.description || "",
      priority: task.priority,
      assignee_membership_id: task.assignee_membership_id ? String(task.assignee_membership_id) : "",
      due_at: isoToLocalInput(task.due_at),
    });
    setFormError(null);
    setTaskModal({ mode: "edit", task });
  };

  const submitTask = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!taskModal || formBusy) return;
    setFormError(null);
    if (!form.farm_id) { setFormError("Select a farm for this task."); return; }
    if (form.title.trim().length < 2) { setFormError("Task title must be at least 2 characters."); return; }
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      description: form.description.trim() || null,
      priority: form.priority,
      due_at: localInputToIso(form.due_at),
    };
    if (taskModal.mode === "create") {
      payload.farm_id = Number(form.farm_id);
      payload.zone_id = form.zone_id ? Number(form.zone_id) : null;
      payload.assignee_membership_id = form.assignee_membership_id ? Number(form.assignee_membership_id) : null;
    } else {
      payload.assignee_membership_id = form.assignee_membership_id ? Number(form.assignee_membership_id) : null;
    }
    setFormBusy(true);
    try {
      if (taskModal.mode === "create") {
        const created = await api.createTask(payload);
        toast.push(`Task “${created.title}” created`, "success");
      } else {
        const updated = await api.updateTask(taskModal.task.id, payload);
        toast.push("Task updated", "success");
        if (detail?.id === updated.id) setDetail(updated);
      }
      setTaskModal(null);
      await tasksRes.reload(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save task");
    } finally {
      setFormBusy(false);
    }
  };

  const changeStatus = async (task: Task, status: string, label: string) => {
    if (statusBusy) return;
    setStatusBusy(true);
    try {
      const updated = await api.updateTask(task.id, { status });
      toast.push(`Task marked ${label.toLowerCase()}`, "success");
      if (detail?.id === task.id) setDetail(updated);
      await tasksRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not update task", "error");
    } finally {
      setStatusBusy(false);
    }
  };

  const addUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeDetail || updateBusy) return;
    if (!updateBody.trim()) return;
    setUpdateBusy(true);
    try {
      await api.addTaskUpdate(activeDetail.id, updateBody.trim());
      setUpdateBody("");
      await updatesRes.reload(true);
      await tasksRes.reload(true);
      toast.push("Progress update added", "success");
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not add update", "error");
    } finally {
      setUpdateBusy(false);
    }
  };

  const canProgress = (task: Task): boolean => {
    if (canManage) return true;
    const isAssignee = Boolean(me?.memberships.some((m) => m.org_id === me.active_org.id && m.membership_id === task.assignee_membership_id));
    return Boolean(canComplete && isAssignee);
  };

  const filteredTasks = useMemo(() => {
    if (statusFilter === "active") return tasks.filter((t) => t.status === "open" || t.status === "in_progress");
    if (statusFilter === "all") return tasks;
    return tasks.filter((t) => t.status === statusFilter);
  }, [tasks, statusFilter]);

  const taskCols: Column<Task>[] = [
    {
      key: "title", header: "Task",
      render: (t) => (
        <div className="cell-main">
          <strong>{t.title}</strong>
          <small>{t.farm_name || `Farm #${t.farm_id}`}{t.zone_name ? ` · ${t.zone_name}` : ""}</small>
        </div>
      ),
      sortValue: (t) => t.title,
      searchValue: (t) => `${t.title} ${t.description || ""} ${t.farm_name || ""} ${t.zone_name || ""} ${t.assignee_name || ""}`,
    },
    { key: "priority", header: "Priority", render: (t) => <PriorityBadge priority={t.priority} />, sortValue: (t) => t.priority },
    {
      key: "assignee", header: "Assignee",
      render: (t) => t.assignee_name || t.assignee_email ? <span>{t.assignee_name || t.assignee_email}</span> : <span className="muted">Unassigned</span>,
      sortValue: (t) => t.assignee_name || t.assignee_email || "",
    },
    {
      key: "due", header: "Due",
      render: (t) => t.due_at ? (
        <span className={new Date(t.due_at).getTime() < Date.now() && t.status !== "done" ? "text-danger" : ""} title={fmtDateTime(t.due_at)}>
          {fmtDateTime(t.due_at)}
        </span>
      ) : <span className="muted">No due date</span>,
      sortValue: (t) => (t.due_at ? new Date(t.due_at).getTime() : 0),
    },
    { key: "status", header: "Status", render: (t) => <StatusBadge status={t.status === "in_progress" ? "in_progress" : t.status} />, sortValue: (t) => t.status },
    {
      key: "actions", header: "Actions", className: "cell-actions",
      render: (t) => (
        <div className="row-actions">
          <Button size="sm" variant="secondary" onClick={() => setDetail(t)}>Open</Button>
          {canManage && <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(t)}>Edit</Button>}
        </div>
      ),
    },
  ];

  const workOrderCols: Column<WorkOrder>[] = [
    {
      key: "type", header: "Request",
      render: (w) => <div className="cell-main"><strong>{humanize(w.type)} request</strong><small>Work order #{w.id} · {w.farm_name || `Farm #${w.farm_id}`}</small></div>,
      sortValue: (w) => w.type,
    },
    { key: "status", header: "Status", render: (w) => <StatusBadge status={w.status} />, sortValue: (w) => w.status },
    { key: "scheduled", header: "Scheduled", render: (w) => w.scheduled_for ? fmtDateTime(w.scheduled_for) : <span className="muted">Not scheduled</span>, sortValue: (w) => (w.scheduled_for ? new Date(w.scheduled_for).getTime() : 0) },
    { key: "assignee", header: "Technician", render: (w) => w.assignee_name || <span className="muted">Awaiting assignment</span>, sortValue: (w) => w.assignee_name || "" },
    { key: "created", header: "Requested", render: (w) => <span title={fmtDateTime(w.created_at)}>{timeAgo(w.created_at)}</span>, sortValue: (w) => new Date(w.created_at).getTime() },
    { key: "notes", header: "Notes", className: "cell-wrap", render: (w) => <span className="cell-advice">{w.notes || "—"}</span> },
  ];

  /* Work order request modal */
  const [woModal, setWoModal] = useState(false);
  const [woForm, setWoForm] = useState({ farm_id: "", type: "inspect", scheduled_for: "", notes: "" });
  const [woError, setWoError] = useState<string | null>(null);
  const [woBusy, setWoBusy] = useState(false);
  const submitWorkOrder = async (e?: FormEvent) => {
    e?.preventDefault();
    if (woBusy) return;
    setWoError(null);
    if (!woForm.farm_id) { setWoError("Select the farm that needs service."); return; }
    if (woForm.notes.trim().length < 5) { setWoError("Describe what needs attention (at least 5 characters)."); return; }
    setWoBusy(true);
    try {
      await api.createWorkOrder({
        farm_id: Number(woForm.farm_id),
        type: woForm.type,
        notes: woForm.notes.trim(),
        scheduled_for: localInputToIso(woForm.scheduled_for),
        checklist: [],
      });
      toast.push("Work order requested — the platform team will schedule it", "success");
      setWoModal(false);
      setWoForm({ farm_id: "", type: "inspect", scheduled_for: "", notes: "" });
      await workOrdersRes.reload(true);
      setTab("work-orders");
    } catch (err) {
      setWoError(err instanceof Error ? err.message : "Could not request work order");
    } finally {
      setWoBusy(false);
    }
  };

  const activeCount = tasks.filter((t) => t.status === "open" || t.status === "in_progress").length;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Operations"
        title="Tasks & work orders"
        subtitle="Assign field work, record progress updates and request technician support for a farm."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={tasksRes.loading} onClick={() => { void tasksRes.reload(); if (tab === "work-orders") void workOrdersRes.reload(true); }}>Refresh</Button>
            {tab === "tasks" && canManage && <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>New task</Button>}
            {tab === "work-orders" && canRequestWork && (
              <Button variant="primary" icon={<Wrench size={15} />} onClick={() => { setWoError(null); setWoModal(true); }}>Request work order</Button>
            )}
          </>
        )}
      />

      <Tabs
        ariaLabel="Tasks and work orders"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "tasks", label: "Tasks", icon: <ClipboardList size={15} />, badge: activeCount },
          { id: "work-orders", label: "Work orders", icon: <Wrench size={15} /> },
        ]}
      />

      {tab === "tasks" && (
        <Card>
          <DataTable
            rows={filteredTasks}
            columns={taskCols}
            rowKey={(t) => t.id}
            loading={tasksRes.loading}
            error={tasksRes.error}
            onRetry={() => void tasksRes.reload()}
            pageSize={10}
            searchPlaceholder="Search tasks, farms or assignees…"
            initialSort={{ key: "due", dir: "asc" }}
            emptyIcon={<ClipboardList size={24} />}
            emptyTitle={tasksRes.data && tasksRes.data.length > 0 ? "No tasks match this filter" : "No tasks yet"}
            emptyDescription={canManage ? "Create a task to assign field work with a priority and due date." : "Tasks assigned to you or your farms will appear here."}
            emptyAction={canManage ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Create a task</Button> : undefined}
            toolbarExtra={(
              <label className="inline-select">
                <span>Show</span>
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter tasks by status">
                  <option value="active">Active (open + in progress)</option>
                  <option value="open">Open</option>
                  <option value="in_progress">In progress</option>
                  <option value="done">Done</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="all">All statuses</option>
                </Select>
              </label>
            )}
          />
        </Card>
      )}

      {tab === "work-orders" && (
        <>
          <PageNote icon={<Wrench size={16} />}>
            Work orders are handled by the platform technician team. Once completed, any active service grants linked to the work order are revoked automatically.
          </PageNote>
          <Card>
            <DataTable
              rows={workOrdersRes.data || []}
              columns={workOrderCols}
              rowKey={(w) => w.id}
              loading={workOrdersRes.loading}
              error={workOrdersRes.error}
              onRetry={() => void workOrdersRes.reload()}
              pageSize={10}
              searchPlaceholder="Search work orders…"
              emptyIcon={<Wrench size={24} />}
              emptyTitle="No work orders yet"
              emptyDescription="Request a technician for installation, repair, replacement or inspection."
              emptyAction={canRequestWork ? <Button variant="secondary" size="sm" icon={<Wrench size={14} />} onClick={() => setWoModal(true)}>Request work order</Button> : undefined}
            />
          </Card>
        </>
      )}

      {/* Create / edit task modal */}
      <Modal
        open={taskModal !== null}
        onClose={() => { if (!formBusy) setTaskModal(null); }}
        title={taskModal?.mode === "edit" ? "Edit task" : "Create a task"}
        description="Tasks are visible to the assignee and members with access to the farm."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={formBusy} onClick={() => setTaskModal(null)}>Cancel</Button>
            <Button variant="primary" loading={formBusy} onClick={() => void submitTask()}>{taskModal?.mode === "edit" ? "Save task" : "Create task"}</Button>
          </>
        )}
      >
        {formError && <InlineAlert tone="danger" title="Could not save task">{formError}</InlineAlert>}
        <form className="form-grid" onSubmit={(e) => void submitTask(e)}>
          {taskModal?.mode === "create" && (
            <Field label="Farm" htmlFor="task-farm" required>
              <Select id="task-farm" data-autofocus value={form.farm_id} onChange={(e) => setForm({ ...form, farm_id: e.target.value, zone_id: "" })}>
                <option value="">Select a farm…</option>
                {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Zone (optional)" htmlFor="task-zone" hint="Link the task to a specific zone for context.">
            <Select id="task-zone" value={form.zone_id} onChange={(e) => setForm({ ...form, zone_id: e.target.value })} disabled={taskModal?.mode === "edit"}>
              <option value="">No specific zone</option>
              {(formZones.data || []).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
          <Field label="Title" htmlFor="task-title" required className="span-2">
            <Input id="task-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Inspect East block soil probe" maxLength={200} />
          </Field>
          <Field label="Description" htmlFor="task-desc" className="span-2">
            <Textarea id="task-desc" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What should be checked or done?" maxLength={4000} />
          </Field>
          <Field label="Priority" htmlFor="task-priority">
            <Select id="task-priority" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </Select>
          </Field>
          <Field label="Due date & time" htmlFor="task-due">
            <Input id="task-due" type="datetime-local" value={form.due_at} onChange={(e) => setForm({ ...form, due_at: e.target.value })} />
          </Field>
          <Field label="Assignee" htmlFor="task-assignee" hint="Only members with farm access can be assigned. Leave unassigned for the team." className="span-2">
            <Select id="task-assignee" value={form.assignee_membership_id} onChange={(e) => setForm({ ...form, assignee_membership_id: e.target.value })}>
              <option value="">Unassigned</option>
              {members.filter((m) => m.status === "active").map((m) => <option key={m.id} value={m.id}>{m.name || m.email} · {humanize(m.role)}</option>)}
            </Select>
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* Task detail modal */}
      <Modal
        open={activeDetail !== null}
        onClose={() => setDetail(null)}
        title={activeDetail ? activeDetail.title : "Task"}
        description={activeDetail ? `${activeDetail.farm_name || `Farm #${activeDetail.farm_id}`}${activeDetail.zone_name ? ` · ${activeDetail.zone_name}` : ""} · Task #${activeDetail.id}` : undefined}
        size="lg"
        footer={activeDetail ? (
          <>
            <Button variant="ghost" onClick={() => setDetail(null)}>Close</Button>
            {canManage && <Button variant="secondary" icon={<Pencil size={14} />} onClick={() => { setDetail(null); openEdit(activeDetail); }}>Edit details</Button>}
            {canProgress(activeDetail) && activeDetail.status === "open" && (
              <Button variant="secondary" icon={<Play size={14} />} loading={statusBusy} onClick={() => void changeStatus(activeDetail, "in_progress", "In progress")}>Start task</Button>
            )}
            {canProgress(activeDetail) && (activeDetail.status === "open" || activeDetail.status === "in_progress") && (
              <Button variant="primary" icon={<CheckCircle2 size={14} />} loading={statusBusy} onClick={() => void changeStatus(activeDetail, "done", "Done")}>Mark done</Button>
            )}
            {canManage && activeDetail.status === "done" && (
              <Button variant="secondary" icon={<RotateCcw size={14} />} loading={statusBusy} onClick={() => void changeStatus(activeDetail, "open", "Open")}>Reopen</Button>
            )}
            {canManage && (activeDetail.status === "open" || activeDetail.status === "in_progress") && (
              <Button variant="ghost" icon={<XCircle size={14} />} loading={statusBusy} onClick={() => void changeStatus(activeDetail, "cancelled", "Cancelled")}>Cancel task</Button>
            )}
          </>
        ) : undefined}
      >
        {activeDetail && (
          <div className="stack-gap">
            <div className="row wrap gap-sm">
              <PriorityBadge priority={activeDetail.priority} />
              <StatusBadge status={activeDetail.status === "in_progress" ? "in_progress" : activeDetail.status} />
              {activeDetail.due_at && (
                <Badge tone={new Date(activeDetail.due_at).getTime() < Date.now() && activeDetail.status !== "done" ? "red" : "neutral"} icon={<CalendarClock size={12} />}>
                  Due {fmtDateTime(activeDetail.due_at)}
                </Badge>
              )}
              <Badge tone="neutral" icon={<MapPin size={12} />}>{activeDetail.assignee_name || "Unassigned"}</Badge>
            </div>
            {activeDetail.description && <p className="detail-text">{activeDetail.description}</p>}
            <div className="meta-cols">
              <div><span className="kv-label">Created</span><span className="kv-value">{fmtDateTime(activeDetail.created_at)}</span></div>
              <div><span className="kv-label">Last updated</span><span className="kv-value">{timeAgo(activeDetail.updated_at)}</span></div>
              {activeDetail.completed_at && <div><span className="kv-label">Completed</span><span className="kv-value">{fmtDateTime(activeDetail.completed_at)}</span></div>}
            </div>

            {activeDetail.status === "done" && activeDetail.zone_id && can("farm.view", "telemetry.view") && (
              <InlineAlert tone="info" action={<Button size="sm" variant="secondary" icon={<MapPin size={13} />} onClick={() => { setDetail(null); navigate(`/app/field?zone=${activeDetail.zone_id}`); }}>Open zone</Button>}>
                Field work is complete. Check whether the zone's trust gate has returned to Green before acting on advice.
              </InlineAlert>
            )}

            <SectionHeader eyebrow="Progress log" title="Updates" subtitle="Chronological notes from the assignee and managers." />
            {updatesRes.loading && !updatesRes.data ? (
              <p className="muted small">Loading updates…</p>
            ) : (updatesRes.data || []).length === 0 ? (
              <div className="empty-inline"><MessageSquarePlus size={18} aria-hidden="true" /><span>No progress updates yet.</span></div>
            ) : (
              <ol className="timeline">
                {(updatesRes.data || []).map((u) => (
                  <li key={u.id}>
                    <span className="timeline-dot" aria-hidden="true" />
                    <div>
                      <p>{u.body}</p>
                      <small className="muted">{u.author_name || "Team member"} · {fmtDateTime(u.created_at)}</small>
                    </div>
                  </li>
                ))}
              </ol>
            )}

            {canProgress(activeDetail) && (
              <form className="update-form" onSubmit={(e) => void addUpdate(e)}>
                <Field label="Add a progress update" htmlFor="task-update" className="grow">
                  <Textarea id="task-update" rows={2} value={updateBody} onChange={(e) => setUpdateBody(e.target.value)} placeholder="What did you find or do?" maxLength={2000} />
                </Field>
                <Button type="submit" variant="primary" icon={<Send size={14} />} loading={updateBusy} disabled={!updateBody.trim()}>Post update</Button>
              </form>
            )}
          </div>
        )}
      </Modal>

      {/* Work order request modal */}
      <Modal
        open={woModal}
        onClose={() => { if (!woBusy) setWoModal(false); }}
        title="Request a work order"
        description="Installation, repair, replacement or inspection by the platform technician team."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={woBusy} onClick={() => setWoModal(false)}>Cancel</Button>
            <Button variant="primary" loading={woBusy} icon={<Wrench size={15} />} onClick={() => void submitWorkOrder()}>Submit request</Button>
          </>
        )}
      >
        {woError && <InlineAlert tone="danger" title="Could not request work order">{woError}</InlineAlert>}
        <form className="form-grid" onSubmit={(e) => void submitWorkOrder(e)}>
          <Field label="Farm needing service" htmlFor="wo-farm" required>
            <Select id="wo-farm" data-autofocus value={woForm.farm_id} onChange={(e) => setWoForm({ ...woForm, farm_id: e.target.value })}>
              <option value="">Select a farm…</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
          <Field label="Work type" htmlFor="wo-type">
            <Select id="wo-type" value={woForm.type} onChange={(e) => setWoForm({ ...woForm, type: e.target.value })}>
              <option value="inspect">Inspection</option>
              <option value="install">Installation</option>
              <option value="repair">Repair</option>
              <option value="replace">Replacement</option>
            </Select>
          </Field>
          <Field label="Preferred date & time" htmlFor="wo-date" className="span-2">
            <Input id="wo-date" type="datetime-local" value={woForm.scheduled_for} onChange={(e) => setWoForm({ ...woForm, scheduled_for: e.target.value })} />
          </Field>
          <Field label="What needs attention?" htmlFor="wo-notes" required className="span-2">
            <Textarea id="wo-notes" rows={4} value={woForm.notes} onChange={(e) => setWoForm({ ...woForm, notes: e.target.value })} placeholder="Describe the device, zone and symptom or installation needed." maxLength={2000} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>
    </div>
  );
}
