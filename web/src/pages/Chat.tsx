import {
  useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent,
} from "react";
import {
  Archive, ArchiveRestore, ArrowLeft, BellOff, Bell, Check, CheckCheck, ChevronLeft, CornerUpLeft,
  Download, FileText, Forward, Image as ImageIcon, Info, Languages, Lock, Maximize2, MessageSquare,
  MessageSquarePlus, MessagesSquare, Mic, MoreVertical, Paperclip, Phone, Pin, PinOff, Plus,
  RefreshCw, Reply, Search, Send, Star, Trash2, Users, Video, X, Smile, Play, Pause, Square,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useResource } from "../lib/hooks";
import { useChatSocket, type ChatEvent, type RealtimeStatus } from "../lib/chatSocket";
import { useCallController, CallOverlay } from "../components/CallOverlay";
import { useI18n } from "../lib/i18n";
import { fmtBytes, fmtDateTime, fmtTime, humanize, initials, timeAgo } from "../lib/format";
import type {
  ChatAttachment, ChatContact, ChatMessage, ChatSearchHit, Conversation, Farm,
} from "../lib/types";
import {
  Badge, Button, ConfirmDialog, EmptyState, ErrorState, Field, IconButton, InlineAlert, Input,
  LoadingBlock, Modal, Select, Textarea, useToast,
} from "../components/ui";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🙏", "✅", "🔥", "👀", "🌱", "🚜", "💧"];
const MAX_UPLOAD = 10 * 1024 * 1024;
const MAX_CHARS = 4000;
const avatarPalette = ["#0f766e", "#15803d", "#1d4ed8", "#7c3aed", "#b45309", "#be123c", "#0369a1", "#4d7c0f"];

function colorFor(id: number | string | null | undefined): string {
  let h = 0;
  for (const ch of String(id ?? "tf")) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  return avatarPalette[h % avatarPalette.length];
}

function convTitle(c: Conversation | null | undefined): string {
  if (!c) return "";
  return c.title || c.name || (c.type === "direct" ? "Direct message" : `${humanize(c.type)} conversation`);
}

function mkClientId(prefix = "c"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const today = new Date();
  const yest = new Date(); yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() !== today.getFullYear() ? "numeric" : undefined });
}

/* ------------------------------------------------------------------ */
/* Avatar                                                              */
/* ------------------------------------------------------------------ */
function PersonAvatar({
  name, id, size = "md", online = false, group = false, color,
}: { name: string; id?: number | string | null; size?: "sm" | "md" | "lg" | "xl"; online?: boolean; group?: boolean; color?: string | null }) {
  return (
    <span
      className={`wa-avatar wa-avatar-${size}${group ? " is-group" : ""}`}
      style={{ background: color || (group ? undefined : colorFor(id ?? name)) }}
      aria-hidden="true"
    >
      {group ? <Users size={size === "sm" ? 14 : size === "md" ? 18 : 24} /> : initials(name)}
      {online && <span className="wa-online-dot" />}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Attachments                                                         */
/* ------------------------------------------------------------------ */
function MediaAttachment({ att }: { att: ChatAttachment }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let obj: string | null = null;
    setUrl(null);
    setError(false);
    (async () => {
      try {
        const blob = await api.fetchAttachmentBlob(att.id);
        if (cancelled) return;
        obj = URL.createObjectURL(blob);
        setUrl(obj);
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
      if (obj) URL.revokeObjectURL(obj);
    };
  }, [att.id]);

  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent | globalThis.KeyboardEvent) => { if (e.key === "Escape") setPreview(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview]);

  const duration = att.duration_ms ? `${Math.floor(att.duration_ms / 60000)}:${Math.floor((att.duration_ms % 60000) / 1000).toString().padStart(2, "0")}` : null;
  const title = `${att.filename} · ${fmtBytes(att.size_bytes)}${att.scan_status === "unscanned" ? ` · ${t("chat.scanNote")}` : ""}`;

  if (error) {
    return (
      <div className="wa-att wa-att-error" role="status">
        <FileText size={16} aria-hidden="true" />
        <span>{att.filename}</span>
        <small>{t("chat.searchResults")}: unavailable</small>
      </div>
    );
  }
  if (!url) {
    return <div className="wa-att wa-att-loading" aria-busy="true"><span className="wa-skeleton" /><small>{att.filename}</small></div>;
  }
  if (att.kind === "image") {
    return (
      <div className="wa-att wa-att-image">
        <button type="button" className="wa-image-btn" onClick={() => setPreview(true)} aria-label={`${t("chat.imagePreview")}: ${att.filename}`} title={title}>
          <img src={url} alt={att.filename} loading="lazy" />
          <span className="wa-image-expand" aria-hidden="true"><Maximize2 size={14} /></span>
        </button>
        {preview && (
          <div className="wa-lightbox" role="dialog" aria-modal="true" aria-label={`${t("chat.imagePreview")}: ${att.filename}`} onClick={() => setPreview(false)}>
            <button type="button" className="wa-lightbox-close" onClick={() => setPreview(false)} aria-label={t("common.close")}><X size={20} /></button>
            <img src={url} alt={att.filename} onClick={(e) => e.stopPropagation()} />
            <a href={url} download={att.filename} className="wa-lightbox-download" onClick={(e) => e.stopPropagation()}><Download size={15} /> {t("chat.download")}</a>
          </div>
        )}
      </div>
    );
  }
  if (att.kind === "voice") {
    return (
      <div className="wa-att wa-att-voice" title={title}>
        <span className="wa-voice-icon" aria-hidden="true"><Mic size={16} /></span>
        <audio controls preload="metadata" src={url} className="wa-audio" aria-label={`${t("chat.voiceNote")}: ${att.filename}`} />
        {duration && <span className="wa-voice-duration">{duration}</span>}
      </div>
    );
  }
  if (att.kind === "video") {
    return (
      <div className="wa-att wa-att-video" title={title}>
        <video controls preload="metadata" src={url} className="wa-video" aria-label={att.filename} />
        <span className="wa-att-caption"><Video size={12} aria-hidden="true" /> {att.filename} · {fmtBytes(att.size_bytes)}</span>
      </div>
    );
  }
  return (
    <a className="wa-att wa-att-file" href={url} download={att.filename} title={title}>
      <span className="wa-file-icon" aria-hidden="true"><FileText size={20} /></span>
      <span className="wa-file-copy">
        <strong>{att.filename}</strong>
        <small>{fmtBytes(att.size_bytes)} · {att.mime}</small>
      </span>
      <Download size={16} aria-hidden="true" />
    </a>
  );
}

/* ------------------------------------------------------------------ */
/* Message bubble                                                      */
/* ------------------------------------------------------------------ */
type BubbleActions = {
  canUse: boolean;
  canModerate: boolean;
  meId: number | null;
  onReply: (m: ChatMessage) => void;
  onEdit: (m: ChatMessage) => void;
  onDelete: (m: ChatMessage) => void;
  onReact: (m: ChatMessage, emoji: string) => void;
  onStar: (m: ChatMessage) => void;
  onPin: (m: ChatMessage) => void;
  onForward: (m: ChatMessage) => void;
};

const MessageBubble = function MessageBubble({
  m, own, showSender, showAvatar, group, onlineUsers, actions, highlighted,
}: {
  m: ChatMessage; own: boolean; showSender: boolean; showAvatar: boolean; group: boolean;
  onlineUsers: Set<number>; actions: BubbleActions; highlighted?: boolean;
}) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const deleted = Boolean(m.deleted || m.deleted_at || m.body === "[deleted]");
  const attachments = m.attachments || [];
  const reactions = m.reactions || [];
  const readBy = m.read_by || [];
  const pending = m.id < 0;
  const canEdit = actions.canUse && own && !deleted && m.kind === "text" && !pending && attachments.length === 0;
  const canDelete = actions.canUse && !pending && (own || actions.canModerate) && !deleted;
  const canReact = actions.canUse && !deleted && !pending;
  const readTitle = readBy.length ? readBy.map((r) => r.name).join(", ") : "";

  return (
    <div className={`wa-row${own ? " is-own" : ""}${showSender ? " is-first" : ""}`} data-msg-id={m.id}>
      {!own && (
        <span className={`wa-row-avatar${showAvatar ? "" : " is-spacer"}`}>
          {showAvatar && <PersonAvatar name={m.sender_name || "Member"} id={m.sender_user_id} size="sm" online={Boolean(m.sender_user_id && onlineUsers.has(m.sender_user_id))} />}
        </span>
      )}
      <div className={`wa-bubble${own ? " is-own" : ""}${deleted ? " is-deleted" : ""}${highlighted ? " is-highlighted" : ""}`}>
        {!own && group && showSender && <span className="wa-sender">{m.sender_name || "Member"}</span>}
        {m.forwarded_from_id && !deleted && (
          <span className="wa-forwarded"><Forward size={11} aria-hidden="true" /> {t("chat.forwarded")}</span>
        )}
        {m.reply_to && !deleted && (
          <div className="wa-quote">
            <strong>{m.reply_to.sender_name || "Member"}</strong>
            <span>{m.reply_to.deleted || m.reply_to.body === "[deleted]" ? t("chat.deleted") : (m.reply_to.body || (m.reply_to.kind !== "text" ? `[${m.reply_to.kind}]` : ""))}</span>
          </div>
        )}
        {deleted ? (
          <p className="wa-text wa-text-deleted"><Trash2 size={13} aria-hidden="true" /> {t("chat.deleted")}</p>
        ) : (
          <>
            {attachments.map((att) => <MediaAttachment key={att.id} att={att} />)}
            {m.body && <p className="wa-text">{m.body}</p>}
          </>
        )}
        <span className="wa-meta">
          {m.starred && <Star size={11} aria-hidden="true" className="wa-meta-star" />}
          {m.pinned && <Pin size={11} aria-hidden="true" />}
          {m.edited_at && !deleted && <span className="wa-edited">{t("chat.edited")}</span>}
          <time dateTime={m.created_at} title={fmtDateTime(m.created_at)}>{fmtTime(m.created_at)}</time>
          {own && pending && <span className="wa-pending" title="Sending…">•</span>}
          {own && !pending && !deleted && (
            readBy.length > 0
              ? <CheckCheck size={14} className="wa-receipt is-read" aria-label={`Read by ${readTitle}`} />
              : <Check size={14} className="wa-receipt" aria-label="Sent" />
          )}
        </span>

        {reactions.length > 0 && (
          <div className="wa-reactions" aria-label="Reactions">
            {reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                className={`wa-reaction${r.mine ? " is-mine" : ""}`}
                onClick={() => actions.onReact(m, r.emoji)}
                aria-pressed={r.mine}
                aria-label={`${r.emoji} ${r.count}${r.mine ? " — remove your reaction" : " — react"}`}
                disabled={!canReact}
              >
                <span aria-hidden="true">{r.emoji}</span><b>{r.count}</b>
              </button>
            ))}
          </div>
        )}

        {pickerOpen && canReact && (
          <div className="wa-react-picker" role="menu" aria-label="Pick a reaction">
            {QUICK_REACTIONS.map((emo) => (
              <button
                key={emo}
                type="button"
                role="menuitem"
                onClick={() => { actions.onReact(m, emo); setPickerOpen(false); }}
                aria-label={`React ${emo}`}
              >
                {emo}
              </button>
            ))}
          </div>
        )}

        {!pending && !deleted && (
          <div className="wa-actions" role="group" aria-label="Message actions">
            {canReact && (
              <button type="button" onClick={() => setPickerOpen((v) => !v)} aria-label={t("chat.star") + " / " + t("common.reply")} title="React" aria-expanded={pickerOpen}>
                <Smile size={15} />
              </button>
            )}
            {actions.canUse && (
              <button type="button" onClick={() => actions.onReply(m)} aria-label={t("common.reply")} title={t("common.reply")}><Reply size={15} /></button>
            )}
            {canReact && (
              <button type="button" onClick={() => actions.onStar(m)} aria-label={m.starred ? t("chat.unstar") : t("chat.star")} aria-pressed={Boolean(m.starred)} title={m.starred ? t("chat.unstar") : t("chat.star")}>
                <Star size={15} />
              </button>
            )}
            {canReact && (
              <button type="button" onClick={() => actions.onPin(m)} aria-label={m.pinned ? t("chat.unpinMessage") : t("chat.pinMessage")} aria-pressed={Boolean(m.pinned)} title={m.pinned ? t("chat.unpinMessage") : t("chat.pinMessage")}>
                {m.pinned ? <PinOff size={15} /> : <Pin size={15} />}
              </button>
            )}
            {actions.canUse && (
              <button type="button" onClick={() => actions.onForward(m)} aria-label={t("common.forward")} title={t("common.forward")}><Forward size={15} /></button>
            )}
            {canEdit && (
              <button type="button" onClick={() => actions.onEdit(m)} aria-label={t("common.edit")} title={t("common.edit")}><MessageSquarePlus size={15} /></button>
            )}
            {canDelete && (
              <button type="button" className="is-danger" onClick={() => actions.onDelete(m)} aria-label={t("common.delete")} title={t("common.delete")}><Trash2 size={15} /></button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Chat page                                                           */
/* ------------------------------------------------------------------ */
export default function ChatPage() {
  const { me, can } = useAuth();
  const toast = useToast();
  const { t } = useI18n();
  const canUse = can("chat.use");
  const canModerate = Boolean(me && (me.membership_role === "owner" || me.membership_role === "admin"));
  const meId = me?.id ?? null;

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [, setSelectedIdNoop] = useState<number | null>(null);
  void setSelectedIdNoop;
  const selectedIdRef = useRef<number | null>(null);
  selectedIdRef.current = selectedId;
  const meIdRef = useRef<number | null>(meId);
  meIdRef.current = meId;

  const [showArchived, setShowArchived] = useState(false);
  const [convSearch, setConvSearch] = useState("");
  const [convMenuOpen, setConvMenuOpen] = useState(false);
  const convMenuRef = useRef<HTMLDivElement | null>(null);

  const convRes = useResource(() => api.conversations(showArchived ? { archived: true } : undefined), [showArchived], { pollMs: 30000 });
  const convs = convRes.data || [];
  const convResRef = useRef(convRes);
  convResRef.current = convRes;

  const selected = useMemo(() => convs.find((c) => c.id === selectedId) || null, [convs, selectedId]);
  const selectedRef = useRef<Conversation | null>(null);
  selectedRef.current = selected;

  const contactsRes = useResource(() => (canUse ? api.chatContacts() : Promise.resolve([] as ChatContact[])), [canUse], { pollMs: 60000 });
  const contacts = contactsRes.data || [];
  const farmsRes = useResource(() => (can("farm.view") ? api.farms() : Promise.resolve([] as Farm[])), [can]);
  const farms = farmsRes.data || [];

  const messagesRes = useResource(
    () => (selectedId ? api.messages(selectedId, { limit: 100 }) : Promise.resolve([] as ChatMessage[])),
    [selectedId],
    { enabled: selectedId !== null, pollMs: 25000 },
  );
  const messages = messagesRes.data || [];
  const messagesSetData = messagesRes.setData;

  /* ---------------------------- socket + calls ---------------------------- */
  const sendRef = useRef<(payload: Record<string, unknown>) => boolean>(() => false);
  const toastFn = useCallback((message: string, tone?: "success" | "error" | "info") => {
    toast.push(message, tone || "info");
  }, [toast]);
  const callController = useCallController({
    meId,
    send: (payload) => sendRef.current(payload),
    toast: toastFn,
  });
  const callRef = useRef(callController);
  callRef.current = callController;

  const [onlineUsers, setOnlineUsers] = useState<Set<number>>(new Set());
  const [typers, setTypers] = useState<Array<{ user_id: number; name: string; at: number }>>([]);
  const [pinned, setPinned] = useState<ChatMessage[]>([]);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const lastMarkedRef = useRef<string>("");
  const reloadTimerRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const upsertMessage = useCallback((incoming: ChatMessage) => {
    messagesSetData((prev) => {
      const list = prev || [];
      let idx = -1;
      if (incoming.id > 0) idx = list.findIndex((m) => m.id === incoming.id);
      if (idx < 0 && incoming.client_msg_id) idx = list.findIndex((m) => m.client_msg_id && m.client_msg_id === incoming.client_msg_id);
      if (idx >= 0) {
        const next = [...list];
        next[idx] = { ...next[idx], ...incoming };
        return next;
      }
      return [...list, incoming];
    });
  }, [messagesSetData]);

  const patchMessage = useCallback((messageId: number, patch: Partial<ChatMessage>) => {
    messagesSetData((prev) => (prev || []).map((m) => (m.id === messageId ? { ...m, ...patch } : m)));
  }, [messagesSetData]);

  const reloadConvsSoon = useCallback((immediate = false) => {
    if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
    if (immediate) { void convResRef.current.reload(true); return; }
    reloadTimerRef.current = window.setTimeout(() => { void convResRef.current.reload(true); }, 500);
  }, []);

  const loadPins = useCallback(async (conversationId: number | null) => {
    if (!conversationId) { setPinned([]); return; }
    try {
      const rows = await api.conversationPins(conversationId);
      if (selectedIdRef.current === conversationId) setPinned(rows);
    } catch { /* non-critical */ }
  }, []);

  const reloadTyper = useCallback(() => {
    setTypers((prev) => prev.filter((x) => Date.now() - x.at < 4500));
  }, []);
  useEffect(() => {
    const id = window.setInterval(reloadTyper, 1500);
    return () => window.clearInterval(id);
  }, [reloadTyper]);

  const onChatEvent = useCallback((evt: ChatEvent) => {
    const d = evt.data || {};
    const activeId = selectedIdRef.current;
    const myId = meIdRef.current;
    if (evt.type === "ready") {
      setOnlineUsers(new Set<number>((d.online || []).map((x: unknown) => Number(x))));
      return;
    }
    if (evt.type === "presence") {
      const uid = Number(d.user_id);
      if (uid) {
        setOnlineUsers((prev) => {
          const next = new Set(prev);
          if (d.online) next.add(uid); else next.delete(uid);
          return next;
        });
      }
      return;
    }
    if (evt.type === "typing") {
      if (Number(d.conversation_id) !== activeId || Number(d.user_id) === myId) return;
      const uid = Number(d.user_id);
      if (d.typing) {
        setTypers((prev) => {
          const rest = prev.filter((x) => x.user_id !== uid);
          return [...rest, { user_id: uid, name: d.name || "Member", at: Date.now() }];
        });
      } else {
        setTypers((prev) => prev.filter((x) => x.user_id !== uid));
      }
      return;
    }
    if (evt.type === "message.created") {
      const msg = d as unknown as ChatMessage;
      if (Number(msg.conversation_id) === activeId) {
        upsertMessage(msg);
        setTypers((prev) => prev.filter((x) => x.user_id !== msg.sender_user_id));
        if (msg.sender_user_id && msg.sender_user_id !== myId) {
          void api.markConversationRead(msg.conversation_id, msg.id).catch(() => undefined);
          convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === msg.conversation_id ? { ...c, unread: 0 } : c)) : prev);
        }
      }
      reloadConvsSoon();
      return;
    }
    if (evt.type === "message.updated") {
      const msg = d as unknown as ChatMessage;
      if (Number(msg.conversation_id) === activeId) upsertMessage(msg);
      if (Number(msg.conversation_id) === activeId) void loadPins(activeId);
      reloadConvsSoon();
      return;
    }
    if (evt.type === "message.reaction") {
      if (Number(d.conversation_id) === activeId && Array.isArray(d.reactions)) {
        patchMessage(Number(d.message_id), { reactions: d.reactions });
      }
      return;
    }
    if (evt.type === "message.pin") {
      if (Number(d.conversation_id) === activeId) {
        patchMessage(Number(d.message_id), { pinned: Boolean(d.pinned) });
        void loadPins(activeId);
      }
      return;
    }
    if (evt.type === "read.updated") {
      if (Number(d.conversation_id) === activeId && Number(d.user_id) !== myId) {
        void messagesResReloadRef.current(true);
      }
      return;
    }
    if (evt.type === "conversation.created" || evt.type === "conversation.updated" || evt.type === "conversation.state") {
      reloadConvsSoon();
      return;
    }
    if (evt.type.startsWith("call.")) {
      callRef.current.handleEvent(evt.type, d);
    }
  }, [loadPins, patchMessage, reloadConvsSoon, upsertMessage]);

  const messagesResReloadRef = useRef(messagesRes.reload);
  messagesResReloadRef.current = messagesRes.reload;

  const { status: rtStatus, send } = useChatSocket(onChatEvent);
  sendRef.current = send;
  const rtTone: "green" | "amber" | "neutral" = rtStatus === "live" ? "green" : rtStatus === "offline" ? "neutral" : "amber";

  /* ---------------------------- effects ---------------------------- */
  // On narrow screens start on the conversation list (WhatsApp single-pane pattern);
  // auto-opening the first conversation would make the list unreachable via Back.
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 900px)");
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    if (!narrow && selectedId === null && convs.length > 0) setSelectedId(convs[0].id);
  }, [convs, selectedId, narrow]);

  useEffect(() => {
    if (selectedId && !convs.some((c) => c.id === selectedId) && !convRes.loading) {
      // Selected chat moved out of the current filter (for example archived).
      if (convRes.data) setSelectedId(null);
    }
  }, [convs, selectedId, convRes.loading, convRes.data]);

  useEffect(() => {
    stickToBottomRef.current = true;
    setTypers([]);
    setPinned([]);
    setReplyTo(null);
    setEditTarget(null);
    setEditDraft("");
    setDraft("");
    setConvMenuOpen(false);
    setChatSearchOpen(false);
    setChatSearchResults([]);
    setChatSearchQ("");
    setHighlightId(null);
    if (selectedId) {
      void loadPins(selectedId);
      convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === selectedId ? { ...c, unread: 0 } : c)) : prev);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Mark read once per conversation / latest message.
  useEffect(() => {
    if (!selectedId || messagesRes.loading) return;
    const lastId = messages.length ? messages[messages.length - 1].id : null;
    if (lastId !== null && lastId < 0) return;
    const key = `${selectedId}:${lastId ?? 0}`;
    if (lastMarkedRef.current === key) return;
    lastMarkedRef.current = key;
    api.markConversationRead(selectedId, lastId ?? undefined).then(() => {
      convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === selectedId ? { ...c, unread: 0 } : c)) : prev);
    }).catch(() => { /* non-critical */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, messages.length, messagesRes.loading]);

  // Keep pinned list fresh when the message list reloads.
  useEffect(() => {
    if (selectedId && pinned.length > 0) {
      setPinned((prev) => prev.map((p) => messages.find((m) => m.id === p.id) || p));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickToBottomRef.current || messages.some((m) => m.id < 0)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, selectedId, typers.length]);

  // Reset highlight after animation
  useEffect(() => {
    if (highlightId === null) return;
    const id = window.setTimeout(() => setHighlightId(null), 2400);
    return () => window.clearTimeout(id);
  }, [highlightId]);

  // Close conversation menu on outside click / Escape
  useEffect(() => {
    if (!convMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (convMenuRef.current && !convMenuRef.current.contains(e.target as Node)) setConvMenuOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setConvMenuOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [convMenuOpen]);

  // Cleanup recording + timers on unmount
  useEffect(() => () => {
    if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
    if (typingStopRef.current) window.clearTimeout(typingStopRef.current);
    if (recTimerRef.current) window.clearInterval(recTimerRef.current);
    try { recRef.current?.stop(); } catch { /* ignore */ }
    recStreamRef.current?.getTracks().forEach((tr) => tr.stop());
  }, []);

  /* ---------------------------- composer state ---------------------------- */
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editTarget, setEditTarget] = useState<ChatMessage | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatMessage | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [recActive, setRecActive] = useState(false);
  const [recMs, setRecMs] = useState(0);
  const recRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recStreamRef = useRef<MediaStream | null>(null);
  const recStartRef = useRef(0);
  const recCancelRef = useRef(false);
  const recTimerRef = useRef<number | null>(null);
  const recMimeRef = useRef("audio/webm");

  const typingStopRef = useRef<number | null>(null);
  const lastTypingRef = useRef(0);

  const sendTyping = useCallback((isTyping: boolean) => {
    const cid = selectedIdRef.current;
    if (!cid || !canUse) return;
    send({ type: "typing", conversation_id: cid, typing: isTyping });
  }, [canUse, send]);

  const notifyTyping = useCallback(() => {
    if (!canUse || !selectedIdRef.current) return;
    const now = Date.now();
    if (now - lastTypingRef.current > 1500) {
      lastTypingRef.current = now;
      sendTyping(true);
      void api; // no-op reference kept for clarity
    }
    if (typingStopRef.current) window.clearTimeout(typingStopRef.current);
    typingStopRef.current = window.setTimeout(() => { lastTypingRef.current = 0; sendTyping(false); }, 2600);
  }, [canUse, sendTyping]);

  /* ---------------------------- selection ---------------------------- */
  const selectConversation = useCallback((id: number | null) => {
    setSelectedId(id);
    setConvSearch("");
    if (id) {
      convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === id ? { ...c, unread: 0 } : c)) : prev);
    }
  }, []);

  /* ---------------------------- sending ---------------------------- */
  const sendText = useCallback(async () => {
    const cid = selectedIdRef.current;
    const myId = meIdRef.current;
    const text = draft.trim();
    if (!cid || !canUse || sendBusy || !text || myId === null) return;
    if (text.length > MAX_CHARS) { setSendError(`Message exceeds ${MAX_CHARS} characters`); return; }
    const clientId = mkClientId();
    const reply = replyTo;
    const optimistic: ChatMessage = {
      id: -Date.now(),
      conversation_id: cid,
      sender_user_id: myId,
      sender_name: me?.name || "You",
      body: text,
      kind: "text",
      reply_to_id: reply?.id ?? null,
      reply_to: reply ? { id: reply.id, sender_user_id: reply.sender_user_id, sender_name: ownLabel(reply, myId), body: reply.deleted ? "[deleted]" : reply.body.slice(0, 160), kind: reply.kind, deleted: Boolean(reply.deleted) } : null,
      created_at: new Date().toISOString(),
      client_msg_id: clientId,
      reactions: [], attachments: [], read_by: [], starred: false, pinned: false,
    };
    setSendError(null);
    setDraft("");
    setReplyTo(null);
    setSendBusy(true);
    stickToBottomRef.current = true;
    upsertMessage(optimistic);
    if (typingStopRef.current) window.clearTimeout(typingStopRef.current);
    lastTypingRef.current = 0;
    sendTyping(false);
    try {
      const real = await api.sendMessage(cid, { body: text, client_msg_id: clientId, ...(reply ? { reply_to_id: reply.id } : {}) });
      upsertMessage(real);
      reloadConvsSoon(true);
    } catch (err) {
      // Remove the optimistic bubble, restore the draft and show the error inline.
      messagesSetData((prev) => (prev || []).filter((m) => m.client_msg_id !== clientId));
      setDraft(text);
      if (reply) setReplyTo(reply);
      setSendError(err instanceof Error ? err.message : "Message could not be sent");
    } finally {
      setSendBusy(false);
      window.setTimeout(() => composerRef.current?.focus(), 0);
    }
  }, [canUse, draft, me?.name, messagesSetData, reloadConvsSoon, replyTo, sendBusy, sendTyping, upsertMessage]);

  const saveEdit = useCallback(async () => {
    const cid = selectedIdRef.current;
    const target = editTarget;
    const text = editDraft.trim();
    if (!cid || !target || !text) return;
    setSendBusy(true);
    setSendError(null);
    try {
      const updated = await api.editMessage(cid, target.id, text);
      upsertMessage(updated);
      setEditTarget(null);
      setEditDraft("");
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not edit message");
    } finally {
      setSendBusy(false);
    }
  }, [editDraft, editTarget, upsertMessage]);

  const submitComposer = async (e?: FormEvent) => {
    e?.preventDefault();
    if (editTarget) { await saveEdit(); return; }
    await sendText();
  };

  const uploadFile = async (file: File) => {
    const cid = selectedIdRef.current;
    if (!cid || !canUse || uploadBusy) return;
    if (file.size > MAX_UPLOAD) {
      toast.push(`File exceeds the ${Math.round(MAX_UPLOAD / (1024 * 1024))} MB upload limit`, "error");
      return;
    }
    if (file.size === 0) { toast.push("File is empty", "error"); return; }
    const kind: "image" | "video" | "file" = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : "file";
    const caption = draft.trim();
    const reply = replyTo;
    setUploadBusy(true);
    setSendError(null);
    try {
      const msg = await api.uploadAttachment(cid, file, {
        filename: file.name, kind, caption: caption || undefined, replyToId: reply?.id,
        clientMsgId: mkClientId("f"), contentType: file.type || undefined,
      });
      upsertMessage(msg);
      setDraft("");
      setReplyTo(null);
      reloadConvsSoon(true);
      toast.push(`${kind === "image" ? "Image" : kind === "video" ? "Video" : "File"} sent`, "success");
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const onFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void uploadFile(file);
  };

  const startRecording = async () => {
    const cid = selectedIdRef.current;
    if (!cid || !canUse || recActive || uploadBusy) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.push(t("chat.voiceUnsupported"), "error");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => {
        try { return MediaRecorder.isTypeSupported(m); } catch { return false; }
      }) || "";
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      recRef.current = rec;
      recChunksRef.current = [];
      recStreamRef.current = stream;
      recCancelRef.current = false;
      recMimeRef.current = rec.mimeType || mime || "audio/webm";
      recStartRef.current = Date.now();
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) recChunksRef.current.push(ev.data); };
      rec.onstop = () => {
        const wasCancelled = recCancelRef.current;
        const duration = Math.max(200, Date.now() - recStartRef.current);
        const type = recMimeRef.current;
        const chunks = recChunksRef.current;
        stream.getTracks().forEach((tr) => tr.stop());
        recStreamRef.current = null;
        recRef.current = null;
        setRecActive(false);
        setRecMs(0);
        if (wasCancelled || !chunks.length) return;
        const blob = new Blob(chunks, { type });
        void sendVoice(blob, duration, type);
      };
      rec.start(250);
      setRecActive(true);
      setRecMs(0);
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      recTimerRef.current = window.setInterval(() => setRecMs(Date.now() - recStartRef.current), 200);
    } catch {
      recStreamRef.current?.getTracks().forEach((tr) => tr.stop());
      toast.push(t("chat.recordingError"), "error");
    }
  };

  const stopRecording = (cancel: boolean) => {
    recCancelRef.current = cancel;
    if (recTimerRef.current) { window.clearInterval(recTimerRef.current); recTimerRef.current = null; }
    try {
      if (recRef.current && recRef.current.state !== "inactive") recRef.current.stop();
      else { setRecActive(false); setRecMs(0); }
    } catch { setRecActive(false); setRecMs(0); }
  };

  const sendVoice = async (blob: Blob, durationMs: number, mime: string) => {
    const cid = selectedIdRef.current;
    if (!cid) return;
    if (blob.size > MAX_UPLOAD) { toast.push("Voice note is too large", "error"); return; }
    const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
    const reply = replyTo;
    setUploadBusy(true);
    setSendError(null);
    try {
      const msg = await api.uploadAttachment(cid, blob, {
        filename: `voice-${Date.now()}.${ext}`, kind: "voice", durationMs,
        replyToId: reply?.id, clientMsgId: mkClientId("v"), contentType: mime,
      });
      upsertMessage(msg);
      setReplyTo(null);
      reloadConvsSoon(true);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Voice note could not be sent");
    } finally {
      setUploadBusy(false);
    }
  };

  /* ---------------------------- message actions ---------------------------- */
  const handleReact = useCallback(async (m: ChatMessage, emoji: string) => {
    const cid = selectedIdRef.current;
    if (!cid || m.id < 0) return;
    try {
      const res = await api.toggleReaction(cid, m.id, emoji);
      patchMessage(m.id, { reactions: res.reactions });
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Reaction failed", "error");
    }
  }, [patchMessage, toast]);

  const handleStar = useCallback(async (m: ChatMessage) => {
    const cid = selectedIdRef.current;
    if (!cid) return;
    try {
      const res = await api.toggleStar(cid, m.id);
      patchMessage(m.id, { starred: res.starred });
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not update star", "error");
    }
  }, [patchMessage, toast]);

  const handlePin = useCallback(async (m: ChatMessage) => {
    const cid = selectedIdRef.current;
    if (!cid) return;
    try {
      const res = await api.togglePin(cid, m.id);
      patchMessage(m.id, { pinned: res.pinned });
      void loadPins(cid);
      if (res.pinned) toast.push(t("chat.pinMessage"), "success");
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not update pin", "error");
    }
  }, [loadPins, patchMessage, t, toast]);

  const startEdit = useCallback((m: ChatMessage) => {
    setReplyTo(null);
    setEditTarget(m);
    setEditDraft(m.body);
    setSendError(null);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }, []);

  const doDelete = async () => {
    const cid = selectedIdRef.current;
    if (!cid || !deleteTarget || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const res = await api.deleteMessage(cid, deleteTarget.id);
      if (res.message) upsertMessage(res.message);
      toast.push("Message deleted", "success");
      setDeleteTarget(null);
      void loadPins(cid);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not delete message", "error");
    } finally {
      setDeleteBusy(false);
    }
  };

  const bubbleActions: BubbleActions = useMemo(() => ({
    canUse,
    canModerate,
    meId,
    onReply: (m) => { setEditTarget(null); setEditDraft(""); setReplyTo(m); window.setTimeout(() => composerRef.current?.focus(), 0); },
    onEdit: startEdit,
    onDelete: (m) => setDeleteTarget(m),
    onReact: (m, emoji) => { void handleReact(m, emoji); },
    onStar: (m) => { void handleStar(m); },
    onPin: (m) => { void handlePin(m); },
    onForward: (m) => openForward(m),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [canUse, canModerate, meId, startEdit, handleReact, handleStar, handlePin]);

  /* ---------------------------- forward / search / starred ---------------------------- */
  const [forwardTarget, setForwardTarget] = useState<ChatMessage | null>(null);
  const [forwardIds, setForwardIds] = useState<number[]>([]);
  const [forwardBusy, setForwardBusy] = useState(false);
  const openForward = (m: ChatMessage) => { setForwardTarget(m); setForwardIds([]); };
  const doForward = async () => {
    const cid = selectedIdRef.current;
    if (!cid || !forwardTarget || forwardBusy || forwardIds.length === 0) return;
    setForwardBusy(true);
    try {
      const res = await api.forwardMessage(cid, forwardTarget.id, forwardIds);
      toast.push(t("chat.forwardedTo", { count: res.created.length }), "success");
      setForwardTarget(null);
      reloadConvsSoon(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not forward message", "error");
    } finally {
      setForwardBusy(false);
    }
  };

  const [gSearchOpen, setGSearchOpen] = useState(false);
  const [gSearchQ, setGSearchQ] = useState("");
  const [gSearchResults, setGSearchResults] = useState<ChatSearchHit[]>([]);
  const [gSearchBusy, setGSearchBusy] = useState(false);
  const [gSearchDone, setGSearchDone] = useState(false);
  const runGlobalSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    const q = gSearchQ.trim();
    if (!q) { setGSearchResults([]); setGSearchDone(false); return; }
    setGSearchBusy(true);
    try {
      const rows = await api.searchMessages(q, 30);
      setGSearchResults(rows);
      setGSearchDone(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Search failed", "error");
    } finally { setGSearchBusy(false); }
  };

  const [starredOpen, setStarredOpen] = useState(false);
  const [starredItems, setStarredItems] = useState<ChatSearchHit[]>([]);
  const [starredBusy, setStarredBusy] = useState(false);
  const openStarred = async () => {
    setStarredOpen(true);
    setStarredBusy(true);
    try { setStarredItems(await api.starredMessages()); }
    catch (err) { toast.push(err instanceof Error ? err.message : "Could not load starred messages", "error"); }
    finally { setStarredBusy(false); }
  };

  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQ, setChatSearchQ] = useState("");
  const [chatSearchResults, setChatSearchResults] = useState<ChatMessage[]>([]);
  const [chatSearchBusy, setChatSearchBusy] = useState(false);
  const [chatSearchDone, setChatSearchDone] = useState(false);
  const runChatSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    const cid = selectedIdRef.current;
    const q = chatSearchQ.trim();
    if (!cid || !q) { setChatSearchResults([]); setChatSearchDone(false); return; }
    setChatSearchBusy(true);
    try {
      const rows = await api.messages(cid, { q, limit: 40 });
      setChatSearchResults(rows);
      setChatSearchDone(true);
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Search failed", "error");
    } finally { setChatSearchBusy(false); }
  };
  const jumpToMessage = (m: ChatMessage) => {
    setChatSearchOpen(false);
    setHighlightId(m.id);
    const exists = (messagesRes.data || []).some((x) => x.id === m.id);
    if (!exists) {
      // Message is older than the loaded window; reload latest and show a hint if still absent.
      void messagesRes.reload(true).then(() => {
        window.setTimeout(() => {
          const el = document.querySelector(`[data-msg-id="${m.id}"]`);
          if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
          else toast.push("Older message — load earlier history to view it in context", "info");
        }, 120);
      });
      return;
    }
    window.setTimeout(() => {
      document.querySelector(`[data-msg-id="${m.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  };

  /* ---------------------------- conversation state / management ---------------------------- */
  const toggleState = async (patch: { muted?: boolean; pinned?: boolean; archived?: boolean }) => {
    const cid = selectedIdRef.current;
    if (!cid) return;
    setConvMenuOpen(false);
    try {
      const updated = await api.setConversationState(cid, patch);
      if (patch.archived !== undefined) {
        toast.push(updated.archived ? t("chat.archive") : t("chat.unarchive"), "success");
        convResRef.current.setData((prev) => {
          const list = (prev || []).filter((c) => c.id !== cid);
          return showArchived === Boolean(updated.archived) ? [...list, updated] : list;
        });
        if (Boolean(updated.archived) !== showArchived) setSelectedId(null);
        void convResRef.current.reload(true);
      } else {
        convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === cid ? { ...c, ...updated } : c)) : prev);
      }
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not update conversation", "error");
    }
  };

  const [editConvOpen, setEditConvOpen] = useState(false);
  const [editConvName, setEditConvName] = useState("");
  const [editConvDesc, setEditConvDesc] = useState("");
  const [editConvBusy, setEditConvBusy] = useState(false);
  const openEditConv = () => {
    if (!selected) return;
    setEditConvName(selected.name || "");
    setEditConvDesc(selected.description || "");
    setConvMenuOpen(false);
    setEditConvOpen(true);
  };
  const saveConversation = async (e?: FormEvent) => {
    e?.preventDefault();
    const cid = selectedIdRef.current;
    if (!cid || editConvBusy) return;
    if (selected && selected.type !== "direct" && editConvName.trim().length < 1) {
      toast.push(t("chat.convName"), "error");
      return;
    }
    setEditConvBusy(true);
    try {
      const updated = await api.updateConversation(cid, {
        ...(selected?.type !== "direct" ? { name: editConvName.trim() } : {}),
        description: editConvDesc.trim(),
      });
      convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === cid ? { ...c, ...updated } : c)) : prev);
      setEditConvOpen(false);
      toast.push("Conversation updated", "success");
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not update conversation", "error");
    } finally { setEditConvBusy(false); }
  };

  const [partOpen, setPartOpen] = useState(false);
  const [partBusy, setPartBusy] = useState(false);
  const [addUserId, setAddUserId] = useState("");
  const openParticipants = () => { setConvMenuOpen(false); setAddUserId(""); setPartOpen(true); };
  const addableContacts = useMemo(() => {
    const existing = new Set((selected?.participants || []).map((p) => p.user_id));
    return contacts.filter((c) => !existing.has(c.user_id));
  }, [contacts, selected]);
  const doAddParticipant = async () => {
    const cid = selectedIdRef.current;
    if (!cid || !addUserId || partBusy) return;
    setPartBusy(true);
    try {
      const updated = await api.addParticipant(cid, Number(addUserId));
      convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === cid ? { ...c, ...updated } : c)) : prev);
      setAddUserId("");
      toast.push("Participant added", "success");
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not add participant", "error");
    } finally { setPartBusy(false); }
  };
  const doRemoveParticipant = async (userId: number) => {
    const cid = selectedIdRef.current;
    if (!cid || partBusy) return;
    setPartBusy(true);
    try {
      await api.removeParticipant(cid, userId);
      if (userId === meId) {
        setPartOpen(false);
        setSelectedId(null);
        convResRef.current.setData((prev) => (prev || []).filter((c) => c.id !== cid));
        toast.push("You left the conversation", "success");
      } else {
        const updated = selected ? await api.conversation(cid).catch(() => null) : null;
        if (updated) convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === cid ? { ...c, ...updated } : c)) : prev);
        convResRef.current.setData((prev) => prev ? prev.map((c) => (c.id === cid ? { ...c, participants: c.participants.filter((p) => p.user_id !== userId), member_count: Math.max(0, c.member_count - 1) } : c)) : prev);
        toast.push("Participant removed", "success");
      }
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Could not remove participant", "error");
    } finally { setPartBusy(false); }
  };

  /* ---------------------------- new conversation ---------------------------- */
  const [newOpen, setNewOpen] = useState(false);
  const [convType, setConvType] = useState<"direct" | "group" | "farm">("direct");
  const [convName, setConvName] = useState("");
  const [convDesc, setConvDesc] = useState("");
  const [participants, setParticipants] = useState<number[]>([]);
  const [convFarmId, setConvFarmId] = useState("");
  const [newError, setNewError] = useState<string | null>(null);
  const [newBusy, setNewBusy] = useState(false);

  const others = useMemo(() => contacts.filter((c) => c.user_id !== meId), [contacts, meId]);
  const openNew = () => {
    setConvType("direct"); setConvName(""); setConvDesc(""); setParticipants([]); setConvFarmId("");
    setNewError(null); setNewOpen(true);
  };
  const toggleParticipant = (uid: number) => {
    setParticipants((prev) => {
      if (convType === "direct") return prev.includes(uid) ? [] : [uid];
      return prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid];
    });
  };
  const createConversation = async (e?: FormEvent) => {
    e?.preventDefault();
    if (newBusy) return;
    setNewError(null);
    if (convType === "direct" && participants.length !== 1) { setNewError("Select exactly one teammate for a direct conversation."); return; }
    if (convType !== "direct" && participants.length === 0) { setNewError("Select at least one teammate."); return; }
    if (convType !== "direct" && convName.trim().length < 1) { setNewError("Give the conversation a name."); return; }
    setNewBusy(true);
    try {
      const created = await api.createConversation({
        type: convType,
        ...(convName.trim() ? { name: convName.trim() } : {}),
        ...(convDesc.trim() ? { description: convDesc.trim() } : {}),
        ...(convType === "farm" && convFarmId ? { farm_id: Number(convFarmId) } : {}),
        participant_user_ids: participants,
      });
      toast.push("Conversation started", "success");
      setNewOpen(false);
      await convRes.reload(true);
      setSelectedId(created.id);
    } catch (err) {
      setNewError(err instanceof Error ? err.message : "Could not start conversation");
    } finally { setNewBusy(false); }
  };

  /* ---------------------------- derived ---------------------------- */
  const filteredConvs = useMemo(() => {
    const needle = convSearch.trim().toLowerCase();
    if (!needle) return convs;
    return convs.filter((c) => {
      const hay = [convTitle(c), c.description || "", ...(c.participants || []).map((p) => p.name)].join(" ").toLowerCase();
      return hay.includes(needle);
    });
  }, [convs, convSearch]);

  const msgById = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const selectedOnline = selected?.participants.filter((p) => onlineUsers.has(p.user_id) || p.online).length || 0;
  const peerIds = selected?.participants.filter((p) => p.user_id !== meId) || [];
  const lead = peerIds[0] || null;
  const canCall = canUse && Boolean(selected) && selected!.member_count >= 2 && selected!.member_count <= 4 && !callController.call && !callController.incoming;
  const typingNames = typers.map((x) => x.name).filter(Boolean);
  const recordingLabel = `${Math.floor(recMs / 60000)}:${Math.floor((recMs % 60000) / 1000).toString().padStart(2, "0")}`;
  const showList = selectedId === null;
  const showChat = selectedId !== null;

  return (
    <div className="page-stack wa-page">
      <div className="wa-head">
        <div>
          <p className="eyebrow">{t("chat.eyebrow")}</p>
          <h1 className="wa-page-title">{t("chat.title")}</h1>
          <p className="wa-page-sub">{t("chat.subtitle")}</p>
        </div>
        <div className="wa-head-actions">
          <button type="button" className="wa-head-btn" onClick={() => setGSearchOpen(true)} aria-label={t("chat.searchMessages")}>
            <Search size={16} aria-hidden="true" /><span>{t("common.search")}</span>
          </button>
          <button type="button" className="wa-head-btn" onClick={() => void openStarred()} aria-label={t("chat.starredMessages")}>
            <Star size={16} aria-hidden="true" /><span>{t("chat.starredMessages")}</span>
          </button>
          <button type="button" className="wa-head-btn" onClick={() => { void convRes.reload(true); if (selectedId) void messagesRes.reload(true); }} aria-label={t("common.refresh")}>
            <RefreshCw size={16} aria-hidden="true" className={convRes.loading ? "spin" : ""} />
          </button>
          {canUse && (
            <Button variant="primary" icon={<MessageSquarePlus size={15} />} onClick={openNew}>{t("chat.newChat")}</Button>
          )}
        </div>
      </div>

      {!canUse && (
        <InlineAlert tone="info" title={t("chat.readonlyBanner")}>{t("chat.readonly")}</InlineAlert>
      )}

      <div className={`wa-shell${showChat ? " has-chat" : ""}`}>
        {/* ---------------- conversation list ---------------- */}
        <aside className={`wa-sidebar${showList ? " is-active" : ""}`} aria-label={t("chat.title")}>
          <div className="wa-sidebar-top">
            <div className="wa-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={convSearch}
                onChange={(e) => setConvSearch(e.target.value)}
                placeholder={t("chat.searchConversations")}
                aria-label={t("chat.searchConversations")}
              />
              {convSearch && <button type="button" onClick={() => setConvSearch("")} aria-label={t("common.close")}><X size={14} /></button>}
            </div>
            <div className="wa-filters" role="tablist" aria-label="Conversation filter">
              <button type="button" role="tab" aria-selected={!showArchived} className={!showArchived ? "is-active" : ""} onClick={() => { setShowArchived(false); setSelectedId(null); }}>
                {t("chat.allChats")}
              </button>
              <button type="button" role="tab" aria-selected={showArchived} className={showArchived ? "is-active" : ""} onClick={() => { setShowArchived(true); setSelectedId(null); }}>
                {t("chat.archived")}
              </button>
            </div>
          </div>

          <div className="wa-conv-list" role="list">
            {convRes.loading && !convRes.data ? (
              <div className="wa-conv-skeletons" aria-busy="true">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="wa-conv-skeleton">
                    <span className="wa-skeleton is-avatar" />
                    <div><span className="wa-skeleton is-line w70" /><span className="wa-skeleton is-line w45" /></div>
                  </div>
                ))}
              </div>
            ) : convRes.error && !convRes.data ? (
              <ErrorState message={convRes.error} onRetry={() => void convRes.reload()} />
            ) : filteredConvs.length === 0 ? (
              <div className="wa-side-empty">
                <EmptyState
                  compact
                  icon={<MessagesSquare size={24} />}
                  title={convSearch ? t("chat.noResults") : t("chat.noConversations")}
                  description={convSearch ? undefined : t("chat.noConversationsBody")}
                  action={!convSearch && canUse ? <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openNew}>{t("chat.newChat")}</Button> : undefined}
                />
              </div>
            ) : (
              filteredConvs.map((c) => {
                const isDirect = c.type === "direct";
                const other = isDirect ? c.participants.find((p) => p.user_id !== meId) : null;
                const title = isDirect ? (other?.name || c.title || "Direct message") : convTitle(c);
                const online = isDirect && other ? onlineUsers.has(other.user_id) || other.online : false;
                const last = c.last_message;
                const preview = last
                  ? `${last.sender_user_id === meId ? `${t("common.you")}: ` : (!isDirect ? `${last.sender_name}: ` : "")}${last.deleted ? t("chat.deleted") : last.kind !== "text" && !last.body ? `[${last.kind}]` : last.body}`
                  : c.description || (isDirect ? t("chat.direct") : t("chat.group"));
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="listitem"
                    className={`wa-conv${selectedId === c.id ? " is-active" : ""}${c.pinned ? " is-pinned" : ""}`}
                    onClick={() => selectConversation(c.id)}
                    aria-current={selectedId === c.id ? "true" : undefined}
                  >
                    <PersonAvatar name={title} id={other?.user_id ?? c.id} size="md" online={online} group={!isDirect} color={isDirect ? undefined : c.avatar_color} />
                    <span className="wa-conv-copy">
                      <span className="wa-conv-top">
                        <strong>{title}</strong>
                        <time className="wa-conv-time">{last ? timeAgo(last.created_at) : timeAgo(c.created_at)}</time>
                      </span>
                      <span className="wa-conv-bottom">
                        <span className="wa-conv-preview">
                          {last && last.sender_user_id === meId && <CheckCheck size={14} aria-hidden="true" />}
                          {last && last.kind === "image" && <ImageIcon size={13} aria-hidden="true" />}
                          {last && last.kind === "voice" && <Mic size={13} aria-hidden="true" />}
                          {preview}
                        </span>
                        <span className="wa-conv-badges">
                          {c.muted && <BellOff size={13} aria-label={t("chat.muted")} />}
                          {c.pinned && <Pin size={12} aria-label={t("chat.pinnedMessages")} />}
                          {c.unread > 0 && <span className="unread-pill" aria-label={`${c.unread} unread`}>{c.unread}</span>}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
          <div className="wa-rt-status">
            <span className={`wa-rt-dot is-${rtStatus}`} aria-hidden="true" />
            <span>{rtStatus === "live" ? t("chat.realtimeOn") : rtStatus === "offline" ? t("shell.offlineShort") : t("chat.realtimeReconnecting")}</span>
          </div>
        </aside>

        {/* ---------------- chat pane ---------------- */}
        <section className={`wa-chat${showChat ? " is-active" : ""}`} aria-label={selected ? convTitle(selected) : t("chat.title")}>
          {!selected ? (
            <div className="wa-placeholder">
              <span className="wa-placeholder-icon"><MessageSquare size={28} aria-hidden="true" /></span>
              <h2>{t("chat.selectConversation")}</h2>
              <p>{t("chat.selectConversationBody")}</p>
              <p className="wa-privacy-note"><Lock size={12} aria-hidden="true" /> {t("chat.e2eNote")}</p>
            </div>
          ) : (
            <>
              <header className="wa-chat-head">
                <button type="button" className="wa-back" onClick={() => setSelectedId(null)} aria-label={t("common.back")}><ChevronLeft size={20} /></button>
                <button type="button" className="wa-chat-identity" onClick={openParticipants} aria-label={t("chat.participants")}>
                  <PersonAvatar
                    name={convTitle(selected)} id={selected.type === "direct" ? lead?.user_id ?? selected.id : selected.id}
                    size="md" online={selected.type === "direct" ? Boolean(lead && (onlineUsers.has(lead.user_id) || lead.online)) : false}
                    group={selected.type !== "direct"} color={selected.type === "direct" ? undefined : selected.avatar_color}
                  />
                  <span className="wa-chat-name">
                    <strong>{convTitle(selected)}</strong>
                    <small>
                      {typingNames.length > 0
                        ? <span className="wa-typing">{typingNames.slice(0, 2).join(", ")} {t("chat.typing")}</span>
                        : selected.type === "direct"
                          ? (lead && (onlineUsers.has(lead.user_id) || lead.online) ? t("common.online") : `${t("chat.direct")}`)
                          : selected.member_count > 2
                            ? `${selected.member_count} ${t("chat.participants")}${selectedOnline ? ` · ${selectedOnline} ${t("chat.onlineNow")}` : ""}`
                            : t("chat.group")}
                    </small>
                  </span>
                </button>
                <div className="wa-chat-actions">
                  <button type="button" className={`wa-icon-btn${chatSearchOpen ? " is-active" : ""}`} onClick={() => { setChatSearchOpen((v) => !v); setChatSearchDone(false); setChatSearchResults([]); setChatSearchQ(""); }} aria-label={t("chat.searchMessages")} title={t("chat.searchMessages")}><Search size={18} /></button>
                  {canUse && (
                    <>
                      <button type="button" className="wa-icon-btn" disabled={!canCall} onClick={() => void callController.start(selected.id, "audio")} aria-label={t("chat.callAudio")} title={selected.member_count > 4 ? "Group calls support up to 4 participants" : t("chat.callAudio")}><Phone size={18} /></button>
                      <button type="button" className="wa-icon-btn" disabled={!canCall} onClick={() => void callController.start(selected.id, "video")} aria-label={t("chat.callVideo")} title={selected.member_count > 4 ? "Group calls support up to 4 participants" : t("chat.callVideo")}><Video size={19} /></button>
                    </>
                  )}
                  <div className="wa-conv-menu-wrap" ref={convMenuRef}>
                    <button type="button" className="wa-icon-btn" onClick={() => setConvMenuOpen((v) => !v)} aria-label={t("common.more")} aria-haspopup="menu" aria-expanded={convMenuOpen}><MoreVertical size={18} /></button>
                    {convMenuOpen && (
                      <div className="wa-conv-menu" role="menu" aria-label={t("common.more")}>
                        <button type="button" role="menuitem" onClick={() => { setConvMenuOpen(false); void toggleState({ muted: !selected.muted }); }}>
                          {selected.muted ? <Bell size={15} /> : <BellOff size={15} />} {selected.muted ? t("chat.unmute") : t("chat.mute")}
                        </button>
                        <button type="button" role="menuitem" onClick={() => { setConvMenuOpen(false); void toggleState({ pinned: !selected.pinned }); }}>
                          <Pin size={15} /> {selected.pinned ? t("chat.unpin") : t("chat.pin")}
                        </button>
                        <button type="button" role="menuitem" onClick={() => { setConvMenuOpen(false); void toggleState({ archived: !selected.archived }); }}>
                          {selected.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />} {selected.archived ? t("chat.unarchive") : t("chat.archive")}
                        </button>
                        <button type="button" role="menuitem" onClick={openParticipants}><Users size={15} /> {t("chat.participants")}</button>
                        {canUse && selected.can_manage && selected.type !== "direct" && (
                          <button type="button" role="menuitem" onClick={openEditConv}><MessageSquarePlus size={15} /> {t("assistant.rename")}</button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </header>

              {selected.archived && (
                <div className="wa-archived-banner">
                  <Archive size={14} aria-hidden="true" /> {t("chat.archived")} — {t("chat.unarchive")}
                  <button type="button" onClick={() => void toggleState({ archived: false })}>{t("chat.unarchive")}</button>
                </div>
              )}

              {chatSearchOpen && (
                <div className="wa-chat-search">
                  <form onSubmit={(e) => void runChatSearch(e)}>
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search" value={chatSearchQ} onChange={(e) => setChatSearchQ(e.target.value)}
                      placeholder={t("chat.searchMessages")} aria-label={t("chat.searchMessages")} autoFocus
                    />
                    <button type="submit" className="wa-chip-btn" disabled={chatSearchBusy || !chatSearchQ.trim()}>{chatSearchBusy ? "…" : t("common.search")}</button>
                    <button type="button" className="wa-icon-btn sm" onClick={() => setChatSearchOpen(false)} aria-label={t("common.close")}><X size={15} /></button>
                  </form>
                  {chatSearchDone && (
                    <ul className="wa-search-hits">
                      {chatSearchResults.length === 0 ? <li className="wa-search-empty">{t("chat.noResults")}</li> : chatSearchResults.map((m) => (
                        <li key={m.id}>
                          <button type="button" onClick={() => jumpToMessage(m)}>
                            <strong>{m.sender_name}</strong>
                            <span>{m.body.slice(0, 120)}</span>
                            <time>{fmtDateTime(m.created_at)}</time>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {pinned.filter((p) => !p.deleted && p.body !== "[deleted]").length > 0 && (
                <div className="wa-pinned-bar">
                  <Pin size={13} aria-hidden="true" />
                  <div className="wa-pinned-list">
                    {pinned.filter((p) => !p.deleted && p.body !== "[deleted]").slice(0, 3).map((p) => (
                      <button key={p.id} type="button" onClick={() => jumpToMessage(p)} title={`${p.sender_name}: ${p.body}`}>
                        <strong>{p.sender_name}:</strong> {p.kind !== "text" && !p.body ? `[${p.kind}]` : p.body.slice(0, 70)}
                      </button>
                    ))}
                  </div>
                  <span className="wa-pinned-count">{pinned.length} {t("chat.pinnedMessages")}</span>
                </div>
              )}

              <div
                className="wa-messages"
                ref={scrollRef}
                aria-live="polite"
                aria-label={t("chat.title")}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                }}
              >
                {messagesRes.loading && !messagesRes.data ? (
                  <div className="wa-msg-skeletons" aria-busy="true">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className={`wa-msg-skeleton${i % 2 ? " is-own" : ""}`}><span className="wa-skeleton is-bubble" /></div>
                    ))}
                  </div>
                ) : messagesRes.error && !messagesRes.data ? (
                  <ErrorState message={messagesRes.error} onRetry={() => void messagesRes.reload()} />
                ) : messages.length === 0 ? (
                  <div className="wa-empty-chat">
                    <span className="wa-placeholder-icon"><MessageSquare size={26} aria-hidden="true" /></span>
                    <h3>{t("chat.noMessages")}</h3>
                    <p>{canUse ? t("chat.noMessagesBody") : t("chat.readonly")}</p>
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    const own = m.sender_user_id === meId;
                    const prev = idx > 0 ? messages[idx - 1] : null;
                    const showDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
                    const senderChanged = !prev || prev.sender_user_id !== m.sender_user_id;
                    const showSender = senderChanged || (prev ? (new Date(m.created_at).getTime() - new Date(prev.created_at).getTime()) > 5 * 60000 : true);
                    const replyOriginal = m.reply_to_id && !m.reply_to ? msgById.get(m.reply_to_id) : null;
                    const enriched: ChatMessage = replyOriginal && !m.reply_to ? {
                      ...m,
                      reply_to: { id: replyOriginal.id, sender_user_id: replyOriginal.sender_user_id, sender_name: replyOriginal.sender_name, body: replyOriginal.body.slice(0, 160), kind: replyOriginal.kind, deleted: Boolean(replyOriginal.deleted) },
                    } : m;
                    return (
                      <div key={m.id > 0 ? m.id : `tmp-${m.client_msg_id}`} className="wa-row-wrap">
                        {showDay && <div className="wa-day"><span>{dayLabel(m.created_at)}</span></div>}
                        <MessageBubble
                          m={enriched}
                          own={own}
                          showSender={showSender}
                          showAvatar={senderChanged}
                          group={selected.type !== "direct"}
                          onlineUsers={onlineUsers}
                          actions={bubbleActions}
                          highlighted={highlightId === m.id}
                        />
                      </div>
                    );
                  })
                )}
                {typers.length > 0 && (
                  <div className="wa-typing-row" aria-live="polite">
                    <span className="wa-typing-dots" aria-hidden="true"><i /><i /><i /></span>
                    {typingNames.slice(0, 2).join(", ")} {t("chat.typing")}
                  </div>
                )}
              </div>

              {canUse && !selected.archived ? (
                <div className="wa-composer-wrap">
                  {sendError && <InlineAlert tone="danger" title="Not sent">{sendError}</InlineAlert>}
                  {(replyTo || editTarget) && (
                    <div className="wa-compose-context">
                      {editTarget ? <MessageSquarePlus size={15} aria-hidden="true" /> : <Reply size={15} aria-hidden="true" />}
                      <div>
                        <strong>{editTarget ? t("chat.editing") : `${t("chat.replyTo")} ${ownLabel(replyTo!, meId)}`}</strong>
                        <span>{(editTarget ? editTarget.body : replyTo?.body || `[${replyTo?.kind}]`).slice(0, 130)}</span>
                      </div>
                      <button type="button" onClick={() => { setReplyTo(null); setEditTarget(null); setEditDraft(""); setSendError(null); }} aria-label={t("common.cancel")}><X size={15} /></button>
                    </div>
                  )}
                  {recActive ? (
                    <div className="wa-recording" role="status">
                      <button type="button" className="wa-rec-cancel" onClick={() => stopRecording(true)} aria-label={t("chat.cancelRecording")}><Trash2 size={17} /></button>
                      <span className="wa-rec-dot" aria-hidden="true" />
                      <span className="wa-rec-time">{recordingLabel}</span>
                      <span className="wa-rec-wave" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /><i /></span>
                      <button type="button" className="wa-rec-send" onClick={() => stopRecording(false)} aria-label={t("chat.stopRecording")}><Send size={17} /></button>
                    </div>
                  ) : (
                    <form className={`wa-composer${editTarget ? " is-editing" : ""}`} onSubmit={(e) => void submitComposer(e)}>
                      {!editTarget && (
                        <>
                          <input
                            ref={fileInputRef}
                            type="file"
                            className="sr-only"
                            onChange={onFilePicked}
                            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime,application/pdf,text/plain,text/csv,application/zip"
                            aria-label={t("chat.uploadFile")}
                            tabIndex={-1}
                          />
                          <button type="button" className="wa-compose-btn" onClick={() => fileInputRef.current?.click()} disabled={uploadBusy} aria-label={t("chat.uploadFile")} title={t("chat.uploadFile")}>
                            <Paperclip size={19} />
                          </button>
                        </>
                      )}
                      <Textarea
                        ref={composerRef}
                        aria-label={t("chat.typeMessage")}
                        className="wa-input"
                        rows={1}
                        value={editTarget ? editDraft : draft}
                        maxLength={MAX_CHARS}
                        disabled={sendBusy || uploadBusy}
                        placeholder={uploadBusy ? "Uploading…" : editTarget ? t("chat.saveEdit") : t("chat.typeMessageHint")}
                        onChange={(e) => {
                          if (editTarget) setEditDraft(e.target.value);
                          else { setDraft(e.target.value); notifyTyping(); }
                        }}
                        onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (!sendBusy && !uploadBusy && (editTarget ? editDraft.trim() : draft.trim())) void submitComposer();
                          }
                          if (e.key === "Escape") {
                            if (editTarget) { setEditTarget(null); setEditDraft(""); }
                            else if (replyTo) setReplyTo(null);
                          }
                        }}
                      />
                      {!editTarget && (
                        <button
                          type="button"
                          className="wa-compose-btn"
                          onClick={() => void startRecording()}
                          disabled={uploadBusy || sendBusy}
                          aria-label={t("chat.recordHint")}
                          title={t("chat.recordHint")}
                        >
                          <Mic size={19} />
                        </button>
                      )}
                      <button
                        type="submit"
                        className="wa-send-btn"
                        disabled={sendBusy || uploadBusy || (editTarget ? !editDraft.trim() : !draft.trim())}
                        aria-label={editTarget ? t("chat.saveEdit") : t("chat.send")}
                        title={editTarget ? t("chat.saveEdit") : t("chat.send")}
                      >
                        {sendBusy ? <span className="wa-spinner" aria-hidden="true" /> : editTarget ? <Check size={19} /> : <Send size={18} />}
                      </button>
                    </form>
                  )}
                  <p className="wa-composer-note"><Lock size={11} aria-hidden="true" /> {t("chat.e2eNote")} {t("chat.scanNote")}</p>
                </div>
              ) : selected.archived ? (
                <div className="wa-readonly-note"><Archive size={15} aria-hidden="true" /> {t("chat.archived")} — {t("chat.unarchive")}</div>
              ) : (
                <div className="wa-readonly-note"><Lock size={15} aria-hidden="true" /> {t("chat.readonly")}</div>
              )}
            </>
          )}
        </section>
      </div>

      {/* ---------------- new conversation ---------------- */}
      <Modal
        open={newOpen}
        onClose={() => { if (!newBusy) setNewOpen(false); }}
        title={t("chat.newConversation")}
        description={t("chat.subtitle")}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={newBusy} onClick={() => setNewOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={newBusy} icon={<MessagesSquare size={15} />} disabled={contactsRes.loading && others.length === 0} onClick={(e) => void createConversation(e as unknown as FormEvent)}>{t("chat.startConversation")}</Button>
          </>
        )}
      >
        {newError && <InlineAlert tone="danger" title="Could not start conversation">{newError}</InlineAlert>}
        {contactsRes.loading && contacts.length === 0 ? (
          <LoadingBlock label={t("common.loading")} rows={3} />
        ) : contactsRes.error ? (
          <ErrorState message={contactsRes.error} onRetry={() => void contactsRes.reload()} />
        ) : (
          <form className="form-grid" onSubmit={(e) => void createConversation(e)}>
            <Field label="Conversation type" htmlFor="wa-cv-type">
              <Select id="wa-cv-type" data-autofocus value={convType} onChange={(e) => { setConvType(e.target.value as "direct" | "group" | "farm"); setParticipants([]); setConvName(""); }}>
                <option value="direct">{t("chat.direct")} — one teammate</option>
                <option value="group">{t("chat.group")} — named team chat</option>
                <option value="farm">{t("chat.farmChat")} — tied to a farm team</option>
              </Select>
            </Field>
            {convType === "farm" && (
              <Field label="Farm" htmlFor="wa-cv-farm" hint={t("chat.participantFarm")}>
                <Select id="wa-cv-farm" value={convFarmId} onChange={(e) => setConvFarmId(e.target.value)}>
                  <option value="">No specific farm</option>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </Select>
              </Field>
            )}
            {convType !== "direct" && (
              <>
                <Field label={t("chat.convName")} htmlFor="wa-cv-name" required className={convType === "farm" ? "span-2" : undefined}>
                  <Input id="wa-cv-name" value={convName} onChange={(e) => setConvName(e.target.value)} placeholder={t("chat.convNamePlaceholder")} maxLength={160} />
                </Field>
                <Field label="Description" htmlFor="wa-cv-desc" className="span-2">
                  <Input id="wa-cv-desc" value={convDesc} onChange={(e) => setConvDesc(e.target.value)} maxLength={500} placeholder="Optional context for participants" />
                </Field>
              </>
            )}
            <div className="field span-2">
              <span className="field-label" id="wa-participants-label">{convType === "direct" ? "Teammate" : t("chat.participants")} <span className="req" aria-label="required">*</span></span>
              {others.length === 0 ? (
                <p className="muted small">{t("chat.noContacts")}</p>
              ) : (
                <div className="checkbox-grid" role="group" aria-labelledby="wa-participants-label">
                  {others.map((c) => {
                    const checked = participants.includes(c.user_id);
                    return (
                      <label key={c.user_id} className={`check-chip${checked ? " is-checked" : ""}`}>
                        <input
                          type={convType === "direct" ? "radio" : "checkbox"}
                          name="wa-participant" checked={checked} onChange={() => toggleParticipant(c.user_id)}
                        />
                        <span>
                          <strong>{c.name}{onlineUsers.has(c.user_id) || c.online ? " · online" : ""}</strong>
                          <small>{c.role_label}</small>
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

      {/* ---------------- edit conversation ---------------- */}
      <Modal
        open={editConvOpen}
        onClose={() => { if (!editConvBusy) setEditConvOpen(false); }}
        title={t("assistant.rename")}
        size="sm"
        footer={(
          <>
            <Button variant="ghost" disabled={editConvBusy} onClick={() => setEditConvOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={editConvBusy} onClick={() => void saveConversation()}>{t("common.save")}</Button>
          </>
        )}
      >
        <form className="form-grid" onSubmit={(e) => void saveConversation(e)}>
          <Field label={t("chat.convName")} htmlFor="wa-edit-name" required className="span-2">
            <Input id="wa-edit-name" value={editConvName} onChange={(e) => setEditConvName(e.target.value)} maxLength={160} />
          </Field>
          <Field label="Description" htmlFor="wa-edit-desc" className="span-2">
            <Textarea id="wa-edit-desc" rows={2} value={editConvDesc} onChange={(e) => setEditConvDesc(e.target.value)} maxLength={500} />
          </Field>
          <button type="submit" className="sr-only" tabIndex={-1}>Submit</button>
        </form>
      </Modal>

      {/* ---------------- participants ---------------- */}
      <Modal
        open={partOpen}
        onClose={() => { if (!partBusy) setPartOpen(false); }}
        title={t("chat.participants")}
        description={selected ? convTitle(selected) : undefined}
        size="md"
      >
        {selected && (
          <div className="wa-participants">
            <ul className="wa-part-list">
              {selected.participants.map((p) => {
                const online = onlineUsers.has(p.user_id) || p.online;
                return (
                  <li key={p.user_id}>
                    <PersonAvatar name={p.name} id={p.user_id} size="sm" online={online} />
                    <span className="wa-part-copy">
                      <strong>{p.name}{p.user_id === meId ? ` (${t("common.you")})` : ""}</strong>
                      <small>{online ? t("common.online") : t("common.offline")} · {p.role}</small>
                    </span>
                    {selected.type !== "direct" && p.user_id !== selected.created_by && (selected.can_manage || p.user_id === meId) && (
                      <button type="button" className="wa-chip-btn is-danger" disabled={partBusy} onClick={() => void doRemoveParticipant(p.user_id)}>
                        {p.user_id === meId ? "Leave" : t("chat.removeParticipant")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {selected.type !== "direct" && selected.can_manage && canUse && (
              <div className="wa-add-part">
                <Field label={t("chat.addParticipant")} htmlFor="wa-add-user">
                  <Select id="wa-add-user" value={addUserId} onChange={(e) => setAddUserId(e.target.value)}>
                    <option value="">{addableContacts.length === 0 ? t("chat.noContacts") : "Select teammate…"}</option>
                    {addableContacts.map((c) => <option key={c.user_id} value={c.user_id}>{c.name} — {c.role_label}</option>)}
                  </Select>
                </Field>
                <Button variant="secondary" size="sm" icon={<Plus size={14} />} loading={partBusy} disabled={!addUserId} onClick={() => void doAddParticipant()}>Add</Button>
              </div>
            )}
            {selected.type === "farm" && <p className="muted small"><Info size={12} aria-hidden="true" /> {t("chat.participantFarm")}</p>}
          </div>
        )}
      </Modal>

      {/* ---------------- forward ---------------- */}
      <Modal
        open={forwardTarget !== null}
        onClose={() => { if (!forwardBusy) setForwardTarget(null); }}
        title={t("chat.forwardTo")}
        description={forwardTarget ? `${forwardTarget.sender_name}: ${forwardTarget.body.slice(0, 120)}` : undefined}
        size="md"
        footer={(
          <>
            <Button variant="ghost" disabled={forwardBusy} onClick={() => setForwardTarget(null)}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={forwardBusy} icon={<Forward size={15} />} disabled={forwardIds.length === 0} onClick={() => void doForward()}>{t("common.forward")} ({forwardIds.length})</Button>
          </>
        )}
      >
        <div className="wa-forward-list" role="group" aria-label={t("chat.forwardTo")}>
          {convs.filter((c) => c.id !== selectedId).length === 0 ? (
            <p className="muted small">{t("chat.noConversations")}</p>
          ) : convs.filter((c) => c.id !== selectedId).map((c) => {
            const checked = forwardIds.includes(c.id);
            const other = c.type === "direct" ? c.participants.find((p) => p.user_id !== meId) : null;
            return (
              <label key={c.id} className={`check-chip${checked ? " is-checked" : ""}`}>
                <input
                  type="checkbox" checked={checked}
                  onChange={() => setForwardIds((prev) => prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id])}
                />
                <span>
                  <strong>{c.type === "direct" ? (other?.name || c.title) : convTitle(c)}</strong>
                  <small>{c.type === "direct" ? t("chat.direct") : `${c.member_count} ${t("chat.participants")}`}</small>
                </span>
              </label>
            );
          })}
        </div>
      </Modal>

      {/* ---------------- global search ---------------- */}
      <Modal open={gSearchOpen} onClose={() => setGSearchOpen(false)} title={t("chat.searchMessages")} size="lg">
        <form className="wa-modal-search" onSubmit={(e) => void runGlobalSearch(e)}>
          <Search size={15} aria-hidden="true" />
          <Input aria-label={t("chat.searchMessages")} value={gSearchQ} onChange={(e) => setGSearchQ(e.target.value)} placeholder={t("chat.searchMessages")} maxLength={100} autoFocus />
          <Button type="submit" variant="primary" size="sm" loading={gSearchBusy} disabled={!gSearchQ.trim()}>{t("common.search")}</Button>
        </form>
        {gSearchDone && (
          <ul className="wa-result-list">
            {gSearchResults.length === 0 ? <li className="wa-search-empty">{t("chat.noResults")}</li> : gSearchResults.map((hit) => (
              <li key={`${hit.conversation_id}-${hit.message.id}`}>
                <button type="button" onClick={() => { setGSearchOpen(false); selectConversation(hit.conversation_id); setHighlightId(hit.message.id); }}>
                  <span className="wa-result-head"><strong>{hit.conversation_title}</strong><small>{hit.message.sender_name} · {fmtDateTime(hit.message.created_at)}</small></span>
                  <span className="wa-result-body">{hit.message.kind !== "text" && !hit.message.body ? `[${hit.message.kind}]` : hit.message.body.slice(0, 180)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      {/* ---------------- starred ---------------- */}
      <Modal open={starredOpen} onClose={() => setStarredOpen(false)} title={t("chat.starredMessages")} size="lg">
        {starredBusy ? <LoadingBlock label={t("common.loading")} rows={3} /> : starredItems.length === 0 ? (
          <EmptyState compact icon={<Star size={22} />} title={t("chat.noResults")} description={t("chat.starredMessages")} />
        ) : (
          <ul className="wa-result-list">
            {starredItems.map((hit) => (
              <li key={`${hit.conversation_id}-${hit.message.id}`}>
                <button type="button" onClick={() => { setStarredOpen(false); selectConversation(hit.conversation_id); setHighlightId(hit.message.id); }}>
                  <span className="wa-result-head"><strong>{hit.conversation_title}</strong><small>{hit.message.sender_name} · {fmtDateTime(hit.message.created_at)}</small></span>
                  <span className="wa-result-body">{hit.message.kind !== "text" && !hit.message.body ? `[${hit.message.kind}]` : hit.message.body.slice(0, 180)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => { if (!deleteBusy) setDeleteTarget(null); }}
        onConfirm={() => void doDelete()}
        busy={deleteBusy}
        title={t("chat.deleteTitle")}
        confirmLabel={t("chat.deleteConfirm")}
      >
        <p>{t("chat.deleteBody")}</p>
      </ConfirmDialog>

      <CallOverlay controller={callController} meId={meId} />
    </div>
  );
}

function ownLabel(m: ChatMessage, meId: number | null): string {
  return m.sender_user_id === meId ? "You" : m.sender_name || "Member";
}
