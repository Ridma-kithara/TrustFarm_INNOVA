import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity, AlertCircle, AlertTriangle, ArrowLeftRight, Bell, BellRing, BookOpen, Building2, Bug, Check,
  CheckCheck, ChevronDown, ChevronsUpDown, ClipboardList, CloudOff, Command, Cpu, FileBarChart2, Gauge,
  Handshake, HardDrive, History, LayoutDashboard, Leaf, LifeBuoy, LogOut, Map, Menu, MessageSquare,
  Moon, Radio, Search, Settings, ShieldCheck, Sparkles, Sun, SunMoon, Ticket, Users, Wrench, X, Zap,
} from "lucide-react";
import { useAuth } from "../lib/auth";
import { api } from "../lib/api";
import { useMediaQuery, useOnlineStatus, usePrefersReducedMotion, useResource, useTheme } from "../lib/hooks";
import { fmtDateTime, initials, roleLabel, timeAgo } from "../lib/format";
import type { NotificationItem } from "../lib/types";
import { Badge, Button, Card, ErrorState, IconButton, LoadingBlock, Modal, Spinner } from "./ui";

type NavItem = {
  to: string;
  label: string;
  short?: string;
  icon: LucideIcon;
  end?: boolean;
  badge?: number;
};
type NavGroup = { title: string; items: NavItem[] };

const CUSTOMER_NAV = (can: (...p: string[]) => boolean): NavGroup[] => {
  const operations: NavItem[] = [];
  if (can("farm.view", "telemetry.view", "reports.view")) operations.push({ to: "/app", label: "Overview", short: "Overview", icon: LayoutDashboard, end: true });
  if (can("farm.view", "zones.manage")) operations.push({ to: "/app/farms", label: "Farms & zones", short: "Farms", icon: Map });
  if (can("farm.view", "alerts.view")) operations.push({ to: "/app/field", label: "Field monitor", short: "Field", icon: Radio });
  if (can("alerts.view")) operations.push({ to: "/app/alerts", label: "Alerts", short: "Alerts", icon: AlertTriangle });
  if (can("tasks.view", "tasks.complete")) operations.push({ to: "/app/tasks", label: "Tasks & work", short: "Tasks", icon: ClipboardList });
  if (can("devices.view", "devices.manage")) operations.push({ to: "/app/devices", label: "Devices", short: "Devices", icon: Cpu });
  if (can("crops.view", "crops.manage", "equipment.manage")) operations.push({ to: "/app/crops", label: "Crops & inventory", short: "Crops", icon: Leaf });

  const intelligence: NavItem[] = [];
  if (can("assistant.use", "assistant.use_limited")) intelligence.push({ to: "/app/assistant", label: "Farm assistant", short: "Assistant", icon: Sparkles });
  if (can("chat.use", "chat.use_readonly")) intelligence.push({ to: "/app/chat", label: "Team chat", icon: MessageSquare });
  if (can("reports.view", "exports.create")) intelligence.push({ to: "/app/reports", label: "Reports & exports", icon: FileBarChart2 });

  const workspace: NavItem[] = [];
  if (can("members.manage")) workspace.push({ to: "/app/people", label: "People & access", icon: Users });
  if (can("audit.view", "org.manage")) workspace.push({ to: "/app/audit", label: "Audit trail", icon: History });
  if (can("tickets.view", "tickets.create", "tickets.manage")) workspace.push({ to: "/app/support", label: "Support", icon: LifeBuoy });
  workspace.push({ to: "/app/settings", label: "Settings", icon: Settings });

  return [
    { title: "Operations", items: operations },
    ...(intelligence.length ? [{ title: "Intelligence", items: intelligence }] : []),
    { title: "Workspace", items: workspace },
  ].filter((g) => g.items.length > 0);
};

const PLATFORM_NAV = (can: (...p: string[]) => boolean): NavGroup[] => {
  const platform: NavItem[] = [{ to: "/app", label: "Fleet overview", short: "Overview", icon: Gauge, end: true }];
  if (can("orgs.manage", "platform.support", "tickets.manage", "platform.audit.view"))
    platform.push({ to: "/app/customers", label: "Customers", short: "Customers", icon: Building2 });
  if (can("platform.audit.view", "platform.support", "orgs.manage")) platform.push({ to: "/app/fleet", label: "Fleet health", short: "Fleet", icon: Activity });
  if (can("platform.devices", "workorders.manage", "orgs.manage")) platform.push({ to: "/app/devices", label: "Device inventory", short: "Devices", icon: HardDrive });
  if (can("platform.devices", "platform.audit.view", "orgs.manage")) platform.push({ to: "/app/dead-letters", label: "Dead letters", short: "Dead", icon: Bug });
  if (can("workorders.manage", "tickets.manage")) platform.push({ to: "/app/work-orders", label: "Work orders", short: "Work", icon: Wrench });
  if (can("tickets.manage")) platform.push({ to: "/app/support", label: "Support inbox", short: "Support", icon: Ticket });

  const governance: NavItem[] = [];
  if (can("platform.support", "orgs.manage", "workorders.manage")) governance.push({ to: "/app/grants", label: "Service grants", icon: Handshake });
  if (can("assistant.models")) governance.push({ to: "/app/models", label: "Assistant models", icon: Sparkles });
  if (can("platform.audit.view", "audit.view", "orgs.manage")) governance.push({ to: "/app/audit", label: "Audit trail", icon: History });
  if (can("assistant.use")) governance.push({ to: "/app/assistant", label: "Assistant", icon: Sparkles });
  governance.push({ to: "/app/settings", label: "Settings", icon: Settings });

  return [
    { title: "Platform", items: platform },
    { title: "Governance", items: governance },
  ].filter((g) => g.items.length > 0);
};

const MOBILE_PRIMARY: Record<string, string[]> = {
  customer: ["/app", "/app/field", "/app/alerts", "/app/tasks", "/app/assistant"],
  platform: ["/app", "/app/customers", "/app/fleet", "/app/work-orders", "/app/support"],
};

/* ------------------------------------------------------------------ */
/* Notifications drawer                                                 */
/* ------------------------------------------------------------------ */
function resourceRoute(resourceType: string | null): string {
  switch ((resourceType || "").toLowerCase()) {
    case "alert": return "/app/alerts";
    case "task": return "/app/tasks";
    case "support_ticket": return "/app/support";
    case "device": return "/app/devices";
    case "assistant_thread": return "/app/assistant";
    case "work_order": return "/app/work-orders";
    default: return "/app";
  }
}

function NotificationsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const enabled = open && can("notifications.view", "farm.view");
  const { data, loading, error, reload, setData } = useResource(
    () => api.notifications({ limit: 40 }),
    [open],
    { enabled },
  );
  const [busyId, setBusyId] = useState<number | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const markRead = async (n: NotificationItem) => {
    if (n.read_at) return;
    setBusyId(n.id);
    setActionError(null);
    try {
      await api.readNotification(n.id);
      setData((prev) => prev ? {
        ...prev,
        unread: Math.max(0, prev.unread - 1),
        items: prev.items.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)),
      } : prev);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not mark as read");
    } finally {
      setBusyId(null);
    }
  };

  const markAll = async () => {
    setMarkingAll(true);
    setActionError(null);
    try {
      await api.readAllNotifications();
      setData((prev) => prev ? {
        ...prev,
        unread: 0,
        items: prev.items.map((x) => ({ ...x, read_at: x.read_at || new Date().toISOString() })),
      } : prev);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not mark all as read");
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Notifications"
      description="Farm events, assignments and support updates in your current workspace."
      size="md"
      footer={(
        <>
          <Button variant="ghost" disabled={!data?.unread || markingAll} loading={markingAll} icon={<CheckCheck size={15} />} onClick={markAll}>
            Mark all read
          </Button>
          <Button variant="secondary" onClick={onClose}>Close</Button>
        </>
      )}
    >
      {actionError && <p className="form-error" role="alert">{actionError}</p>}
      {!enabled ? (
        <p className="muted">Notifications are not part of this workspace. Switch to a customer organisation to see farm notifications.</p>
      ) : loading && !data ? (
        <LoadingBlock label="Loading notifications" rows={4} />
      ) : error && !data ? (
        <ErrorState message={error} onRetry={() => void reload()} />
      ) : data && data.items.length === 0 ? (
        <div className="notif-empty">
          <Bell size={22} aria-hidden="true" />
          <strong>No notifications yet</strong>
          <p>Task assignments, alert escalations and support replies will appear here.</p>
        </div>
      ) : (
        <ul className="notif-list">
          {data?.items.map((n) => (
            <li key={n.id} className={`notif-item${n.read_at ? "" : " is-unread"}`}>
              <button
                type="button"
                className="notif-main"
                onClick={() => {
                  void markRead(n);
                  if (n.resource_type) {
                    onClose();
                    navigate(resourceRoute(n.resource_type));
                  }
                }}
              >
                <span className="notif-dot" aria-hidden="true" />
                <span className="notif-text">
                  <strong>{n.title}</strong>
                  {n.body && <span>{n.body}</span>}
                  <small>{fmtDateTime(n.created_at)}{!n.read_at && " · Unread"}</small>
                </span>
              </button>
              {!n.read_at && (
                <Button size="sm" variant="ghost" loading={busyId === n.id} onClick={() => void markRead(n)}>
                  Mark read
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Command palette                                                      */
/* ------------------------------------------------------------------ */
function CommandPalette({
  open, onClose, groups, extra,
}: {
  open: boolean; onClose: () => void; groups: NavGroup[];
  extra: Array<{ label: string; hint?: string; icon: LucideIcon; run: () => void }>;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const flat = useMemo(() => {
    const navItems = groups.flatMap((g) => g.items).map((i) => ({ label: i.label, hint: i.to, icon: i.icon, run: () => navigate(i.to) }));
    return [...navItems, ...extra];
  }, [groups, extra, navigate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flat;
    return flat.filter((item) => item.label.toLowerCase().includes(q) || (item.hint || "").toLowerCase().includes(q));
  }, [flat, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open]);

  useEffect(() => { setIndex(0); }, [query]);

  const run = (item: { run: () => void }) => {
    onClose();
    item.run();
  };

  return (
    <Modal open={open} onClose={onClose} title="Jump to…" size="md" className="command-modal">
      <div className="command-input-wrap">
        <Search size={17} aria-hidden="true" />
        <input
          ref={inputRef}
          data-autofocus
          className="command-input"
          placeholder="Search pages and actions…"
          aria-label="Search pages and actions"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-list"
          aria-activedescendant={filtered[index] ? `cmd-${index}` : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(Math.max(0, filtered.length - 1), i + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
            if (e.key === "Enter" && filtered[index]) { e.preventDefault(); run(filtered[index]); }
          }}
        />
        <kbd className="kbd">ESC</kbd>
      </div>
      <ul id="command-list" role="listbox" className="command-list" aria-label="Results">
        {filtered.length === 0 && <li className="command-empty">No matching page or action.</li>}
        {filtered.map((item, i) => {
          const Icon = item.icon;
          return (
            <li key={`${item.label}-${item.hint ?? i}`} id={`cmd-${i}`} role="option" aria-selected={i === index}>
              <button
                type="button"
                className={`command-item${i === index ? " is-active" : ""}`}
                onMouseEnter={() => setIndex(i)}
                onClick={() => run(item)}
              >
                <span className="command-icon"><Icon size={16} /></span>
                <span className="command-label">{item.label}</span>
                {item.hint && <span className="command-hint">{item.hint}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Shell                                                                */
/* ------------------------------------------------------------------ */
export default function Shell() {
  const { me, logout, switchWorkspace, isPlatform, isGrantContext } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, setTheme } = useTheme();
  const reduced = usePrefersReducedMotion();
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const online = useOnlineStatus();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [switching, setSwitching] = useState<number | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const userRef = useRef<HTMLDivElement | null>(null);

  const perms = me?.permissions ?? [];
  const can = useCallback((...needed: string[]) => needed.some((p) => perms.includes(p)), [perms]);
  const groups = useMemo(() => (isPlatform ? PLATFORM_NAV(can) : CUSTOMER_NAV(can)), [isPlatform, can]);
  const flatItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  const unreadRes = useResource(
    () => api.notifications({ limit: 1 }),
    [isPlatform, me?.active_org?.id],
    { enabled: !isPlatform && can("notifications.view", "farm.view"), pollMs: 60000 },
  );
  const unread = unreadRes.data?.unread ?? me?.unread_notifications ?? 0;

  useEffect(() => {
    setMobileOpen(false);
    setWorkspaceOpen(false);
    setUserMenuOpen(false);
    setPaletteOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (workspaceRef.current && !workspaceRef.current.contains(e.target as Node)) setWorkspaceOpen(false);
      if (userRef.current && !userRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  if (!me) return null;

  const activeOrg = me.active_org;
  const initialsText = initials(me.name, me.email);
  const platformOrg = me.memberships.find((m) => m.org_type === "platform");
  const mobilePaths = MOBILE_PRIMARY[isPlatform ? "platform" : "customer"].filter((p) => flatItems.some((i) => i.to === p));

  const handleLogout = async (allSessions = false) => {
    setSigningOut(true);
    try {
      await logout(allSessions);
      navigate("/login", { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  const handleSwitch = async (orgId: number) => {
    if (orgId === activeOrg.id) { setWorkspaceOpen(false); return; }
    setSwitching(orgId);
    setSwitchError(null);
    try {
      await switchWorkspace(orgId);
      setWorkspaceOpen(false);
      navigate("/app", { replace: true });
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : "Could not switch workspace");
    } finally {
      setSwitching(null);
    }
  };

  const exitGrant = async () => {
    if (!platformOrg) return;
    setSwitching(platformOrg.org_id);
    setSwitchError(null);
    try {
      await switchWorkspace(platformOrg.org_id);
      navigate("/app/customers", { replace: true });
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : "Could not return to the platform workspace");
    } finally {
      setSwitching(null);
    }
  };

  const exactPath = location.pathname;
  const mobileActive = (to: string) => (to === "/app" ? exactPath === "/app" : exactPath === to || exactPath.startsWith(to + "/"));
  const moreActive = !mobilePaths.some((p) => (p === "/app" ? exactPath === "/app" : exactPath.startsWith(p)));

  const extraCommands = [
    { label: "Open notifications", hint: "Inbox", icon: Bell, run: () => setNotifOpen(true) },
    { label: `Switch theme (${theme})`, hint: "Appearance", icon: theme === "dark" ? Sun : Moon, run: () => setTheme(theme === "dark" ? "light" : "dark") },
    { label: "Sign out", hint: "Session", icon: LogOut, run: () => { void handleLogout(); } },
  ];

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      {!online && (
        <div className="offline-banner" role="status">
          <CloudOff size={15} aria-hidden="true" />
          You are offline. Showing the last loaded data; actions will fail until the connection returns.
        </div>
      )}

      <aside className={`sidebar${mobileOpen ? " is-open" : ""}`} aria-label="Sidebar">
        <div className="sidebar-top">
          <NavLink to="/app" className="brand" aria-label="TrustFarm home">
            <span className="brand-mark"><Leaf size={20} strokeWidth={2.2} /></span>
            <span className="brand-text">
              <strong>TrustFarm</strong>
              <small>Trust-gated intelligence</small>
            </span>
          </NavLink>
          {!isDesktop && (
            <IconButton label="Close navigation" variant="ghost" size="sm" onClick={() => setMobileOpen(false)}>
              <X size={18} />
            </IconButton>
          )}
        </div>

        <div className="workspace-switch" ref={workspaceRef}>
          <button
            type="button"
            className="workspace-btn"
            aria-haspopup="listbox"
            aria-expanded={workspaceOpen}
            onClick={() => { setWorkspaceOpen((v) => !v); setSwitchError(null); }}
          >
            <span className={`workspace-avatar ${isPlatform ? "is-platform" : ""}`}>
              {isPlatform ? <ShieldCheck size={16} aria-hidden="true" /> : <Leaf size={16} aria-hidden="true" />}
            </span>
            <span className="workspace-copy">
              <strong>{activeOrg.name}</strong>
              <small>{isGrantContext ? "Service grant access" : isPlatform ? "Platform workspace" : roleLabel(me.membership_role)}</small>
            </span>
            <ChevronsUpDown size={15} aria-hidden="true" />
          </button>
          <AnimatePresence>
            {workspaceOpen && (
              <motion.div
                className="workspace-menu"
                role="listbox"
                aria-label="Switch workspace"
                initial={{ opacity: 0, y: reduced ? 0 : -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduced ? 0 : -6 }}
                transition={{ duration: reduced ? 0 : 0.16 }}
              >
                <p className="menu-caption">Your workspaces</p>
                {me.memberships.map((m) => {
                  const active = m.org_id === activeOrg.id && !isGrantContext;
                  return (
                    <button
                      key={m.org_id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`workspace-option${active ? " is-active" : ""}`}
                      disabled={switching !== null}
                      onClick={() => void handleSwitch(m.org_id)}
                    >
                      <span className={`workspace-avatar sm ${m.org_type === "platform" ? "is-platform" : ""}`}>
                        {m.org_type === "platform" ? <ShieldCheck size={13} /> : <Leaf size={13} />}
                      </span>
                      <span className="workspace-option-text">
                        <strong>{m.org_name}</strong>
                        <small>{m.org_type === "platform" ? "Platform" : roleLabel(m.role)} · {m.org_status}</small>
                      </span>
                      {switching === m.org_id ? <Spinner size={14} /> : active ? <Check size={15} aria-hidden="true" /> : null}
                    </button>
                  );
                })}
                {isGrantContext && (
                  <button type="button" className="workspace-option is-grant" disabled={switching !== null} onClick={() => void exitGrant()}>
                    <span className="workspace-avatar sm is-platform"><ArrowLeftRight size={13} /></span>
                    <span className="workspace-option-text">
                      <strong>Leave customer workspace</strong>
                      <small>Return to platform view</small>
                    </span>
                  </button>
                )}
                {switchError && <p className="menu-error" role="alert">{switchError}</p>}
                <p className="menu-note">Access is enforced server-side per organisation role and farm assignment.</p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <nav className="side-nav" aria-label="Primary navigation">
          {groups.map((group) => (
            <div className="nav-group" key={group.title}>
              <p className="nav-label">{group.title}</p>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => `nav-item${isActive ? " is-active" : ""}`}
                    onClick={() => setMobileOpen(false)}
                  >
                    <Icon size={17} strokeWidth={2} />
                    <span>{item.label}</span>
                    {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="advisor-chip">
            <span className="advisor-dot" aria-hidden="true" />
            <div>
              <strong>Advisory only</strong>
              <small>No automatic equipment control</small>
            </div>
          </div>
          <button type="button" className="user-chip" onClick={() => setUserMenuOpen((v) => !v)} aria-label="Account menu">
            <span className="avatar">{initialsText}</span>
            <span className="user-meta">
              <strong>{me.name || me.email.split("@")[0]}</strong>
              <small>{roleLabel(me.membership_role)}</small>
            </span>
          </button>
        </div>
      </aside>

      {!isDesktop && mobileOpen && (
        <button type="button" className="sidebar-scrim" aria-label="Close navigation overlay" onClick={() => setMobileOpen(false)} />
      )}

      <div className="shell-main">
        <header className="topbar">
          <div className="topbar-left">
            {!isDesktop && (
              <IconButton label="Open navigation" variant="surface" onClick={() => setMobileOpen(true)}>
                <Menu size={19} />
              </IconButton>
            )}
            <div className="topbar-context">
              <span className="topbar-crumb">{activeOrg.name}</span>
              <span className="topbar-role">{roleLabel(me.membership_role)}</span>
            </div>
          </div>
          <div className="topbar-actions">
            <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)} aria-label="Open command palette">
              <Search size={15} aria-hidden="true" />
              <span>Jump to…</span>
              <kbd className="kbd"><Command size={11} aria-hidden="true" />K</kbd>
            </button>
            {!isPlatform && can("notifications.view", "farm.view") && (
              <IconButton label={`Notifications${unread ? `, ${unread} unread` : ""}`} onClick={() => setNotifOpen(true)} badge={unread}>
                {unread ? <BellRing size={18} /> : <Bell size={18} />}
              </IconButton>
            )}
            <IconButton
              label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              variant="surface"
            >
              {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
            </IconButton>
            <div className="user-menu-wrap" ref={userRef}>
              <button
                type="button"
                className="avatar-btn"
                onClick={() => setUserMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-label="Account menu"
              >
                {initialsText}
              </button>
              <AnimatePresence>
                {userMenuOpen && (
                  <motion.div
                    className="user-menu"
                    role="menu"
                    initial={{ opacity: 0, y: reduced ? 0 : -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: reduced ? 0 : -6 }}
                    transition={{ duration: reduced ? 0 : 0.16 }}
                  >
                    <div className="user-menu-head">
                      <strong>{me.name || "TrustFarm user"}</strong>
                      <span>{me.email}</span>
                      <Badge tone={isPlatform ? "violet" : "green"}>{roleLabel(me.membership_role)}</Badge>
                    </div>
                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setUserMenuOpen(false); navigate("/app/settings"); }}>
                      <Settings size={15} /> Profile & settings
                    </button>
                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setUserMenuOpen(false); void handleLogout(false); }}>
                      <LogOut size={15} /> Sign out
                    </button>
                    <button type="button" role="menuitem" className="menu-item" disabled={signingOut} onClick={() => { setUserMenuOpen(false); void handleLogout(true); }}>
                      <LogOut size={15} /> Sign out everywhere
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </header>

        {isGrantContext && (
          <div className="grant-banner" role="status">
            <Handshake size={16} aria-hidden="true" />
            <p>
              <strong>Support access via service grant.</strong> You are viewing {activeOrg.name} with time-bound, audited permissions.{" "}
              {me.data_access ? "Read/write scope is limited to the grant." : "Telemetry is not available without an approved grant."}
            </p>
            {platformOrg && (
              <Button size="sm" variant="secondary" loading={switching === platformOrg.org_id} onClick={() => void exitGrant()}>
                Return to platform
              </Button>
            )}
          </div>
        )}

        <main id="main-content" className="content" tabIndex={-1}>
          <motion.div
            key={location.pathname}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduced ? 0 : 0.28, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <Outlet />
          </motion.div>
        </main>
      </div>

      {!isDesktop && (
        <nav className="mobile-dock" aria-label="Mobile navigation">
          {mobilePaths.map((path) => {
            const item = flatItems.find((i) => i.to === path);
            if (!item) return null;
            const Icon = item.icon;
            return (
              <button
                key={path}
                type="button"
                className={mobileActive(path) ? "is-active" : ""}
                onClick={() => navigate(path)}
                aria-current={mobileActive(path) ? "page" : undefined}
              >
                <Icon size={20} />
                <span>{item.short || item.label.split(" ")[0]}</span>
              </button>
            );
          })}
          <button type="button" className={moreActive ? "is-active" : ""} onClick={() => setMobileOpen(true)} aria-label="More navigation">
            <Menu size={20} />
            <span>More</span>
          </button>
        </nav>
      )}

      <NotificationsDrawer open={notifOpen} onClose={() => { setNotifOpen(false); void unreadRes.reload(true); }} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} groups={groups} extra={extraCommands} />
    </div>
  );
}
