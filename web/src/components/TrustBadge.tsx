import type { Flag } from "../api";

const LABEL: Record<string, string> = { Green: "Trusted", Amber: "Check data", Red: "Fault detected" };
const COLORS: Record<string, string> = { Green: "#16a36a", Amber: "#d69200", Red: "#dd4b4b" };

export default function TrustBadge({
  level,
  score,
  compact = false,
}: {
  level?: "Green" | "Amber" | "Red" | null;
  score?: number | null;
  compact?: boolean;
}) {
  if (!level) {
    return (
      <span className="trust-badge trust-none">
        <span className="dot" />
        No trust data
      </span>
    );
  }
  return (
    <span className={`trust-badge trust-${level.toLowerCase()}${compact ? " compact" : ""}`}>
      <span className="dot" style={{ background: COLORS[level] }} />
      <span>
        Data trust: <b>{LABEL[level] ?? level}</b>
        {score !== undefined && score !== null ? <em> · {Math.round(score)}/100</em> : null}
      </span>
    </span>
  );
}

export function FlagList({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <div className="flag-list">
      {flags.map((f, i) => (
        <span key={`${f.code}-${i}`} className="flag-chip">
          <span className="flag-code">{f.code.replace(/_/g, " ")}</span>
          {f.message}
        </span>
      ))}
    </div>
  );
}
