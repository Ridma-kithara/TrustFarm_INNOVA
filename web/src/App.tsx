import { useEffect, useState, type ReactNode } from "react";
import { api, hasToken, setToken, User } from "./api";
import {
  DashboardIcon,
  LeafIcon,
  LogOutIcon,
  ShieldIcon,
  UsersIcon,
} from "./components/Icons";
import ThemeToggle from "./components/ThemeToggle";
import Admin from "./pages/Admin";
import Dashboard from "./pages/Dashboard";
import Login from "./pages/Login";
import Officer from "./pages/Officer";

type Tab = "dashboard" | "officer" | "admin";

const META: Record<Tab, { label: string; eyebrow: string; icon: ReactNode }> = {
  dashboard: { label: "Farm overview", eyebrow: "Live field intelligence", icon: <DashboardIcon size={19} /> },
  officer: { label: "Officer console", eyebrow: "Multi-zone supervision", icon: <ShieldIcon size={19} /> },
  admin: { label: "Administration", eyebrow: "People & access", icon: <UsersIcon size={19} /> },
};

function Splash() {
  return (
    <div className="splash">
      <div className="splash-mark"><LeafIcon size={30} /></div>
      <p>Opening TrustFarm…</p>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(hasToken());
  const [tab, setTab] = useState<Tab>("dashboard");

  const loadUser = async () => {
    if (!hasToken()) {
      setChecking(false);
      return;
    }
    setChecking(true);
    try {
      setUser(await api.me());
    } catch {
      setToken(null);
      setUser(null);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (hasToken()) loadUser();
    const onUnauthorized = () => {
      setUser(null);
      setToken(null);
    };
    window.addEventListener("tf:unauthorized", onUnauthorized);
    return () => window.removeEventListener("tf:unauthorized", onUnauthorized);
  }, []);

  if (checking) return <Splash />;
  if (!user) return <Login onDone={loadUser} />;

  const tabs: Tab[] = ["dashboard"];
  if (user.role !== "farmer") tabs.push("officer");
  if (user.role === "admin") tabs.push("admin");
  const activeTab = tabs.includes(tab) ? tab : "dashboard";
  const initials = (user.name || user.email)
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="app-shell">
      <div className="ambient" aria-hidden="true">
        <span className="orb orb-a" />
        <span className="orb orb-b" />
        <span className="orb orb-c" />
        <span className="grid-noise" />
      </div>

      <aside className="sidebar glass-panel">
        <div className="brand">
          <div className="brand-mark"><LeafIcon size={22} /></div>
          <div>
            <strong>TrustFarm</strong>
            <span>SmartCrop AI</span>
          </div>
        </div>

        <nav className="side-nav" aria-label="Primary navigation">
          <p className="nav-label">Workspace</p>
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              className={`nav-item${activeTab === t ? " active" : ""}`}
              onClick={() => setTab(t)}
              aria-current={activeTab === t ? "page" : undefined}
            >
              {META[t].icon}
              <span>{META[t].label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="system-chip">
            <span className="status-dot" />
            <div>
              <b>Field network</b>
              <small>Live telemetry</small>
            </div>
          </div>
          <div className="user-chip">
            <div className="avatar">{initials}</div>
            <div className="user-meta">
              <b>{user.name || "TrustFarm user"}</b>
              <span>{user.role}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              title="Log out"
              aria-label="Log out"
              onClick={() => {
                setToken(null);
                setUser(null);
              }}
            >
              <LogOutIcon size={18} />
            </button>
          </div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar glass-panel">
          <div className="topbar-title">
            <span className="mobile-brand"><LeafIcon size={20} /></span>
            <div>
              <p>{META[activeTab].eyebrow}</p>
              <h1>{META[activeTab].label}</h1>
            </div>
          </div>
          <div className="topbar-actions">
            <div className="topbar-user">
              <span className="status-dot" />
              <span>{user.name || user.email}</span>
              <em>{user.role}</em>
            </div>
            <ThemeToggle />
            <button
              type="button"
              className="icon-btn mobile-logout"
              aria-label="Log out"
              title="Log out"
              onClick={() => {
                setToken(null);
                setUser(null);
              }}
            >
              <LogOutIcon size={18} />
            </button>
          </div>
        </header>

        <main className="content">
          <div className="page-enter" key={activeTab}>
            {activeTab === "dashboard" && <Dashboard />}
            {activeTab === "officer" && <Officer />}
            {activeTab === "admin" && <Admin />}
          </div>
        </main>
      </div>

      <nav className="mobile-dock glass-panel" aria-label="Mobile navigation">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            className={activeTab === t ? "active" : ""}
            onClick={() => setTab(t)}
            aria-label={META[t].label}
          >
            {META[t].icon}
            <span>{META[t].label.split(" ")[0]}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
