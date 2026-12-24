export const ROLE_LABELS: Record<string, string> = {
  platform_owner: "Platform owner",
  platform_admin: "Platform administrator",
  support_agent: "Support agent",
  technician: "Field technician",
  owner: "Owner",
  admin: "Administrator",
  farm_manager: "Farm manager",
  field_employee: "Field employee",
  viewer: "Viewer",
  guest_consultant: "Guest consultant",
};

export const ROLE_DESCRIPTIONS: Record<string, string> = {
  owner: "Full organisation control, billing profile, people and closure.",
  admin: "Manages farms, people, devices, reports and organisation settings.",
  farm_manager: "Runs assigned farms: zones, tasks, devices, crops and reports.",
  field_employee: "Field operations for assigned farms: alerts, tasks and checks.",
  viewer: "Read-only visibility into assigned farms, reports and chat history.",
  guest_consultant: "Scoped temporary access for advisory work.",
  platform_owner: "Platform governance, customer lifecycle, plans and grants.",
  platform_admin: "Customer onboarding, lifecycle, plans and support.",
  support_agent: "Support inbox, tickets and service metadata.",
  technician: "Installation and repair work orders, device provisioning.",
};

export function roleLabel(role: string | null | undefined): string {
  if (!role) return "Member";
  return ROLE_LABELS[role] || role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanize(value: string | null | undefined): string {
  if (!value) return "—";
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function titleCase(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function fmtDateTime(iso: string | null | undefined, fallback = "—"): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) +
    " · " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function fmtDate(iso: string | null | undefined, fallback = "—"): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function fmtTime(iso: string | null | undefined, fallback = "—"): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function timeAgo(iso: string | null | undefined, fallback = "no data"): string {
  if (!iso) return fallback;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return fallback;
  const diff = Math.max(0, Date.now() - t);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 14) return `${days}d ago`;
  return fmtDate(iso);
}

export function timeUntil(iso: string | null | undefined, fallback = "—"): string {
  if (!iso) return fallback;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return fallback;
  const diff = t - Date.now();
  if (diff <= 0) return "expired";
  const min = Math.floor(diff / 60000);
  if (min < 60) return `in ${Math.max(1, min)}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `in ${hr}h`;
  return `in ${Math.floor(hr / 24)}d`;
}

export function fmtNum(value: number | null | undefined, digits = 1, fallback = "—"): string {
  if (value === null || value === undefined || Number.isNaN(value)) return fallback;
  return Number(value).toFixed(digits);
}

export function fmtCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  try {
    return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
  } catch {
    return String(value);
  }
}

export function fmtBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function initials(name: string | null | undefined, email?: string): string {
  const source = (name || email || "?").trim();
  const parts = source.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

export function trustTone(level: string | null | undefined): "green" | "amber" | "red" | "neutral" {
  const l = (level || "").toLowerCase();
  if (l === "green") return "green";
  if (l === "amber") return "amber";
  if (l === "red") return "red";
  return "neutral";
}

export function severityTone(sev: string | null | undefined): "critical" | "warning" | "info" | "neutral" {
  if (sev === "critical") return "critical";
  if (sev === "warning") return "warning";
  if (sev === "info") return "info";
  return "neutral";
}

export function statusTone(status: string | null | undefined): "green" | "amber" | "red" | "blue" | "violet" | "neutral" {
  const s = (status || "").toLowerCase();
  if (["active", "online", "resolved", "done", "available", "green", "ok", "healthy", "closed", "ready", "helpful"].includes(s)) return "green";
  if (["onboarding", "commissioning", "in_progress", "trial", "warning", "pending", "acknowledged", "closing", "scheduled", "past_due", "waiting_customer", "partial", "inventory"].includes(s)) return "amber";
  if (["suspended", "offline", "faulty", "stolen", "cancelled", "revoked", "breached", "critical", "red", "overdue"].includes(s)) return "red";
  if (["open", "provisioning", "info", "normal", "in_progress"].includes(s)) return "blue";
  return "neutral";
}

export function trustLabel(level: string | null | undefined): string {
  if (!level) return "No trust result";
  return `${level} trust`;
}

export function trustMeaning(level: string | null | undefined): string {
  switch ((level || "").toLowerCase()) {
    case "green": return "Sensors agree and readings are fresh. Advice can be followed after a visual check.";
    case "amber": return "An anomaly was detected. Inspect the field or sensors manually; irrigation advice is paused.";
    case "red": return "Trust gate blocked this reading. Do not irrigate based on it until the fault is verified.";
    default: return "No recent validated reading for this zone yet.";
  }
}

export function priorityTone(priority: string | null | undefined): "critical" | "warning" | "info" | "neutral" {
  if (priority === "urgent" || priority === "P1") return "critical";
  if (priority === "high" || priority === "P2") return "warning";
  if (priority === "normal" || priority === "P3") return "info";
  return "neutral";
}

export function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}
