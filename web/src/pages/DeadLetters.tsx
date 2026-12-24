import { useState, type FormEvent } from "react";
import {
  Bug, Clock, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck, TimerReset, TriangleAlert,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, timeAgo } from "../lib/format";
import type { DeadLetter } from "../lib/types";
import DataTable, { type Column } from "../components/DataTable";
import { StatCard, StatusBadge } from "../components/Bits";
import {
  Badge, Button, Card, ErrorState, Field, InlineAlert, LoadingBlock, Modal, PageHeader, SectionHeader,
  Textarea, useToast,
} from "../components/ui";

export default function DeadLettersPage() {
  const { can } = useAuth();
  const toast = useToast();
  const allowed = can("platform.devices", "platform.audit.view", "orgs.manage");
  const canReplay = can("platform.devices", "orgs.manage");

  const lettersRes = useResource(() => api.deadLetters(), [], { enabled: allowed, pollMs: 30000 });
  const letters: DeadLetter[] = lettersRes.data || [];

  const pending = letters.filter((l) => !l.replayed_at);
  const replayable = pending.filter((l) => l.org_id !== null);
  const tenantless = pending.filter((l) => l.org_id === null);
  const replayed = letters.filter((l) => Boolean(l.replayed_at));

  const [target, setTarget] = useState<DeadLetter | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const openReplay = (l: DeadLetter) => {
    setTarget(l);
    setReason("");
    setError(null);
  };

  const submitReplay = async (e: FormEvent) => {
    e.preventDefault();
    if (!target || busy) return;
    setError(null);
    if (reason.trim().length < 5) { setError("Record a reason of at least 5 characters for this replay action."); return; }
    setBusy(true);
    try {
      const res = await api.replayDeadLetter(target.id, reason.trim());
      if (res.replayed) {
        toast.push(`Dead letter #${target.id} replayed and accepted`, "success");
        setTarget(null);
      } else {
        toast.push(`Dead letter #${target.id} replay was not accepted`, "error");
      }
      await lettersRes.reload(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not replay dead letter");
      await lettersRes.reload(true);
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<DeadLetter>[] = [
    {
      key: "letter",
      header: "Dead letter",
      render: (l) => (
        <div className="cell-main">
          <strong className="mono">{l.device_uid || "Unknown device"}</strong>
          <small>#{l.id} · topic <code className="inline-code">{l.topic || "—"}</code></small>
        </div>
      ),
      sortValue: (l) => l.id,
      searchValue: (l) => `${l.id} ${l.device_uid || ""} ${l.topic || ""} ${l.error || ""} ${l.org_id ?? "tenantless"}`,
    },
    {
      key: "tenant",
      header: "Tenant",
      render: (l) => l.org_id !== null
        ? <Badge tone="violet">Org #{l.org_id}</Badge>
        : <Badge tone="amber" icon={<ShieldAlert size={12} />}>Tenant-less</Badge>,
      sortValue: (l) => l.org_id ?? -1,
    },
    {
      key: "error",
      header: "Validation failure",
      className: "cell-wrap",
      render: (l) => <span className="cell-advice">{l.error || "Unknown error"}</span>,
      searchValue: (l) => l.error || "",
    },
    {
      key: "received",
      header: "Received",
      render: (l) => (
        <div className="cell-stack">
          <span>{fmtDateTime(l.received_at)}</span>
          <small className="muted">{timeAgo(l.received_at)}</small>
        </div>
      ),
      sortValue: (l) => new Date(l.received_at).getTime(),
    },
    {
      key: "state",
      header: "State",
      render: (l) => l.replayed_at
        ? <Badge tone="green" icon={<ShieldCheck size={12} />}>Replayed</Badge>
        : <Badge tone="amber" icon={<Clock size={12} />}>Pending review</Badge>,
      sortValue: (l) => (l.replayed_at ? 1 : 0),
    },
    {
      key: "actions",
      header: "Actions",
      className: "cell-actions",
      render: (l) => {
        if (l.replayed_at) return <span className="muted small">Replayed {fmtDateTime(l.replayed_at)}</span>;
        if (l.org_id === null) return <span className="muted small">Cannot auto-replay</span>;
        return canReplay
          ? <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} onClick={() => openReplay(l)}>Replay</Button>
          : <span className="muted small">platform.devices required</span>;
      },
    },
  ];

  if (!allowed) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Platform" title="Dead letters" subtitle="Rejected telemetry messages awaiting review." />
        <InlineAlert tone="warning" title="Permission required">Dead-letter inspection requires platform device, audit or organisation management permission.</InlineAlert>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Platform"
        title="Dead letters"
        subtitle="Telemetry rejected at ingestion is quarantined here. Tenant-owned entries can be replayed through the full validation pipeline with a recorded reason; tenant-less entries stay quarantined."
        actions={<Button variant="ghost" icon={<RefreshCw size={15} />} loading={lettersRes.loading} onClick={() => void lettersRes.reload(true)}>Refresh</Button>}
      />

      <div className="stat-grid stat-grid-4">
        <StatCard label="Quarantined messages" value={letters.length} sub="Most recent 100 entries" icon={<Bug size={18} />} tone="blue" loading={lettersRes.loading && !lettersRes.data} />
        <StatCard label="Pending review" value={pending.length} sub={`${replayable.length} eligible for replay`} icon={<Clock size={18} />} tone={pending.length > 0 ? "amber" : "plain"} loading={lettersRes.loading && !lettersRes.data} />
        <StatCard label="Tenant-less" value={tenantless.length} sub="Unknown device or malformed envelope" icon={<TriangleAlert size={18} />} tone={tenantless.length > 0 ? "red" : "plain"} loading={lettersRes.loading && !lettersRes.data} />
        <StatCard label="Replayed" value={replayed.length} sub="Accepted after re-validation" icon={<ShieldCheck size={18} />} tone="green" loading={lettersRes.loading && !lettersRes.data} />
      </div>

      <InlineAlert tone="info" title="How replay works">
        Replay never bypasses validation. The stored payload is fed back through the same trust gate, clock-skew checks, device credential context and advice pipeline as live MQTT telemetry. Accepted replays are marked and audited; rejected replays return the validation error and stay un-replayed. Unknown-device or tenant-less letters cannot be replayed automatically because tenant ownership cannot be established safely.
      </InlineAlert>

      <Card>
        <SectionHeader
          eyebrow="Telemetry quarantine"
          title="Dead-letter queue"
          subtitle="Each entry shows the device identity, tenant context, failure reason and quarantine timestamp. Payload excerpts are bounded."
        />
        {lettersRes.error && !lettersRes.data ? (
          <ErrorState message={lettersRes.error} onRetry={() => void lettersRes.reload()} />
        ) : lettersRes.loading && !lettersRes.data ? (
          <LoadingBlock label="Loading dead letters" rows={5} />
        ) : (
          <DataTable
            rows={letters}
            columns={columns}
            rowKey={(l) => l.id}
            pageSize={12}
            searchPlaceholder="Search device, topic, error or tenant…"
            emptyIcon={<ShieldCheck size={24} />}
            emptyTitle="No dead letters"
            emptyDescription="Rejected telemetry messages will appear here for operator review. An empty queue is normal when devices are healthy."
          />
        )}
      </Card>

      <div className="page-note">
        <span className="page-note-icon" aria-hidden="true"><ShieldCheck size={16} /></span>
        <div>
          Replay actions are recorded in the platform and tenant audit trail with actor, reason, original error and outcome. Payload excerpts are truncated to avoid exposing sensitive data in listings.
        </div>
      </div>

      <Modal
        open={target !== null}
        onClose={() => { if (!busy) setTarget(null); }}
        title={target ? `Replay dead letter #${target.id}` : "Replay dead letter"}
        description="The payload will be re-validated end to end. It may still be rejected if the fault persists."
        size="lg"
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<TimerReset size={15} />} onClick={(e) => void submitReplay(e as unknown as FormEvent)}>Replay and validate</Button>
          </>
        )}
      >
        {target && (
          <>
            {error && <InlineAlert tone="danger" title="Replay not completed">{error}</InlineAlert>}
            <div className="stack-gap">
              <div className="meta-grid meta-grid-2">
                <div className="kv"><span className="kv-label">Device</span><span className="kv-value mono">{target.device_uid || "—"}</span></div>
                <div className="kv"><span className="kv-label">Tenant</span><span className="kv-value">Org #{target.org_id}</span></div>
                <div className="kv"><span className="kv-label">Topic</span><span className="kv-value mono small">{target.topic || "—"}</span></div>
                <div className="kv"><span className="kv-label">Received</span><span className="kv-value">{fmtDateTime(target.received_at)}</span></div>
              </div>
              <div className="ticket-desc">
                <span className="eyebrow">Original rejection reason</span>
                <p>{target.error || "Unknown validation error"}</p>
              </div>
              {target.payload_excerpt && (
                <div>
                  <span className="eyebrow">Payload excerpt</span>
                  <pre className="json-block">{target.payload_excerpt}</pre>
                </div>
              )}
              {!canReplay && <InlineAlert tone="warning">Your role can inspect dead letters but needs platform.devices or orgs.manage to replay.</InlineAlert>}
              <form className="form-grid" onSubmit={submitReplay}>
                <Field label="Replay reason" htmlFor="dl-reason" required className="span-2" hint="At least 5 characters. Recorded in the audit trail with replay outcome.">
                  <Textarea id="dl-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Sensor firmware patched; replay after confirming calibration" maxLength={500} />
                </Field>
                <InlineAlert tone="info" className="span-2">
                  Do not edit payloads here. If the stored payload is structurally invalid or belongs to an unknown device, fix the device/source and let it report fresh telemetry instead.
                </InlineAlert>
                <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
              </form>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}

void StatusBadge;
void humanize;
