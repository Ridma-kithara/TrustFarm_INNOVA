import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  Activity, AlertTriangle, ArrowRight, BadgeCheck, Building2, CalendarClock, Copy, Cpu, ExternalLink,
  Handshake, KeyRound, MapPin, Plus, RefreshCw, Save, Settings2, ShieldAlert, ShieldCheck, Sparkles,
  UserPlus, Users,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeUntil } from "../lib/format";
import type { Organization, PlatformFarmRef, ServiceGrant } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, CopyButton, ErrorState, Field, InlineAlert, Input,
  LoadingBlock, Modal, PageHeader, SectionHeader, Select, Textarea, Toggle, useToast,
} from "../components/ui";

const TIMEZONES = [
  "Asia/Colombo", "Asia/Kolkata", "Asia/Dhaka", "Asia/Karachi", "Asia/Bangkok", "Asia/Singapore",
  "Asia/Dubai", "Africa/Nairobi", "Africa/Lagos", "Africa/Johannesburg", "Europe/London", "UTC",
];

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "onboarding", label: "Onboarding" },
  { value: "suspended", label: "Suspended — sessions revoked, 14-day ingestion grace" },
  { value: "closing", label: "Closing — closure cooling-off" },
  { value: "closed", label: "Closed — archived, credentials retired" },
];

const SUB_STATUSES = ["trial", "active", "past_due", "suspended", "cancelled"];
const PAYMENT_STATUSES = ["not_invoiced", "invoiced", "paid", "overdue", "waived"];

export default function PlatformCustomersPage() {
  const { me, can, enterGrantWorkspace } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const canManage = can("orgs.manage");
  const canList = can("orgs.manage", "platform.support", "platform.audit.view", "tickets.manage");
  const canGrants = can("platform.support", "orgs.manage", "workorders.manage");
  const canPlans = can("subscriptions.manage", "orgs.manage");
  const canAssistant = can("assistant.enable", "orgs.manage");

  const customersRes = useResource(() => api.platformCustomers(), [], { enabled: canList });
  const customers: Organization[] = customersRes.data || [];

  const activeCount = customers.filter((c) => c.status === "active").length;
  const suspendedCount = customers.filter((c) => ["suspended", "closed"].includes(c.status)).length;
  const assistantCount = customers.filter((c) => c.assistant_enabled).length;

  /* ---------------- create customer ---------------- */
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: "", slug: "", timezone: "Asia/Colombo", country: "", plan_code: "pilot",
    owner_email: "", owner_name: "",
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createdOrg, setCreatedOrg] = useState<Organization | null>(null);

  const openCreate = () => {
    setCreateForm({ name: "", slug: "", timezone: "Asia/Colombo", country: "", plan_code: "pilot", owner_email: "", owner_name: "" });
    setCreateError(null);
    setCreatedOrg(null);
    setCreateOpen(true);
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (createBusy) return;
    setCreateError(null);
    if (createForm.name.trim().length < 2) { setCreateError("Customer name must be at least 2 characters."); return; }
    if (createForm.slug.trim() && !/^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/.test(createForm.slug.trim())) {
      setCreateError("Slug must be 3–60 lowercase letters, numbers or dashes, starting and ending with a letter or number."); return;
    }
    if (createForm.country.trim() && !/^[A-Za-z]{2}$/.test(createForm.country.trim())) { setCreateError("Country must be a 2-letter code."); return; }
    if (createForm.owner_email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(createForm.owner_email.trim())) { setCreateError("Owner email is not valid."); return; }
    setCreateBusy(true);
    try {
      const org = await api.createCustomer({
        name: createForm.name.trim(),
        ...(createForm.slug.trim() ? { slug: createForm.slug.trim() } : {}),
        timezone: createForm.timezone,
        ...(createForm.country.trim() ? { country: createForm.country.trim().toUpperCase() } : {}),
        plan_code: createForm.plan_code.trim() || "pilot",
        ...(createForm.owner_email.trim() ? { owner_email: createForm.owner_email.trim().toLowerCase() } : {}),
        ...(createForm.owner_name.trim() ? { owner_name: createForm.owner_name.trim() } : {}),
      });
      setCreatedOrg(org);
      toast.push(`Customer “${org.name}” onboarded`, "success");
      await customersRes.reload(true);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not create customer");
    } finally {
      setCreateBusy(false);
    }
  };

  /* ---------------- detail / manage ---------------- */
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailTab, setDetailTab] = useState<"overview" | "lifecycle" | "plan" | "assistant">("overview");
  const detailRes = useResource(
    () => (selectedId ? api.platformCustomer(selectedId) : Promise.resolve(null as unknown as Organization)),
    [selectedId],
    { enabled: selectedId !== null },
  );
  const farmsRes = useResource(
    () => (selectedId ? api.platformCustomerFarms(selectedId) : Promise.resolve([] as PlatformFarmRef[])),
    [selectedId],
    { enabled: selectedId !== null },
  );
  const grantsRes = useResource(() => api.serviceGrants(), [], { enabled: selectedId !== null && canGrants });
  const detail = detailRes.data && detailRes.data.id === selectedId ? detailRes.data : null;
  const detailFarms: PlatformFarmRef[] = farmsRes.data || [];
  const grants: ServiceGrant[] = grantsRes.data || [];
  const myActiveGrant = selectedId
    ? grants.find((g) => g.org_id === selectedId && g.user_id === me?.id && g.active)
    : undefined;

  const refreshDetail = async () => {
    await Promise.all([detailRes.reload(true), farmsRes.reload(true), customersRes.reload(true)]);
    if (canGrants) void grantsRes.reload(true);
  };

  const openDetail = (org: Organization) => {
    setSelectedId(org.id);
    setDetailTab("overview");
    setStatusForm({ status: org.status, reason: "" });
    setPlanForm({
      plan_code: org.subscription?.plan_code || "pilot",
      status: org.subscription?.status || "active",
      payment_status: org.subscription?.payment_status || "not_invoiced",
      ends_at: org.subscription?.ends_at || "",
      max_farms: String(org.entitlements?.max_farms ?? 5),
      max_zones: String(org.entitlements?.max_zones ?? 20),
      max_members: String(org.entitlements?.max_members ?? 25),
      max_devices: String(org.entitlements?.max_devices ?? 50),
      retention_days: String(org.entitlements?.retention_days ?? 730),
    });
    setAssistantForm({ enabled: Boolean(org.assistant_enabled), reason: "" });
    setLifecycleError(null);
    setPlanError(null);
    setAssistantError(null);
  };

  useEffect(() => {
    if (detail) {
      setStatusForm((prev) => ({ ...prev, status: detail.status }));
      setAssistantForm((prev) => ({ ...prev, enabled: Boolean(detail.assistant_enabled) }));
      if (detail.subscription) {
        setPlanForm((prev) => ({
          ...prev,
          plan_code: detail.subscription!.plan_code,
          status: detail.subscription!.status,
          payment_status: detail.subscription!.payment_status,
          ends_at: detail.subscription!.ends_at || prev.ends_at,
        }));
      }
    }
  }, [detail]);

  /* lifecycle status */
  const [statusForm, setStatusForm] = useState({ status: "active", reason: "" });
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [statusConfirm, setStatusConfirm] = useState<string | null>(null);

  const statusNeedsConfirm = (next: string) => ["suspended", "closing", "closed"].includes(next);

  const applyStatus = async (next: string) => {
    if (!detail || lifecycleBusy) return;
    setLifecycleBusy(true);
    setLifecycleError(null);
    try {
      await api.platformCustomerStatus(detail.id, next, statusForm.reason.trim() || undefined);
      toast.push(`Customer status changed to ${humanize(next)}`, "success");
      setStatusConfirm(null);
      setStatusForm({ status: next, reason: "" });
      await refreshDetail();
    } catch (err) {
      setLifecycleError(err instanceof Error ? err.message : "Could not change status");
    } finally {
      setLifecycleBusy(false);
    }
  };

  const submitStatus = (e: FormEvent) => {
    e.preventDefault();
    if (!detail || lifecycleBusy) return;
    setLifecycleError(null);
    if (statusForm.status === detail.status) { setLifecycleError("Select a different status to apply."); return; }
    if (statusForm.status !== "active" && statusForm.reason.trim().length < 3) {
      setLifecycleError("Add a short reason (at least 3 characters) for a non-active status."); return;
    }
    if (statusNeedsConfirm(statusForm.status)) {
      setStatusConfirm(statusForm.status);
      return;
    }
    void applyStatus(statusForm.status);
  };

  /* closure complete */
  const [completeOpen, setCompleteOpen] = useState(false);
  const [completeBusy, setCompleteBusy] = useState(false);
  const doCompleteClosure = async () => {
    if (!detail || completeBusy) return;
    setCompleteBusy(true);
    try {
      const res = await api.platformCompleteClosure(detail.id);
      toast.push(`Closure completed — ${res.data_policy}`, "success");
      setCompleteOpen(false);
      await refreshDetail();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not complete closure", "error");
      setCompleteOpen(false);
    } finally {
      setCompleteBusy(false);
    }
  };

  /* plan */
  const [planForm, setPlanForm] = useState({
    plan_code: "pilot", status: "active", payment_status: "not_invoiced", ends_at: "",
    max_farms: "5", max_zones: "20", max_members: "25", max_devices: "50", retention_days: "730",
  });
  const [planError, setPlanError] = useState<string | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const submitPlan = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || planBusy) return;
    setPlanError(null);
    if (planForm.plan_code.trim().length < 1) { setPlanError("Plan code is required."); return; }
    const nums = {
      max_farms: Number(planForm.max_farms), max_zones: Number(planForm.max_zones),
      max_members: Number(planForm.max_members), max_devices: Number(planForm.max_devices),
      retention_days: Number(planForm.retention_days),
    };
    for (const [k, v] of Object.entries(nums)) {
      if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) { setPlanError(`${humanize(k)} must be a non-negative whole number.`); return; }
    }
    setPlanBusy(true);
    try {
      await api.platformPlan(detail.id, {
        plan_code: planForm.plan_code.trim(),
        status: planForm.status,
        payment_status: planForm.payment_status,
        ...(planForm.ends_at ? { ends_at: new Date(planForm.ends_at).toISOString() } : {}),
        entitlements: { ...nums, assistant_enabled: Boolean(detail.assistant_enabled) },
      });
      toast.push("Plan and entitlements updated", "success");
      await refreshDetail();
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : "Could not assign plan");
    } finally {
      setPlanBusy(false);
    }
  };

  /* assistant gate */
  const [assistantForm, setAssistantForm] = useState({ enabled: false, reason: "" });
  const [assistantError, setAssistantError] = useState<string | null>(null);
  const [assistantBusy, setAssistantBusy] = useState(false);
  const submitAssistant = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || assistantBusy) return;
    setAssistantError(null);
    if (assistantForm.reason.trim().length < 3) { setAssistantError("Record a reason of at least 3 characters for this gate decision."); return; }
    setAssistantBusy(true);
    try {
      await api.platformAssistant(detail.id, assistantForm.enabled, assistantForm.reason.trim());
      toast.push(assistantForm.enabled ? "Assistant enabled for customer" : "Assistant disabled for customer", "success");
      setAssistantForm((p) => ({ ...p, reason: "" }));
      await refreshDetail();
    } catch (err) {
      setAssistantError(err instanceof Error ? err.message : "Could not update assistant gate");
    } finally {
      setAssistantBusy(false);
    }
  };

  const openWorkspace = async () => {
    if (!myActiveGrant || !detail) return;
    try {
      await enterGrantWorkspace(detail.id);
      toast.push(`Entered ${detail.name} under service grant (${myActiveGrant.scope})`, "success");
      navigate("/app");
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not enter customer workspace", "error");
    }
  };

  const columns: Column<Organization>[] = [
    {
      key: "customer",
      header: "Customer",
      render: (o) => (
        <div className="cell-main">
          <strong>{o.name}</strong>
          <small className="mono">{o.slug} · Org #{o.id}</small>
        </div>
      ),
      sortValue: (o) => o.name,
      searchValue: (o) => `${o.name} ${o.slug} ${o.id} ${o.country || ""} ${o.timezone || ""}`,
    },
    {
      key: "status",
      header: "Status",
      render: (o) => (
        <div className="cell-stack">
          <StatusBadge status={o.status} />
          <small className="muted">Since {fmtDateTime(o.created_at)}</small>
        </div>
      ),
      sortValue: (o) => o.status,
    },
    {
      key: "plan",
      header: "Plan",
      render: (o) => o.subscription ? (
        <div className="cell-stack">
          <Badge tone="violet">{o.subscription.plan_code}</Badge>
          <small className="muted">{humanize(o.subscription.status)} · {humanize(o.subscription.payment_status)}</small>
        </div>
      ) : <Badge tone="neutral">No plan</Badge>,
      sortValue: (o) => o.subscription?.plan_code || "",
      searchValue: (o) => `${o.subscription?.plan_code || ""} ${o.subscription?.status || ""}`,
    },
    {
      key: "usage",
      header: "Usage",
      render: (o) => (
        <div className="usage-inline">
          <span title="Farms"><MapPin size={12} aria-hidden="true" /> {o.usage?.farms ?? 0}</span>
          <span title="Zones"><MapPin size={12} aria-hidden="true" /> {o.usage?.zones ?? 0}</span>
          <span title="Members"><Users size={12} aria-hidden="true" /> {o.usage?.members ?? 0}</span>
          <span title="Devices"><Cpu size={12} aria-hidden="true" /> {o.usage?.devices ?? 0}</span>
        </div>
      ),
      sortValue: (o) => o.usage?.zones ?? 0,
    },
    {
      key: "assistant",
      header: "Assistant",
      render: (o) => o.assistant_enabled
        ? <Badge tone="green" icon={<Sparkles size={12} />}>Enabled</Badge>
        : <Badge tone="neutral" icon={<Sparkles size={12} />}>Disabled</Badge>,
      sortValue: (o) => (o.assistant_enabled ? 1 : 0),
    },
    {
      key: "actions",
      header: "Manage",
      className: "cell-actions",
      render: (o) => (
        <Button size="sm" variant="secondary" icon={<Settings2 size={13} />} onClick={() => openDetail(o)}>Open</Button>
      ),
    },
  ];

  if (!canList) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Platform" title="Customers" subtitle="Customer organisations and lifecycle management." />
        <InlineAlert tone="warning" title="Customer administration permission required">Your platform role does not include organisation or support directory access.</InlineAlert>
      </div>
    );
  }

  const closureEffective = typeof detail?.settings?.closure_effective_at === "string" ? detail.settings.closure_effective_at : null;
  const statusReason = typeof detail?.settings?.status_reason === "string" ? detail.settings.status_reason : null;
  const closureElapsed = Boolean(closureEffective && new Date(closureEffective).getTime() <= Date.now());

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform"
        title="Customers"
        subtitle="Onboard tenant organisations, manage lifecycle, plans and assistant gates. Customer telemetry stays isolated behind service grants."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={customersRes.loading} onClick={() => void customersRes.reload(true)}>Refresh</Button>
            {canManage && <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>New customer</Button>}
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Customers" value={customers.length} sub="Tenant organisations" icon={<Building2 size={18} />} tone="blue" loading={customersRes.loading && !customersRes.data} />
        <StatCard label="Active" value={activeCount} sub="Operating normally" icon={<BadgeCheck size={18} />} tone="green" loading={customersRes.loading && !customersRes.data} />
        <StatCard label="Suspended / closed" value={suspendedCount} sub="Sessions revoked on suspend" icon={<ShieldAlert size={18} />} tone={suspendedCount > 0 ? "amber" : "plain"} loading={customersRes.loading && !customersRes.data} />
        <StatCard label="Assistant enabled" value={assistantCount} sub="Owner-approved assistant gate" icon={<Sparkles size={18} />} tone="violet" loading={customersRes.loading && !customersRes.data} />
      </div>

      <Card>
        <SectionHeader eyebrow="Tenants" title="Customer organisations" subtitle="Metadata only. No customer telemetry or personal data is shown on this screen." />
        <DataTable
          rows={customers}
          columns={columns}
          rowKey={(o) => o.id}
          loading={customersRes.loading}
          error={customersRes.error}
          onRetry={() => void customersRes.reload()}
          pageSize={12}
          searchPlaceholder="Search customers by name, slug, plan or status…"
          initialSort={{ key: "customer", dir: "asc" }}
          emptyIcon={<Building2 size={24} />}
          emptyTitle="No customers yet"
          emptyDescription={canManage ? "Create a customer organisation to begin onboarding. You can invite an owner by email in the same step." : "Customer onboarding is managed by platform administrators."}
          emptyAction={canManage ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>Onboard first customer</Button> : undefined}
        />
      </Card>

      <div className="page-note">
        <span className="page-note-icon" aria-hidden="true"><ShieldCheck size={16} /></span>
        <div>
          <strong>Tenant isolation:</strong> platform staff see organisation metadata and support tools only. Reading a customer's farms, devices, telemetry or reports requires a time-limited service grant created with a reason, scoped to one customer and optionally one farm.
        </div>
      </div>

      {/* Create customer modal */}
      <Modal
        open={createOpen}
        onClose={() => { if (!createBusy) setCreateOpen(false); }}
        title={createdOrg ? "Customer onboarded" : "Onboard a customer"}
        description={createdOrg ? `${createdOrg.name} is ready. Share the owner invitation through a secure channel.` : "Create a tenant organisation with a subscription plan and optional owner invitation."}
        size="lg"
        footer={createdOrg ? (
          <Button variant="primary" onClick={() => setCreateOpen(false)}>Done</Button>
        ) : (
          <>
            <Button variant="ghost" disabled={createBusy} onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={createBusy} icon={<Building2 size={15} />} onClick={(e) => void submitCreate(e as unknown as FormEvent)}>Create customer</Button>
          </>
        )}
      >
        {createdOrg ? (
          <div className="stack-gap">
            <InlineAlert tone="success" title="Tenant created">
              <strong>{createdOrg.name}</strong> ({createdOrg.slug}) was created with status {humanize(createdOrg.status)}. Default limits apply until you assign a plan.
            </InlineAlert>
            {createdOrg.owner_invite_token ? (
              <>
                <InlineAlert tone="warning" title="Owner invitation token — shown once">
                  No email delivery is configured in this deployment. Send this single-use acceptance link to the owner securely. They will set their own password.
                </InlineAlert>
                <div className="secret-card">
                  <span className="eyebrow">Owner invitation token</span>
                  <code className="secret-value">{createdOrg.owner_invite_token}</code>
                  <CopyButton value={createdOrg.owner_invite_token} label="Copy token" />
                </div>
                <div className="secret-card">
                  <span className="eyebrow">Accept link</span>
                  <code className="secret-value">{`${window.location.origin}/accept-invitation?token=${createdOrg.owner_invite_token}`}</code>
                  <CopyButton value={`${window.location.origin}/accept-invitation?token=${createdOrg.owner_invite_token}`} label="Copy link" />
                </div>
              </>
            ) : (
              <p className="muted small">No owner invite was created. Add an owner by email from the customer's People page once an admin account exists, or create a new customer with an owner email.</p>
            )}
          </div>
        ) : (
          <>
            {createError && <InlineAlert tone="danger" title="Could not create customer">{createError}</InlineAlert>}
            <form className="form-grid" onSubmit={submitCreate}>
              <Field label="Customer name" htmlFor="cu-name" required>
                <Input id="cu-name" data-autofocus value={createForm.name} onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} placeholder="e.g. Green Valley Estates" maxLength={160} />
              </Field>
              <Field label="Slug (optional)" htmlFor="cu-slug" hint="Lowercase letters, numbers, dashes. Generated from the name if blank.">
                <Input id="cu-slug" value={createForm.slug} onChange={(e) => setCreateForm({ ...createForm, slug: e.target.value.toLowerCase() })} placeholder="green-valley" maxLength={60} />
              </Field>
              <Field label="Timezone" htmlFor="cu-tz" required>
                <>
                  <Input id="cu-tz" list="cu-tz-list" value={createForm.timezone} onChange={(e) => setCreateForm({ ...createForm, timezone: e.target.value })} />
                  <datalist id="cu-tz-list">{TIMEZONES.map((tz) => <option key={tz} value={tz} />)}</datalist>
                </>
              </Field>
              <Field label="Country code" htmlFor="cu-country">
                <Input id="cu-country" value={createForm.country} onChange={(e) => setCreateForm({ ...createForm, country: e.target.value.toUpperCase().slice(0, 2) })} placeholder="LK" maxLength={2} />
              </Field>
              <Field label="Initial plan code" htmlFor="cu-plan" hint="Plan selection is a commercial decision recorded by the platform team.">
                <Input id="cu-plan" value={createForm.plan_code} onChange={(e) => setCreateForm({ ...createForm, plan_code: e.target.value })} placeholder="pilot" maxLength={60} />
              </Field>
              <div className="form-divider span-2"><span>Owner invitation (optional)</span></div>
              <Field label="Owner email" htmlFor="cu-owner-email" hint="Creates a single-use invitation link for the organisation owner.">
                <Input id="cu-owner-email" type="email" value={createForm.owner_email} onChange={(e) => setCreateForm({ ...createForm, owner_email: e.target.value })} placeholder="owner@customer.example" autoComplete="off" />
              </Field>
              <Field label="Owner name" htmlFor="cu-owner-name">
                <Input id="cu-owner-name" value={createForm.owner_name} onChange={(e) => setCreateForm({ ...createForm, owner_name: e.target.value })} placeholder="Optional" maxLength={120} />
              </Field>
              <InlineAlert tone="info" className="span-2">
                New tenants start with the assistant gate <strong>disabled</strong> and default limits. Adjust plan and entitlements from the customer's management panel. If an owner email is supplied, the one-time invitation token is shown only in the next step.
              </InlineAlert>
              <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
            </form>
          </>
        )}
      </Modal>

      {/* Customer management modal */}
      <Modal
        open={selectedId !== null}
        onClose={() => setSelectedId(null)}
        title={detail ? detail.name : "Customer"}
        description={detail ? `${detail.slug} · Org #${detail.id} · created ${fmtDateTime(detail.created_at)}` : undefined}
        size="xl"
        footer={(
          <>
            <Button variant="ghost" onClick={() => setSelectedId(null)}>Close</Button>
            {detail && myActiveGrant && (
              <Button variant="primary" icon={<ExternalLink size={15} />} onClick={() => void openWorkspace()}>
                Enter workspace ({myActiveGrant.scope})
              </Button>
            )}
          </>
        )}
      >
        {detailRes.loading && !detail ? (
          <LoadingBlock label="Loading customer" rows={6} />
        ) : detailRes.error && !detail ? (
          <ErrorState message={detailRes.error} onRetry={() => void detailRes.reload()} />
        ) : detail ? (
          <div className="stack-gap">
            <div className="row wrap gap-sm">
              <StatusBadge status={detail.status} />
              {detail.subscription && <Badge tone="violet" icon={<BadgeCheck size={12} />}>{detail.subscription.plan_code} · {humanize(detail.subscription.status)}</Badge>}
              <Badge tone={detail.assistant_enabled ? "green" : "neutral"} icon={<Sparkles size={12} />}>Assistant {detail.assistant_enabled ? "enabled" : "disabled"}</Badge>
              {typeof detail.active_grants === "number" && <Badge tone={detail.active_grants > 0 ? "blue" : "neutral"} icon={<Handshake size={12} />}>{detail.active_grants} active grant{detail.active_grants === 1 ? "" : "s"}</Badge>}
            </div>

            {statusReason && <InlineAlert tone="warning" title="Status reason">{statusReason}</InlineAlert>}

            <div className="tabs" role="tablist" aria-label="Customer management sections">
              {([
                ["overview", "Overview"],
                ["lifecycle", "Lifecycle"],
                ["plan", "Plan & entitlements"],
                ["assistant", "Assistant gate"],
              ] as const).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={detailTab === id} className={`tab${detailTab === id ? " is-active" : ""}`} onClick={() => setDetailTab(id)}>
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {detailTab === "overview" && (
              <div className="stack-gap">
                <div className="stat-grid stat-grid-4">
                  <StatCard label="Members" value={detail.member_count ?? detail.usage?.members ?? "—"} sub="Active memberships" icon={<Users size={18} />} tone="blue" />
                  <StatCard label="Devices" value={detail.device_count ?? detail.usage?.devices ?? "—"} sub="Provisioned sensors" icon={<Cpu size={18} />} tone="plain" />
                  <StatCard label="Open alerts" value={detail.open_alerts ?? 0} sub="Unresolved customer alerts" icon={<AlertTriangle size={18} />} tone={(detail.open_alerts ?? 0) > 0 ? "amber" : "green"} />
                  <StatCard label="Active grants" value={detail.active_grants ?? 0} sub="Time-limited service access" icon={<Handshake size={18} />} tone={(detail.active_grants ?? 0) > 0 ? "violet" : "plain"} />
                </div>
                <div className="meta-grid meta-grid-2">
                  <div className="kv"><span className="kv-label">Timezone</span><span className="kv-value">{detail.timezone}</span></div>
                  <div className="kv"><span className="kv-label">Country</span><span className="kv-value">{detail.country || "Not set"}</span></div>
                  <div className="kv"><span className="kv-label">Usage</span><span className="kv-value">{detail.usage?.farms ?? 0} farms · {detail.usage?.zones ?? 0} zones · {detail.usage?.devices ?? 0} devices</span></div>
                  <div className="kv"><span className="kv-label">Closure</span><span className="kv-value">{closureEffective ? `Effective ${fmtDateTime(closureEffective)}${closureElapsed ? " (elapsed)" : ` (${timeUntil(closureEffective)})`}` : "No closure requested"}</span></div>
                </div>
                <div>
                  <SectionHeader eyebrow="Farm metadata" title="Customer farms" subtitle="Names, locations and zone counts only — no field readings. Use a service grant to inspect operational data." />
                  {farmsRes.loading && !farmsRes.data ? (
                    <LoadingBlock label="Loading farms" rows={2} />
                  ) : detailFarms.length === 0 ? (
                    <p className="muted small">This customer has not created any farms yet.</p>
                  ) : (
                    <ul className="farm-ref-list">
                      {detailFarms.map((f) => (
                        <li key={f.id}>
                          <div className="farm-ref-main">
                            <strong>{f.name}</strong>
                            <small>{f.location || "No location set"} · {f.zone_count} zone{f.zone_count === 1 ? "" : "s"}</small>
                          </div>
                          <StatusBadge status={f.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {myActiveGrant && (
                  <InlineAlert tone="info" title="You hold an active service grant">
                    Scope <strong>{myActiveGrant.scope}</strong>{myActiveGrant.farm_id ? ` on farm #${myActiveGrant.farm_id}` : " for the whole customer organisation"}, expiring {fmtDateTime(myActiveGrant.ends_at)} ({timeUntil(myActiveGrant.ends_at)}). Entering the workspace is audited.
                  </InlineAlert>
                )}
                {!myActiveGrant && canGrants && (
                  <InlineAlert tone="info" title="Need to inspect this customer?">
                    Create a time-limited service grant from <strong>Service grants</strong> with a reason and optional farm scope. Without a grant, platform staff cannot open the customer workspace.
                  </InlineAlert>
                )}
              </div>
            )}

            {detailTab === "lifecycle" && (
              <div className="stack-gap">
                {lifecycleError && <InlineAlert tone="danger" title="Could not change status">{lifecycleError}</InlineAlert>}
                {!canManage ? (
                  <InlineAlert tone="warning">Lifecycle changes require the orgs.manage permission.</InlineAlert>
                ) : (
                  <form className="stack-gap" onSubmit={submitStatus}>
                    <div className="form-grid">
                      <Field label="Organisation status" htmlFor="lc-status" required hint="Suspending or closing revokes all member sessions immediately.">
                        <Select id="lc-status" value={statusForm.status} onChange={(e) => setStatusForm({ ...statusForm, status: e.target.value })}>
                          {STATUS_OPTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                        </Select>
                      </Field>
                      <Field label="Reason" htmlFor="lc-reason" hint="Required for non-active statuses; recorded in audit logs.">
                        <Input id="lc-reason" value={statusForm.reason} onChange={(e) => setStatusForm({ ...statusForm, reason: e.target.value })} placeholder="e.g. Payment overdue / security review" maxLength={500} />
                      </Field>
                    </div>
                    <InlineAlert tone="info">
                      Suspension revokes member sessions and sets a 14-day ingestion grace marker in organisation settings. Setting <strong>active</strong> clears the stored status reason. Customer-owned closure requests are handled under the customer's Data &amp; closure settings.
                    </InlineAlert>
                    <div className="form-actions">
                      <Button type="submit" variant="primary" loading={lifecycleBusy} icon={<Save size={15} />}>Apply status</Button>
                    </div>
                  </form>
                )}

                <div className="danger-zone inner-card">
                  <SectionHeader
                    eyebrow="Closure"
                    title="Complete organisation closure"
                    subtitle="Only available after the customer's 7-day cooling-off period has elapsed."
                  />
                  {closureEffective ? (
                    <div className="stack-gap">
                      <div className="meta-grid meta-grid-2">
                        <div className="kv"><span className="kv-label">Requested</span><span className="kv-value">{fmtDateTime(typeof detail.settings?.closure_requested_at === "string" ? detail.settings.closure_requested_at : null)}</span></div>
                        <div className="kv"><span className="kv-label">Effective</span><span className="kv-value">{fmtDateTime(closureEffective)} {closureElapsed ? "· cooling-off elapsed" : `· ${timeUntil(closureEffective)}`}</span></div>
                        {typeof detail.settings?.closure_reason === "string" && <div className="kv"><span className="kv-label">Customer reason</span><span className="kv-value">{detail.settings.closure_reason}</span></div>}
                      </div>
                      {closureElapsed && detail.status === "closing" ? (
                        canManage ? (
                          <div>
                            <Button variant="danger" icon={<ShieldAlert size={15} />} onClick={() => setCompleteOpen(true)}>Complete closure</Button>
                          </div>
                        ) : <p className="muted small">orgs.manage permission is required to complete closure.</p>
                      ) : (
                        <p className="muted small">Closure cannot be completed until the cooling-off period has elapsed and the organisation is in closing status. Members can still cancel before then.</p>
                      )}
                    </div>
                  ) : (
                    <p className="muted small">No customer closure request is pending. The customer owner must request closure from their own Settings page first.</p>
                  )}
                </div>
              </div>
            )}

            {detailTab === "plan" && (
              <div className="stack-gap">
                {!canPlans ? (
                  <InlineAlert tone="warning">Plan changes require subscriptions.manage or orgs.manage.</InlineAlert>
                ) : (
                  <>
                    {planError && <InlineAlert tone="danger" title="Could not assign plan">{planError}</InlineAlert>}
                    <form className="stack-gap" onSubmit={submitPlan}>
                      <div className="form-grid">
                        <Field label="Plan code" htmlFor="pl-code" required hint="e.g. trial, pilot, standard, enterprise — commercial terms are owner-decided.">
                          <Input id="pl-code" value={planForm.plan_code} onChange={(e) => setPlanForm({ ...planForm, plan_code: e.target.value })} maxLength={60} />
                        </Field>
                        <Field label="Subscription status" htmlFor="pl-status" required>
                          <Select id="pl-status" value={planForm.status} onChange={(e) => setPlanForm({ ...planForm, status: e.target.value })}>
                            {SUB_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
                          </Select>
                        </Field>
                        <Field label="Payment status" htmlFor="pl-payment" required>
                          <Select id="pl-payment" value={planForm.payment_status} onChange={(e) => setPlanForm({ ...planForm, payment_status: e.target.value })}>
                            {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
                          </Select>
                        </Field>
                        <Field label="Ends at (optional)" htmlFor="pl-ends" hint="Leave blank for no end date.">
                          <Input id="pl-ends" type="datetime-local" value={planForm.ends_at ? planForm.ends_at.slice(0, 16) : ""} onChange={(e) => setPlanForm({ ...planForm, ends_at: e.target.value ? new Date(e.target.value).toISOString() : "" })} />
                        </Field>
                      </div>
                      <div className="form-divider"><span>Entitlement limits</span></div>
                      <div className="form-grid form-grid-3">
                        <Field label="Max farms" htmlFor="pl-farms"><Input id="pl-farms" type="number" min={0} step={1} value={planForm.max_farms} onChange={(e) => setPlanForm({ ...planForm, max_farms: e.target.value })} /></Field>
                        <Field label="Max zones" htmlFor="pl-zones"><Input id="pl-zones" type="number" min={0} step={1} value={planForm.max_zones} onChange={(e) => setPlanForm({ ...planForm, max_zones: e.target.value })} /></Field>
                        <Field label="Max members" htmlFor="pl-members"><Input id="pl-members" type="number" min={0} step={1} value={planForm.max_members} onChange={(e) => setPlanForm({ ...planForm, max_members: e.target.value })} /></Field>
                        <Field label="Max devices" htmlFor="pl-devices"><Input id="pl-devices" type="number" min={0} step={1} value={planForm.max_devices} onChange={(e) => setPlanForm({ ...planForm, max_devices: e.target.value })} /></Field>
                        <Field label="Retention (days)" htmlFor="pl-retention"><Input id="pl-retention" type="number" min={0} step={1} value={planForm.retention_days} onChange={(e) => setPlanForm({ ...planForm, retention_days: e.target.value })} /></Field>
                      </div>
                      <InlineAlert tone="info">
                        The assistant entitlement is controlled by the dedicated gate tab and stays {detail.assistant_enabled ? "enabled" : "disabled"} when saving this plan. Limits are enforced on new farm, zone, member and device creation.
                      </InlineAlert>
                      <div className="form-actions">
                        <Button type="submit" variant="primary" loading={planBusy} icon={<Save size={15} />}>Save plan</Button>
                      </div>
                    </form>
                    <div className="meta-grid meta-grid-2">
                      <div className="kv"><span className="kv-label">Current plan</span><span className="kv-value">{detail.subscription ? `${detail.subscription.plan_code} · ${humanize(detail.subscription.status)}` : "No subscription"}</span></div>
                      <div className="kv"><span className="kv-label">Current entitlements</span><span className="kv-value small">{detail.entitlements ? Object.entries(detail.entitlements).map(([k, v]) => `${humanize(k)}: ${String(v)}`).join(" · ") : "—"}</span></div>
                    </div>
                  </>
                )}
              </div>
            )}

            {detailTab === "assistant" && (
              <div className="stack-gap">
                {detail.assistant_enabled ? (
                  <InlineAlert tone="success" title="Assistant enabled for this customer">
                    Members with the assistant permission can use the farm-context assistant (subject to subscription entitlement). It remains advisory-only, never controls equipment and falls back to deterministic replies if the provider is unavailable.
                  </InlineAlert>
                ) : (
                  <InlineAlert tone="info" title="Assistant disabled (default)">
                    The assistant is off by default for new tenants. Enabling requires a recorded reason below and is audited. The server also requires the subscription's assistant entitlement.
                  </InlineAlert>
                )}
                {assistantError && <InlineAlert tone="danger" title="Could not update assistant gate">{assistantError}</InlineAlert>}
                {!canAssistant ? (
                  <InlineAlert tone="warning">The assistant.enable or orgs.manage permission is required.</InlineAlert>
                ) : (
                  <form className="stack-gap" onSubmit={submitAssistant}>
                    <Toggle
                      checked={assistantForm.enabled}
                      onChange={(v) => setAssistantForm({ ...assistantForm, enabled: v })}
                      label="Allow farm assistant for this customer"
                      description="Owner-approved enablement gate (spec D4/D29). Turning this off also clears the subscription assistant entitlement."
                    />
                    <Field label="Reason for decision" htmlFor="as-reason" required hint="At least 3 characters. Stored with actor and timestamp in the audit trail.">
                      <Textarea id="as-reason" rows={2} value={assistantForm.reason} onChange={(e) => setAssistantForm({ ...assistantForm, reason: e.target.value })} placeholder="e.g. Customer requested assistant pilot; privacy review completed" maxLength={500} />
                    </Field>
                    <div className="form-actions">
                      <Button type="submit" variant="primary" loading={assistantBusy} icon={<Sparkles size={15} />}>
                        {assistantForm.enabled === Boolean(detail.assistant_enabled) ? "Save decision" : assistantForm.enabled ? "Enable assistant" : "Disable assistant"}
                      </Button>
                    </div>
                  </form>
                )}
                <div className="meta-grid meta-grid-2">
                  <div className="kv"><span className="kv-label">Provider configuration</span><span className="kv-value">Server-side only. API keys are never exposed to platform admins or browsers.</span></div>
                  <div className="kv"><span className="kv-label">Last gate decision</span><span className="kv-value small">{detail.settings?.assistant_gate ? `${detail.settings.assistant_gate.enabled ? "Enabled" : "Disabled"} · ${detail.settings.assistant_gate.reason} · ${fmtDateTime(detail.settings.assistant_gate.at)}` : "No recorded decision yet"}</span></div>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={statusConfirm !== null}
        onClose={() => { if (!lifecycleBusy) setStatusConfirm(null); }}
        onConfirm={() => { if (statusConfirm) void applyStatus(statusConfirm); }}
        busy={lifecycleBusy}
        title={statusConfirm ? `Change status to ${humanize(statusConfirm)}?` : "Confirm status change"}
        confirmLabel={statusConfirm ? `Set ${humanize(statusConfirm)}` : "Confirm"}
      >
        {statusConfirm === "suspended" && <p><strong>{detail?.name}</strong> will be suspended. All member and platform sessions for this customer will be revoked immediately, and new telemetry ingestion will be allowed only through the 14-day grace marker. You can reactivate later.</p>}
        {statusConfirm === "closing" && <p><strong>{detail?.name}</strong> will be marked closing. Sessions are not revoked by this action, but the customer should be completing a closure cooling-off period. Use the customer's own closure flow or coordinate before changing this status.</p>}
        {statusConfirm === "closed" && <p><strong>{detail?.name}</strong> will be closed and archived, and all sessions will be revoked. Device credentials are not automatically retired by this status action alone — prefer <em>Complete closure</em> after cooling-off. This action is audited.</p>}
      </ConfirmDialog>

      <ConfirmDialog
        open={completeOpen}
        onClose={() => { if (!completeBusy) setCompleteOpen(false); }}
        onConfirm={() => void doCompleteClosure()}
        busy={completeBusy}
        title="Complete organisation closure?"
        confirmLabel="Complete closure"
      >
        <p><strong>{detail?.name}</strong> will be marked closed and archived. All member sessions are revoked, device credentials are retired so no new telemetry is accepted, and the assistant is disabled. Operational and audit history are retained; PII anonymisation awaits the owner retention decision.</p>
      </ConfirmDialog>
    </div>
  );
}

void Copy;
void CalendarClock;
void KeyRound;
void UserPlus;
void useMemo;
