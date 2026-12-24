import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive, AlertTriangle, Check, CheckCircle2, Copy, Edit3, Info, MessageSquarePlus, Plus,
  RefreshCw, Search, Send, ShieldAlert, ShieldCheck, Sparkles, Square, ThumbsDown, ThumbsUp,
  Trash2, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { fmtDateTime, fmtNum, humanize, timeAgo } from "../lib/format";
import type { AssistantMessage, AssistantThread, Farm, Zone } from "../lib/types";
import {
  Badge, Button, Card, ConfirmDialog, CopyButton, EmptyState, ErrorState, Field, InlineAlert,
  Input, LoadingBlock, Modal, Select, Textarea, useToast,
} from "../components/ui";

const FEEDBACK_OPTIONS = [
  { id: "helpful", label: "Helpful", icon: <ThumbsUp size={13} /> },
  { id: "not_helpful", label: "Not helpful", icon: <ThumbsDown size={13} /> },
  { id: "inaccurate", label: "Inaccurate", icon: <AlertTriangle size={13} /> },
  { id: "unsafe", label: "Unsafe advice", icon: <ShieldAlert size={13} /> },
] as const;

const QUICK_PROMPTS = [
  { q: "Which zones need attention right now?", hint: "Zone trust & alerts" },
  { q: "Why is irrigation advice paused in any zone?", hint: "Paused advice" },
  { q: "Summarise open alerts and tasks for my farm.", hint: "Daily summary" },
  { q: "What should I verify before irrigating?", hint: "Pre-irrigation checks" },
];

const COMPACT_PROMPTS = [
  "Which zones need attention right now?",
  "Why is irrigation advice paused?",
  "Summarise open alerts and tasks.",
];

function reasonLabel(reason: string | undefined | null, t: (k: string) => string): string {
  switch (reason) {
    case "provider_unavailable": return t("assistant.deterministic");
    case "quota_exceeded": return t("assistant.quota");
    case "provider_error": return t("assistant.aiDegraded");
    case "safety_refusal": return t("assistant.advisory");
    default: return reason ? humanize(reason) : "";
  }
}

function AgroOrb({ size = 34, pulse = false }: { size?: number; pulse?: boolean }) {
  return (
    <span
      className={`agro-orb${pulse ? " is-pulsing" : ""}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.34) }}
      aria-hidden="true"
    >
      <Sparkles size={Math.round(size * 0.5)} />
    </span>
  );
}

export default function AssistantPage() {
  const { me, can } = useAuth();
  const toast = useToast();
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selectedIdRef = useRef<number | null>(null);
  selectedIdRef.current = selectedId;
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
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const [threadQuery, setThreadQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setAppliedQuery(threadQuery.trim()), 260);
    return () => window.clearTimeout(id);
  }, [threadQuery]);

  const statusRes = useResource(() => api.assistantStatus(), [], { pollMs: 60000 });
  const threadsRes = useResource(() => api.assistantThreads(appliedQuery || undefined), [appliedQuery]);
  const threads = threadsRes.data || [];
  const status = statusRes.data;
  const enabled = Boolean(status?.org_enabled);

  const threadRes = useResource(
    () => (selectedId ? api.assistantThread(selectedId) : Promise.resolve(null)),
    [selectedId],
    { enabled: selectedId !== null && enabled },
  );
  // Reloaders captured inside async stream callbacks can be stale if a thread was
  // just selected (enabled flipped in the same render); always call the latest.
  const threadReloadRef = useRef(threadRes.reload);
  threadReloadRef.current = threadRes.reload;
  const threadsReloadRef = useRef(threadsRes.reload);
  threadsReloadRef.current = threadsRes.reload;
  const statusReloadRef = useRef(statusRes.reload);
  statusReloadRef.current = statusRes.reload;

  useEffect(() => {
    if (threadRes.data && threadRes.data.id === selectedId) {
      setMessages(threadRes.data.messages || []);
    }
  }, [threadRes.data, selectedId]);

  useEffect(() => {
    if (selectedId && !threads.some((x) => x.id === selectedId) && !threadsRes.loading && !appliedQuery) {
      setSelectedId(null);
      setMessages([]);
    }
  }, [threads, selectedId, threadsRes.loading, appliedQuery]);

  // Auto-select the most recent thread on first load when enabled.
  useEffect(() => {
    if (!enabled || selectedId !== null || threads.length === 0) return;
    setSelectedId(threads[0].id);
  }, [enabled, selectedId, threads]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, streamingText, pendingUser]);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const activeThread = useMemo(() => threads.find((x) => x.id === selectedId) || (threadRes.data?.id === selectedId ? threadRes.data : null), [threads, selectedId, threadRes.data]);
  const activeThreadRef = useRef<AssistantThread | null>(activeThread);
  activeThreadRef.current = activeThread;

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
      setStreamError(null);
      toast.push("AGRO conversation started", "success");
      window.setTimeout(() => inputRef.current?.focus(), 0);
    } catch (err) {
      setNewError(err instanceof Error ? err.message : "Could not start conversation");
    } finally {
      setNewBusy(false);
    }
  };

  /* ---------------- archive / rename ---------------- */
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

  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const startRename = (thread: AssistantThread) => {
    setRenaming(true);
    setRenameValue(thread.title || "");
  };
  const saveRename = async () => {
    const thread = activeThreadRef.current;
    const title = renameValue.trim();
    if (!thread || !title || renameBusy) return;
    if (title.length > 120) { toast.push("Title must be 120 characters or fewer", "error"); return; }
    setRenameBusy(true);
    try {
      const updated = await api.renameAssistantThread(thread.id, title);
      threadsRes.setData((prev) => (prev || []).map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
      toast.push("Conversation renamed", "success");
      setRenaming(false);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not rename conversation", "error");
    } finally {
      setRenameBusy(false);
    }
  };

  /* ---------------- sending & streaming ---------------- */
  const send = useCallback(async (rawContent: string, threadOverride?: number) => {
    const content = rawContent.trim();
    const targetId = threadOverride ?? selectedIdRef.current;
    if (!content || sending || !targetId) return;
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
      await api.streamAssistantMessage(targetId, content, {
        onDelta: (text) => { setStreamingText((prev) => prev + text); },
        onDone: async (data) => {
          completed = true;
          const degraded = Boolean(data.degraded);
          const reason = typeof data.reason === "string" ? data.reason : "";
          const disclaimer = typeof data.disclaimer === "string" ? data.disclaimer : "";
          if (degraded) {
            setNotice(reason === "safety_refusal" ? "This request was declined for safety reasons." : `${t("assistant.aiDegraded")} — ${reasonLabel(reason, t)}.`);
          } else if (disclaimer) {
            setNotice(null);
          }
          setStreamingText("");
          setPendingUser(null);
          await Promise.all([
            threadReloadRef.current(true),
            threadsReloadRef.current(true),
            statusReloadRef.current(true),
          ]);
        },
        onError: (message) => {
          setStreamError(message || "AGRO reply failed. You can retry.");
          setFailedContent(content);
          setPendingUser(null);
          setStreamingText("");
        },
      });
      if (!completed && !controller.signal.aborted) {
        await threadReloadRef.current(true);
        setPendingUser(null);
        setStreamingText("");
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        await threadReloadRef.current(true);
        setPendingUser(null);
        setStreamingText("");
        setNotice("Reply stopped. Partial output was not saved.");
      } else {
        setStreamError(err instanceof Error ? err.message : "The AGRO request failed. Check your connection and retry.");
        setFailedContent(content);
        setPendingUser(null);
        setStreamingText("");
      }
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }, [sending, t]);

  const stop = () => {
    abortRef.current?.abort();
  };

  const submitInput = (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending || !selectedId) return;
    if (!activeThread) return;
    void send(text);
  };

  /** Quick prompt: reuse the active thread, or create a scoped thread and ask immediately. */
  const askQuick = async (prompt: string) => {
    if (sending || !enabled) return;
    if (selectedIdRef.current) {
      void send(prompt);
      return;
    }
    try {
      const thread = await api.createAssistantThread({ title: prompt.length > 80 ? `${prompt.slice(0, 77)}…` : prompt });
      await threadsRes.reload(true);
      setSelectedId(thread.id);
      setMessages([]);
      setStreamError(null);
      void send(prompt, thread.id);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not start conversation", "error");
    }
  };

  const retryFailed = () => {
    if (!failedContent) return;
    const text = failedContent;
    setFailedContent(null);
    setStreamError(null);
    void send(text);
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

  const selectThread = (id: number) => {
    setSelectedId(id);
    setStreamError(null);
    setFailedContent(null);
    setNotice(null);
    setRenaming(false);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  /* ---------------- render ---------------- */
  if (statusRes.loading && !status) {
    return (
      <div className="page-stack agro-page">
        <header className="agro-hero-head">
          <AgroOrb size={44} />
          <div>
            <p className="eyebrow">{t("assistant.eyebrow")}</p>
            <h1>{t("assistant.title")}</h1>
            <p className="muted">{t("assistant.subtitle")}</p>
          </div>
        </header>
        <Card className="agro-card"><LoadingBlock label={t("common.loading")} rows={5} /></Card>
      </div>
    );
  }

  if (statusRes.error && !status) {
    return (
      <div className="page-stack agro-page">
        <header className="agro-hero-head">
          <AgroOrb size={44} />
          <div>
            <p className="eyebrow">{t("assistant.eyebrow")}</p>
            <h1>{t("assistant.title")}</h1>
            <p className="muted">{t("assistant.subtitle")}</p>
          </div>
        </header>
        <ErrorState message={statusRes.error} onRetry={() => void statusRes.reload()} />
      </div>
    );
  }

  const usage = status?.usage;
  const orgUsage = status?.org_usage_today;
  const providerReady = Boolean(status?.provider.configured);
  const threadSearchActive = appliedQuery.length > 0;

  return (
    <div className="page-stack agro-page">
      <header className="agro-hero-head">
        <AgroOrb size={46} />
        <div className="agro-hero-copy">
          <p className="eyebrow">{t("assistant.eyebrow")} · {t("assistant.tagline")}</p>
          <h1>{t("assistant.title")}</h1>
          <p className="muted">{t("assistant.subtitle")}</p>
        </div>
        <div className="agro-hero-actions">
          <Badge tone="violet" icon={<ShieldCheck size={12} />}>{t("assistant.advisory")}</Badge>
          <Badge tone={providerReady ? "green" : "amber"} icon={<Sparkles size={12} />}>
            {providerReady ? `${status?.provider.provider || "AI"} · ${status?.provider.model || "auto"}` : t("assistant.aiDegraded")}
          </Badge>
          <Button variant="ghost" icon={<RefreshCw size={15} />} loading={statusRes.loading || threadsRes.loading} onClick={() => { void statusRes.reload(); void threadsRes.reload(true); if (selectedId) void threadRes.reload(true); }}>{t("common.refresh")}</Button>
          {enabled && <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={openNew}>{t("assistant.newThread")}</Button>}
        </div>
      </header>

      {!enabled ? (
        <Card className="gate-card agro-gate">
          <EmptyState
            icon={<Sparkles size={28} />}
            title={`${t("assistant.title")} is not enabled for this organisation`}
            description={(
              <>
                AGRO is disabled by default. A platform owner must approve enablement for <strong>{me?.active_org?.name}</strong>,
                and the subscription must include the AGRO entitlement.
                {status?.subscription && (
                  <> Current subscription: <strong>{status.subscription.plan_code}</strong> · {humanize(status.subscription.status)}
                    {status.subscription.assistant_enabled ? " · AGRO entitlement present" : " · AGRO entitlement not included"}.</>
                )}
              </>
            )}
          />
          <div className="gate-details">
            <div className="meta-grid meta-grid-2">
              <div className="kv"><span className="kv-label">Organisation status</span><span className="kv-value">{humanize(status?.org_status || "unknown")}</span></div>
              <div className="kv"><span className="kv-label">Provider key configured</span><span className="kv-value">{providerReady ? "Yes (server-side)" : "No — deterministic fallback only"}</span></div>
              <div className="kv"><span className="kv-label">Advisory only</span><span className="kv-value">Yes — no actuation</span></div>
              <div className="kv"><span className="kv-label">Safety notice</span><span className="kv-value">{status?.safety_notice}</span></div>
            </div>
          </div>
        </Card>
      ) : (
        <div className="agro-shell">
          {/* ---------------- conversations sidebar ---------------- */}
          <aside className="agro-side" aria-label={t("assistant.threads")}>
            <div className="agro-side-head">
              <div className="agro-side-title">
                <AgroOrb size={26} />
                <strong>{t("assistant.threads")}</strong>
                <Badge tone="neutral">{threads.length}</Badge>
              </div>
              <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={openNew}>{t("assistant.newThread")}</Button>
            </div>
            <div className="agro-thread-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={threadQuery}
                onChange={(e) => setThreadQuery(e.target.value)}
                placeholder={t("assistant.searchThreads")}
                aria-label={t("assistant.searchThreads")}
                maxLength={80}
              />
              {threadQuery && <button type="button" onClick={() => setThreadQuery("")} aria-label={t("common.close")}><X size={13} /></button>}
            </div>

            <div className="agro-thread-scroll">
              {threadsRes.loading && threads.length === 0 ? (
                <div className="agro-thread-skeletons" aria-busy="true">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="agro-thread-skeleton">
                      <span className="wa-skeleton is-line w70" />
                      <span className="wa-skeleton is-line w90" />
                      <span className="wa-skeleton is-line w45" />
                    </div>
                  ))}
                </div>
              ) : threadsRes.error && threads.length === 0 ? (
                <ErrorState message={threadsRes.error} onRetry={() => void threadsRes.reload()} />
              ) : threads.length === 0 ? (
                <div className="thread-empty">
                  <Sparkles size={20} aria-hidden="true" />
                  <p>{threadSearchActive ? t("chat.noResults") : t("assistant.emptyBody")}</p>
                  {!threadSearchActive && <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openNew}>{t("assistant.newThread")}</Button>}
                </div>
              ) : (
                <ul className="thread-list">
                  {threads.map((thread) => (
                    <li key={thread.id}>
                      <div className={`thread-item${selectedId === thread.id ? " is-active" : ""}`}>
                        <button
                          type="button"
                          className="thread-item-main"
                          onClick={() => selectThread(thread.id)}
                          aria-current={selectedId === thread.id ? "true" : undefined}
                        >
                          <span className="thread-item-top">
                            <strong>{thread.title}</strong>
                          </span>
                          <small className="thread-preview">{thread.last_message?.content || "No messages yet"}</small>
                          <span className="thread-meta">
                            <span>{thread.message_count ?? 0} message{(thread.message_count ?? 0) === 1 ? "" : "s"}</span>
                            <span>· {timeAgo(thread.last_message?.created_at || thread.created_at)}</span>
                          </span>
                        </button>
                        <div className="thread-item-actions">
                          <button type="button" onClick={() => { selectThread(thread.id); startRename(thread); }} aria-label={`${t("assistant.rename")}: ${thread.title}`} title={t("assistant.rename")}><Edit3 size={13} /></button>
                          <button type="button" onClick={() => setArchiveTarget(thread)} aria-label={`${t("assistant.archive")}: ${thread.title}`} title={t("assistant.archive")}><Archive size={13} /></button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {usage && (
              <div className="usage-box agro-usage">
                <span className="eyebrow">{t("assistant.usage")} · {t("assistant.quota")}</span>
                <div className="usage-row"><span>Your requests</span><strong>{usage.requests} / {status?.limits.daily_requests_per_user}</strong></div>
                {orgUsage ? (
                  <div className="usage-row"><span>Org tokens</span><strong>{fmtNum((orgUsage.tokens_in || 0) + (orgUsage.tokens_out || 0), 0)} / {fmtNum(status?.limits.daily_tokens_per_org, 0)}</strong></div>
                ) : (
                  <div className="usage-row"><span>Org usage</span><strong>Hidden for limited role</strong></div>
                )}
                <div className="usage-row"><span>Est. cost today</span><strong>{usage.estimated_cost_cents}¢</strong></div>
                <div className="usage-row"><span>Limit state</span><span><Badge tone={usage.limit_state === "ok" ? "green" : "amber"}>{humanize(usage.limit_state)}</Badge></span></div>
              </div>
            )}
          </aside>

          {/* ---------------- conversation panel ---------------- */}
          <Card className="agro-main">
            {!providerReady && (
              <div className="agro-banner">
                <InlineAlert tone="warning" title={t("assistant.aiDegraded")}>
                  No provider API key is set on the server, so AGRO replies are generated from your validated farm context using deterministic rules. They remain advisory-only and are clearly labelled as fallback.
                </InlineAlert>
              </div>
            )}

            {!selectedId || !activeThread ? (
              <div className="agro-welcome">
                <div className="agro-welcome-glow" aria-hidden="true" />
                <AgroOrb size={72} pulse />
                <p className="eyebrow">{t("assistant.name")} · {t("assistant.tagline")}</p>
                <h2>{t("assistant.emptyTitle")}</h2>
                <p className="agro-welcome-body">{t("assistant.emptyBody")}</p>
                <div className="agro-prompts">
                  {QUICK_PROMPTS.map((p) => (
                    <button key={p.q} type="button" className="agro-prompt" onClick={() => void askQuick(p.q)} disabled={sending}>
                      <span className="agro-prompt-icon"><Sparkles size={14} aria-hidden="true" /></span>
                      <span className="agro-prompt-copy">
                        <strong>{p.q}</strong>
                        <small>{p.hint}</small>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="agro-welcome-foot">
                  <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={openNew}>{t("assistant.newThread")}</Button>
                  <span className="agro-scope-note"><ShieldCheck size={14} aria-hidden="true" /> {t("assistant.advisory")}</span>
                </div>
              </div>
            ) : (
              <>
                <div className="agro-chat-head">
                  <div className="agro-chat-identity">
                    <AgroOrb size={36} />
                    <div className="agro-chat-title">
                      {renaming ? (
                        <form className="agro-rename-form" onSubmit={(e) => { e.preventDefault(); void saveRename(); }}>
                          <input
                            type="text"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            aria-label={t("assistant.rename")}
                            placeholder={t("assistant.threadTitlePlaceholder")}
                            maxLength={120}
                            autoFocus
                            onKeyDown={(e) => { if (e.key === "Escape") setRenaming(false); }}
                          />
                          <button type="submit" disabled={renameBusy || !renameValue.trim()} aria-label={t("common.save")} title={t("common.save")}>{renameBusy ? <span className="wa-spinner" /> : <Check size={15} />}</button>
                          <button type="button" onClick={() => setRenaming(false)} aria-label={t("common.cancel")} title={t("common.cancel")}><X size={15} /></button>
                        </form>
                      ) : (
                        <strong>{activeThread.title}</strong>
                      )}
                      <small>
                        {t("assistant.scope")}: {(activeThread.scope?.zone_ids?.length || 0) > 0
                          ? `${activeThread.scope.zone_ids!.length} zone(s)`
                          : (activeThread.scope?.farm_ids?.length || 0) > 0
                            ? `${activeThread.scope.farm_ids!.length} farm(s)`
                            : "all accessible farms"}
                        {" · "}Started {fmtDateTime(activeThread.created_at)}
                      </small>
                    </div>
                  </div>
                  <div className="agro-chat-actions">
                    <button type="button" className="agro-head-btn" onClick={() => startRename(activeThread)} disabled={renaming}><Edit3 size={14} aria-hidden="true" /> <span>{t("assistant.rename")}</span></button>
                    <button type="button" className="agro-head-btn" onClick={() => setArchiveTarget(activeThread)}><Archive size={14} aria-hidden="true" /> <span>{t("assistant.archive")}</span></button>
                  </div>
                </div>

                <div className="assistant-messages agro-messages" ref={scrollRef} aria-live="polite" aria-label={`${t("assistant.title")} messages`}>
                  {threadRes.loading && !threadRes.data && messages.length === 0 && !pendingUser ? (
                    <LoadingBlock label={t("common.loading")} rows={4} />
                  ) : messages.length === 0 && !pendingUser && !sending ? (
                    <div className="agro-empty-thread">
                      <AgroOrb size={42} />
                      <h3>{t("assistant.emptyTitle")}</h3>
                      <p>{t("assistant.emptyBody")}</p>
                      <div className="agro-prompts is-compact">
                        {COMPACT_PROMPTS.map((q) => (
                          <button key={q} type="button" className="agro-prompt" onClick={() => void send(q)}>
                            <span className="agro-prompt-icon"><Sparkles size={13} aria-hidden="true" /></span>
                            <span className="agro-prompt-copy"><strong>{q}</strong></span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <>
                      {messages.map((m) => (
                        <MessageBubble key={m.id} message={m} onFeedback={sendFeedback} feedbackBusy={feedbackBusy === m.id} t={t} />
                      ))}
                      {pendingUser && (
                        <div className="msg msg-user">
                          <div className="msg-bubble">{pendingUser}</div>
                          <span className="msg-meta">{t("common.send")}…</span>
                        </div>
                      )}
                      {sending && (
                        <div className="msg msg-assistant is-streaming">
                          <AgroOrb size={30} pulse />
                          <div className="msg-body">
                            <div className="msg-bubble">
                              {streamingText || (
                                <span className="agro-thinking" aria-label={t("assistant.thinking")}>
                                  <span className="typing-indicator" aria-hidden="true"><i /><i /><i /></span>
                                  <em>{t("assistant.thinking")}</em>
                                </span>
                              )}
                            </div>
                            <div className="msg-meta agro-stream-meta">
                              {streamingText ? "Streaming reply…" : t("assistant.thinking")}
                              <button type="button" className="link-btn" onClick={stop}><Square size={12} /> {t("assistant.stop")}</button>
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="assistant-composer agro-composer">
                  {streamError && (
                    <InlineAlert
                      tone="danger"
                      title="Reply failed"
                      action={failedContent ? <Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={retryFailed} disabled={sending}>Retry</Button> : undefined}
                    >
                      {streamError}
                    </InlineAlert>
                  )}
                  {notice && (
                    <InlineAlert tone={notice.startsWith("Degraded") || notice.includes("not configured") ? "warning" : "info"} title="AGRO notice" action={<button type="button" className="icon-btn icon-btn-ghost icon-btn-sm" aria-label="Dismiss notice" onClick={() => setNotice(null)}><X size={14} /></button>}>
                      {notice}
                    </InlineAlert>
                  )}
                  <form className="agro-composer-form" onSubmit={submitInput}>
                    <div className="agro-input-wrap">
                      <Textarea
                        ref={inputRef}
                        aria-label={t("assistant.placeholder")}
                        rows={2}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (!sending && input.trim()) void send(input);
                          }
                        }}
                        placeholder={t("assistant.placeholder")}
                        maxLength={4000}
                        disabled={sending}
                      />
                      {sending ? (
                        <Button variant="secondary" icon={<Square size={14} />} onClick={stop}>{t("assistant.stop")}</Button>
                      ) : (
                        <Button type="submit" variant="primary" icon={<Send size={15} />} disabled={!input.trim()} aria-label={t("assistant.send")}>{t("assistant.send")}</Button>
                      )}
                    </div>
                    <div className="agro-composer-foot">
                      <span className="muted small">{input.length}/4000 · Enter to send, Shift+Enter for a new line</span>
                      <span className="agro-advisory-note"><ShieldAlert size={13} aria-hidden="true" /> {status?.safety_notice || t("assistant.advisory")}</span>
                    </div>
                  </form>
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      {/* New conversation modal */}
      <Modal
        open={newOpen}
        onClose={() => { if (!newBusy) setNewOpen(false); }}
        title={`${t("assistant.newThread")} · ${t("assistant.name")}`}
        description="Choose what farm context this conversation may reference. Scope is enforced server-side."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={newBusy} onClick={() => setNewOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={newBusy} icon={<Sparkles size={15} />} onClick={(e) => void createThread(e as unknown as FormEvent)}>{t("assistant.newThread")}</Button>
          </>
        )}
      >
        {newError && <InlineAlert tone="danger" title="Could not start conversation">{newError}</InlineAlert>}
        <form className="form-grid" onSubmit={createThread}>
          <Field label={t("assistant.threadTitlePlaceholder")} htmlFor="th-title" className="span-2" hint="Optional — defaults to your first question.">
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
            AGRO receives only minimised metadata for in-scope zones: trust level, score, flags, latest reading, open alerts and tasks. It never receives raw personal data and never controls pumps, valves or equipment.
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
        confirmLabel={t("assistant.archive")}
      >
        <p><strong>{archiveTarget?.title}</strong> will be moved out of your active AGRO conversations. The messages remain in the audit history for compliance.</p>
      </ConfirmDialog>
    </div>
  );
}

function MessageBubble({
  message, onFeedback, feedbackBusy, t,
}: {
  message: AssistantMessage;
  onFeedback: (id: number, feedback: string) => void;
  feedbackBusy: boolean;
  t: (key: string) => string;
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
      <AgroOrb size={30} />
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
            {degraded && meta?.reason && <span className="muted small">{reasonLabel(meta.reason, t)}</span>}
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
            <span><strong>Mode:</strong> {degraded ? `Fallback — ${reasonLabel(meta?.reason, t)}` : "Provider reply"}</span>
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
