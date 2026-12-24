import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CheckCircle2, Clock, Copy, Edit3, KeyRound, Mail, RefreshCw, ShieldCheck, UserMinus, UserPlus,
  Users, XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import {
  fmtDateTime, initials, roleLabel, timeUntil,
} from "../lib/format";
import type { Farm, Invitation, Member } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ConfirmDialog, CopyButton, Field, InlineAlert, Input,
  Modal, PageHeader, SectionHeader, Select, Tabs, useToast,
} from "../components/ui";

const CUSTOMER_ROLES = ["owner", "admin", "farm_manager", "field_employee", "viewer", "guest_consultant"] as const;
const ROLE_HINTS: Record<string, string> = {
  owner: "Full organisation control, closure and billing profile. At least one active owner must remain.",
  admin: "Manages farms, people, devices, reports, chats and organisation settings.",
  farm_manager: "Runs assigned farms: zones, tasks, devices, crops, chat and reports.",
  field_employee: "Field work on assigned farms: alerts, tasks, checks and limited assistant.",
  viewer: "Read-only visibility into assigned farms, reports and chat history.",
  guest_consultant: "Temporary advisory access scoped to assigned farms.",
};

type TabId = "members" | "invitations";

export default function PeoplePage() {
  const { me, can } = useAuth();
  const toast = useToast();
  const allowed = can("members.manage");
  const [tab, setTab] = useState<TabId>("members");

  const membersRes = useResource(() => api.members(), [], { enabled: allowed });
  const invitesRes = useResource(() => api.invitations(), [], { enabled: allowed });
  const farmsRes = useResource(() => api.farms(), [], { enabled: allowed });
  const orgRes = useResource(() => api.orgCurrent(), [], { enabled: allowed });

  const members: Member[] = membersRes.data || [];
  const invitations: Invitation[] = invitesRes.data || [];
  const farms: Farm[] = farmsRes.data || [];
  const activeMembers = members.filter((m) => m.status === "active");
  const pendingInvites = invitations.filter((i) => !i.accepted_at && i.expires_at && new Date(i.expires_at).getTime() > Date.now());
  const mfaCount = activeMembers.filter((m) => m.mfa_enabled).length;

  const farmMap = useMemo(() => new Map(farms.map((f) => [f.id, f.name])), [farms]);
  const farmNames = (ids: number[]) => ids.map((id) => farmMap.get(id) || `Farm #${id}`);

  /* ---------------- invite modal ---------------- */
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteForm, setInviteForm] = useState({ email: "", role: "farm_manager", farm_ids: [] as number[], expires_hours: 72 });
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteResult, setInviteResult] = useState<Invitation | null>(null);

  const openInvite = () => {
    setInviteForm({ email: "", role: "farm_manager", farm_ids: [], expires_hours: 72 });
    setInviteError(null);
    setInviteResult(null);
    setInviteOpen(true);
  };

  const submitInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (inviteBusy) return;
    setInviteError(null);
    const email = inviteForm.email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setInviteError("Enter a valid email address."); return; }
    if ((inviteForm.role === "owner" || inviteForm.role === "admin") && me?.membership_role !== "owner" && me?.membership_role !== "admin") {
      setInviteError("Only an owner or administrator can invite privileged roles."); return;
    }
    if (inviteForm.role === "owner" && me?.membership_role !== "owner") {
      setInviteError("Only an owner can invite another owner."); return;
    }
    if (inviteForm.role !== "owner" && inviteForm.role !== "admin" && inviteForm.farm_ids.length === 0) {
      setInviteError("Select at least one farm for farm-scoped roles. Without farm access they cannot see farm data."); return;
    }
    setInviteBusy(true);
    try {
      const created = await api.createInvitation({
        email,
        role: inviteForm.role,
        farm_ids: inviteForm.role === "owner" || inviteForm.role === "admin" ? [] : inviteForm.farm_ids,
        expires_hours: inviteForm.expires_hours,
      });
      setInviteResult(created);
      toast.push("Invitation created — token shown once", "success");
      await invitesRes.reload(true);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : "Could not create invitation");
    } finally {
      setInviteBusy(false);
    }
  };

  /* ---------------- edit member ---------------- */
  const [editTarget, setEditTarget] = useState<Member | null>(null);
  const [editForm, setEditForm] = useState({ role: "", status: "active", farm_ids: [] as number[] });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const openEdit = (m: Member) => {
    setEditTarget(m);
    setEditForm({ role: m.role, status: m.status, farm_ids: [...m.farm_ids] });
    setEditError(null);
  };
  const isSelf = (m: Member | null) => Boolean(m && m.user_id === me?.id);
  const submitEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget || editBusy) return;
    setEditError(null);
    if (editTarget.role === "owner" && me?.membership_role !== "owner") { setEditError("Only an owner can modify an owner."); return; }
    if ((editForm.role === "owner" || editForm.role === "admin") && me?.membership_role !== "owner" && me?.membership_role !== "admin") {
      setEditError("Only an owner or administrator can grant privileged roles."); return;
    }
    if (editForm.role === "owner" && me?.membership_role !== "owner") { setEditError("Only an owner can grant the owner role."); return; }
    if (isSelf(editTarget) && editForm.role !== editTarget.role) { setEditError("You cannot change your own role."); return; }
    if (isSelf(editTarget) && editForm.status !== "active") { setEditError("You cannot suspend your own active membership."); return; }
    const farmIds = editForm.role === "owner" || editForm.role === "admin" ? [] : editForm.farm_ids;
    setEditBusy(true);
    try {
      await api.updateMember(editTarget.id, {
        role: editForm.role,
        status: editForm.status,
        farm_ids: farmIds,
      });
      toast.push(`Updated ${editTarget.name || editTarget.email || "member"}`, "success");
      setEditTarget(null);
      await membersRes.reload(true);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Could not update member");
    } finally {
      setEditBusy(false);
    }
  };

  /* ---------------- revoke member ---------------- */
  const [revokeTarget, setRevokeTarget] = useState<Member | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const doRevoke = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeBusy(true);
    try {
      await api.revokeMember(revokeTarget.id);
      toast.push(`${revokeTarget.name || revokeTarget.email || "Member"} revoked`, "success");
      setRevokeTarget(null);
      await membersRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not revoke member", "error");
    } finally {
      setRevokeBusy(false);
    }
  };

  /* ---------------- cancel invitation ---------------- */
  const [cancelTarget, setCancelTarget] = useState<Invitation | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const doCancel = async () => {
    if (!cancelTarget || cancelBusy) return;
    setCancelBusy(true);
    try {
      await api.cancelInvitation(cancelTarget.id);
      toast.push("Invitation cancelled", "success");
      setCancelTarget(null);
      await invitesRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not cancel invitation", "error");
    } finally {
      setCancelBusy(false);
    }
  };

  const toggleFarm = (list: number[], id: number, setter: (ids: number[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const currentRole = editTarget?.role || editForm.role;
  const currentRoleIsPrivileged = currentRole === "owner" || currentRole === "admin";

  const memberCols: Column<Member>[] = [
    {
      key: "member",
      header: "Member",
      render: (m) => (
        <div className="member-cell">
          <span className="avatar avatar-sm" aria-hidden="true">{initials(m.name, m.email || undefined)}</span>
          <div className="cell-main">
            <strong>{m.name || "Unnamed member"}{m.user_id === me?.id && <span className="muted"> · you</span>}</strong>
            <small>{m.email || "No email"}</small>
          </div>
        </div>
      ),
      sortValue: (m) => m.name || m.email || "",
      searchValue: (m) => `${m.name || ""} ${m.email || ""} ${m.role} ${m.role_label}`,
    },
    {
      key: "role",
      header: "Role",
      render: (m) => (
        <div className="cell-stack">
          <Badge tone={m.role === "owner" ? "violet" : m.role === "admin" ? "blue" : "neutral"}>{m.role_label}</Badge>
          {m.mfa_enabled && <small className="mfa-flag"><ShieldCheck size={11} aria-hidden="true" /> MFA active</small>}
        </div>
      ),
      sortValue: (m) => m.role,
    },
    {
      key: "status",
      header: "Status",
      render: (m) => <StatusBadge status={m.status} />,
      sortValue: (m) => m.status,
    },
    {
      key: "farms",
      header: "Farm access",
      render: (m) => {
        if (m.role === "owner" || m.role === "admin") return <Badge tone="green" icon={<ShieldCheck size={12} />}>All farms</Badge>;
        const names = farmNames(m.farm_ids);
        if (names.length === 0) return <span className="muted small">No farms assigned</span>;
        return (
          <div className="chip-wrap">
            {names.slice(0, 3).map((n) => <Badge key={n} tone="outline">{n}</Badge>)}
            {names.length > 3 && <Badge tone="neutral">+{names.length - 3}</Badge>}
          </div>
        );
      },
      searchValue: (m) => farmNames(m.farm_ids).join(" "),
    },
    {
      key: "joined",
      header: "Joined",
      render: (m) => <span title={fmtDateTime(m.joined_at)}>{m.joined_at ? fmtDateTime(m.joined_at) : "—"}</span>,
      sortValue: (m) => new Date(m.joined_at || 0).getTime(),
    },
    {
      key: "actions",
      header: "Actions",
      className: "cell-actions",
      render: (m) => (
        <div className="row-actions">
          <Button size="sm" variant="ghost" icon={<Edit3 size={13} />} onClick={() => openEdit(m)}>Edit</Button>
          {m.user_id !== me?.id && m.status !== "revoked" && (
            <Button size="sm" variant="ghost" icon={<UserMinus size={13} />} onClick={() => setRevokeTarget(m)}>Revoke</Button>
          )}
        </div>
      ),
    },
  ];

  const inviteCols: Column<Invitation>[] = [
    {
      key: "email",
      header: "Invitee",
      render: (i) => <div className="cell-main"><strong>{i.email}</strong><small>Invited {fmtDateTime(i.created_at)}</small></div>,
      sortValue: (i) => i.email,
      searchValue: (i) => `${i.email} ${i.role} ${farmNames(i.farm_ids).join(" ")}`,
    },
    { key: "role", header: "Role", render: (i) => <Badge tone={i.role === "owner" ? "violet" : "neutral"}>{roleLabel(i.role)}</Badge>, sortValue: (i) => i.role },
    {
      key: "farms",
      header: "Farm access",
      render: (i) => (i.role === "owner" || i.role === "admin") ? <Badge tone="green" icon={<ShieldCheck size={12} />}>All farms</Badge>
        : i.farm_ids.length === 0 ? <span className="muted">None assigned</span>
          : <div className="chip-wrap">{farmNames(i.farm_ids).map((n) => <Badge key={n} tone="outline">{n}</Badge>)}</div>,
    },
    {
      key: "status",
      header: "Status",
      render: (i) => {
        if (i.accepted_at) return <Badge tone="green" icon={<CheckCircle2 size={12} />}>Accepted</Badge>;
        if (i.expires_at && new Date(i.expires_at).getTime() <= Date.now()) return <Badge tone="neutral" icon={<XCircle size={12} />}>Expired</Badge>;
        return <div className="cell-stack"><Badge tone="amber" icon={<Clock size={12} />}>Pending</Badge><small className="muted">Expires {timeUntil(i.expires_at)}</small></div>;
      },
      sortValue: (i) => (i.accepted_at ? "a" : i.expires_at && new Date(i.expires_at).getTime() <= Date.now() ? "c" : "b"),
    },
    {
      key: "expires",
      header: "Expires",
      render: (i) => fmtDateTime(i.expires_at),
      sortValue: (i) => new Date(i.expires_at || 0).getTime(),
    },
    {
      key: "actions",
      header: "Actions",
      className: "cell-actions",
      render: (i) => (!i.accepted_at && (!i.expires_at || new Date(i.expires_at).getTime() > Date.now()))
        ? <Button size="sm" variant="ghost" icon={<XCircle size={13} />} onClick={() => setCancelTarget(i)}>Cancel</Button>
        : <span className="muted small">—</span>,
    },
  ];

  if (!allowed) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Workspace" title="People & access" subtitle="Team members, roles and farm assignments." />
        <InlineAlert tone="warning" title="Permission required">
          Managing people requires the members.manage permission. Ask your organisation owner or administrator for access.
        </InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Workspace"
        title="People & access"
        subtitle="Manage who can access your organisation, which role they hold and which farms they can see. Every change is written to the audit trail."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={membersRes.loading || invitesRes.loading} onClick={() => { void membersRes.reload(true); void invitesRes.reload(true); }}>Refresh</Button>
            <Button variant="primary" icon={<UserPlus size={15} />} onClick={openInvite}>Invite member</Button>
          </>
        )}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Active members" value={activeMembers.length} sub={`${members.length - activeMembers.length} suspended or revoked`} icon={<Users size={18} />} tone="green" loading={membersRes.loading && !membersRes.data} />
        <StatCard label="Pending invitations" value={pendingInvites.length} sub={`${invitations.length} total invitations`} icon={<Mail size={18} />} tone={pendingInvites.length > 0 ? "amber" : "plain"} loading={invitesRes.loading && !invitesRes.data} />
        <StatCard label="MFA coverage" value={`${activeMembers.length ? Math.round((mfaCount / activeMembers.length) * 100) : 0}%`} sub={`${mfaCount} of ${activeMembers.length} active members`} icon={<ShieldCheck size={18} />} tone={mfaCount === activeMembers.length && activeMembers.length > 0 ? "green" : "blue"} loading={membersRes.loading && !membersRes.data} />
        <StatCard label="Farms" value={farms.length} sub={orgRes.data?.name || "Your organisation"} icon={<KeyRound size={18} />} tone="plain" loading={farmsRes.loading && !farmsRes.data} />
      </div>

      <InlineAlert tone="info" title="Role & farm scoping">
        Owners and administrators can see every farm. Farm managers, field employees, viewers and guest consultants only see data from farms assigned to them — assignments are enforced on the server, not just hidden in the interface. Invitations are single-use and time-limited.
      </InlineAlert>

      <Tabs
        ariaLabel="People sections"
        value={tab}
        onChange={(v) => setTab(v as TabId)}
        tabs={[
          { id: "members", label: "Members", icon: <Users size={15} />, badge: members.length },
          { id: "invitations", label: "Invitations", icon: <Mail size={15} />, badge: invitations.length },
        ]}
      />

      {tab === "members" && (
        <Card>
          <SectionHeader
            eyebrow="Team"
            title="Organisation members"
            subtitle="Change roles, farm assignments or status. Revoking a member ends their sessions immediately."
          />
          <DataTable
            rows={members}
            columns={memberCols}
            rowKey={(m) => m.id}
            loading={membersRes.loading}
            error={membersRes.error}
            onRetry={() => void membersRes.reload()}
            pageSize={10}
            searchPlaceholder="Search members, emails or roles…"
            emptyIcon={<Users size={24} />}
            emptyTitle="No members found"
            emptyDescription="Invite your first team member to collaborate."
          />
        </Card>
      )}

      {tab === "invitations" && (
        <Card>
          <SectionHeader
            eyebrow="Onboarding"
            title="Invitations"
            subtitle="Invitations expire automatically. Share the single-use accept link securely — it is shown only once at creation."
            actions={<Button variant="primary" size="sm" icon={<UserPlus size={14} />} onClick={openInvite}>Invite member</Button>}
          />
          <DataTable
            rows={invitations}
            columns={inviteCols}
            rowKey={(i) => i.id}
            loading={invitesRes.loading}
            error={invitesRes.error}
            onRetry={() => void invitesRes.reload()}
            pageSize={10}
            searchPlaceholder="Search invitations by email or role…"
            initialSort={{ key: "email", dir: "asc" }}
            emptyIcon={<Mail size={24} />}
            emptyTitle="No invitations yet"
            emptyDescription="Invite teammates by email. New users set their own password when accepting."
            emptyAction={<Button variant="primary" size="sm" icon={<UserPlus size={14} />} onClick={openInvite}>Create invitation</Button>}
          />
        </Card>
      )}

      {/* Invite modal */}
      <Modal
        open={inviteOpen}
        onClose={() => { if (!inviteBusy) setInviteOpen(false); }}
        title={inviteResult ? "Invitation created" : "Invite a member"}
        description={inviteResult ? "Share this single-use link securely. It will not be shown again." : "Send an invitation to join this organisation with a role and farm scope."}
        size="lg"
        footer={inviteResult ? (
          <Button variant="primary" onClick={() => setInviteOpen(false)}>Done</Button>
        ) : (
          <>
            <Button variant="ghost" disabled={inviteBusy} onClick={() => setInviteOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={inviteBusy} icon={<UserPlus size={15} />} onClick={(e) => void submitInvite(e as unknown as FormEvent)}>Create invitation</Button>
          </>
        )}
      >
        {inviteResult ? (
          <div className="stack-gap">
            <InlineAlert tone="warning" title="Share securely — shown once">
              No email delivery is configured in this deployment, so the invitation link is only shown here. Send it to <strong>{inviteResult.email}</strong> through a trusted channel. The invitation expires {fmtDateTime(inviteResult.expires_at)} ({timeUntil(inviteResult.expires_at)}).
            </InlineAlert>
            <div className="secret-card">
              <span className="eyebrow">Invitation token</span>
              <code className="secret-value">{inviteResult.invite_token}</code>
              <CopyButton value={inviteResult.invite_token || ""} label="Copy token" />
            </div>
            <div className="secret-card">
              <span className="eyebrow">Accept link</span>
              <code className="secret-value">{`${window.location.origin}/accept-invitation?token=${inviteResult.invite_token}`}</code>
              <CopyButton value={`${window.location.origin}/accept-invitation?token=${inviteResult.invite_token}`} label="Copy link" />
            </div>
            <p className="muted small"><strong>Role:</strong> {roleLabel(inviteResult.role)} · <strong>Farm access:</strong> {inviteResult.role === "owner" || inviteResult.role === "admin" ? "All farms" : farmNames(inviteResult.farm_ids).join(", ") || "None"}</p>
          </div>
        ) : (
          <>
            {inviteError && <InlineAlert tone="danger" title="Could not create invitation">{inviteError}</InlineAlert>}
            {orgRes.data?.entitlements?.max_members !== undefined && (
              <p className="muted small">Current plan allows up to {String(orgRes.data.entitlements.max_members)} active members. The server checks the entitlement before creating an invitation.</p>
            )}
            <form className="form-grid" onSubmit={submitInvite}>
              <Field label="Email address" htmlFor="inv-email" required className="span-2">
                <Input id="inv-email" data-autofocus type="email" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} placeholder="teammate@example.com" autoComplete="off" />
              </Field>
              <Field label="Role" htmlFor="inv-role" required hint={ROLE_HINTS[inviteForm.role]}>
                <Select id="inv-role" value={inviteForm.role} onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value, farm_ids: e.target.value === "owner" || e.target.value === "admin" ? [] : inviteForm.farm_ids })}>
                  {CUSTOMER_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </Select>
              </Field>
              <Field label="Invitation expires" htmlFor="inv-exp" hint="Single-use token; shorter windows are safer.">
                <Select id="inv-exp" value={String(inviteForm.expires_hours)} onChange={(e) => setInviteForm({ ...inviteForm, expires_hours: Number(e.target.value) })}>
                  <option value="24">24 hours</option>
                  <option value="72">72 hours</option>
                  <option value="168">7 days</option>
                </Select>
              </Field>
              {inviteForm.role !== "owner" && inviteForm.role !== "admin" && (
                <div className="field span-2">
                  <span className="field-label">Farm access <span className="req" aria-label="required">*</span></span>
                  {farms.length === 0 ? (
                    <InlineAlert tone="warning">No farms exist yet. Create a farm before inviting farm-scoped roles, or invite an owner/administrator.</InlineAlert>
                  ) : (
                    <div className="checkbox-grid" role="group" aria-label="Select farms for this role">
                      {farms.map((f) => {
                        const checked = inviteForm.farm_ids.includes(f.id);
                        return (
                          <label key={f.id} className={`check-chip${checked ? " is-checked" : ""}`}>
                            <input type="checkbox" checked={checked} onChange={() => toggleFarm(inviteForm.farm_ids, f.id, (ids) => setInviteForm({ ...inviteForm, farm_ids: ids }))} />
                            <span><strong>{f.name}</strong><small>{f.location || f.district || "Farm"}</small></span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <InlineAlert tone="info" className="span-2">
                The invitee will create their own password on the accept page. You never see or set their password.
              </InlineAlert>
              <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
            </form>
          </>
        )}
      </Modal>

      {/* Edit member modal */}
      <Modal
        open={editTarget !== null}
        onClose={() => { if (!editBusy) setEditTarget(null); }}
        title="Edit member"
        description={editTarget ? `${editTarget.name || "Member"} · ${editTarget.email || ""}` : undefined}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={editBusy} onClick={() => setEditTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={editBusy} icon={<Edit3 size={15} />} onClick={(e) => void submitEdit(e as unknown as FormEvent)}>Save changes</Button>
          </>
        )}
      >
        {editTarget && (
          <>
            {editError && <InlineAlert tone="danger" title="Could not update member">{editError}</InlineAlert>}
            <form className="form-grid" onSubmit={submitEdit}>
              <Field label="Role" htmlFor="edit-role" hint={ROLE_HINTS[editForm.role]}>
                <Select
                  id="edit-role"
                  data-autofocus
                  value={editForm.role}
                  disabled={isSelf(editTarget)}
                  onChange={(e) => setEditForm({ ...editForm, role: e.target.value, farm_ids: e.target.value === "owner" || e.target.value === "admin" ? [] : editForm.farm_ids })}
                >
                  {CUSTOMER_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </Select>
              </Field>
              <Field label="Status" htmlFor="edit-status" hint="Suspending or revoking ends active sessions immediately.">
                <Select id="edit-status" value={editForm.status} disabled={isSelf(editTarget)} onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                </Select>
              </Field>
              {!currentRoleIsPrivileged && (
                <div className="field span-2">
                  <span className="field-label">Farm access</span>
                  {farms.length === 0 ? (
                    <p className="muted small">No farms available.</p>
                  ) : (
                    <div className="checkbox-grid" role="group" aria-label="Select farms for this member">
                      {farms.map((f) => {
                        const checked = editForm.farm_ids.includes(f.id);
                        return (
                          <label key={f.id} className={`check-chip${checked ? " is-checked" : ""}`}>
                            <input type="checkbox" checked={checked} onChange={() => toggleFarm(editForm.farm_ids, f.id, (ids) => setEditForm({ ...editForm, farm_ids: ids }))} />
                            <span><strong>{f.name}</strong><small>{f.location || f.district || "Farm"}</small></span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              {currentRoleIsPrivileged && (
                <InlineAlert tone="info" className="span-2">
                  Owners and administrators can access every farm in the organisation, so farm-level assignment is not required.
                </InlineAlert>
              )}
              {isSelf(editTarget) && <p className="muted small span-2">You cannot change your own role or suspend your own membership.</p>}
              <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
            </form>
          </>
        )}
      </Modal>

      <ConfirmDialog
        open={revokeTarget !== null}
        onClose={() => { if (!revokeBusy) setRevokeTarget(null); }}
        onConfirm={() => void doRevoke()}
        busy={revokeBusy}
        title="Revoke this member?"
        confirmLabel="Revoke access"
      >
        <p><strong>{revokeTarget?.name || revokeTarget?.email}</strong> will lose access to this organisation immediately and all their active sessions will end. Their historical audit entries and records remain for accountability. You can invite them again later.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={cancelTarget !== null}
        onClose={() => { if (!cancelBusy) setCancelTarget(null); }}
        onConfirm={() => void doCancel()}
        busy={cancelBusy}
        title="Cancel this invitation?"
        confirmLabel="Cancel invitation"
      >
        <p>The invitation link sent to <strong>{cancelTarget?.email}</strong> will stop working immediately.</p>
      </ConfirmDialog>
    </div>
  );
}
