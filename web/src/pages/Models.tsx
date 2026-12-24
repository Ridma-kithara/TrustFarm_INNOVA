import { useMemo, useState } from "react";
import {
  Activity, AlertTriangle, CheckCircle2, Cpu, Gauge, KeyRound, RefreshCw, Server, ShieldCheck,
  Sparkles, XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtCompact, fmtDateTime, humanize } from "../lib/format";
import type { AssistantStatus, AssistantUsage } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { ProgressBar, StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, EmptyState, ErrorState, InlineAlert, LoadingBlock, PageHeader, SectionHeader,
} from "../components/ui";

type ModelsPayload = {
  provider: string;
  configured: boolean;
  configured_model: string | null;
  available_models: string[];
  discovered: boolean;
  note: string;
};

type UsagePayload = {
  user: AssistantUsage;
  /** Null when the actor lacks `assistant.use`; only org-wide counters are hidden. */
  org: AssistantUsage | null;
  limits: Record<string, number>;
  recent?: Array<Record<string, unknown>>;
};

function UsageMeter({
  label, used, limit, unit,
}: { label: string; used: number; limit: number; unit: string }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = pct >= 90 ? "red" : pct >= 70 ? "amber" : "green";
  return (
    <div className="usage-meter">
      <div className="usage-meter-head">
        <span>{label}</span>
        <strong>
          {fmtCompact(used)} <small>/ {fmtCompact(limit)} {unit}</small>
        </strong>
      </div>
      <ProgressBar value={used} max={limit} tone={tone} label={`${label}: ${fmtCompact(used)} of ${fmtCompact(limit)} ${unit} used`} />
      <p className="muted small">{pct}% of today's daily cap used. Limit state: {pct >= 100 ? "exhausted" : "within limits"}.</p>
    </div>
  );
}

export default function ModelsPage() {
  const { can } = useAuth();
  const allowed = can("assistant.models");
  const canUse = can("assistant.use", "assistant.use_limited");

  const modelsRes = useResource(() => api.assistantModels(), [], { enabled: allowed });
  const statusRes = useResource(() => api.assistantStatus(), [], { enabled: allowed && canUse });
  const usageRes = useResource(() => api.assistantUsage(), [], { enabled: allowed && canUse });
  const [showAll, setShowAll] = useState(false);

  const models: ModelsPayload | null = modelsRes.data;
  const status: AssistantStatus | null = statusRes.data;
  const usage: UsagePayload | null = usageRes.data;

  const ranked = useMemo(() => {
    if (!models) return [];
    const pinned = models.configured_model;
    const list = [...models.available_models];
    if (pinned && !list.includes(pinned)) list.unshift(pinned);
    return list.map((id) => ({
      id,
      pinned: Boolean(pinned && id === pinned),
      generate: !id.includes("embedding") && !id.includes("embed"),
    }));
  }, [models]);

  const visibleModels = showAll ? ranked : ranked.slice(0, 12);

  const recentRows = usage?.recent || [];

  const recentColumns: Column<Record<string, unknown>>[] = [
    {
      key: "period",
      header: "Period",
      render: (r) => <span>{fmtDateTime(String(r.period ?? ""))}</span>,
      sortValue: (r) => String(r.period ?? ""),
    },
    {
      key: "user",
      header: "User",
      render: (r) => <span>User #{String(r.user_id ?? "—")}</span>,
      sortValue: (r) => Number(r.user_id ?? 0),
    },
    {
      key: "requests",
      header: "Requests",
      render: (r) => <span>{Number(r.requests ?? 0)}</span>,
      sortValue: (r) => Number(r.requests ?? 0),
    },
    {
      key: "tokens",
      header: "Tokens (in / out)",
      render: (r) => <span>{fmtCompact(Number(r.tokens_in ?? 0))} / {fmtCompact(Number(r.tokens_out ?? 0))}</span>,
      sortValue: (r) => Number(r.tokens_in ?? 0) + Number(r.tokens_out ?? 0),
    },
    {
      key: "cost",
      header: "Est. cost",
      render: (r) => <span>{Number(r.estimated_cost_cents ?? 0)}¢</span>,
      sortValue: (r) => Number(r.estimated_cost_cents ?? 0),
    },
    {
      key: "state",
      header: "Limit state",
      render: (r) => <Badge tone={String(r.limit_state || "ok") === "ok" ? "green" : "amber"}>{humanize(String(r.limit_state || "ok"))}</Badge>,
      sortValue: (r) => String(r.limit_state ?? ""),
    },
  ];

  if (!allowed) {
    return (
      <div className="page-stack">
        <PageHeader
          eyebrow="Platform governance"
          title="Assistant models"
          subtitle="AGRO server-side provider configuration, model discovery and usage metering."
        />
        <InlineAlert tone="warning" title="Permission required">
          Inspecting assistant provider models requires the <code className="inline-code">assistant.models</code> platform permission. It is granted to the platform owner only.
        </InlineAlert>
        <Card>
          <EmptyState
            icon={<KeyRound size={24} />}
            title="Restricted configuration surface"
            description="Model names and provider status are operational details. Usage metering remains available to organisation owners through the assistant usage endpoint and the workspace assistant page."
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform governance"
        title="Assistant models"
        subtitle="Inspect the server-side AGRO provider, discovered models, per-organisation enablement and metered usage. Provider keys stay in server-side secrets and are never sent to the browser."
        actions={(
          <Button
            variant="ghost"
            icon={<RefreshCw size={15} />}
            loading={modelsRes.loading}
            onClick={() => { void modelsRes.reload(true); if (canUse) { void statusRes.reload(true); void usageRes.reload(true); } }}
          >
            Refresh
          </Button>
        )}
      />

      {modelsRes.error && !models ? (
        <ErrorState message={modelsRes.error} onRetry={() => void modelsRes.reload()} />
      ) : modelsRes.loading && !models ? (
        <>
          <div className="stat-grid stat-grid-4">
            {[0, 1, 2, 3].map((i) => <StatCard key={i} label="Loading" value="" loading />)}
          </div>
          <LoadingBlock label="Inspecting provider configuration" rows={5} />
        </>
      ) : models ? (
        <>
          <div className="stat-grid stat-grid-4">
            <StatCard
              label="Provider configured"
              value={models.configured ? "Yes" : "No"}
              sub={models.configured ? "Server-side API key present" : "No server API key configured"}
              icon={models.configured ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
              tone={models.configured ? "green" : "amber"}
            />
            <StatCard
              label="Pinned model"
              value={models.configured_model ? "Set" : "Auto"}
              sub={models.configured_model || "No GEMINI_MODEL pinned"}
              icon={<Cpu size={18} />}
              tone={models.configured_model ? "blue" : "amber"}
            />
            <StatCard
              label="Discovered models"
              value={models.available_models.length}
              sub={models.discovered ? "Live provider model list" : "Discovery needs a valid key"}
              icon={<Sparkles size={18} />}
              tone={models.available_models.length > 0 ? "violet" : "plain"}
            />
            <StatCard
              label="Org assistant gate"
              value={status ? (status.org_enabled ? "Enabled" : "Disabled") : "—"}
              sub={status ? `Org status: ${humanize(status.org_status)}` : "Usage visibility requires assistant.use"}
              icon={<ShieldCheck size={18} />}
              tone={status?.org_enabled ? "green" : "plain"}
            />
          </div>

          <div className="report-grid">
            <Card>
              <SectionHeader
                eyebrow="Provider"
                title="Gemini Developer API connection"
                subtitle="The backend uses the official Google Gen AI SDK. This screen confirms presence and identity only — it never displays key material or key source contents."
                actions={<Badge tone={models.configured ? "green" : "amber"} dot>{models.configured ? "Connected" : "Not configured"}</Badge>}
              />
              <div className="meta-grid meta-grid-2">
                <div className="kv"><span className="kv-label">Provider adapter</span><span className="kv-value">{humanize(models.provider)}</span></div>
                <div className="kv"><span className="kv-label">Axios / SDK transport</span><span className="kv-value">Server-side only</span></div>
                <div className="kv"><span className="kv-label">Configured model</span><span className="kv-value mono">{models.configured_model || "Not pinned — discovery required"}</span></div>
                <div className="kv"><span className="kv-label">Discovery state</span><span className="kv-value">{models.discovered ? "Discovered from provider" : "Unavailable"}</span></div>
              </div>
              {status?.provider && (
                <div className="inline-detail">
                  <span className="eyebrow">Backend provider status</span>
                  <div className="row wrap gap-sm">
                    <Badge tone={status.provider.configured ? "green" : "amber"} dot>{status.provider.configured ? "Key present" : "Key missing"}</Badge>
                    <Badge tone="outline">provider: {status.provider.provider}</Badge>
                    {status.provider.model && <Badge tone="outline">model: {status.provider.model}</Badge>}
                    {status.provider.detail && <span className="muted small">{status.provider.detail}</span>}
                  </div>
                </div>
              )}
              <InlineAlert tone="info" title="How to pin a verified model">
                Set <code className="inline-code">GEMINI_MODEL</code> in the server-side environment (or compose secrets) to a model returned by discovery. The key itself must only be supplied as <code className="inline-code">GEMINI_API_KEY</code> in the server environment, never in this UI, browser storage, logs or source control.
              </InlineAlert>
            </Card>

            <Card>
              <SectionHeader
                eyebrow="Safety"
                title="AGRO guardrails"
                subtitle="Model selection never relaxes the platform's advisory-only and privacy boundaries."
              />
              <ul className="check-list">
                <li className="is-done"><span className="check-mark" aria-hidden="true">✓</span><span><strong>Advisory only.</strong> The assistant cannot actuate pumps, valves or any physical equipment.</span></li>
                <li className="is-done"><span className="check-mark" aria-hidden="true">✓</span><span><strong>Tenant-isolated context.</strong> Farm, zone, telemetry and trust context is scoped to the requesting user's organisation and farm access.</span></li>
                <li className="is-done"><span className="check-mark" aria-hidden="true">✓</span><span><strong>Privacy minimisation.</strong> Only bounded, necessary farm context is sent to the provider; credentials and personal data are excluded.</span></li>
                <li className="is-done"><span className="check-mark" aria-hidden="true">✓</span><span><strong>Metering &amp; limits.</strong> Per-user daily requests and per-organisation daily tokens are capped and recorded; quota exhaustion degrades to deterministic guidance.</span></li>
                <li className="is-done"><span className="check-mark" aria-hidden="true">✓</span><span><strong>Fallback.</strong> When the provider is unavailable, AGRO serves the rule-based advisor with an explicit degraded reason.</span></li>
              </ul>
            </Card>
          </div>

          <Card>
            <SectionHeader
              eyebrow="Discovery"
              title="Available provider models"
              subtitle="Models reported by the provider for the configured key. Warnings highlight candidates that cannot generate content or would need a different capability."
              actions={ranked.length > 12 ? (
                <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? "Show first 12" : `Show all ${ranked.length}`}
                </Button>
              ) : undefined}
            />
            {ranked.length === 0 ? (
              <EmptyState
                icon={<Server size={24} />}
                title={models.configured ? "No models discovered" : "Provider key not configured"}
                description={models.configured
                  ? "The provider returned no models for this key. Verify the key's project and API access, or pin a known model."
                  : "Set GEMINI_API_KEY in the server-side environment, then refresh this page to discover models."}
                action={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={modelsRes.loading} onClick={() => void modelsRes.reload()}>Run discovery</Button>}
              />
            ) : (
              <ul className="model-list">
                {visibleModels.map((m) => (
                  <li key={m.id} className={`model-item${m.pinned ? " is-pinned" : ""}`}>
                    <span className="model-icon" aria-hidden="true"><Sparkles size={16} /></span>
                    <div className="model-copy">
                      <strong className="mono">{m.id}</strong>
                      <small>{m.generate ? "Content generation candidate" : "Not a text generation model — avoid pinning for chat"}</small>
                    </div>
                    <div className="row wrap gap-sm">
                      {m.pinned && <Badge tone="green" icon={<CheckCircle2 size={12} />}>Pinned</Badge>}
                      {!m.generate && <Badge tone="amber" icon={<AlertTriangle size={12} />}>Capability mismatch</Badge>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="page-note">
              <span className="page-note-icon" aria-hidden="true"><KeyRound size={16} /></span>
              <div>{models.note} Listing models does not enable the assistant for any organisation — enablement is a separate, reasoned action on the customer page.</div>
            </div>
          </Card>

          <Card>
            <SectionHeader
              eyebrow="Metering"
              title="Organisation AGRO status &amp; usage"
              subtitle={status
                ? `Current platform workspace: ${humanize(status.org_status)}. Assistant gate: ${status.org_enabled ? "enabled" : "disabled"}.`
                : "Usage metering requires assistant.use permission on the current workspace."}
            />
            {!canUse ? (
              <InlineAlert tone="info" title="Usage visibility limited">
                Your platform role can inspect provider models but not assistant usage. Grant <code className="inline-code">assistant.use</code> or view usage from the customer workspace.
              </InlineAlert>
            ) : usageRes.error && !usage ? (
              <ErrorState message={usageRes.error} onRetry={() => void usageRes.reload()} />
            ) : usageRes.loading && !usage ? (
              <LoadingBlock label="Loading assistant usage" rows={4} />
            ) : usage ? (
              <>
                <div className="usage-grid">
                  <UsageMeter
                    label="Your requests today"
                    used={usage.user.requests}
                    limit={Number(usage.limits.daily_requests_per_user ?? 0)}
                    unit="requests"
                  />
                  {usage.org ? (
                    <>
                      <UsageMeter
                        label="Organisation tokens today"
                        used={usage.org.tokens_in + usage.org.tokens_out}
                        limit={Number(usage.limits.daily_tokens_per_org ?? 0)}
                        unit="tokens"
                      />
                      <div className="usage-meter">
                        <div className="usage-meter-head">
                          <span>Estimated cost today</span>
                          <strong>{usage.org.estimated_cost_cents}¢</strong>
                        </div>
                        <p className="muted small">
                          Recorded for budget monitoring only. Requests today: {usage.org.requests}. Input tokens: {fmtCompact(usage.org.tokens_in)} · Output tokens: {fmtCompact(usage.org.tokens_out)}.
                        </p>
                      </div>
                    </>
                  ) : (
                    <div className="usage-meter">
                      <div className="usage-meter-head">
                        <span>Organisation usage</span>
                        <strong>Hidden for limited role</strong>
                      </div>
                      <p className="muted small">
                        Your role can use the assistant within its personal daily cap, but organisation-wide tokens and cost are only visible to roles holding <code className="inline-code">assistant.use</code>.
                      </p>
                    </div>
                  )}
                </div>

                <SectionHeader
                  eyebrow="Ledger"
                  title="Recent metered usage"
                  subtitle={usage.recent ? "Last 30 usage periods for this organisation (platform workspace)." : "Detailed recent rows are visible to organisation owners, administrators and assistant.models holders."}
                />
                {usage.recent ? (
                  recentRows.length === 0 ? (
                    <EmptyState compact icon={<Gauge size={22} />} title="No assistant usage recorded yet" description="Usage appears here after the assistant handles a request." />
                  ) : (
                    <DataTable
                      rows={recentRows}
                      columns={recentColumns}
                      rowKey={(r) => `${String(r.period)}-${String(r.user_id)}`}
                      pageSize={8}
                      searchPlaceholder="Search usage by user or state…"
                      searchValue={(r) => `${String(r.user_id)} ${String(r.limit_state)}`}
                      initialSort={{ key: "period", dir: "desc" }}
                      emptyTitle="No usage rows"
                    />
                  )
                ) : (
                  <InlineAlert tone="info">
                    Only organisation owners and administrators (or assistant.models holders) can view the detailed usage ledger. Totals above remain available.
                  </InlineAlert>
                )}
              </>
            ) : (
              <EmptyState compact icon={<Activity size={22} />} title="Usage unavailable" description="Assistant usage could not be loaded for this workspace." />
            )}
          </Card>

          {status && (
            <Card>
              <SectionHeader
                eyebrow="Entitlement"
                title="Subscription linkage"
                subtitle="Assistant access requires both an entitlement on the active subscription and the organisation-level gate to be enabled by policy."
              />
              <div className="meta-grid meta-grid-3">
                <div className="kv"><span className="kv-label">Org gate</span><span className="kv-value"><StatusBadge status={status.org_enabled ? "enabled" : "disabled"} /></span></div>
                <div className="kv"><span className="kv-label">Subscription plan</span><span className="kv-value">{status.subscription?.plan_code ? humanize(status.subscription.plan_code) : "No active subscription"}</span></div>
                <div className="kv"><span className="kv-label">Subscription status</span><span className="kv-value">{status.subscription?.status ? <StatusBadge status={status.subscription.status} /> : "—"}</span></div>
                <div className="kv"><span className="kv-label">Plan entitlement</span><span className="kv-value">{status.subscription ? (status.subscription.assistant_enabled ? "Assistant enabled" : "Assistant not included") : "—"}</span></div>
                <div className="kv"><span className="kv-label">Timeout</span><span className="kv-value">{status.limits.timeout_seconds}s per provider call</span></div>
                <div className="kv"><span className="kv-label">Max message size</span><span className="kv-value">{fmtCompact(status.limits.max_message_chars)} characters</span></div>
              </div>
              <InlineAlert tone="info">{status.safety_notice}</InlineAlert>
            </Card>
          )}

          <div className="page-note">
            <span className="page-note-icon" aria-hidden="true"><KeyRound size={16} /></span>
            <div>
              <strong>Secrets boundary.</strong> {models.note} No API key, token or credential fragment is rendered on this page. Manage per-organisation enablement with a recorded reason from <strong>Customers → Assistant</strong>.
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
