/* Authenticated same-origin WebSocket client for live team chat.
 * The bearer access token is sent in the first JSON frame (never in the URL or
 * query string) and the connection is re-established with capped backoff. REST
 * endpoints remain the source of truth, so polling fallback works if sockets
 * are unavailable (for example behind a proxy that blocks upgrades). */
import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE, getOrgHeader, getToken } from "./api";

export type ChatEvent = { type: string; data: Record<string, any> };
export type RealtimeStatus = "connecting" | "live" | "reconnecting" | "offline";

function wsUrl(): string {
  const base = API_BASE.startsWith("http")
    ? API_BASE.replace(/^http/, "ws")
    : `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${API_BASE}`;
  return `${base.replace(/\/$/, "")}/v1/ws/chat`;
}

export function useChatSocket(onEvent: (event: ChatEvent) => void) {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  const wsRef = useRef<WebSocket | null>(null);
  const readyRef = useRef(false);
  const queueRef = useRef<string[]>([]);
  const attemptsRef = useRef(0);
  const unmountedRef = useRef(false);
  const reconnectTimer = useRef<number | null>(null);
  const pingTimer = useRef<number | null>(null);
  const [status, setStatus] = useState<RealtimeStatus>("connecting");

  const flush = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !readyRef.current) return;
    while (queueRef.current.length) {
      const next = queueRef.current.shift();
      if (next) ws.send(next);
    }
  }, []);

  const connect = useCallback(() => {
    if (unmountedRef.current) return;
    const token = getToken();
    if (!token) {
      setStatus("offline");
      return;
    }
    // Close any previous socket without letting its close handler schedule a second connect.
    const previous = wsRef.current;
    wsRef.current = null;
    if (previous) {
      previous.onclose = null;
      previous.onerror = null;
      previous.onmessage = null;
      try { previous.close(); } catch { /* ignore */ }
    }
    readyRef.current = false;
    setStatus(attemptsRef.current > 0 ? "reconnecting" : "connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      scheduleReconnect();
      return;
    }
    wsRef.current = ws;
    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      ws.send(JSON.stringify({ type: "auth", token, org_id: Number(getOrgHeader() || 0) || undefined }));
    };
    ws.onmessage = (ev) => {
      if (wsRef.current !== ws) return;
      let msg: any;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "ready") {
        readyRef.current = true;
        attemptsRef.current = 0;
        setStatus("live");
        flush();
        if (pingTimer.current) window.clearInterval(pingTimer.current);
        pingTimer.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
        }, 25000);
      }
      if (msg.type === "pong") return;
      handlerRef.current({ type: msg.type, data: msg.data || {} });
    };
    const drop = () => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      readyRef.current = false;
      if (pingTimer.current) { window.clearInterval(pingTimer.current); pingTimer.current = null; }
      if (unmountedRef.current) return;
      scheduleReconnect();
    };
    ws.onclose = drop;
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flush]);

  const scheduleReconnect = useCallback(() => {
    if (unmountedRef.current) return;
    setStatus("reconnecting");
    attemptsRef.current += 1;
    const delay = Math.min(15000, 800 * Math.pow(1.6, Math.min(attemptsRef.current, 6)));
    if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
    reconnectTimer.current = window.setTimeout(() => connect(), delay);
  }, [connect]);

  useEffect(() => {
    unmountedRef.current = false;
    attemptsRef.current = 0;
    connect();
    const onOnline = () => {
      if (!wsRef.current || wsRef.current.readyState > WebSocket.OPEN) {
        if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
        connect();
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && (!wsRef.current || wsRef.current.readyState > WebSocket.OPEN)) onOnline();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      unmountedRef.current = true;
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      if (pingTimer.current) window.clearInterval(pingTimer.current);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        try { ws.close(); } catch { /* ignore */ }
      }
    };
  }, [connect]);

  const send = useCallback((payload: Record<string, unknown>): boolean => {
    const raw = JSON.stringify(payload);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && readyRef.current) {
      ws.send(raw);
      return true;
    }
    // Keep only the newest typing signal per conversation plus control frames.
    if (payload.type === "typing") {
      const cid = payload.conversation_id;
      queueRef.current = queueRef.current.filter((item) => {
        try {
          const parsed = JSON.parse(item);
          return !(parsed.type === "typing" && parsed.conversation_id === cid);
        } catch { return true; }
      });
    }
    if (queueRef.current.length < 30) queueRef.current.push(raw);
    return false;
  }, []);

  return { status, send };
}
