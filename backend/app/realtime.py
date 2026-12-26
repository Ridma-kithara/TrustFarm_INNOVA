"""In-process WebSocket hub for live chat delivery, presence and call signalling.

Single-instance only: if the API is scaled horizontally this must be backed by a
shared pub/sub (for example Redis) so events reach sockets on other workers.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any, Optional

from fastapi import WebSocket

log = logging.getLogger("trustfarm.realtime")


@dataclass(eq=False)
class Connection:
    websocket: WebSocket
    user_id: int
    org_id: int
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def send(self, payload: dict[str, Any]) -> bool:
        try:
            async with self.send_lock:
                await self.websocket.send_json(payload)
            return True
        except Exception:
            return False


class ChatHub:
    def __init__(self) -> None:
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._connections: dict[tuple[int, int], set[Connection]] = {}
        self._by_ws: dict[int, Connection] = {}

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def register(self, conn: Connection) -> bool:
        """Register a socket. Returns True when this is the user's first live socket."""
        key = (conn.org_id, conn.user_id)
        bucket = self._connections.setdefault(key, set())
        first = len(bucket) == 0
        bucket.add(conn)
        self._by_ws[id(conn.websocket)] = conn
        return first

    def unregister(self, websocket: WebSocket) -> tuple[Optional[Connection], bool]:
        """Remove a socket. Returns (connection, went_offline)."""
        conn = self._by_ws.pop(id(websocket), None)
        if not conn:
            return None, False
        key = (conn.org_id, conn.user_id)
        bucket = self._connections.get(key)
        if bucket:
            bucket.discard(conn)
            if not bucket:
                self._connections.pop(key, None)
        return conn, key not in self._connections

    def online_user_ids(self, org_id: int, user_ids: Optional[set[int]] = None) -> list[int]:
        if user_ids is None:
            return sorted(uid for (oid, uid) in self._connections if oid == org_id)
        return sorted(uid for uid in user_ids if (org_id, uid) in self._connections)

    def is_online(self, org_id: int, user_id: int) -> bool:
        return bool(self._connections.get((org_id, user_id)))

    def connection_count(self, org_id: Optional[int] = None,
                         user_id: Optional[int] = None) -> int:
        if org_id is not None and user_id is not None:
            return len(self._connections.get((org_id, user_id), ()))
        total = 0
        for (oid, uid), bucket in self._connections.items():
            if org_id is not None and oid != org_id:
                continue
            if user_id is not None and uid != user_id:
                continue
            total += len(bucket)
        return total

    def stats(self) -> dict[str, int]:
        return {
            "connections": sum(len(b) for b in self._connections.values()),
            "online_users": len(self._connections),
            "orgs": len({org_id for org_id, _ in self._connections}),
        }

    async def send_to_users(self, org_id: int, user_ids: list[int],
                            payload: dict[str, Any], exclude_ws: Optional[WebSocket] = None) -> None:
        targets: list[Connection] = []
        for uid in set(user_ids):
            for conn in list(self._connections.get((org_id, uid), ())):
                if exclude_ws is not None and conn.websocket is exclude_ws:
                    continue
                targets.append(conn)
        if not targets:
            return
        await asyncio.gather(*(c.send(payload) for c in targets), return_exceptions=True)

    def broadcast_threadsafe(self, org_id: int, user_ids: list[int], payload: dict[str, Any]) -> None:
        """Schedule a broadcast from a sync FastAPI route without blocking the request."""
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            if loop.is_closed():
                return
            asyncio.run_coroutine_threadsafe(self.send_to_users(org_id, user_ids, payload), loop)
        except Exception:  # pragma: no cover - socket delivery must never fail the REST write
            log.warning("Realtime broadcast scheduling failed")

    def close_all(self) -> None:
        self._connections.clear()
        self._by_ws.clear()


hub = ChatHub()
