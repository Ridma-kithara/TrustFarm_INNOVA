import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, Info, ShieldAlert } from "lucide-react";
import { Badge, Skeleton } from "./ui";
import { humanize, priorityTone, severityTone, statusTone } from "../lib/format";

export function StatCard({
  label, value, sub, icon, tone = "plain", loading = false,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  tone?: "plain" | "green" | "amber" | "red" | "blue" | "violet";
  loading?: boolean;
}) {
  return (
    <div className={`stat-card stat-${tone}`}>
      <div className="stat-head">
        <span className="stat-label">{label}</span>
        {icon && <span className="stat-icon" aria-hidden="true">{icon}</span>}
      </div>
      {loading ? (
        <>
          <Skeleton height={30} width="48%" />
          <Skeleton height={12} width="70%" />
        </>
      ) : (
        <>
          <div className="stat-value">{value}</div>
          {sub && <div className="stat-sub">{sub}</div>}
        </>
      )}
    </div>
  );
}

export function ProgressBar({
  value, max, tone = "green", label,
}: { value: number; max: number; tone?: "green" | "amber" | "red" | "blue"; label?: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={`progress progress-${tone}`} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)} aria-label={label}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SeverityBadge({ severity }: { severity: string }) {
  const tone = severityTone(severity);
  const icon = severity === "critical" ? <ShieldAlert size={12} aria-hidden="true" />
    : severity === "warning" ? <AlertTriangle size={12} aria-hidden="true" />
    : severity === "info" ? <Info size={12} aria-hidden="true" /> : <AlertCircle size={12} aria-hidden="true" />;
  const label = severity === "critical" ? "Critical" : severity === "warning" ? "Warning" : severity === "info" ? "Info" : humanize(severity);
  return <Badge tone={tone === "neutral" ? "neutral" : tone === "critical" ? "red" : tone === "warning" ? "amber" : "blue"} icon={icon}>{label}</Badge>;
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const tone = statusTone(status);
  return <Badge tone={tone === "blue" ? "blue" : tone === "violet" ? "violet" : tone} dot>{humanize(status || "unknown")}</Badge>;
}

export function PriorityBadge({ priority }: { priority: string }) {
  const tone = priorityTone(priority);
  const toneMap = { critical: "red", warning: "amber", info: "blue", neutral: "neutral" } as const;
  const label = priority === "urgent" ? "Urgent" : priority === "high" ? "High" : priority === "normal" ? "Normal" : priority === "low" ? "Low" : priority;
  return <Badge tone={toneMap[tone]}>{label}</Badge>;
}

export function KeyValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="kv">
      <span className="kv-label">{label}</span>
      <span className="kv-value">{children}</span>
    </div>
  );
}

export function PageNote({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="page-note">
      {icon && <span className="page-note-icon" aria-hidden="true">{icon}</span>}
      <div>{children}</div>
    </div>
  );
}
