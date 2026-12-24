import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  CornerUpLeft, Lock, MessageSquare, MessagesSquare, Plus, RefreshCw, Reply, Send, Trash2, Users,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { fmtDateTime, humanize, initials, timeAgo } from "../lib/format";
import type { ChatMessage, Conversation, Farm, Member } from "../lib/types";
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, InlineAlert, Input, LoadingBlock,
  Modal, PageHeader, Select, Textarea, useToast,
} from "../components/ui";

export default function ChatPage() {
  const { me, can } = useAuth();
  const toast = useToast();
  const canUse = can("chat.use");
  const canStart = canUse && can("members.manage");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatMessage | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const lastMarkedRef = useRef<string>("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const convRes = useResource(() => api.conversations(), [], { pollMs: 20000 });
  const convs = convRes.data || [];
  const selected = convs.find((c) => c.id === selectedId) || null;

  const membersRes = useResource(() => api.members(), [], { enabled: canStart });
  const members: Member[] = membersRes.data || [];
  const farmsRes = useResource(() => api.farms(), [], { enabled: canStart && can("farm.view") });
  const farms: Farm[] = farmsRes.data || [];

  useEffect(() => {
    if (selectedId && !convs.some((c) => c.id === selectedId) && !convRes.loading) {
      setSelectedId(null);
    }
  }, [convs, selectedId, convRes.loading]);

  useEffect(() => {
    if (selectedId === null && convs.length > 0) setSelectedId(convs[0].id);
  }, [convs, selectedId]);

  const messagesRes = useResource(
    () => (selectedId ? api.messages(selectedId) : Promise.resolve([] as ChatMessage[])),
    [selectedId],
    { enabled: selectedId !== null, pollMs: 15000 },
  );
  const messages = messagesRes.data || [];

  // Mark conversation read once per selected conversation / message count.
  useEffect(() => {
    if (!selectedId || messagesRes.loading) return;
    const key = `${selectedId}:${messages.length}`;
    if (lastMarkedRef.current === key) return;
    lastMarkedRef.current = key;
    api.markConversationRead(selectedId).then(() => {
      convRes.setData((prev) => prev ? prev.map((c) => (c.id === selectedId ? { ...c, unread: 0 } : c)) : prev);
    }).catch(() => { /* non-critical */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, messages.length, messagesRes.loading]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, selectedId]);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!selectedId || !canUse || sendBusy) return;
    const body = draft.trim();
    if (!body) return;
    setSendError(null);
    setSendBusy(true);
    try {
      await api.sendMessage(selectedId, { body, ...(replyTo ? { reply_to_id: replyTo.id } : {}) });
      setDraft("");
      setReplyTo(null);
      await Promise.all([messagesRes.reload(true), convRes.reload(true)]);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Message could not be sent");
    } finally {
      setSendBusy(false);
    }
  };

  const doDelete = async () => {
    if (!deleteTarget || !selectedId || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api.deleteMessage(selectedId, deleteTarget.id);
      toast.push("Message deleted", "success");
      setDeleteTarget(null);
      await Promise.all([messagesRes.reload(true), convRes.reload(true)]);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not delete message", "error");
    } finally {
      setDeleteBusy(false);
    }
  };

  /* ---------------- new conversation ---------------- */
  const [newOpen, setNewOpen] = useState(false);
  const [convType, setConvType] = useState("direct");
  const [convName, setConvName] = useState("");
  const [participants, setParticipants] = useState<number[]>([]);
  const [convFarmId, setConvFarmId] = useState("");
  const [newError, setNewError] = useState<string | null>(null);
  const [newBusy, setNewBusy] = useState(false);

  const others = useMemo(() => members.filter((m) => m.status === "active" && m.user_id !== me?.id), [members, me?.id]);

  const openNew = () => {
    setConvType("direct"); setConvName(""); setParticipants([]); setConvFarmId(""); setNewError(null); setNewOpen(true);
  };
  const toggleParticipant = (uid: number) => {
    setParticipants((prev) => {
      if (convType === "direct") return prev.includes(uid) ? [] : [uid];
      return prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid];
    });
  };
  const createConversation = async (e: FormEvent) => {
    e.preventDefault();
    if (newBusy) return;
    setNewError(null);
    if (convType === "direct" && participants.length !== 1) { setNewError("Select exactly one teammate for a direct conversation."); return; }
    if (convType !== "direct" && participants.length === 0) { setNewError("Select at least one teammate."); return; }
    if (convType !== "direct" && convName.trim().length < 2) { setNewError("Give the conversation a name."); return; }
    setNewBusy(true);
    try {
      const created = await api.createConversation({
        type: convType,
        ...(convName.trim() ? { name: convName.trim() } : {}),
        ...(convType === "farm" && convFarmId ? { farm_id: Number(convFarmId) } : {}),
        participant_user_ids: participants,
      });
      toast.push("Conversation started", "success");
      setNewOpen(false);
      await convRes.reload(true);
      setSelectedId(created.id);
    } catch (err) {
      setNewError(err instanceof Error ? err.message : "Could not start conversation");
    } finally {
      setNewBusy(false);
    }
  };

  const msgById = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const canDelete = (m: ChatMessage) => canUse && (m.sender_user_id === me?.id || me?.membership_role === "owner" || me?.membership_role === "admin");

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Intelligence"
        title="Team chat"
        subtitle="Coordinated, farm-scoped conversations with your team. Messages are retained for audit and moderation."
        actions={(
          <>
            <Button variant="ghost" icon={<RefreshCw size={15} />} loading={convRes.loading} onClick={() => { void convRes.reload(true); if (selectedId) void messagesRes.reload(true); }}>Refresh</Button>
            {canStart && <Button variant="primary" icon={<Plus size={15} />} onClick={openNew}>New conversation</Button>}
          </>
        )}
      />

      {!canUse && (
        <InlineAlert tone="info" title="Read-only chat access">
          Your role can read conversations you participate in but cannot post or delete messages.
        </InlineAlert>
      )}
      {canUse && !can("members.manage") && (
        <InlineAlert tone="info" title="Starting new conversations is limited">
          Only owners and administrators can start new conversations because the teammate directory is restricted to members.manage. You can reply in any conversation you already participate in.
        </InlineAlert>
      )}

      {convRes.error && !convRes.data ? (
        <ErrorState message={convRes.error} onRetry={() => void convRes.reload()} />
      ) : convRes.loading && !convRes.data ? (
        <LoadingBlock label="Loading conversations" rows={4} />
      ) : convs.length === 0 ? (
        <Card>
          <EmptyState
            icon={<MessagesSquare size={26} />}
            title="No conversations yet"
            description={canStart ? "Start a direct message with a teammate or create a group for a farm team." : "Conversations you are added to will appear here. Ask an owner or administrator to include you in a team conversation."}
            action={canStart ? <Button variant="primary" icon={<Plus size={15} />} onClick={openNew}>Start a conversation</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="chat-layout">
          <aside className="chat-list-panel" aria-label="Conversations">
            <div className="thread-panel-head">
              <span className="eyebrow">Conversations</span>
              <Badge tone="neutral">{convs.length}</Badge>
            </div>
            <ul className="chat-list">
              {convs.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`chat-list-item${selectedId === c.id ? " is-active" : ""}`}
                    onClick={() => { setSelectedId(c.id); setReplyTo(null); setSendError(null); }}
                    aria-current={selectedId === c.id ? "true" : undefined}
                  >
                    <span className={`chat-avatar${c.type === "direct" ? "" : " is-group"}`}>
                      {c.type === "direct" ? <MessageSquare size={16} /> : <Users size={16} />}
                    </span>
                    <span className="chat-list-copy">
                      <span className="chat-list-top">
                        <strong>{c.name || humanize(c.type) + " conversation"}</strong>
                        {c.unread > 0 && <span className="unread-pill" aria-label={`${c.unread} unread`}>{c.unread}</span>}
                      </span>
                      <small>{c.last_message ? `${shortSender(c.last_message.sender_user_id, c.last_message.body)}` : "No messages yet"}</small>
                      <span className="chat-list-meta">
                        <span>{humanize(c.type)}{c.farm_id ? ` · Farm #${c.farm_id}` : ""}</span>
                        <span>{c.last_message ? timeAgo(c.last_message.created_at) : timeAgo(c.created_at)}</span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>

          <Card className="chat-main">
            {!selected ? (
              <div className="assistant-welcome compact">
                <span className="welcome-icon"><MessageSquare size={24} /></span>
                <h3>Select a conversation</h3>
                <p>Choose a conversation from the list to read messages and reply.</p>
              </div>
            ) : (
              <>
                <div className="assistant-head">
                  <div>
                    <strong>{selected.name || `${humanize(selected.type)} conversation`}</strong>
                    <small className="muted">
                      {selected.type === "direct" ? "Direct message" : selected.type === "farm" ? `Farm conversation${selected.farm_id ? ` · Farm #${selected.farm_id}` : ""}` : "Group conversation"}
                      {" · "}Started {fmtDateTime(selected.created_at)}
                    </small>
                  </div>
                  <Badge tone={selected.type === "direct" ? "blue" : "green"} icon={selected.type === "direct" ? <MessageSquare size={12} /> : <Users size={12} />}>{humanize(selected.type)}</Badge>
                </div>

                <div className="chat-messages" ref={scrollRef} aria-live="polite" aria-label="Messages">
                  {messagesRes.loading && !messagesRes.data ? (
                    <LoadingBlock label="Loading messages" rows={4} />
                  ) : messagesRes.error && !messagesRes.data ? (
                    <ErrorState message={messagesRes.error} onRetry={() => void messagesRes.reload()} />
                  ) : messages.length === 0 ? (
                    <div className="assistant-welcome compact">
                      <span className="welcome-icon"><MessageSquare size={22} /></span>
                      <h3>No messages yet</h3>
                      <p>{canUse ? "Send the first message to start the conversation." : "Messages will appear here once someone posts."}</p>
                    </div>
                  ) : (
                    messages.map((m, idx) => {
                      const own = m.sender_user_id === me?.id;
                      const original = m.reply_to_id ? msgById.get(m.reply_to_id) : null;
                      const senderChanged = idx === 0 || messages[idx - 1].sender_user_id !== m.sender_user_id;
                      return (
                        <div key={m.id} className={`chat-msg${own ? " is-own" : ""}`}>
                          {!own && (
                            <span className={`chat-msg-avatar${senderChanged ? "" : " is-hidden"}`} aria-hidden={!senderChanged}>
                              {initials(m.sender_name)}
                            </span>
                          )}
                          <div className="chat-msg-body">
                            {senderChanged && <span className="chat-sender">{own ? "You" : m.sender_name || "Team member"}</span>}
                            {m.reply_to_id && (
                              <div className="chat-reply-quote">
                                <Reply size={12} aria-hidden="true" />
                                <span>{original ? `${original.sender_name}: ${original.body.slice(0, 90)}` : "Replying to an earlier message"}</span>
                              </div>
                            )}
                            <div className="chat-bubble">
                              <p>{m.body}</p>
                              <span className="chat-bubble-time" title={fmtDateTime(m.created_at)}>{fmtDateTime(m.created_at)}</span>
                            </div>
                            <div className="chat-msg-actions">
                              {canUse && (
                                <button type="button" className="link-btn" onClick={() => setReplyTo(m)}>
                                  <CornerUpLeft size={12} /> Reply
                                </button>
                              )}
                              {canDelete(m) && m.body !== "[deleted]" && (
                                <button type="button" className="link-btn link-danger" onClick={() => setDeleteTarget(m)}>
                                  <Trash2 size={12} /> Delete
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {canUse ? (
                  <div className="chat-composer">
                    {sendError && <InlineAlert tone="danger" title="Message not sent">{sendError}</InlineAlert>}
                    {replyTo && (
                      <div className="reply-preview">
                        <Reply size={13} aria-hidden="true" />
                        <span>Replying to <strong>{replyTo.sender_name}</strong>: {replyTo.body.slice(0, 110)}</span>
                        <button type="button" className="link-btn" onClick={() => setReplyTo(null)} aria-label="Cancel reply">Cancel</button>
                      </div>
                    )}
                    <form className="chat-send-form" onSubmit={(e) => void send(e)}>
                      <Textarea
                        aria-label="Write a message"
                        rows={2}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (!sendBusy && draft.trim()) void send();
                          }
                        }}
                        placeholder="Write a message… (Enter to send, Shift+Enter for a new line)"
                        maxLength={4000}
                        disabled={sendBusy}
                      />
                      <Button type="submit" variant="primary" icon={<Send size={15} />} loading={sendBusy} disabled={!draft.trim()}>Send</Button>
                    </form>
                    <p className="muted small"><Lock size={11} aria-hidden="true" /> Messages are visible only to conversation participants in this organisation and are logged in the audit trail.</p>
                  </div>
                ) : (
                  <div className="chat-readonly-note">
                    <Lock size={14} aria-hidden="true" /> Your role has read-only access to this conversation.
                  </div>
                )}
              </>
            )}
          </Card>
        </div>
      )}

      {/* New conversation modal */}
      <Modal
        open={newOpen}
        onClose={() => { if (!newBusy) setNewOpen(false); }}
        title="New conversation"
        description="Start a direct message or a group conversation with teammates who share a farm."
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={newBusy} onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={newBusy} icon={<MessagesSquare size={15} />} onClick={(e) => void createConversation(e as unknown as FormEvent)}>Start conversation</Button>
          </>
        )}
      >
        {newError && <InlineAlert tone="danger" title="Could not start conversation">{newError}</InlineAlert>}
        {membersRes.loading && members.length === 0 ? (
          <LoadingBlock label="Loading teammates" rows={3} />
        ) : membersRes.error ? (
          <ErrorState message={membersRes.error} onRetry={() => void membersRes.reload()} />
        ) : (
          <form className="form-grid" onSubmit={createConversation}>
            <Field label="Conversation type" htmlFor="cv-type">
              <Select id="cv-type" data-autofocus value={convType} onChange={(e) => { setConvType(e.target.value); setParticipants([]); setConvName(""); }}>
                <option value="direct">Direct — one teammate</option>
                <option value="group">Group — named team chat</option>
                <option value="farm">Farm — tied to a farm team</option>
              </Select>
            </Field>
            {convType === "farm" && (
              <Field label="Farm" htmlFor="cv-farm" hint="Participants must have access to this farm.">
                <Select id="cv-farm" value={convFarmId} onChange={(e) => setConvFarmId(e.target.value)}>
                  <option value="">No specific farm</option>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </Select>
              </Field>
            )}
            {convType !== "direct" && (
              <Field label="Conversation name" htmlFor="cv-name" required className="span-2">
                <Input id="cv-name" value={convName} onChange={(e) => setConvName(e.target.value)} placeholder="e.g. North block harvest crew" maxLength={160} />
              </Field>
            )}
            <div className="field span-2">
              <span className="field-label">{convType === "direct" ? "Teammate" : "Participants"} <span className="req" aria-label="required">*</span></span>
              {others.length === 0 ? (
                <p className="muted small">No other active members are available to message.</p>
              ) : (
                <div className="checkbox-grid" role="group" aria-label="Select teammates">
                  {others.map((m) => {
                    const checked = participants.includes(m.user_id);
                    return (
                      <label key={m.id} className={`check-chip${checked ? " is-checked" : ""}`}>
                        <input
                          type={convType === "direct" ? "radio" : "checkbox"}
                          name="cv-participant"
                          checked={checked}
                          onChange={() => toggleParticipant(m.user_id)}
                        />
                        <span>
                          <strong>{m.name || m.email}</strong>
                          <small>{m.role_label}{m.farm_ids.length > 0 ? ` · ${m.farm_ids.length} farm${m.farm_ids.length === 1 ? "" : "s"}` : ""}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
            <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => { if (!deleteBusy) setDeleteTarget(null); }}
        onConfirm={() => void doDelete()}
        busy={deleteBusy}
        title="Delete this message?"
        confirmLabel="Delete message"
      >
        <p>The message text will be replaced with <strong>[deleted]</strong> for all participants. The deletion is written to the audit log and cannot be undone.</p>
      </ConfirmDialog>
    </div>
  );
}

function shortSender(senderUserId: number | null, body: string): string {
  return `${senderUserId ? "Team" : "System"}: ${body}`;
}
