import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive, AlertTriangle, CheckCircle2, ChevronRight, Copy, Info, MessageSquarePlus, Plus,
  RefreshCw, Send, ShieldAlert, ShieldCheck, Sparkles, Square, ThumbsDown, ThumbsUp, Trash2, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, fmtNum, humanize, timeAgo } from "../lib/format";
import type { AssistantMessage, AssistantThread, Farm, Zone } from "../lib/types";
import {
  Badge, Button, Card, ConfirmDialog, CopyButton, EmptyState, ErrorState, Field, InlineAlert,
  Input, LoadingBlock, Modal, PageHeader, SectionHeader, Select, Textarea, useToast,
} from "../components/ui";

const FEEDBACK_OPTIONS = [
  { id: "helpful", label: "Helpful", icon: <ThumbsUp size={13} /> },
  { id: "not_helpful", label: "Not helpful", icon: <ThumbsDown size={13} /> },
  { id: "inaccurate", label: "Inaccurate", icon: <AlertTriangle size={13} /> },
  { id: "unsafe", label: "Unsafe advice", icon: <ShieldAlert size={13} /> },
] as const;

function reasonLabel(reason: string | undefined | null): string {
  switch (reason) {
    case "provider_unavailable": return "AI provider not configured — deterministic farm-context reply";
    case "quota_exceeded": return "Quota reached — deterministic farm-context reply";
    case "provider_error": return "AI provider unavailable — deterministic farm-context reply";
    case "safety_refusal": return "Declined on safety grounds";
    default: return reason ? humanize(reason) : "";
  }
}

export default function AssistantPage() {
  const { me, can } = useAuth();
  const toast = useToast();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [failedContent, setFailedContent] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [feedbackBusy, setFeedbackBusy] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const statusRes = useResource(() => api.assistantStatus(), [], { pollMs: 60000 });
  const threadsRes = useResource(() => api.assistantThreads(), []);
  const threads = threadsRes.data || [];
  const status = statusRes.data;
  const enabled = Boolean(status?.org_enabled);

  const threadRes = useResource(
    () => (selectedId ? api.assistantThread(selectedId) : Promise.resolve(null)),
    [selectedId],
    { enabled: selectedId !== null && enabled },
  );

  useEffect(() => {
    if (threadRes.data && threadRes.data.id === selectedId) {
      setMessages(threadRes.data.messages || []);
    }
  }, [threadRes.data, selectedId]);

  useEffect(() => {
    if (selectedId && !threads.some((t) => t.id === selectedId) && !threadsRes.loading) {
      setSelectedId(null);
      setMessages([]);
    }
  }, [threads, selectedId, threadsRes.loading]);

  // Auto-select the most recent thread on first load when enabled.
  useEffect(() => {
    if (!enabled || selectedId !== null || threads.length === 0) return;
    setSelectedId(threads[0].id);
  }, [enabled, selectedId, threads]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, streamingText, pendingUser]);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const activeThread = threads.find((t) => t.id === selectedId) || null;

  /* ---------------- new thread ---------------- */
  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newFarmId, setNewFarmId] = useState("");
  const [newZoneId, setNewZoneId] = useState("");
  const [newZones, setNewZones] = useState<Zone[]>([]);
  const [newError, setNewError] = useState<string | null>(null);
  const [newBusy, setNewBusy] = useState(false);
  const farmsRes = useResource(() => api.farms(), [], { enabled: can("farm.view") });
  const farms: Farm[] = farmsRes.data || [];

  useEffect(() => {
    if (!newOpen || !newFarmId) { setNewZones([]); return; }
    let cancelled = false;
    api.farmZones(Number(newFarmId)).then((z) => { if (!cancelled) setNewZones(z); }).catch(() => { if (!cancelled) setNewZones([]); });
    return () => { cancelled = true; };
  }, [newOpen, newFarmId]);

  const openNew = () => {
    setNewTitle("");
    setNewFarmId("");
    setNewZoneId("");
    setNewError(null);
    setNewOpen(true);
  };

  const createThread = async (e: FormEvent) => {
    e.preventDefault();
    if (newBusy) return;
    setNewError(null);
    setNewBusy(true);
    try {
      const thread = await api.createAssistantThread({
        ...(newTitle.trim() ? { title: newTitle.trim() } : {}),
        farm_ids: newFarmId ? [Number(newFarmId)] : [],
        zone_ids: newZoneId ? [Number(newZoneId)] : [],
      });
      setNewOpen(false);
      await threadsRes.reload(true);
      setSelectedId(thread.id);
      setMessages([]);
      toast.push("Assistant conversation started", "success");
    } catch (err) {
      setNewError(err instanceof Error ? err.message : "Could not start conversation");
    } finally {
      setNewBusy(false);
    }
  };

  /* ---------------- archive ---------------- */
  const [archiveTarget, setArchiveTarget] = useState<AssistantThread | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const doArchive = async () => {
    if (!archiveTarget || archiveBusy) return;
    setArchiveBusy(true);
    try {
      await api.archiveAssistantThread(archiveTarget.id);
      toast.push("Conversation archived", "success");
      if (selectedId === archiveTarget.id) { setSelectedId(null); setMessages([]); }
      setArchiveTarget(null);
      await threadsRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not archive conversation", "error");
    } finally {
      setArchiveBusy(false);
    }
  };

  /* ---------------- sending & streaming ---------------- */
  const send = useCallback(async (rawContent: string) => {
    const content = rawContent.trim();
    if (!content || sending || !selectedId) return;
    if (content.length > 4000) { setStreamError("Message exceeds 4000 characters."); return; }
    setSending(true);
    setStreamError(null);
    setNotice(null);
    setFailedContent(null);
    setStreamingText("");
    setPendingUser(content);
    setInput("");
    const controller = new AbortController();
    abortRef.current = controller;
    let completed = false;
    try {
      await api.streamAssistantMessage(selectedId, content, {
        onDelta: (text) => { setStreamingText((prev) => prev + text); },
        onDone: async (data) => {
          completed = true;
          const degraded = Boolean(data.degraded);
          const reason = typeof data.reason === "string" ? data.reason : "";
          const disclaimer = typeof data.disclaimer === "string" ? data.disclaimer : "";
          if (degraded) {
            setNotice(reason === "safety_refusal" ? "This request was declined for safety reasons." : `Degraded mode: ${reasonLabel(reason)}.`);
          } else if (disclaimer) {
            setNotice(null);
          }
          setStreamingText("");
          setPendingUser(null);
          await Promise.all([
            threadRes.reload(true),
            threadsRes.reload(true),
            statusRes.reload(true),
          ]);
        },
        onError: (message) => {
          setStreamError(message || "Assistant reply failed. You can retry.");
          setFailedContent(content);
          setPendingUser(null);
          setStreamingText("");
        },
      });
      if (!completed && !controller.signal.aborted) {
        // Stream closed without a done event — reconcile from server.
        await threadRes.reload(true);
        setPendingUser(null);
        setStreamingText("");
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        await threadRes.reload(true);
        setPendingUser(null);
        setStreamingText("");
        setNotice("Reply stopped. Partial output was not saved.");
      } else {
        setStreamError(err instanceof Error ? err.message : "The assistant request failed. Check your connection and retry.");
        setFailedContent(content);
        setPendingUser(null);
        setStreamingText("");
      }
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }, [sending, selectedId, threadRes, threadsRes, statusRes]);

  const stop = () => {
    abortRef.current?.abort();
  };

  const submitInput = (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending || !selectedId) return;
    void send(input);
  };

  const sendFeedback = async (messageId: number, feedback: string) => {
    if (feedbackBusy) return;
    setFeedbackBusy(messageId);
    try {
      await api.assistantFeedback(messageId, feedback);
      toast.push("Feedback recorded", "success");
      await threadRes.reload(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not save feedback", "error");
    } finally {
      setFeedbackBusy(null);
    }
  };

  /* ---------------- render ---------------- */
  if (statusRes.loading && !status) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Intelligence" title="Farm assistant" subtitle="Loading assistant policy and entitlements…" />
        <LoadingBlock label="Loading assistant status" rows={4} />
      </div>
    );
  }

  if (statusRes.error && !status) {
    return (
      <div className="page-stack">
        <PageHeader eyebrow="Intelligence" title="Farm assistant" subtitle="Advisory-only farm context assistant." />
        <ErrorState message={statusRes.error} onRetry={() => void statusRes.reload()} />
      </div>
    );
  }

  const usage = status?.usage;
  const orgUsage = status?.org_usage_today;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Intelligence"
        title="Farm assistant"
        subtitle="Context-aware, advisory-only answers grounded in the zones you can access. Never controls equipment."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={statusRes.loading || threadsRes.loading} onClick={() => { void statusRes.reload(); void threadsRes.reload(true); if (selectedId) void threadRes.reload(true); }}>Refresh</Button>
            {enabled && <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={openNew}>New conversation</Button>}
          </>
        )}
      />

      {!enabled ? (
        <Card className="gate-card">
          <EmptyState
            icon={<Sparkles size={28} />}
            title="Farm assistant is not enabled for this organisation"
            description={(
              <>
                The assistant is disabled by default. A platform owner must approve enablement for <strong>{me?.active_org?.name}</strong>,
                and the subscription must include the assistant entitlement.
                {status?.subscription && (
                  <> Current subscription: <strong>{status.subscription.plan_code}</strong> · {humanize(status.subscription.status)}
                    {status.subscription.assistant_enabled ? " · assistant entitlement present" : " · assistant entitlement not included"}.</>
                )}
              </>
            )}
          />
          <div className="gate-details">
            <div className="meta-grid meta-grid-2">
              <div className="kv"><span className="kv-label">Organisation status</span><span className="kv-value">{humanize(status?.org_status || "unknown")}</span></div>
              <div className="kv"><span className="kv-label">Provider key configured</span><span className="kv-value">{status?.provider.configured ? "Yes (server-side)" : "No — deterministic fallback only"}</span></div>
              <div className="kv"><span className="kv-label">Advisory only</span><span className="kv-value">Yes — no actuation</span></div>
              <div className="kv"><span className="kv-label">Safety notice</span><span className="kv-value">{status?.safety_notice}</span></div>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {status?.provider.configured ? (
            <InlineAlert tone="info" title="Provider ready">
              Server-side provider configured{status.provider.model ? ` · model ${status.provider.model}` : " · model auto-selected from verified list"}.
              The API key never reaches the browser. If the provider is unavailable, the assistant falls back to a deterministic farm-context explanation.
            </InlineAlert>
          ) : (
            <InlineAlert tone="warning" title="AI provider not configured — deterministic fallback active">
              No provider API key is set on the server, so replies are generated from your validated farm context using deterministic rules. They remain advisory-only and are clearly marked as fallback.
            </InlineAlert>
          )}

          <div className="assistant-layout">
            <aside className="thread-panel" aria-label="Assistant conversations">
              <div className="thread-panel-head">
                <span className="eyebrow">Conversations</span>
                <Badge tone="neutral">{threads.length}</Badge>
              </div>
              {threadsRes.loading && threads.length === 0 ? (
                <LoadingBlock label="Loading conversations" rows={3} />
              ) : threadsRes.error && threads.length === 0 ? (
                <ErrorState message={threadsRes.error} onRetry={() => void threadsRes.reload()} />
              ) : threads.length === 0 ? (
                <div className="thread-empty">
                  <Sparkles size={20} aria-hidden="true" />
                  <p>No conversations yet. Start one to ask about zone trust, irrigation advice, open alerts or tasks.</p>
                  <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openNew}>Ask a question</Button>
                </div>
              ) : (
                <ul className="thread-list">
                  {threads.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        className={`thread-item${selectedId === t.id ? " is-active" : ""}`}
                        onClick={() => { setSelectedId(t.id); setStreamError(null); setFailedContent(null); setNotice(null); }}
                        aria-current={selectedId === t.id ? "true" : undefined}
                      >
                        <span className="thread-item-top">
                          <strong>{t.title}</strong>
                          <ChevronRight size={14} aria-hidden="true" />
                        </span>
                        <small className="thread-preview">{t.last_message?.content || "No messages yet"}</small>
                        <span className="thread-meta">
                          <span>{t.message_count ?? 0} message{t.message_count === 1 ? "" : "s"}</span>
                          <span>{timeAgo(t.last_message?.created_at || t.created_at)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {usage && (
                <div className="usage-box">
                  <span className="eyebrow">Today's usage</span>
                  <div className="usage-row"><span>Your requests</span><strong>{usage.requests} / {status?.limits.daily_requests_per_user}</strong></div>
                  <div className="usage-row"><span>Org tokens</span><strong>{fmtNum((orgUsage?.tokens_in || 0) + (orgUsage?.tokens_out || 0), 0)} / {fmtNum(status?.limits.daily_tokens_per_org, 0)}</strong></div>
                  <div className="usage-row"><span>Est. cost today</span><strong>{usage.estimated_cost_cents}¢</strong></div>
                  <div className="usage-row"><span>Limit state</span><span><Badge tone={usage.limit_state === "ok" ? "green" : "amber"}>{humanize(usage.limit_state)}</Badge></span></div>
                </div>
              )}
            </aside>

            <Card className="assistant-main">
              {!selectedId || !activeThread ? (
                <div className="assistant-welcome">
                  <span className="welcome-icon"><Sparkles size={26} aria-hidden="true" /></span>
                  <h2>Ask about your farm's validated data</h2>
                  <p>
                    The assistant sees a minimised snapshot of zones your role can access — trust level, flags, latest readings,
                    open alerts and open tasks. It cannot see other tenants or act on equipment.
                  </p>
                  <div className="suggestion-grid">
                    {[
                      "Which zones need attention right now?",
                      "Why is irrigation advice paused in any zone?",
                      "Summarise open alerts and tasks for my farm.",
                      "What should I verify before irrigating?",
                    ].map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="suggestion-chip"
                        onClick={() => {
                          setInput(s);
                          if (!selectedId) openNew();
                        }}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={openNew}>Start a new conversation</Button>
                </div>
              ) : (
                <>
                  <div className="assistant-head">
                    <div>
                      <strong>{activeThread.title}</strong>
                      <small className="muted">
                        Started {fmtDateTime(activeThread.created_at)}
                        {(activeThread.scope?.zone_ids?.length || 0) > 0 ? ` · ${activeThread.scope.zone_ids!.length} zone(s) in scope` : (activeThread.scope?.farm_ids?.length || 0) > 0 ? ` · ${activeThread.scope.farm_ids!.length} farm(s) in scope` : " · all accessible farms"}
                      </small>
                    </div>
                    <div className="row gap-sm">
                      <Button size="sm" variant="ghost" icon={<Archive size={14} />} onClick={() => setArchiveTarget(activeThread)}>Archive</Button>
                    </div>
                  </div>

                  <div className="assistant-messages" ref={scrollRef} aria-live="polite" aria-label="Assistant messages">
                    {threadRes.loading && !threadRes.data && messages.length === 0 ? (
                      <LoadingBlock label="Loading conversation" rows={4} />
                    ) : messages.length === 0 && !pendingUser ? (
                      <div className="assistant-welcome compact">
                        <span className="welcome-icon"><Sparkles size={22} aria-hidden="true" /></span>
                        <h3>What would you like to check?</h3>
                        <p>Ask about zone trust, sensor anomalies, irrigation advice, open alerts or tasks.</p>
                        <div className="suggestion-grid">
                          {["Which zones need attention right now?", "Why is irrigation advice paused?", "Summarise open alerts and tasks."].map((s) => (
                            <button key={s} type="button" className="suggestion-chip" onClick={() => { setInput(s); }}>{s}</button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <>
                        {messages.map((m) => (
                          <MessageBubble
                            key={m.id}
                            message={m}
                            onFeedback={sendFeedback}
                            feedbackBusy={feedbackBusy === m.id}
                          />
                        ))}
                        {pendingUser && (
                          <div className="msg msg-user">
                            <div className="msg-bubble">{pendingUser}</div>
                            <span className="msg-meta">Sending…</span>
                          </div>
                        )}
                        {sending && (
                          <div className="msg msg-assistant is-streaming">
                            <span className="msg-avatar"><Sparkles size={15} aria-hidden="true" /></span>
                            <div className="msg-body">
                              <div className="msg-bubble">
                                {streamingText || <span className="typing-indicator" aria-label="Assistant is replying"><i /><i /><i /></span>}
                              </div>
                              <div className="msg-meta">
                                {streamingText ? "Streaming reply…" : "Waiting for assistant…"}
                                <button type="button" className="link-btn" onClick={stop}><Square size={12} /> Stop</button>
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <div className="assistant-composer">
                    {streamError && (
                      <InlineAlert
                        tone="danger"
                        title="Reply failed"
                        action={failedContent ? <Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={() => void send(failedContent)} disabled={sending}>Retry</Button> : undefined}
                      >
                        {streamError}
                      </InlineAlert>
                    )}
                    {notice && (
                      <InlineAlert tone={notice.startsWith("Degraded") ? "warning" : "info"} title="Assistant notice" action={<button type="button" className="icon-btn icon-btn-ghost icon-btn-sm" aria-label="Dismiss notice" onClick={() => setNotice(null)}><X size={14} /></button>}>
                        {notice}
                      </InlineAlert>
                    )}
                    <form className="composer-form" onSubmit={submitInput}>
                      <Textarea
                        aria-label="Message the farm assistant"
                        rows={2}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (!sending) void send(input);
                          }
                        }}
                        placeholder="Ask about zone trust, irrigation advice, alerts or tasks…"
                        maxLength={4000}
                        disabled={sending}
                      />
                      <div className="composer-foot">
                        <span className="muted small">{input.length}/4000 · Enter to send, Shift+Enter for a new line · Advisory only</span>
                        {sending ? (
                          <Button variant="secondary" icon={<Square size={14} />} onClick={stop}>Stop</Button>
                        ) : (
                          <Button type="submit" variant="primary" icon={<Send size={15} />} disabled={!input.trim()}>Send</Button>
                        )}
                      </div>
                    </form>
                    <p className="advisory-disclaimer">{status?.safety_notice}</p>
                  </div>
                </>
              )}
            </Card>
          </div>
        </>
      )}

      {/* New conversation modal */}
      <Modal
        open={newOpen}
        onClose={() => { if (!newBusy) setNewOpen(false); }}
        title="New assistant conversation"
        description="Choose what farm context this conversation may reference. Scope is enforced server-side."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={newBusy} onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={newBusy} icon={<Sparkles size={15} />} onClick={(e) => void createThread(e as unknown as FormEvent)}>Start conversation</Button>
          </>
        )}
      >
        {newError && <InlineAlert tone="danger" title="Could not start conversation">{newError}</InlineAlert>}
        <form className="form-grid" onSubmit={createThread}>
          <Field label="Title (optional)" htmlFor="th-title" className="span-2" hint="Defaults to your first question.">
            <Input id="th-title" data-autofocus value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="e.g. Irrigation check — North block" maxLength={120} />
          </Field>
          <Field label="Farm scope" htmlFor="th-farm" hint="Leave as all accessible farms or narrow to one farm.">
            <Select id="th-farm" value={newFarmId} onChange={(e) => { setNewFarmId(e.target.value); setNewZoneId(""); }}>
              <option value="">All farms I can access</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
          <Field label="Zone scope (optional)" htmlFor="th-zone" hint="Narrow to a single zone within the chosen farm.">
            <Select id="th-zone" value={newZoneId} onChange={(e) => setNewZoneId(e.target.value)} disabled={!newFarmId}>
              <option value="">All zones in selected farm</option>
              {newZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
          <InlineAlert tone="info" className="span-2">
            The assistant receives only minimised metadata for in-scope zones: trust level, score, flags, latest reading, open alerts and tasks. It never receives raw personal data and never controls pumps, valves or equipment.
          </InlineAlert>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      <ConfirmDialog
        open={archiveTarget !== null}
        onClose={() => { if (!archiveBusy) setArchiveTarget(null); }}
        onConfirm={() => void doArchive()}
        busy={archiveBusy}
        title="Archive this conversation?"
        confirmLabel="Archive conversation"
      >
        <p><strong>{archiveTarget?.title}</strong> will be moved out of your active conversations. The messages remain in the audit history for compliance.</p>
      </ConfirmDialog>
    </div>
  );
}

function MessageBubble({
  message, onFeedback, feedbackBusy,
}: {
  message: AssistantMessage;
  onFeedback: (id: number, feedback: string) => void;
  feedbackBusy: boolean;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const isUser = message.role === "user";
  const meta = message.provider_meta;
  const degraded = Boolean(meta?.degraded);
  const citations = message.citations || [];
  const persisted = message.id > 0;

  if (isUser) {
    return (
      <div className="msg msg-user">
        <div className="msg-bubble">{message.content}</div>
        <span className="msg-meta">{timeAgo(message.created_at)}</span>
      </div>
    );
  }

  return (
    <div className="msg msg-assistant">
      <span className="msg-avatar"><Sparkles size={15} aria-hidden="true" /></span>
      <div className="msg-body">
        <div className="msg-bubble">
          <div className="msg-content">{message.content}</div>
          {citations.length > 0 && (
            <div className="msg-citations">
              <span className="eyebrow">Grounded in</span>
              <div className="citation-list">
                {citations.map((c, i) => (
                  <span key={`${c.zone_id ?? c.type}-${i}`} className="citation-chip" title={`${c.type}${c.ts ? ` · ${fmtDateTime(c.ts)}` : ""}${c.trust_level ? ` · ${c.trust_level} trust` : ""}`}>
                    <strong>{c.zone_name || humanize(c.type)}</strong>
                    {c.trust_level && <em>{c.trust_level}</em>}
                    {c.freshness && <small>{c.freshness}</small>}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="msg-footer">
          <span className="msg-meta">
            {fmtDateTime(message.created_at)}
            {degraded && <Badge tone="amber" icon={<ShieldAlert size={11} />}>{meta?.reason === "safety_refusal" ? "Safety refusal" : "Fallback"}</Badge>}
            {!degraded && meta?.provider && <Badge tone="violet" icon={<Sparkles size={11} />}>{meta.provider}{meta.model ? ` · ${meta.model}` : ""}</Badge>}
            {typeof message.tokens_out === "number" && message.tokens_out > 0 && <span className="muted">· {message.tokens_out} tokens out</span>}
          </span>
          <div className="msg-actions">
            <CopyButton value={message.content} label="Copy" copiedLabel="Copied" />
            {degraded && meta?.reason && <span className="muted small">{reasonLabel(meta.reason)}</span>}
            {persisted && (meta?.attempts || meta?.provider) && (
              <button type="button" className="link-btn" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails}>
                <Info size={12} /> {showDetails ? "Hide details" : "Details"}
              </button>
            )}
          </div>
        </div>
        {showDetails && (
          <div className="msg-details">
            <span><strong>Provider:</strong> {meta?.provider || "—"}{meta?.model ? ` (${meta.model})` : ""}</span>
            <span><strong>Mode:</strong> {degraded ? `Fallback — ${reasonLabel(meta?.reason)}` : "Provider reply"}</span>
            {typeof meta?.attempts === "number" && <span><strong>Attempts:</strong> {meta.attempts}</span>}
            <span><strong>Tokens:</strong> {message.tokens_in ?? 0} in / {message.tokens_out ?? 0} out</span>
          </div>
        )}
        {persisted && !isUser && (
          <div className="feedback-row" role="group" aria-label="Rate this answer">
            <span className="muted small">{message.feedback ? "Thanks — feedback recorded:" : "Was this answer useful?"}</span>
            {FEEDBACK_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={feedbackBusy}
                className={`feedback-btn${message.feedback === opt.id ? " is-selected" : ""}`}
                onClick={() => onFeedback(message.id, opt.id)}
                aria-pressed={message.feedback === opt.id}
              >
                {opt.icon} {opt.label}
              </button>
            ))}
            {message.feedback && <CheckCircle2 size={15} className="text-success" aria-hidden="true" />}
          </div>
        )}
      </div>
    </div>
  );
}

void Copy;
void Trash2;
