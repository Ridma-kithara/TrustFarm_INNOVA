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
import AppearanceControls from "./AppearanceControls";
import { useI18n } from "../lib/i18n";

type NavItem = {
  to: string;
  label: string;
  short?: string;
  icon: LucideIcon;
  end?: boolean;
  badge?: number;
};
type NavGroup = { title: string; items: NavItem[] };

type Translate = (key: string, vars?: Record<string, string | number>) => string;

const CUSTOMER_NAV = (can: (...p: string[]) => boolean, t: Translate): NavGroup[] => {
  const operations: NavItem[] = [];
  if (can("farm.view", "telemetry.view", "reports.view")) operations.push({ to: "/app", label: t("nav.overview"), short: t("nav.overview").split(" ")[0], icon: LayoutDashboard, end: true });
  if (can("farm.view", "zones.manage")) operations.push({ to: "/app/farms", label: t("nav.farms"), short: t("nav.farms").split(" ")[0], icon: Map });
  if (can("farm.view", "alerts.view")) operations.push({ to: "/app/field", label: t("nav.field"), short: t("nav.field").split(" ")[0], icon: Radio });
  if (can("alerts.view")) operations.push({ to: "/app/alerts", label: t("nav.alerts"), short: t("nav.alerts").split(" ")[0], icon: AlertTriangle });
  if (can("tasks.view", "tasks.complete")) operations.push({ to: "/app/tasks", label: t("nav.tasks"), short: t("nav.tasks").split(" ")[0], icon: ClipboardList });
  if (can("devices.view", "devices.manage")) operations.push({ to: "/app/devices", label: t("nav.devices"), short: t("nav.devices").split(" ")[0], icon: Cpu });
  if (can("crops.view", "crops.manage", "equipment.manage")) operations.push({ to: "/app/crops", label: t("nav.crops"), short: t("nav.crops").split(" ")[0], icon: Leaf });

  const intelligence: NavItem[] = [];
  if (can("assistant.use", "assistant.use_limited")) intelligence.push({ to: "/app/assistant", label: t("nav.agro"), short: "AGRO", icon: Sparkles });
  if (can("chat.use", "chat.use_readonly")) intelligence.push({ to: "/app/chat", label: t("nav.chat"), short: t("nav.chat").split(" ")[0], icon: MessageSquare });
  if (can("reports.view", "exports.create")) intelligence.push({ to: "/app/reports", label: t("nav.reports"), short: t("nav.reports").split(" ")[0], icon: FileBarChart2 });

  const workspace: NavItem[] = [];
  if (can("members.manage")) workspace.push({ to: "/app/people", label: t("nav.people"), short: t("nav.people").split(" ")[0], icon: Users });
  if (can("audit.view", "org.manage")) workspace.push({ to: "/app/audit", label: t("nav.audit"), short: t("nav.audit").split(" ")[0], icon: History });
  if (can("tickets.view", "tickets.create", "tickets.manage")) workspace.push({ to: "/app/support", label: t("nav.support"), short: t("nav.support").split(" ")[0], icon: LifeBuoy });
  workspace.push({ to: "/app/settings", label: t("nav.settings"), short: t("nav.settings").split(" ")[0], icon: Settings });

  return [
    { title: t("nav.operations"), items: operations },
    ...(intelligence.length ? [{ title: t("nav.intelligence"), items: intelligence }] : []),
    { title: t("nav.workspace"), items: workspace },
  ].filter((g) => g.items.length > 0);
};

const PLATFORM_NAV = (can: (...p: string[]) => boolean, t: Translate): NavGroup[] => {
  const platform: NavItem[] = [{ to: "/app", label: t("nav.fleetOverview"), short: t("nav.overview").split(" ")[0], icon: Gauge, end: true }];
  if (can("orgs.manage", "platform.support", "tickets.manage", "platform.audit.view"))
    platform.push({ to: "/app/customers", label: t("nav.customers"), short: t("nav.customers").split(" ")[0], icon: Building2 });
  if (can("platform.audit.view", "platform.support", "orgs.manage")) platform.push({ to: "/app/fleet", label: t("nav.fleetHealth"), short: t("nav.fleetHealth").split(" ")[0], icon: Activity });
  if (can("platform.devices", "workorders.manage", "orgs.manage")) platform.push({ to: "/app/devices", label: t("nav.deviceInventory"), short: t("nav.devices").split(" ")[0], icon: HardDrive });
  if (can("platform.devices", "platform.audit.view", "orgs.manage")) platform.push({ to: "/app/dead-letters", label: t("nav.deadLetters"), short: t("nav.deadLetters").split(" ")[0], icon: Bug });
  if (can("workorders.manage", "tickets.manage")) platform.push({ to: "/app/work-orders", label: t("nav.workOrders"), short: t("nav.workOrders").split(" ")[0], icon: Wrench });
  if (can("tickets.manage")) platform.push({ to: "/app/support", label: t("nav.supportInbox"), short: t("nav.support").split(" ")[0], icon: Ticket });

  const governance: NavItem[] = [];
  if (can("platform.support", "orgs.manage", "workorders.manage")) governance.push({ to: "/app/grants", label: t("nav.serviceGrants"), icon: Handshake });
  if (can("assistant.models")) governance.push({ to: "/app/models", label: t("nav.assistantModels"), icon: Sparkles });
  if (can("platform.audit.view", "audit.view", "orgs.manage")) governance.push({ to: "/app/audit", label: t("nav.audit"), icon: History });
  if (can("assistant.use")) governance.push({ to: "/app/assistant", label: t("nav.agro"), icon: Sparkles });
  governance.push({ to: "/app/settings", label: t("nav.settings"), icon: Settings });

  return [
    { title: t("nav.platform"), items: platform },
    { title: t("nav.governance"), items: governance },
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
  const { t, lang, setLang } = useI18n();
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
  const sidebarRef = useRef<HTMLElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const workspaceBtnRef = useRef<HTMLButtonElement | null>(null);
  const userBtnRef = useRef<HTMLButtonElement | null>(null);
  const firstRoute = useRef(true);

  const perms = me?.permissions ?? [];
  const can = useCallback((...needed: string[]) => needed.some((p) => perms.includes(p)), [perms]);
  const groups = useMemo(() => (isPlatform ? PLATFORM_NAV(can, t) : CUSTOMER_NAV(can, t)), [isPlatform, can, t]);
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
    const match = flatItems
      .filter((i) => (i.end ? location.pathname === i.to : location.pathname === i.to || location.pathname.startsWith(i.to + "/")))
      .sort((a, b) => b.to.length - a.to.length)[0];
    document.title = `${match?.label ?? "Workspace"} · TrustFarm INNOVA`;
    if (firstRoute.current) {
      firstRoute.current = false;
      return;
    }
    // Move focus to the main landmark on route change so keyboard and screen-reader
    // users start at the new page rather than the previous nav item.
    window.setTimeout(() => mainRef.current?.focus({ preventScroll: true }), 0);
  }, [location.pathname, flatItems]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.key === "Escape") {
        setMobileOpen(false);
        setWorkspaceOpen(false);
        setUserMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Escape inside an open menu closes it and returns focus to its trigger.
  useEffect(() => {
    if (!workspaceOpen && !userMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const fromWorkspace = workspaceOpen;
      setWorkspaceOpen(false);
      setUserMenuOpen(false);
      if (fromWorkspace) workspaceBtnRef.current?.focus();
      else userBtnRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspaceOpen, userMenuOpen]);

  // Make the off-canvas mobile sidebar inert while closed so hidden controls are not
  // reachable by Tab or screen readers; return focus to the trigger when it closes.
  useEffect(() => {
    const el = sidebarRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el) el.inert = !isDesktop && !mobileOpen;
    if (!isDesktop && !mobileOpen && document.activeElement && sidebarRef.current?.contains(document.activeElement)) {
      menuBtnRef.current?.focus();
    }
    if (!isDesktop && mobileOpen) {
      const t = window.setTimeout(() => {
        sidebarRef.current?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus();
      }, 60);
      return () => window.clearTimeout(t);
    }
  }, [isDesktop, mobileOpen]);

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
    { label: `${t("shell.switchTheme")} (${t(`theme.${theme}`)})`, hint: t("common.theme"), icon: theme === "dark" ? Sun : Moon, run: () => setTheme(theme === "dark" ? "light" : "dark") },
    { label: `${t("common.language")} (${lang === "si" ? "English" : "සිංහල"})`, hint: t("common.language"), icon: SunMoon, run: () => setLang(lang === "si" ? "en" : "si") },
    { label: "Sign out", hint: "Session", icon: LogOut, run: () => { void handleLogout(); } },
  ];

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">{t("shell.skip")}</a>
      {!online && (
        <div className="offline-banner" role="status">
          <CloudOff size={15} aria-hidden="true" />
          {t("shell.offline")}
        </div>
      )}

      <aside ref={sidebarRef} id="app-sidebar" className={`sidebar${mobileOpen ? " is-open" : ""}`} aria-label={t("shell.sidebar")}>
        <div className="sidebar-top">
          <NavLink to="/app" className="brand" aria-label="TrustFarm INNOVA">
            <span className="brand-mark"><Leaf size={20} strokeWidth={2.2} /></span>
            <span className="brand-text">
              <strong>TrustFarm</strong>
              <small>{t("app.tagline")}</small>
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
            ref={workspaceBtnRef}
            type="button"
            className="workspace-btn"
            aria-haspopup="listbox"
            aria-expanded={workspaceOpen}
            aria-controls="workspace-menu"
            onClick={() => { setWorkspaceOpen((v) => !v); setUserMenuOpen(false); setSwitchError(null); }}
          >
            <span className={`workspace-avatar ${isPlatform ? "is-platform" : ""}`}>
              {isPlatform ? <ShieldCheck size={16} aria-hidden="true" /> : <Leaf size={16} aria-hidden="true" />}
            </span>
            <span className="workspace-copy">
              <strong>{activeOrg.name}</strong>
              <small>{isGrantContext ? t("shell.grantBanner") : isPlatform ? t("shell.platformWorkspace") : roleLabel(me.membership_role)}</small>
            </span>
            <ChevronsUpDown size={15} aria-hidden="true" />
          </button>
          <AnimatePresence>
            {workspaceOpen && (
              <motion.div
                id="workspace-menu"
                className="workspace-menu"
                role="listbox"
                aria-label={t("shell.switchWorkspace")}
                initial={{ opacity: 0, y: reduced ? 0 : -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduced ? 0 : -6 }}
                transition={{ duration: reduced ? 0 : 0.16 }}
              >
                <p className="menu-caption">{t("shell.workspaces")}</p>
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
                        <small>{m.org_type === "platform" ? t("nav.platform") : roleLabel(m.role)} · {m.org_status}</small>
                      </span>
                      {switching === m.org_id ? <Spinner size={14} /> : active ? <Check size={15} aria-hidden="true" /> : null}
                    </button>
                  );
                })}
                {isGrantContext && (
                  <button type="button" className="workspace-option is-grant" disabled={switching !== null} onClick={() => void exitGrant()}>
                    <span className="workspace-avatar sm is-platform"><ArrowLeftRight size={13} /></span>
                    <span className="workspace-option-text">
                      <strong>{t("shell.leaveCustomer")}</strong>
                      <small>{t("shell.leaveCustomerHint")}</small>
                    </span>
                  </button>
                )}
                {switchError && <p className="menu-error" role="alert">{switchError}</p>}
                <p className="menu-note">Access is enforced server-side per organisation role and farm assignment.</p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <nav className="side-nav" aria-label={t("shell.primaryNav")}>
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
              <strong>{t("shell.advisoryOnly")}</strong>
              <small>{t("shell.advisoryHint")}</small>
            </div>
          </div>
          <div className="sidebar-appearance">
            <AppearanceControls align="left" showLabels />
          </div>
          <button
            type="button"
            className="user-chip"
            aria-haspopup="menu"
            aria-expanded={userMenuOpen}
            aria-controls="user-menu"
            onClick={() => { setMobileOpen(false); setUserMenuOpen((v) => !v); setWorkspaceOpen(false); }}
            aria-label={t("shell.account")}
          >
            <span className="avatar">{initialsText}</span>
            <span className="user-meta">
              <strong>{me.name || me.email.split("@")[0]}</strong>
              <small>{roleLabel(me.membership_role)}</small>
            </span>
          </button>
        </div>
      </aside>

      {!isDesktop && mobileOpen && (
        <button type="button" className="sidebar-scrim" aria-label={t("shell.closeNav")} onClick={() => setMobileOpen(false)} />
      )}

      <div className="shell-main">
        <header className="topbar">
          <div className="topbar-left">
            {!isDesktop && (
              <IconButton
                ref={menuBtnRef}
                label={t("shell.openNav")}
                variant="surface"
                aria-controls="app-sidebar"
                aria-expanded={mobileOpen}
                onClick={() => setMobileOpen(true)}
              >
                <Menu size={19} />
              </IconButton>
            )}
            <div className="topbar-context">
              <span className="topbar-crumb">{activeOrg.name}</span>
              <span className="topbar-role">{roleLabel(me.membership_role)}</span>
            </div>
          </div>
          <div className="topbar-actions">
            <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)} aria-label={t("shell.openPalette")}>
              <Search size={15} aria-hidden="true" />
              <span>{t("shell.jumpTo")}</span>
              <kbd className="kbd"><Command size={11} aria-hidden="true" />K</kbd>
            </button>
            {!isPlatform && can("notifications.view", "farm.view") && (
              <IconButton label={`${t("shell.notifications")}${unread ? `, ${unread}` : ""}`} onClick={() => setNotifOpen(true)} badge={unread}>
                {unread ? <BellRing size={18} /> : <Bell size={18} />}
              </IconButton>
            )}
            <AppearanceControls />
            <div className="user-menu-wrap" ref={userRef}>
              <button
                ref={userBtnRef}
                type="button"
                className="avatar-btn"
                onClick={() => { setUserMenuOpen((v) => !v); setWorkspaceOpen(false); }}
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-controls="user-menu"
                aria-label={t("shell.account")}
              >
                {initialsText}
              </button>
              <AnimatePresence>
                {userMenuOpen && (
                  <motion.div
                    id="user-menu"
                    className="user-menu"
                    role="menu"
                    aria-label="Account"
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
                      <Settings size={15} /> {t("shell.profileSettings")}
                    </button>
                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setUserMenuOpen(false); void handleLogout(false); }}>
                      <LogOut size={15} /> {t("shell.signOut")}
                    </button>
                    <button type="button" role="menuitem" className="menu-item" disabled={signingOut} onClick={() => { setUserMenuOpen(false); void handleLogout(true); }}>
                      <LogOut size={15} /> {t("shell.signOutEverywhere")}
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

        <main ref={mainRef} id="main-content" className="content" tabIndex={-1}>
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
        <nav className="mobile-dock" aria-label={t("shell.primaryNav")}>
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
          <button type="button" className={moreActive ? "is-active" : ""} onClick={() => setMobileOpen(true)} aria-label={t("shell.moreNav")} aria-controls="app-sidebar" aria-expanded={mobileOpen}>
            <Menu size={20} />
            <span>{t("common.more")}</span>
          </button>
        </nav>
      )}

      <NotificationsDrawer open={notifOpen} onClose={() => { setNotifOpen(false); void unreadRes.reload(true); }} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} groups={groups} extra={extraCommands} />
    </div>
  );
}
