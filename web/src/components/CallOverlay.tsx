import { useCallback, useEffect, useRef, useState } from "react";
import {
  Mic, MicOff, Phone, PhoneIncoming, PhoneOff, ShieldAlert, Video, VideoOff, Volume2, X,
} from "lucide-react";
import { api } from "../lib/api";
import type { CallSession, IceConfig } from "../lib/types";
import { initials } from "../lib/format";
import { useI18n } from "../lib/i18n";

type Phase = "idle" | "incoming" | "outgoing" | "connecting" | "active";
type ToastFn = (message: string, tone?: "success" | "error" | "info") => void;
type Sender = (payload: Record<string, unknown>) => boolean;

export type CallController = {
  call: CallSession | null;
  incoming: CallSession | null;
  phase: Phase;
  localStream: MediaStream | null;
  remoteStreams: Record<number, MediaStream>;
  micOn: boolean;
  camOn: boolean;
  note: string | null;
  error: string | null;
  networkState: "ok" | "offline" | "reconnecting";
  startedAt: number | null;
  handleEvent: (type: string, data: Record<string, any>) => void;
  start: (conversationId: number, kind: "audio" | "video") => Promise<void>;
  accept: () => Promise<void>;
  decline: () => Promise<void>;
  hangup: () => Promise<void>;
  toggleMic: () => void;
  toggleCam: () => void;
};

/**
 * WebRTC mesh call controller (maximum 4 participants, enforced server-side).
 * Media is peer-to-peer; the backend only relays SDP/ICE signals over the authenticated
 * WebSocket. No end-to-end encryption beyond WebRTC transport security is claimed.
 * Without TURN configured, some NAT/enterprise networks will not connect.
 */
export function useCallController(opts: { meId: number | null; send: Sender; toast: ToastFn }): CallController {
  const { meId, send, toast } = opts;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const sendRef = useRef(send);
  sendRef.current = send;
  const meRef = useRef<number | null>(meId);
  meRef.current = meId;

  const [call, setCall] = useState<CallSession | null>(null);
  const [incoming, setIncoming] = useState<CallSession | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<number, MediaStream>>({});
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [networkState, setNetworkState] = useState<"ok" | "offline" | "reconnecting">("ok");
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const callRef = useRef<CallSession | null>(null);
  const incomingRef = useRef<CallSession | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const localRef = useRef<MediaStream | null>(null);
  const localPromiseRef = useRef<Promise<MediaStream | null> | null>(null);
  const pcsRef = useRef<Map<number, RTCPeerConnection>>(new Map());
  const offeredRef = useRef<Set<number>>(new Set());
  const pendingIceRef = useRef<Map<number, RTCIceCandidateInit[]>>(new Map());
  const iceRef = useRef<IceConfig | null>(null);
  const recoveryRef = useRef<Map<number, number>>(new Map());
  const recoverPeerRef = useRef<(peerId: number, pc?: RTCPeerConnection) => void>(() => undefined);

  const setPhaseBoth = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const setCallBoth = useCallback((next: CallSession | null) => {
    callRef.current = next;
    setCall(next);
  }, []);
  const setIncomingBoth = useCallback((next: CallSession | null) => {
    incomingRef.current = next;
    setIncoming(next);
  }, []);

  const sendSignal = useCallback((callId: number, to: number, data: Record<string, unknown>) => {
    sendRef.current({ type: "call.signal", call_id: callId, to_user_id: to, data });
  }, []);

  const cleanup = useCallback(() => {
    pcsRef.current.forEach((pc) => { try { pc.onicecandidate = null; pc.ontrack = null; pc.onconnectionstatechange = null; pc.close(); } catch { /* ignore */ } });
    pcsRef.current.clear();
    offeredRef.current.clear();
    pendingIceRef.current.clear();
    if (localRef.current) {
      localRef.current.getTracks().forEach((tr) => { try { tr.stop(); } catch { /* ignore */ } });
    }
    localRef.current = null;
    localPromiseRef.current = null;
    setLocalStream(null);
    setRemoteStreams({});
    setCallBoth(null);
    setIncomingBoth(null);
    setPhaseBoth("idle");
    setMicOn(true);
    setCamOn(true);
    setStartedAt(null);
    setNote(null);
    setError(null);
    setNetworkState("ok");
    recoveryRef.current.clear();
  }, [setCallBoth, setIncomingBoth, setPhaseBoth]);

  useEffect(() => () => { cleanup(); }, [cleanup]);

  const loadIce = useCallback(async (): Promise<IceConfig | null> => {
    if (iceRef.current) return iceRef.current;
    try {
      const cfg = await api.iceConfig();
      iceRef.current = cfg;
      return cfg;
    } catch {
      return null;
    }
  }, []);

  const ensureLocal = useCallback((kind: string): Promise<MediaStream | null> => {
    if (localRef.current) return Promise.resolve(localRef.current);
    if (localPromiseRef.current) return localPromiseRef.current;
    const promise = (async () => {
      if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") return null;
      const wantVideo = kind === "video";
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo });
      } catch (first) {
        if (wantVideo) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            setNote("cam-unavailable");
            setCamOn(false);
          } catch {
            stream = null;
          }
        }
      }
      if (!stream) {
        setNote("listen-only");
        return null;
      }
      localRef.current = stream;
      setLocalStream(stream);
      return stream;
    })();
    localPromiseRef.current = promise;
    promise.then((s) => { if (!s) localPromiseRef.current = null; });
    return promise;
  }, []);

  const createPeer = useCallback(async (peerId: number, kind: string): Promise<RTCPeerConnection> => {
    const existing = pcsRef.current.get(peerId);
    if (existing) return existing;
    const cfg = await loadIce();
    const pc = new RTCPeerConnection({ iceServers: cfg?.ice_servers?.length ? cfg.ice_servers : [] });
    const local = localRef.current;
    let hasAudio = false;
    let hasVideo = false;
    if (local) {
      for (const track of local.getTracks()) {
        try { pc.addTrack(track, local); } catch { /* track may have ended */ }
        if (track.kind === "audio") hasAudio = true;
        if (track.kind === "video") hasVideo = true;
      }
    }
    // Receive-only transceivers let a listen-only participant still hear/see others.
    try {
      if (!hasAudio) pc.addTransceiver("audio", { direction: "recvonly" });
      if (kind === "video" && !hasVideo) pc.addTransceiver("video", { direction: "recvonly" });
    } catch { /* older browsers */ }
    const callId = callRef.current?.id;
    pc.onicecandidate = (evt) => {
      if (evt.candidate && callId) sendSignal(callId, peerId, { type: "ice", candidate: evt.candidate.toJSON() });
    };
    pc.ontrack = (evt) => {
      const stream = evt.streams[0] || new MediaStream([evt.track]);
      setRemoteStreams((prev) => ({ ...prev, [peerId]: stream }));
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        setError(null);
        setNetworkState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "ok");
        recoveryRef.current.delete(peerId);
      } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        setError("connection-trouble");
        setNetworkState("reconnecting");
        recoverPeerRef.current(peerId, pc);
      }
    };
    pcsRef.current.set(peerId, pc);
    return pc;
  }, [loadIce, sendSignal]);

  const flushIce = useCallback(async (peerId: number, pc: RTCPeerConnection) => {
    const queued = pendingIceRef.current.get(peerId) || [];
    pendingIceRef.current.delete(peerId);
    for (const cand of queued) {
      try { await pc.addIceCandidate(cand); } catch { /* ignore stale candidate */ }
    }
  }, []);

  const createOffer = useCallback(async (peerId: number, opts?: { iceRestart?: boolean }) => {
    const active = callRef.current;
    const restart = Boolean(opts?.iceRestart);
    if (!active) return;
    if (!restart && offeredRef.current.has(peerId)) return;
    if (restart) {
      const existing = pcsRef.current.get(peerId);
      if (!existing || existing.signalingState !== "stable") return;
    }
    offeredRef.current.add(peerId);
    try {
      await ensureLocal(active.kind);
      if (callRef.current?.id !== active.id) return;
      const pc = await createPeer(peerId, active.kind);
      const offer = await pc.createOffer(restart ? { iceRestart: true } : undefined);
      await pc.setLocalDescription(offer);
      sendSignal(active.id, peerId, {
        type: "offer", sdp: pc.localDescription?.sdp || offer.sdp, ...(restart ? { restart: true } : {}),
      });
    } catch {
      if (!restart) offeredRef.current.delete(peerId);
    }
  }, [createPeer, ensureLocal, sendSignal]);

  const handleSignal = useCallback(async (from: number, sig: Record<string, any>) => {
    const active = callRef.current;
    const myId = meRef.current;
    if (!active || typeof sig?.type !== "string") return;
    if (sig.type === "ice-restart" || (sig.type === "renegotiate" && typeof sig.sdp !== "string")) {
      // Lower user id is the polite/offer owner; ask it for an ICE-restarting offer.
      if (myId !== null && myId < from) void createOffer(from, { iceRestart: true });
      return;
    }
    if ((sig.type === "offer" || sig.type === "renegotiate") && typeof sig.sdp === "string") {
      try {
        await ensureLocal(active.kind);
        const pc = await createPeer(from, active.kind);
        await pc.setRemoteDescription({ type: "offer", sdp: sig.sdp });
        await flushIce(from, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignal(active.id, from, { type: "answer", sdp: pc.localDescription?.sdp || answer.sdp });
      } catch {
        setError("negotiation-failed");
        setNetworkState("reconnecting");
      }
      return;
    }
    if (sig.type === "answer" && typeof sig.sdp === "string") {
      const pc = pcsRef.current.get(from);
      if (!pc) return;
      try {
        if (pc.signalingState === "have-local-offer") {
          await pc.setRemoteDescription({ type: "answer", sdp: sig.sdp });
          await flushIce(from, pc);
        }
      } catch {
        setError("negotiation-failed");
      }
      return;
    }
    if (sig.type === "ice" && sig.candidate) {
      const pc = pcsRef.current.get(from);
      if (!pc) {
        const queue = pendingIceRef.current.get(from) || [];
        queue.push(sig.candidate as RTCIceCandidateInit);
        pendingIceRef.current.set(from, queue);
        return;
      }
      if (pc.remoteDescription?.type) {
        try { await pc.addIceCandidate(sig.candidate as RTCIceCandidateInit); } catch { /* ignore */ }
      } else {
        const queue = pendingIceRef.current.get(from) || [];
        queue.push(sig.candidate as RTCIceCandidateInit);
        pendingIceRef.current.set(from, queue);
      }
    }
  }, [createOffer, createPeer, ensureLocal, flushIce, sendSignal]);

  useEffect(() => {
    recoverPeerRef.current = (peerId: number, pc?: RTCPeerConnection) => {
      const active = callRef.current;
      const myId = meRef.current;
      const conn = pc || pcsRef.current.get(peerId);
      if (!active || myId === null || !conn) return;
      const now = Date.now();
      const last = recoveryRef.current.get(peerId) || 0;
      if (now - last < 6000) return;
      recoveryRef.current.set(peerId, now);
      if (myId < peerId) {
        void createOffer(peerId, { iceRestart: true });
      } else {
        sendSignal(active.id, peerId, { type: "ice-restart" });
      }
    };
  }, [createOffer, sendSignal]);

  useEffect(() => {
    const tryRecoverAll = () => {
      if (phaseRef.current !== "active" && phaseRef.current !== "connecting") return;
      pcsRef.current.forEach((pc, peerId) => {
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected" || navigator.onLine === false) return;
        recoverPeerRef.current(peerId, pc);
      });
    };
    const onOnline = () => {
      setNetworkState("ok");
      tryRecoverAll();
    };
    const onOffline = () => { setNetworkState("offline"); };
    const onNetChange = () => {
      if (phaseRef.current === "active" || phaseRef.current === "connecting") {
        setNetworkState("reconnecting");
        tryRecoverAll();
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const connection = (navigator as any).connection;
    try { connection?.addEventListener?.("change", onNetChange); } catch { /* unsupported */ }
    const timer = window.setInterval(() => {
      if (phaseRef.current !== "active" && phaseRef.current !== "connecting") return;
      if (navigator.onLine === false) { setNetworkState("offline"); return; }
      pcsRef.current.forEach((pc, peerId) => {
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          recoverPeerRef.current(peerId, pc);
        }
      });
    }, 8000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      try { connection?.removeEventListener?.("change", onNetChange); } catch { /* unsupported */ }
      window.clearInterval(timer);
    };
  }, []);

  const handleEvent = useCallback((type: string, data: Record<string, any>) => {
    const myId = meRef.current;
    if (type === "call.incoming") {
      const inc = data.call as CallSession | undefined;
      if (!inc || !myId) return;
      if (inc.initiator_id === myId) return;
      const mine = inc.participants?.find((p) => p.user_id === myId);
      if (!mine || mine.status !== "invited") return;
      if (phaseRef.current !== "idle") return; // busy: ignore new invitations
      setIncomingBoth(inc);
      setPhaseBoth("incoming");
      return;
    }
    const current = callRef.current;
    const inc = incomingRef.current;
    const relevant = (current && data.call_id === current.id) || (inc && data.call_id === inc.id)
      || (type === "call.ended" && (current?.id === data.call_id || inc?.id === data.call_id));
    if (!relevant) return;

    if (type === "call.accepted" || type === "call.declined") {
      const updated = (data.call as CallSession | undefined) || current;
      if (!updated) return;
      if (type === "call.declined") {
        setCallBoth(updated);
        if (updated.status === "declined" || updated.status === "ended") {
          toastRef.current("Call declined", "info");
          cleanup();
        }
        return;
      }
      if (inc && inc.id === updated.id) {
        // The incoming call was accepted from another device/tab.
        setIncomingBoth(null);
      }
      setCallBoth(updated);
      if (phaseRef.current === "incoming") return;
      if (phaseRef.current === "outgoing") setPhaseBoth("active");
      setStartedAt((prev) => prev ?? Date.now());
      // Mesh: every pair negotiates once. Lower user id creates the offer for the pair.
      const others = (updated.participants || []).filter((p) => p.user_id !== myId && p.status === "accepted");
      for (const p of others) {
        if (myId !== null && myId < p.user_id && !offeredRef.current.has(p.user_id)) {
          void createOffer(p.user_id);
        }
      }
      if (phaseRef.current === "connecting") setPhaseBoth("active");
      return;
    }
    if (type === "call.signal") {
      const from = Number(data.from_user_id);
      if (from && from !== myId) void handleSignal(from, data.signal || {});
      return;
    }
    if (type === "call.ended") {
      const ended = Boolean(current || inc);
      if (!ended) return;
      const wasDeclined = data.reason === "declined";
      toastRef.current(wasDeclined ? "Call declined" : "Call ended", "info");
      cleanup();
    }
  }, [cleanup, createOffer, handleSignal, setCallBoth, setIncomingBoth, setPhaseBoth]);

  const start = useCallback(async (conversationId: number, kind: "audio" | "video") => {
    if (phaseRef.current !== "idle") return;
    if (typeof RTCPeerConnection === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toastRef.current("WebRTC calls are not supported in this browser", "error");
      return;
    }
    try {
      const created = await api.startCall(conversationId, kind);
      setCallBoth(created);
      setPhaseBoth("outgoing");
      await loadIce();
      void ensureLocal(kind);
    } catch (err) {
      toastRef.current(err instanceof Error ? err.message : "Could not start call", "error");
    }
  }, [ensureLocal, loadIce, setCallBoth, setPhaseBoth]);

  const accept = useCallback(async () => {
    const inc = incomingRef.current;
    if (!inc) return;
    setIncomingBoth(null);
    setPhaseBoth("connecting");
    try {
      const accepted = await api.acceptCall(inc.id);
      setCallBoth(accepted);
      await loadIce();
      await ensureLocal(accepted.kind);
      // If nobody else is accepted yet, stay in connecting until the first accepted event.
      const others = (accepted.participants || []).filter((p) => p.user_id !== meRef.current && p.status === "accepted");
      if (others.length) setPhaseBoth("active");
    } catch (err) {
      toastRef.current(err instanceof Error ? err.message : "Could not join call", "error");
      cleanup();
    }
  }, [cleanup, ensureLocal, loadIce, setCallBoth, setIncomingBoth, setPhaseBoth]);

  const decline = useCallback(async () => {
    const inc = incomingRef.current;
    if (!inc) return;
    try { await api.declineCall(inc.id); } catch { /* ignore */ }
    cleanup();
  }, [cleanup]);

  const hangup = useCallback(async () => {
    const active = callRef.current;
    const inc = incomingRef.current;
    if (active) {
      try { await api.endCall(active.id); } catch { /* ignore */ }
    } else if (inc) {
      try { await api.declineCall(inc.id); } catch { /* ignore */ }
    }
    cleanup();
    toastRef.current("Call ended", "info");
  }, [cleanup]);

  const toggleMic = useCallback(() => {
    const stream = localRef.current;
    if (!stream) return;
    const tracks = stream.getAudioTracks();
    if (!tracks.length) return;
    const next = !tracks[0].enabled;
    tracks.forEach((t) => { t.enabled = next; });
    setMicOn(next);
  }, []);

  const toggleCam = useCallback(() => {
    const stream = localRef.current;
    if (!stream) return;
    const tracks = stream.getVideoTracks();
    if (!tracks.length) return;
    const next = !tracks[0].enabled;
    tracks.forEach((t) => { t.enabled = next; });
    setCamOn(next);
  }, []);

  return {
    call, incoming, phase, localStream, remoteStreams, micOn, camOn, note, error, networkState, startedAt,
    handleEvent, start, accept, decline, hangup, toggleMic, toggleCam,
  };
}

function StreamVideo({ stream, muted = false, className = "" }: { stream: MediaStream; muted?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    const p = el.play?.();
    if (p && typeof p.catch === "function") p.catch(() => undefined);
    return () => { el.srcObject = null; };
  }, [stream]);
  return <video ref={ref} className={className} autoPlay playsInline muted={muted} />;
}

function StreamAudio({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    const p = el.play?.();
    if (p && typeof p.catch === "function") p.catch(() => undefined);
    return () => { el.srcObject = null; };
  }, [stream]);
  return <audio ref={ref} autoPlay />;
}

function CallTimer({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const total = Math.max(0, Math.floor((now - since) / 1000));
  const m = Math.floor(total / 60).toString().padStart(2, "0");
  const s = (total % 60).toString().padStart(2, "0");
  return <span className="call-timer" aria-label={`Call duration ${m} minutes ${s} seconds`}>{m}:{s}</span>;
}

export function CallOverlay({ controller, meId }: { controller: CallController; meId: number | null }) {
  const { t } = useI18n();
  const {
    call, incoming, phase, localStream, remoteStreams, micOn, camOn, note, error, networkState, startedAt,
    accept, decline, hangup, toggleMic, toggleCam,
  } = controller;
  if (phase === "idle") return null;

  const active = call || incoming;
  const kind = active?.kind || "audio";
  const isIncoming = phase === "incoming" && incoming;
  const title = active?.conversation_title || t("chat.title");
  const caller = incoming?.initiator_name || active?.initiator_name || "Member";
  const others = (call?.participants || []).filter((p) => p.user_id !== meId);
  const remoteEntries = Object.entries(remoteStreams).map(([id, stream]) => ({
    userId: Number(id), stream, name: call?.participants?.find((p) => p.user_id === Number(id))?.name || "Member",
  }));
  const remoteVideoCount = kind === "video" ? remoteEntries.filter((r) => r.stream.getVideoTracks().length > 0).length : 0;
  const statusText = isIncoming
    ? t("chat.incomingCall", { kind: kind === "video" ? t("chat.callVideo") : t("chat.callAudio") })
    : phase === "outgoing"
      ? t("chat.calling")
      : phase === "connecting"
        ? t("chat.callConnecting")
        : t("chat.callActive");

  return (
    <div className={`call-overlay${isIncoming ? " is-incoming" : ""}`} role="dialog" aria-modal="true" aria-label={`${kind === "video" ? t("chat.callVideo") : t("chat.callAudio")} — ${title}`}>
      <div className="call-panel glass-panel">
        <div className="call-top">
          <span className="call-eyebrow">{isIncoming ? <PhoneIncoming size={15} aria-hidden="true" /> : <Phone size={15} aria-hidden="true" />} {statusText}</span>
          <strong className="call-title">{title}</strong>
          {phase === "active" && startedAt ? <CallTimer since={startedAt} /> : null}
        </div>

        {isIncoming ? (
          <div className="call-incoming-body">
            <span className="call-avatar">{initials(caller)}</span>
            <strong>{caller}</strong>
            <p className="muted small">{kind === "video" ? t("chat.callVideo") : t("chat.callAudio")} · {active?.participants?.length || 2} {t("chat.participants")}</p>
            <div className="call-incoming-actions">
              <button type="button" className="call-btn is-decline" onClick={() => void decline()} aria-label={t("chat.callDecline")}>
                <PhoneOff size={20} aria-hidden="true" /><span>{t("chat.callDecline")}</span>
              </button>
              <button type="button" className="call-btn is-accept" onClick={() => void accept()} aria-label={t("chat.callAccept")}>
                <Phone size={20} aria-hidden="true" /><span>{t("chat.callAccept")}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {kind === "video" && phase === "active" ? (
              <div className={`call-grid${remoteVideoCount === 0 ? " is-empty" : ""}`}>
                {remoteEntries.map((r) => (
                  <div key={r.userId} className="call-tile">
                    {r.stream.getVideoTracks().length > 0 ? (
                      <StreamVideo stream={r.stream} className="call-video-el" />
                    ) : (
                      <div className="call-tile-empty"><span className="call-avatar sm">{initials(r.name)}</span><small>{r.name}</small></div>
                    )}
                    <span className="call-tile-label">{r.name}</span>
                    <StreamAudio stream={r.stream} />
                  </div>
                ))}
                {remoteEntries.length === 0 && (
                  <div className="call-waiting">
                    <span className="call-avatar pulse">{initials(caller)}</span>
                    <p>{others.length ? `${others.map((p) => p.name).join(", ")}` : caller}</p>
                    <small>{statusText}</small>
                  </div>
                )}
                {localStream && (
                  <div className="call-tile is-local">
                    <StreamVideo stream={localStream} muted className="call-video-el" />
                    <span className="call-tile-label">{t("common.you")}{!camOn ? " · camera off" : ""}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="call-audio-body">
                <div className="call-participant-stack">
                  {(active?.participants || []).map((p) => (
                    <div key={p.user_id} className={`call-participant${p.user_id === meId ? " is-me" : ""}`}>
                      <span className={`call-avatar${p.status === "accepted" ? " pulse" : ""}`}>{initials(p.name)}</span>
                      <small>{p.user_id === meId ? t("common.you") : p.name}</small>
                      {p.status !== "accepted" && phase === "outgoing" && <em>{t("chat.calling")}</em>}
                    </div>
                  ))}
                </div>
                {remoteEntries.map((r) => <StreamAudio key={r.userId} stream={r.stream} />)}
              </div>
            )}

            {phase !== "active" && kind === "video" && (
              <p className="call-hint">{statusText}{others.length ? ` · ${others.map((p) => p.name).join(", ")}` : ""}</p>
            )}

            {note === "cam-unavailable" && <p className="call-note" role="status">{t("chat.callNoMedia")}</p>}
            {note === "listen-only" && <p className="call-note" role="status">{t("chat.callNoMedia")}</p>}
            {networkState === "offline" && <p className="call-note is-warn" role="status">{t("chat.callOffline")}</p>}
            {networkState === "reconnecting" && phase === "active" && <p className="call-note is-warn" role="status">{t("chat.callReconnecting")}</p>}
            {error === "negotiation-failed" && <p className="call-note is-warn" role="status">{t("chat.callNoTurn")}</p>}

            <div className="call-controls">
              <button type="button" className={`call-ctrl${micOn ? "" : " is-off"}`} onClick={toggleMic} aria-pressed={!micOn} aria-label={micOn ? t("chat.callMute") : t("chat.callUnmute")} disabled={!localStream?.getAudioTracks().length}>
                {micOn ? <Mic size={18} aria-hidden="true" /> : <MicOff size={18} aria-hidden="true" />}
              </button>
              {kind === "video" && (
                <button type="button" className={`call-ctrl${camOn ? "" : " is-off"}`} onClick={toggleCam} aria-pressed={!camOn} aria-label={camOn ? t("chat.callCameraOff") : t("chat.callCameraOn")} disabled={!localStream?.getVideoTracks().length}>
                  {camOn ? <Video size={18} aria-hidden="true" /> : <VideoOff size={18} aria-hidden="true" />}
                </button>
              )}
              <button type="button" className="call-ctrl is-end" onClick={() => void hangup()} aria-label={t("chat.callEnd")}>
                <PhoneOff size={18} aria-hidden="true" />
              </button>
            </div>
          </>
        )}

        {!isIncoming && (
          <div className="call-footnote">
            <ShieldAlert size={12} aria-hidden="true" />
            <span>{t("chat.callNoTurn")} {t("chat.callNotEncrypted")}</span>
          </div>
        )}
        {isIncoming && (
          <button type="button" className="call-small-close" onClick={() => void decline()} aria-label={t("chat.callDecline")}><X size={16} /></button>
        )}
        {!isIncoming && <span className="sr-only"><Volume2 size={12} /> {t("chat.callActive")}</span>}
      </div>
    </div>
  );
}
