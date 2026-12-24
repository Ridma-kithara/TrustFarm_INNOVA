import { AlertTriangle, CheckCircle2, HelpCircle, ShieldAlert } from "lucide-react";
import type { TrustFlag } from "../lib/types";

export default function TrustBadge({
  level, score, size = "md", flags, verbose = false,
}: {
  level: string | null | undefined;
  score?: number | null;
  size?: "sm" | "md" | "lg";
  flags?: TrustFlag[];
  verbose?: boolean;
}) {
  const l = (level || "").toLowerCase();
  const tone = l === "green" ? "green" : l === "amber" ? "amber" : l === "red" ? "red" : "neutral";
  const label = l === "green" ? "Green trust" : l === "amber" ? "Amber trust" : l === "red" ? "Red trust" : "No trust result";
  const short = l === "green" ? "Trusted" : l === "amber" ? "Review" : l === "red" ? "Blocked" : "No data";
  const iconSize = size === "sm" ? 12 : size === "lg" ? 18 : 14;
  const Icon = l === "green" ? CheckCircle2 : l === "amber" ? AlertTriangle : l === "red" ? ShieldAlert : HelpCircle;
  const flagCount = flags?.length ?? 0;
  const aria = `${label}${typeof score === "number" ? `, score ${Math.round(score)} of 100` : ""}${flagCount ? `, ${flagCount} flag${flagCount === 1 ? "" : "s"}` : ""}`;
  return (
    <span
      className={`trust-badge trust-${tone} trust-${size}`}
      role="status"
      aria-label={aria}
      title={aria}
      data-trust={tone}
    >
      <Icon size={iconSize} aria-hidden="true" />
      <span>{verbose ? label : short}</span>
      {typeof score === "number" && <b className="trust-score">{Math.round(score)}</b>}
    </span>
  );
}
