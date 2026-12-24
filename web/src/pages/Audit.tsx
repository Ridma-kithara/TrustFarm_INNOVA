import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, ChevronDown, ChevronRight, History, RefreshCw, Search, ShieldCheck, UserCog, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo } from "../lib/format";
import type { AuditEvent } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { StatCard } from "../components/Bits";
import {
  Badge, Button, Card, CopyButton, ErrorState, Input, LoadingBlock, Modal, PageHeader,
} from "../components/ui";

function actionLabel(action: string): string {
  const map: Record<string, string> = {
    "auth.login": "User signed in",
    "auth.login_failed": "Sign-in failed",
    "auth.logout": "User signed out",
    "auth.refresh": "Session refreshed",
    "auth.mfa_enroll_started": "MFA enrolment started",
    "auth.mfa_enabled": "MFA enabled",
    "auth.mfa_disabled": "MFA disabled",
    "profile.updated": "Profile updated",
    "invitation.created": "Invitation sent",
    "invitation.accepted": "Invitation accepted",
    "invitation.cancelled": "Invitation cancelled",
    "member.updated": "Member updated",
    "member.revoked": "Member revoked",
    "member.status_changed": "Member status changed",
    "org.updated": "Organisation updated",
    "org.closure_requested": "Closure requested",
    "org.closure_cancelled": "Closure cancelled",
    "org.closed": "Organisation closed",
    "farm.created": "Farm created",
    "farm.updated": "Farm updated",
    "zone.created": "Zone created",
    "zone.updated": "Zone updated",
    "zone.archived": "Zone archived",
    "device.registered": "Device registered",
    "device.provisioning_token_created": "Provisioning token created",
    "device.provisioning_claimed": "Device claimed",
    "device.credential_rotated": "Device credential rotated",
    "device.revoked": "Device revoked",
    "device.assigned": "Device assigned",
    "alert.acknowledged": "Alert acknowledged",
    "alert.resolved": "Alert resolved",
    "alert.assigned": "Alert assigned",
    "task.created": "Task created",
    "task.updated": "Task updated",
    "ticket.created": "Support ticket opened",
    "ticket.updated": "Support ticket updated",
    "ticket.customer_updated": "Support ticket updated by customer",
    "work_order.created": "Work order created",
    "work_order.updated": "Work order updated",
    "service_grant.created": "Service grant created",
    "service_grant.revoked": "Service grant revoked",
    "export_job.created": "Export generated",
    "export.downloaded": "Export downloaded",
    "customer.created": "Customer created",
    "customer.status_changed": "Customer status changed",
    "platform.customer_status_changed": "Customer status changed",
    "platform.plan_assigned": "Plan assigned",
    "subscription.updated": "Subscription updated",
    "assistant.entitlement_changed": "Assistant entitlement changed",
    "platform.assistant_gate_changed": "Assistant gate changed",
    "platform.dead_letter_replayed": "Dead letter replayed",
    "dead_letter.replayed": "Dead letter replayed",
    "conversation.created": "Conversation started",
    "conversation.message_deleted": "Chat message deleted",
  };
  if (map[action]) return map[action];
  const last = action.split(".").pop() || action;
  return humanize(last);
}

function actionTone(action: string): "green" | "amber" | "red" | "blue" | "violet" | "neutral" {
  if (/failed|revoked|deleted|closed$|replayed|suspended/.test(action)) return "amber";
  if (action.startsWith("auth.")) return "blue";
  if (action.startsWith("platform.")) return "violet";
  if (action.startsWith("org.closure") || action.startsWith("export")) return "blue";
  return "neutral";
}

const PAGE_LIMIT = 50;

export default function AuditPage() {
  const { isPlatform, can } = useAuth();
  const canView = isPlatform ? can("platform.audit.view", "audit.view", "orgs.manage") : can("audit.view", "org.manage");

  const [actionQuery, setActionQuery] = useState("");
  const [actionInput, setActionInput] = useState("");
  const [older, setOlder] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [selected, setSelected] = useState<AuditEvent | null>(null);

  const eventsRes = useResource(
    () => api.auditEvents({ limit: PAGE_LIMIT, ...(actionQuery ? { action: actionQuery } : {}) }),
    [actionQuery],
    { enabled: canView },
  );

  useEffect(() => {
    setOlder([]);
    setOlderError(null);
    setCursor(eventsRes.data?.next_cursor ?? null);
  }, [eventsRes.data]);

  const items = useMemo(() => {
    const first = eventsRes.data?.items || [];
    const seen = new Set(first.map((e) => e.id));
    return [...first, ...older.filter((e) => !seen.has(e.id))];
  }, [eventsRes.data, older]);

  const loadOlder = async () => {
    if (!cursor || olderBusy) return;
    setOlderBusy(true);
    setOlderError(null);
    try {
      const res = await api.auditEvents({ limit: PAGE_LIMIT, cursor, ...(actionQuery ? { action: actionQuery } : {}) });
      setOlder((prev) => [...prev, ...res.items]);
      setCursor(res.next_cursor);
    } catch (err) {
      setOlderError(err instanceof Error ? err.message : "Could not load older events");
    } finally {
      setOlderBusy(false);
    }
  };

  const applyFilter = (e: FormEvent) => {
    e.preventDefault();
    const next = actionInput.trim();
    setActionQuery(next);
  };
  const clearFilter = () => {
    setActionInput("");
    setActionQuery("");
  };

  const distinctActions = useMemo(() => new Set(items.map((i) => i.action)).size, [items]);
  const actors = useMemo(() => new Set(items.map((i) => i.actor_user_id ?? i.actor_type)).size, [items]);

  const columns: Column<AuditEvent>[] = [
    {
      key: "time",
      header: "When",
      render: (e) => (
        <div className="cell-main">
          <strong>{fmtDateTime(e.created_at)}</strong>
          <small>{timeAgo(e.created_at)}</small>
        </div>
      ),
      sortValue: (e) => new Date(e.created_at).getTime(),
    },
    {
      key: "action",
      header: "Action",
      render: (e) => (
        <div className="cell-main">
          <Badge tone={actionTone(e.action)}>{actionLabel(e.action)}</Badge>
          <code className="action-code">{e.action}</code>
        </div>
      ),
      sortValue: (e) => e.action,
      searchValue: (e) => `${e.action} ${actionLabel(e.action)}`,
    },
    {
      key: "actor",
      header: "Actor",
      render: (e) => (
        <div className="cell-main">
          <strong>{e.actor_user_id ? `User #${e.actor_user_id}` : humanize(e.actor_type)}</strong>
          <small>{humanize(e.actor_type)}{e.actor_user_id ? " · authenticated user" : ""}</small>
        </div>
      ),
      sortValue: (e) => e.actor_type,
      searchValue: (e) => `${e.actor_type} ${e.actor_user_id ?? ""}`,
    },
    {
      key: "resource",
      header: "Resource",
      render: (e) => e.resource_type ? (
        <div className="cell-main">
          <strong>{humanize(e.resource_type)}</strong>
          <small>{e.resource_id ? `#${e.resource_id}` : "—"}</small>
        </div>
      ) : <span className="muted">—</span>,
      sortValue: (e) => e.resource_type || "",
      searchValue: (e) => `${e.resource_type || ""} ${e.resource_id || ""}`,
    },
    ...(isPlatform ? [{
      key: "org",
      header: "Org",
      render: (e: AuditEvent) => e.org_id ? <Badge tone="outline">Org #{e.org_id}</Badge> : <span className="muted">Platform</span>,
      sortValue: (e: AuditEvent) => e.org_id ?? 0,
    } satisfies Column<AuditEvent>] : []),
    {
      key: "details",
      header: "Details",
      className: "cell-actions",
      render: (e) => {
        const keys = Object.keys(e.metadata || {});
        return (
          <Button size="sm" variant="ghost" icon={<ChevronRight size={13} />} onClick={() => setSelected(e)}>
            {keys.length > 0 ? `${keys.length} field${keys.length === 1 ? "" : "s"}` : "View"}
          </Button>
        );
      },
    },
  ];

  if (!canView) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Workspace" title="Audit trail" subtitle="Append-only record of security and data actions." />
        <Card>
          <p className="muted">Your role does not include audit access. Ask an organisation owner or administrator if you need an export of audit events.</p>
        </Card>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Workspace"
        title="Audit trail"
        subtitle={isPlatform
          ? "Append-only compliance log of platform, tenant, device, support and assistant actions. Platform view spans organisations."
          : "Append-only record of sign-ins, people changes, device actions, exports, settings and closure steps for your organisation."}
        actions={(
          <Button variant="ghost" icon={<RefreshCw size={15} />} loading={eventsRes.loading} onClick={() => { setOlder([]); void eventsRes.reload(true); }}>Refresh</Button>
        )}
      />

      <div className="stat-grid stat-grid-3">
        <StatCard label="Events loaded" value={items.length} sub={cursor ? "More history available" : "Reached the earliest loaded page"} icon={<Activity size={18} />} tone="blue" loading={eventsRes.loading && !eventsRes.data} />
        <StatCard label="Distinct actions" value={distinctActions} sub={actionQuery ? `Filtered to ${actionQuery}` : "In the loaded window"} icon={<History size={18} />} tone="plain" loading={eventsRes.loading && !eventsRes.data} />
        <StatCard label="Actors" value={actors} sub="Users and system identities" icon={<UserCog size={18} />} tone="green" loading={eventsRes.loading && !eventsRes.data} />
      </div>

      <Card>
        <form className="audit-filter" onSubmit={applyFilter}>
          <label htmlFor="audit-action" className="field-label">Filter by exact action</label>
          <div className="audit-filter-row">
            <div className="search-box">
              <Search size={15} aria-hidden="true" />
              <Input
                id="audit-action"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
                placeholder="e.g. device.credential_rotated"
                aria-label="Exact action code"
              />
            </div>
            <Button type="submit" variant="secondary" icon={<Search size={14} />}>Apply</Button>
            {actionQuery && (
              <Button variant="ghost" icon={<X size={14} />} onClick={clearFilter}>Clear</Button>
            )}
          </div>
          <p className="field-hint">
            Server-side filter matches the action code exactly and applies across all pages. Leave empty to browse the newest {PAGE_LIMIT} events first, then search or filter within the table.
            {actionQuery && <> Active filter: <code className="inline-code">{actionQuery}</code></>}
          </p>
        </form>

        {eventsRes.error && !eventsRes.data ? (
          <ErrorState message={eventsRes.error} onRetry={() => void eventsRes.reload()} />
        ) : eventsRes.loading && !eventsRes.data ? (
          <LoadingBlock label="Loading audit events" rows={6} />
        ) : (
          <>
            <DataTable
              rows={items}
              columns={columns}
              rowKey={(e) => e.id}
              pageSize={12}
              searchPlaceholder="Search loaded events by action, actor or resource…"
              initialSort={{ key: "time", dir: "desc" }}
              emptyIcon={<History size={24} />}
              emptyTitle="No audit events match"
              emptyDescription={actionQuery ? "No events recorded for that exact action. Check the code or clear the filter." : "Actions will appear here as your team uses TrustFarm."}
              emptyAction={actionQuery ? <Button variant="secondary" size="sm" onClick={clearFilter}>Clear action filter</Button> : undefined}
            />
            {olderError && <p className="form-error" role="alert">{olderError}</p>}
            {cursor && (
              <div className="load-more-row">
                <Button variant="secondary" loading={olderBusy} icon={<ChevronDown size={15} />} onClick={() => void loadOlder()}>
                  Load older events
                </Button>
                <span className="muted small">Showing {items.length} events; more history is available.</span>
              </div>
            )}
          </>
        )}
      </Card>

      <div className="page-note">
        <span className="page-note-icon" aria-hidden="true"><ShieldCheck size={16} /></span>
        <div>
          The audit log is append-only: the runtime application database role cannot update or delete audit rows, and database triggers reject modification attempts. Event metadata is minimised and never contains passwords, API keys or device secrets.
        </div>
      </div>

      <Modal
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected ? actionLabel(selected.action) : "Audit event"}
        description={selected ? `${selected.action} · Event #${selected.id}` : undefined}
        size="lg"
        footer={<Button variant="secondary" onClick={() => setSelected(null)}>Close</Button>}
      >
        {selected && (
          <div className="stack-gap">
            <div className="meta-grid meta-grid-2">
              <div className="kv"><span className="kv-label">When</span><span className="kv-value">{fmtDateTime(selected.created_at)} <span className="muted">({timeAgo(selected.created_at)})</span></span></div>
              <div className="kv"><span className="kv-label">Actor</span><span className="kv-value">{selected.actor_user_id ? `User #${selected.actor_user_id}` : humanize(selected.actor_type)} <span className="muted">· {selected.actor_type}</span></span></div>
              <div className="kv"><span className="kv-label">Organisation</span><span className="kv-value">{selected.org_id ? `Org #${selected.org_id}` : "Platform / tenant-less"}</span></div>
              <div className="kv"><span className="kv-label">Resource</span><span className="kv-value">{selected.resource_type ? `${humanize(selected.resource_type)} ${selected.resource_id ? `#${selected.resource_id}` : ""}` : "—"}</span></div>
            </div>
            <div>
              <div className="row between gap-sm">
                <span className="eyebrow">Metadata</span>
                <CopyButton value={JSON.stringify(selected.metadata || {}, null, 2)} label="Copy metadata" />
              </div>
              <pre className="json-block">{JSON.stringify(selected.metadata || {}, null, 2)}</pre>
            </div>
            <p className="muted small">Audit entries are immutable. If you need a formal extract, generate an audited export from Reports &amp; exports (full snapshot with include-audit).</p>
          </div>
        )}
      </Modal>
    </div>
  );
}
