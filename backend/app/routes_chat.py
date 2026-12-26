"""Secure team communication: conversations, messages, media, receipts, calls signalling.

Every endpoint is tenant-scoped by the active organisation and PostgreSQL RLS, and
conversation reads/writes require an active conversation_participants row. WebSocket
delivery is an optimisation; REST remains the source of truth. Calls exchange only
WebRTC signalling through this backend; no E2EE or managed TURN/SFU is claimed.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import auth as auth_module, push, security_scan
from .auth import Actor, audit, can_access_farm, resolve_actor
from .config import settings
from .db import SessionLocal, get_db, set_context
from .models import (
    Attachment, CallParticipant, CallSession, Conversation, ConversationParticipant, ConversationPin,
    Farm, FarmAssignment, Membership, Message, MessageReaction, MessageStar, Notification, SessionRecord,
    UploadQuarantine, User,
)
from .realtime import Connection, hub

log = logging.getLogger("trustfarm.chat")
router = APIRouter(tags=["communication"])

MAX_PAGE = 100
ALLOWED_REACTIONS = ("👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "✅", "👀", "🌱", "🚜", "💧")
HEX_COLORS = ("#0f766e", "#15803d", "#1d4ed8", "#7c3aed", "#b45309", "#be123c", "#0369a1", "#4d7c0f")

# MIME allowlist with magic-byte validation. Unknown or executable formats are rejected.
_MIME_IMAGE = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"}
_MIME_AUDIO = {"audio/webm": ".webm", "audio/ogg": ".ogg", "audio/mp4": ".m4a", "audio/mpeg": ".mp3", "audio/wav": ".wav"}
_MIME_VIDEO = {"video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov"}
_MIME_OTHER = {"application/pdf": ".pdf", "text/plain": ".txt", "text/csv": ".csv", "application/zip": ".zip"}


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt else None


def _require(actor: Actor, *perms: str) -> None:
    if not any(p in actor.permissions for p in perms):
        raise HTTPException(403, "Insufficient permission")


def _require_chat(actor: Actor, write: bool = False) -> None:
    if write:
        if "chat.use" not in actor.permissions:
            raise HTTPException(403, "Your role cannot send messages in this workspace")
    elif not any(p in actor.permissions for p in ("chat.use", "chat.use_readonly")):
        raise HTTPException(403, "Chat access is not available for your role")


def _humanize(value: Optional[str]) -> str:
    return (value or "").replace("_", " ").strip().title()


def _farm_access(db: Session, actor: Actor, farm_id: int) -> Farm:
    farm = db.get(Farm, farm_id)
    if not farm or farm.org_id != actor.org_id or farm.status == "archived":
        raise HTTPException(404, "Farm not found")
    if not can_access_farm(actor, farm.id):
        raise HTTPException(404, "Farm not found")
    return farm


def _active_participants(db: Session, conversation_id: int) -> list[ConversationParticipant]:
    return list(db.scalars(
        select(ConversationParticipant).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.left_at.is_(None),
        ).order_by(ConversationParticipant.id)
    ).all())


def _participant(db: Session, actor: Actor, conversation_id: int) -> tuple[Conversation, ConversationParticipant]:
    c = db.get(Conversation, conversation_id)
    if not c or c.org_id != actor.org_id or c.archived_at:
        raise HTTPException(404, "Conversation not found")
    p = db.scalar(select(ConversationParticipant).where(
        ConversationParticipant.conversation_id == c.id,
        ConversationParticipant.user_id == actor.user.id,
        ConversationParticipant.left_at.is_(None),
    ))
    if not p:
        raise HTTPException(404, "Conversation not found")
    return c, p


def _names(db: Session, user_ids: set[int]) -> dict[int, dict]:
    if not user_ids:
        return {}
    return {u.id: {"name": u.name or u.email or "Member", "email": u.email}
            for u in db.scalars(select(User).where(User.id.in_(user_ids))).all()}


def _conv_title(c: Conversation, parts: list[ConversationParticipant], names: dict[int, dict],
                actor: Actor) -> str:
    if c.type == "direct":
        other = next((p for p in parts if p.user_id != actor.user.id), None)
        if other and other.user_id in names:
            return names[other.user_id]["name"]
        return "Direct message"
    return (c.name or "").strip() or f"{_humanize(c.type)} conversation"


def _conv_dict(db: Session, c: Conversation, actor: Actor) -> dict:
    p = db.scalar(select(ConversationParticipant).where(
        ConversationParticipant.conversation_id == c.id,
        ConversationParticipant.user_id == actor.user.id,
        ConversationParticipant.left_at.is_(None),
    ))
    parts = _active_participants(db, c.id)
    names = _names(db, {x.user_id for x in parts})
    farm = db.get(Farm, c.farm_id) if c.farm_id else None
    last = db.scalar(select(Message).where(Message.conversation_id == c.id)
                     .order_by(desc(Message.id)).limit(1))

    unread = 0
    if p:
        q = select(func.count(Message.id)).where(
            Message.conversation_id == c.id,
            Message.org_id == actor.org_id,
            Message.sender_user_id != actor.user.id,
        )
        if p.last_read_message_id:
            q = q.where(Message.id > p.last_read_message_id)
        elif p.last_read_at:
            q = q.where(Message.created_at > p.last_read_at)
        unread = int(db.scalar(q) or 0)

    last_sender = names.get(last.sender_user_id or -1, {}).get("name") if last and last.sender_user_id else None
    if last and last.sender_user_id and last_sender is None:
        u = db.get(User, last.sender_user_id)
        last_sender = (u.name or u.email) if u else None
    last_preview = "[deleted]" if (last and last.deleted_at) else (last.body[:240] if last else None)

    return {
        "id": c.id, "farm_id": c.farm_id, "farm_name": farm.name if farm else None,
        "type": c.type, "name": c.name, "title": _conv_title(c, parts, names, actor),
        "description": c.description, "avatar_color": c.avatar_color,
        "created_by": c.created_by, "created_at": _iso(c.created_at), "updated_at": _iso(c.updated_at),
        "archived_at": _iso(c.archived_at),
        "last_message": None if not last else {
            "id": last.id, "body": last_preview, "kind": last.kind,
            "created_at": _iso(last.created_at), "sender_user_id": last.sender_user_id,
            "sender_name": last_sender or "Member", "deleted": bool(last.deleted_at),
        },
        "unread": unread,
        "muted": bool(p.muted) if p else False,
        "pinned": bool(p and p.pinned_at),
        "pinned_at": _iso(p.pinned_at) if p else None,
        "archived": bool(p and p.archived_at),
        "is_owner": bool(p and p.role == "owner"),
        "participants": [
            {"user_id": x.user_id, "name": names.get(x.user_id, {}).get("name", "Member"),
             "role": x.role, "online": hub.is_online(actor.org_id, x.user_id)}
            for x in parts
        ],
        "member_count": len(parts),
        "can_manage": _can_manage(actor, c, p),
    }


def _can_manage(actor: Actor, c: Conversation, p: Optional[ConversationParticipant]) -> bool:
    if "chat.use" not in actor.permissions:
        return False
    if actor.role in ("owner", "admin") or c.created_by == actor.user.id:
        return True
    return bool(p and p.role in ("owner", "admin"))


def _peer_user_ids(db: Session, actor: Actor) -> list[int]:
    conv_ids = db.scalars(select(ConversationParticipant.conversation_id).where(
        ConversationParticipant.user_id == actor.user.id, ConversationParticipant.left_at.is_(None))).all()
    if not conv_ids:
        return [actor.user.id]
    peers = set(db.scalars(select(ConversationParticipant.user_id).where(
        ConversationParticipant.conversation_id.in_(conv_ids),
        ConversationParticipant.left_at.is_(None))).all())
    peers.add(actor.user.id)
    return sorted(peers)


def _emit(db: Session, org_id: int, conversation_id: int, payload: dict[str, Any],
          exclude_user_id: Optional[int] = None) -> None:
    try:
        user_ids = list(db.scalars(select(ConversationParticipant.user_id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.left_at.is_(None))).all())
        if exclude_user_id is not None:
            user_ids = [u for u in user_ids if u != exclude_user_id]
        hub.broadcast_threadsafe(org_id, user_ids, payload)
    except Exception:
        log.warning("Failed to schedule chat broadcast")


# ---------------------------------------------------------------------------
# Conversations and contacts
# ---------------------------------------------------------------------------
class ConversationIn(BaseModel):
    type: str = "direct"
    name: Optional[str] = Field(default=None, max_length=160)
    description: Optional[str] = Field(default=None, max_length=500)
    farm_id: Optional[int] = None
    participant_user_ids: list[int] = Field(default_factory=list)


class ConversationPatch(BaseModel):
    name: Optional[str] = Field(default=None, max_length=160)
    description: Optional[str] = Field(default=None, max_length=500)
    avatar_color: Optional[str] = Field(default=None, max_length=16)


class ParticipantIn(BaseModel):
    user_id: int


class ConversationStateIn(BaseModel):
    muted: Optional[bool] = None
    pinned: Optional[bool] = None
    archived: Optional[bool] = None


def _validated_member(db: Session, actor: Actor, user_id: int) -> Membership:
    m = db.scalar(select(Membership).where(
        Membership.org_id == actor.org_id, Membership.user_id == user_id, Membership.status == "active"))
    if not m:
        raise HTTPException(400, "Participant must be an active member of this organisation")
    u = db.get(User, user_id)
    if not u or u.status != "active":
        raise HTTPException(400, "Participant is not active")
    return m


def _check_participant_farm(db: Session, m: Membership, farm_id: Optional[int]) -> None:
    if farm_id is None:
        return
    if m.role in ("owner", "admin"):
        return
    assigned = db.scalar(select(FarmAssignment.id).where(
        FarmAssignment.membership_id == m.id, FarmAssignment.farm_id == farm_id))
    if not assigned:
        raise HTTPException(400, "Participant is not assigned to this farm")


@router.get("/conversations")
def list_conversations(archived: bool = False, q: Optional[str] = Query(default=None, max_length=100),
                       actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    rows_p = db.scalars(select(ConversationParticipant).where(
        ConversationParticipant.user_id == actor.user.id,
        ConversationParticipant.left_at.is_(None),
    )).all()
    if not rows_p:
        return []
    by_conv = {p.conversation_id: p for p in rows_p}
    rows = db.scalars(select(Conversation).where(
        Conversation.id.in_(list(by_conv)), Conversation.org_id == actor.org_id,
        Conversation.archived_at.is_(None))).all()
    out = []
    needle = (q or "").strip().lower()
    for c in rows:
        p = by_conv[c.id]
        if archived != bool(p.archived_at):
            continue
        item = _conv_dict(db, c, actor)
        if needle:
            hay = " ".join([
                item["title"] or "", c.description or "",
                " ".join(x["name"] for x in item["participants"]),
            ]).lower()
            if needle not in hay:
                continue
        out.append(item)

    def sort_key(item: dict):
        last = item.get("last_message")
        ts = (last or {}).get("created_at") or item.get("created_at") or ""
        return (0 if item["pinned"] else 1, "".join(chr(0x10FFFF - ord(ch)) for ch in ts))

    out.sort(key=sort_key)
    return out


@router.get("/chat/contacts")
def chat_contacts(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    rows = db.scalars(select(Membership).where(
        Membership.org_id == actor.org_id, Membership.status == "active",
        Membership.user_id != actor.user.id).order_by(Membership.id)).all()
    names = _names(db, {m.user_id for m in rows})
    return [{
        "user_id": m.user_id, "membership_id": m.id,
        "name": names.get(m.user_id, {}).get("name", "Member"),
        "role": m.role, "role_label": _humanize(m.role),
        "platform_staff": m.role in auth_module.PLATFORM_ROLES,
        "online": hub.is_online(actor.org_id, m.user_id),
    } for m in rows]


@router.post("/conversations", status_code=201)
def create_conversation(body: ConversationIn, request: Request,
                        actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    if body.type not in ("direct", "group", "farm"):
        raise HTTPException(400, "Invalid conversation type")
    others = [uid for uid in dict.fromkeys(body.participant_user_ids) if uid != actor.user.id]
    if body.type == "direct" and len(others) != 1:
        raise HTTPException(400, "Direct conversations require exactly one other participant")
    if body.type in ("group", "farm") and not others:
        raise HTTPException(400, "Group conversations require participants")
    if body.type in ("group", "farm") and not (body.name or "").strip():
        raise HTTPException(400, "Conversation name is required")
    if body.farm_id is not None:
        _farm_access(db, actor, body.farm_id)
    for uid in others:
        m = _validated_member(db, actor, uid)
        _check_participant_farm(db, m, body.farm_id)

    if body.type == "direct":
        # Find an existing active one-to-one conversation between the two users.
        mine = select(ConversationParticipant.conversation_id).where(
            ConversationParticipant.user_id == actor.user.id, ConversationParticipant.left_at.is_(None))
        theirs = select(ConversationParticipant.conversation_id).where(
            ConversationParticipant.user_id == others[0], ConversationParticipant.left_at.is_(None))
        existing = db.scalar(select(Conversation).where(
            Conversation.org_id == actor.org_id, Conversation.type == "direct",
            Conversation.archived_at.is_(None),
            Conversation.id.in_(mine), Conversation.id.in_(theirs),
        ).order_by(desc(Conversation.id)).limit(1))
        if existing:
            p = db.scalar(select(ConversationParticipant).where(
                ConversationParticipant.conversation_id == existing.id,
                ConversationParticipant.user_id == actor.user.id))
            if p and p.archived_at:
                p.archived_at = None
                p.updated_at = datetime.now(timezone.utc)
                db.commit()
            return _conv_dict(db, existing, actor)

    color = HEX_COLORS[(int(hashlib.sha256(f"{actor.org_id}:{body.type}:{(body.name or '')}".encode()).hexdigest()[:8], 16)) % len(HEX_COLORS)]
    c = Conversation(org_id=actor.org_id, farm_id=body.farm_id, type=body.type,
                     name=(body.name or "").strip() or None,
                     description=(body.description or "").strip() or None,
                     avatar_color=color, created_by=actor.user.id,
                     created_at=datetime.now(timezone.utc), updated_at=datetime.now(timezone.utc))
    db.add(c)
    db.flush()
    db.add(ConversationParticipant(org_id=actor.org_id, conversation_id=c.id, user_id=actor.user.id, role="owner"))
    for uid in others:
        db.add(ConversationParticipant(org_id=actor.org_id, conversation_id=c.id, user_id=uid, role="member"))
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="conversation.created",
          resource_type="conversation", resource_id=str(c.id),
          metadata={"type": c.type, "participants": len(others) + 1}, request=request)
    db.commit()
    out = _conv_dict(db, c, actor)
    _emit(db, actor.org_id, c.id, {"type": "conversation.created", "data": {"conversation_id": c.id}})
    return out


@router.get("/conversations/{conversation_id}")
def get_conversation(conversation_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, _ = _participant(db, actor, conversation_id)
    out = _conv_dict(db, c, actor)
    for part in out["participants"]:
        p = db.scalar(select(ConversationParticipant).where(
            ConversationParticipant.conversation_id == c.id,
            ConversationParticipant.user_id == part["user_id"]))
        part["joined_at"] = _iso(p.joined_at) if p else None
        part["can_remove"] = bool(
            (out["can_manage"] or part["user_id"] == actor.user.id)
            and part["user_id"] != c.created_by)
    return out


@router.patch("/conversations/{conversation_id}")
def update_conversation(conversation_id: int, body: ConversationPatch, request: Request,
                        actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, p = _participant(db, actor, conversation_id)
    if not _can_manage(actor, c, p):
        raise HTTPException(403, "Only conversation managers can edit details")
    if body.name is not None:
        name = body.name.strip()
        if c.type != "direct" and len(name) < 1:
            raise HTTPException(400, "Conversation name is required")
        c.name = name[:160] if c.type != "direct" else c.name
    if body.description is not None:
        c.description = body.description.strip()[:500] or None
    if body.avatar_color is not None:
        if body.avatar_color and not re.fullmatch(r"#[0-9a-fA-F]{6}", body.avatar_color):
            raise HTTPException(400, "Invalid colour")
        c.avatar_color = body.avatar_color or None
    c.updated_at = datetime.now(timezone.utc)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="conversation.updated",
          resource_type="conversation", resource_id=str(c.id), request=request)
    db.commit()
    out = _conv_dict(db, c, actor)
    _emit(db, actor.org_id, c.id, {"type": "conversation.updated", "data": {"conversation_id": c.id}})
    return out


@router.post("/conversations/{conversation_id}/participants", status_code=201)
def add_participant(conversation_id: int, body: ParticipantIn, request: Request,
                    actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, p = _participant(db, actor, conversation_id)
    if c.type == "direct":
        raise HTTPException(400, "Direct conversations cannot add participants")
    if not _can_manage(actor, c, p):
        raise HTTPException(403, "Only conversation managers can add participants")
    m = _validated_member(db, actor, body.user_id)
    _check_participant_farm(db, m, c.farm_id)
    existing = db.scalar(select(ConversationParticipant).where(
        ConversationParticipant.conversation_id == c.id,
        ConversationParticipant.user_id == body.user_id))
    now = datetime.now(timezone.utc)
    if existing:
        if existing.left_at is None:
            raise HTTPException(400, "Already a participant")
        existing.left_at = None
        existing.joined_at = now
        existing.archived_at = None
        existing.updated_at = now
    else:
        db.add(ConversationParticipant(org_id=actor.org_id, conversation_id=c.id,
                                       user_id=body.user_id, role="member", joined_at=now, updated_at=now))
    c.updated_at = now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="conversation.participant_added",
          resource_type="conversation", resource_id=str(c.id), metadata={"user_id": body.user_id}, request=request)
    db.commit()
    out = _conv_dict(db, c, actor)
    _emit(db, actor.org_id, c.id, {"type": "conversation.updated", "data": {"conversation_id": c.id}})
    return out


@router.delete("/conversations/{conversation_id}/participants/{user_id}")
def remove_participant(conversation_id: int, user_id: int, request: Request,
                       actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, p = _participant(db, actor, conversation_id)
    leaving_self = user_id == actor.user.id
    if leaving_self:
        if "chat.use" not in actor.permissions:
            raise HTTPException(403, "Your role is read-only and cannot leave conversations")
    elif not leaving_self:
        if "chat.use" not in actor.permissions or not _can_manage(actor, c, p):
            raise HTTPException(403, "Only conversation managers can remove participants")
    target = db.scalar(select(ConversationParticipant).where(
        ConversationParticipant.conversation_id == c.id,
        ConversationParticipant.user_id == user_id,
        ConversationParticipant.left_at.is_(None)))
    if not target:
        raise HTTPException(404, "Participant not found")
    if c.type == "direct" and not leaving_self:
        raise HTTPException(400, "Direct conversations cannot remove the other participant")
    now = datetime.now(timezone.utc)
    target.left_at = now
    target.updated_at = now
    c.updated_at = now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="conversation.participant_removed",
          resource_type="conversation", resource_id=str(c.id),
          metadata={"user_id": user_id, "left": leaving_self}, request=request)
    db.commit()
    _emit(db, actor.org_id, c.id, {"type": "conversation.updated", "data": {"conversation_id": c.id}})
    return {"ok": True}


@router.put("/conversations/{conversation_id}/state")
def update_conversation_state(conversation_id: int, body: ConversationStateIn,
                              actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, p = _participant(db, actor, conversation_id)
    now = datetime.now(timezone.utc)
    if body.muted is not None:
        p.muted = body.muted
    if body.pinned is not None:
        p.pinned_at = now if body.pinned else None
    if body.archived is not None:
        p.archived_at = now if body.archived else None
    p.updated_at = now
    db.commit()
    out = _conv_dict(db, c, actor)
    if body.archived is not None or body.pinned is not None:
        # Only this user's own sockets need a list refresh; emit to self.
        hub.broadcast_threadsafe(actor.org_id, [actor.user.id], {
            "type": "conversation.state", "data": {"conversation_id": c.id, "archived": out["archived"],
                                                    "pinned": out["pinned"], "muted": out["muted"]}})
    return out


# ---------------------------------------------------------------------------
# Messages, replies, receipts
# ---------------------------------------------------------------------------
class MessageIn(BaseModel):
    body: str = Field(default="", max_length=4000)
    reply_to_id: Optional[int] = None
    client_msg_id: Optional[str] = Field(default=None, max_length=80)


class MessageEditIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class ReactionIn(BaseModel):
    emoji: str = Field(min_length=1, max_length=16)


class ForwardIn(BaseModel):
    conversation_ids: list[int] = Field(min_length=1, max_length=20)


class ReadIn(BaseModel):
    last_message_id: Optional[int] = None


def _reaction_summary(rows: list[MessageReaction], actor_id: int) -> list[dict]:
    grouped: dict[str, dict] = {}
    for r in rows:
        item = grouped.setdefault(r.emoji, {"emoji": r.emoji, "count": 0, "mine": False, "user_ids": []})
        item["count"] += 1
        item["user_ids"].append(r.user_id)
        if r.user_id == actor_id:
            item["mine"] = True
    return list(grouped.values())


def _messages_out(db: Session, actor: Actor, conv: Conversation, rows: list[Message]) -> list[dict]:
    if not rows:
        return []
    ids = [m.id for m in rows]
    idset = set(ids)
    reply_ids = {m.reply_to_id for m in rows if m.reply_to_id and m.reply_to_id not in idset}
    reply_rows = list(db.scalars(select(Message).where(Message.id.in_(reply_ids))).all()) if reply_ids else []
    all_msgs = {m.id: m for m in [*rows, *reply_rows]}
    user_ids = {m.sender_user_id for m in all_msgs.values() if m.sender_user_id}
    names = _names(db, user_ids)
    reactions = list(db.scalars(select(MessageReaction).where(MessageReaction.message_id.in_(ids))).all()) if ids else []
    react_by: dict[int, list[MessageReaction]] = {}
    for r in reactions:
        react_by.setdefault(r.message_id, []).append(r)
    stars = set(db.scalars(select(MessageStar.message_id).where(
        MessageStar.user_id == actor.user.id, MessageStar.message_id.in_(ids))).all()) if ids else set()
    pins = set(db.scalars(select(ConversationPin.message_id).where(
        ConversationPin.conversation_id == conv.id, ConversationPin.message_id.in_(ids))).all()) if ids else set()
    atts = list(db.scalars(select(Attachment).where(Attachment.message_id.in_(ids)).order_by(Attachment.id)).all()) if ids else []
    att_by: dict[int, list[Attachment]] = {}
    for a in atts:
        att_by.setdefault(a.message_id, []).append(a)
    parts = _active_participants(db, conv.id)
    part_names = _names(db, {p.user_id for p in parts})

    def sender_name(uid: Optional[int]) -> str:
        if not uid:
            return "System"
        return names.get(uid, {}).get("name") or "Member"

    out = []
    for m in rows:
        reply = all_msgs.get(m.reply_to_id) if m.reply_to_id else None
        read_by = []
        if m.sender_user_id == actor.user.id and not m.deleted_at:
            for p in parts:
                if p.user_id == m.sender_user_id:
                    continue
                if p.last_read_message_id is not None:
                    read = p.last_read_message_id >= m.id
                elif p.last_read_at is not None:
                    read = p.last_read_at >= m.created_at
                else:
                    read = False
                if read:
                    read_by.append({"user_id": p.user_id, "name": part_names.get(p.user_id, {}).get("name", "Member"),
                                    "at": _iso(p.last_read_at)})
        out.append({
            "id": m.id, "conversation_id": m.conversation_id, "sender_user_id": m.sender_user_id,
            "sender_name": sender_name(m.sender_user_id), "body": m.body, "kind": m.kind or "text",
            "reply_to_id": m.reply_to_id,
            "reply_to": None if not reply else {
                "id": reply.id, "sender_user_id": reply.sender_user_id,
                "sender_name": sender_name(reply.sender_user_id),
                "body": "[deleted]" if reply.deleted_at else reply.body[:160],
                "kind": reply.kind, "deleted": bool(reply.deleted_at),
            },
            "created_at": _iso(m.created_at), "edited_at": _iso(m.edited_at),
            "deleted_at": _iso(m.deleted_at), "deleted": bool(m.deleted_at),
            "client_msg_id": m.client_msg_id, "forwarded_from_id": m.forwarded_from_id,
            "starred": m.id in stars, "pinned": m.id in pins,
            "reactions": _reaction_summary(react_by.get(m.id, []), actor.user.id),
            "attachments": [{
                "id": a.id, "filename": a.filename, "mime": a.mime, "size_bytes": a.size_bytes,
                "kind": a.kind or "file", "duration_ms": a.duration_ms,
                "scan_status": a.scan_status, "scan_engine": a.scan_engine,
                "scanned_at": _iso(a.scanned_at), "checksum": a.checksum,
            } for a in att_by.get(m.id, []) if not m.deleted_at],
            "read_by": read_by,
            "meta": m.meta or {},
        })
    return out


def _message_one(db: Session, actor: Actor, conv: Conversation, m: Message) -> dict:
    return _messages_out(db, actor, conv, [m])[0]


@router.get("/conversations/{conversation_id}/messages")
def list_messages(conversation_id: int, limit: int = Query(default=50, ge=1, le=MAX_PAGE),
                  before_id: Optional[int] = None, after_id: Optional[int] = None,
                  q: Optional[str] = Query(default=None, max_length=100),
                  actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, _ = _participant(db, actor, conversation_id)
    query = select(Message).where(Message.conversation_id == c.id, Message.org_id == actor.org_id)
    if before_id:
        query = query.where(Message.id < before_id)
    if after_id:
        query = query.where(Message.id > after_id).order_by(Message.id)
        if q and q.strip():
            query = query.where(Message.deleted_at.is_(None), Message.body.ilike(f"%{q.strip()}%"))
        rows = list(db.scalars(query.limit(limit)).all())
        return _messages_out(db, actor, c, rows)
    if q and q.strip():
        query = query.where(Message.deleted_at.is_(None), Message.body.ilike(f"%{q.strip()}%"))
    query = query.order_by(desc(Message.id)).limit(limit)
    rows = list(db.scalars(query).all())
    rows.reverse()
    return _messages_out(db, actor, c, rows)


def _mark_read(db: Session, c: Conversation, p: ConversationParticipant, last_id: Optional[int]) -> int:
    max_id = db.scalar(select(func.max(Message.id)).where(Message.conversation_id == c.id))
    target = max_id if last_id is None else min(int(last_id), int(max_id or 0))
    if target and (p.last_read_message_id is None or target > p.last_read_message_id):
        p.last_read_message_id = target
    elif p.last_read_message_id is None:
        p.last_read_message_id = target or 0
    now = datetime.now(timezone.utc)
    p.last_read_at = now
    p.updated_at = now
    return int(p.last_read_message_id or 0)


@router.post("/conversations/{conversation_id}/read")
def mark_conversation_read(conversation_id: int, body: ReadIn = ReadIn(),
                           actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, p = _participant(db, actor, conversation_id)
    last = _mark_read(db, c, p, body.last_message_id)
    db.commit()
    _emit(db, actor.org_id, c.id, {
        "type": "read.updated", "data": {
            "conversation_id": c.id, "user_id": actor.user.id,
            "last_read_message_id": last, "at": _iso(p.last_read_at),
        }}, exclude_user_id=actor.user.id)
    return {"ok": True, "last_read_message_id": last}


def _create_text_message(db: Session, actor: Actor, c: Conversation, p: ConversationParticipant,
                         body: str, reply_to_id: Optional[int], client_msg_id: Optional[str],
                         request: Optional[Request] = None) -> tuple[Message, bool]:
    if client_msg_id:
        existing = db.scalar(select(Message).where(
            Message.conversation_id == c.id, Message.sender_user_id == actor.user.id,
            Message.client_msg_id == client_msg_id))
        if existing:
            return existing, False
    if reply_to_id is not None:
        target = db.get(Message, reply_to_id)
        if not target or target.conversation_id != c.id:
            raise HTTPException(400, "Reply target not found in conversation")
    now = datetime.now(timezone.utc)
    m = Message(org_id=actor.org_id, conversation_id=c.id, sender_user_id=actor.user.id,
                body=body, kind="text", reply_to_id=reply_to_id, client_msg_id=client_msg_id,
                created_at=now, meta={})
    db.add(m)
    db.flush()
    c.updated_at = now
    _mark_read(db, c, p, m.id)
    if request is not None:
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="message.created",
              resource_type="message", resource_id=str(m.id), metadata={"conversation_id": c.id}, request=request)
    _notify_mentions(db, actor, c, m)
    return m, True


@router.post("/conversations/{conversation_id}/messages", status_code=201)
def post_message(conversation_id: int, body: MessageIn, request: Request,
                 actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, p = _participant(db, actor, conversation_id)
    text = body.body.strip()
    if not text:
        raise HTTPException(400, "Message cannot be empty")
    if len(text) > settings.chat_message_max_chars:
        raise HTTPException(400, f"Message exceeds {settings.chat_message_max_chars} characters")
    try:
        m, created = _create_text_message(db, actor, c, p, text, body.reply_to_id,
                                          (body.client_msg_id or "").strip() or None, request)
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = db.scalar(select(Message).where(
            Message.conversation_id == c.id, Message.sender_user_id == actor.user.id,
            Message.client_msg_id == body.client_msg_id))
        if not existing:
            raise HTTPException(409, "Message could not be saved")
        return _message_one(db, actor, c, existing)
    out = _message_one(db, actor, c, m)
    if created:
        _emit(db, actor.org_id, c.id, {"type": "message.created", "data": out})
    return out


def _notify_mentions(db: Session, actor: Actor, c: Conversation, m: Message) -> None:
    if m.kind != "text" or not m.body:
        return
    parts = _active_participants(db, c.id)
    recipients = [p.user_id for p in parts if p.user_id != actor.user.id]
    if not recipients:
        return
    text = m.body
    target_ids = []
    for uid in recipients:
        if c.type == "direct":
            target_ids.append(uid)
        else:
            u = db.get(User, uid)
            handle = f"@{u.name}" if u and u.name else None
            if handle and handle.lower() in text.lower():
                target_ids.append(uid)
    if not target_ids:
        return
    title = f"{actor.user.name or 'Teammate'} in {c.name or 'direct message'}"
    preview = text[:140]
    for uid in target_ids:
        push.create_notification(db, org_id=actor.org_id, user_id=uid,
                                 type_="chat.mention" if c.type != "direct" else "chat.direct",
                                 title=title, body=preview, resource_type="conversation",
                                 resource_id=str(c.id), severity="info")


@router.patch("/conversations/{conversation_id}/messages/{message_id}")
def edit_message(conversation_id: int, message_id: int, body: MessageEditIn, request: Request,
                 actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, _ = _participant(db, actor, conversation_id)
    m = db.get(Message, message_id)
    if not m or m.conversation_id != c.id or m.org_id != actor.org_id:
        raise HTTPException(404, "Message not found")
    if m.deleted_at:
        raise HTTPException(400, "Deleted messages cannot be edited")
    if m.sender_user_id != actor.user.id:
        raise HTTPException(403, "Only the sender can edit a message")
    if m.kind != "text":
        raise HTTPException(400, "Only text messages can be edited")
    text = body.body.strip()
    if not text:
        raise HTTPException(400, "Message cannot be empty")
    m.body = text[:settings.chat_message_max_chars]
    m.edited_at = datetime.now(timezone.utc)
    m.meta = {**(m.meta or {}), "edited": True}
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="message.edited",
          resource_type="message", resource_id=str(m.id), metadata={"conversation_id": c.id}, request=request)
    db.commit()
    out = _message_one(db, actor, c, m)
    _emit(db, actor.org_id, c.id, {"type": "message.updated", "data": out})
    return out


@router.delete("/conversations/{conversation_id}/messages/{message_id}")
def delete_message(conversation_id: int, message_id: int, request: Request,
                   actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, _ = _participant(db, actor, conversation_id)
    m = db.get(Message, message_id)
    if not m or m.conversation_id != c.id or m.org_id != actor.org_id:
        raise HTTPException(404, "Message not found")
    if m.sender_user_id != actor.user.id and actor.role not in ("owner", "admin"):
        raise HTTPException(403, "Only the sender or an administrator can delete a message")
    if m.deleted_at:
        return {"ok": True}
    now = datetime.now(timezone.utc)
    m.deleted_at = now
    m.body = "[deleted]"
    m.kind = "text"
    m.meta = {**(m.meta or {}), "deleted": True}
    for table in (MessageReaction, MessageStar, ConversationPin):
        for row in db.scalars(select(table).where(table.message_id == m.id)).all():
            db.delete(row)
    atts = list(db.scalars(select(Attachment).where(Attachment.message_id == m.id)).all())
    for a in atts:
        other = db.scalar(select(Attachment.id).where(
            Attachment.storage_key == a.storage_key, Attachment.id != a.id).limit(1))
        db.delete(a)
        if not other:
            _remove_media_file(a.storage_key)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="message.deleted",
          resource_type="message", resource_id=str(m.id), metadata={"conversation_id": c.id}, request=request)
    db.commit()
    out = _message_one(db, actor, c, m)
    _emit(db, actor.org_id, c.id, {"type": "message.updated", "data": out})
    return {"ok": True, "message": out}


@router.post("/conversations/{conversation_id}/messages/{message_id}/reactions")
def toggle_reaction(conversation_id: int, message_id: int, body: ReactionIn,
                    actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, _ = _participant(db, actor, conversation_id)
    m = db.get(Message, message_id)
    if not m or m.conversation_id != c.id or m.org_id != actor.org_id or m.deleted_at:
        raise HTTPException(404, "Message not found")
    emoji = body.emoji.strip()
    if emoji not in ALLOWED_REACTIONS:
        raise HTTPException(400, "Unsupported reaction")
    existing = db.scalar(select(MessageReaction).where(
        MessageReaction.message_id == m.id, MessageReaction.user_id == actor.user.id,
        MessageReaction.emoji == emoji))
    if existing:
        db.delete(existing)
        added = False
    else:
        db.add(MessageReaction(org_id=actor.org_id, message_id=m.id, user_id=actor.user.id, emoji=emoji))
        added = True
    db.commit()
    rows = list(db.scalars(select(MessageReaction).where(MessageReaction.message_id == m.id)).all())
    out = _reaction_summary(rows, actor.user.id)
    _emit(db, actor.org_id, c.id, {"type": "message.reaction", "data": {
        "conversation_id": c.id, "message_id": m.id, "reactions": out}})
    return {"message_id": m.id, "added": added, "reactions": out}


@router.post("/conversations/{conversation_id}/messages/{message_id}/star")
def toggle_star(conversation_id: int, message_id: int,
                actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, _ = _participant(db, actor, conversation_id)
    m = db.get(Message, message_id)
    if not m or m.conversation_id != c.id or m.org_id != actor.org_id or m.deleted_at:
        raise HTTPException(404, "Message not found")
    existing = db.scalar(select(MessageStar).where(
        MessageStar.message_id == m.id, MessageStar.user_id == actor.user.id))
    if existing:
        db.delete(existing)
        starred = False
    else:
        db.add(MessageStar(org_id=actor.org_id, message_id=m.id, user_id=actor.user.id))
        starred = True
    db.commit()
    return {"message_id": m.id, "starred": starred}


@router.post("/conversations/{conversation_id}/messages/{message_id}/pin")
def toggle_pin(conversation_id: int, message_id: int, request: Request,
               actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, _ = _participant(db, actor, conversation_id)
    m = db.get(Message, message_id)
    if not m or m.conversation_id != c.id or m.org_id != actor.org_id or m.deleted_at:
        raise HTTPException(404, "Message not found")
    existing = db.scalar(select(ConversationPin).where(
        ConversationPin.conversation_id == c.id, ConversationPin.message_id == m.id))
    if existing:
        db.delete(existing)
        pinned = False
    else:
        count = int(db.scalar(select(func.count(ConversationPin.id)).where(
            ConversationPin.conversation_id == c.id)) or 0)
        if count >= 20:
            raise HTTPException(400, "A conversation can have at most 20 pinned messages")
        db.add(ConversationPin(org_id=actor.org_id, conversation_id=c.id, message_id=m.id,
                               pinned_by=actor.user.id))
        pinned = True
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id,
          action="message.pinned" if pinned else "message.unpinned",
          resource_type="message", resource_id=str(m.id), metadata={"conversation_id": c.id}, request=request)
    db.commit()
    _emit(db, actor.org_id, c.id, {"type": "message.pin", "data": {
        "conversation_id": c.id, "message_id": m.id, "pinned": pinned}})
    return {"message_id": m.id, "pinned": pinned}


@router.get("/conversations/{conversation_id}/pins")
def list_pins(conversation_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, _ = _participant(db, actor, conversation_id)
    rows = list(db.scalars(select(Message).join(
        ConversationPin, ConversationPin.message_id == Message.id).where(
        ConversationPin.conversation_id == c.id, Message.deleted_at.is_(None)
    ).order_by(desc(ConversationPin.created_at)).limit(20)).all())
    return _messages_out(db, actor, c, rows)


@router.post("/conversations/{conversation_id}/messages/{message_id}/forward")
def forward_message(conversation_id: int, message_id: int, body: ForwardIn, request: Request,
                    actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, _ = _participant(db, actor, conversation_id)
    src = db.get(Message, message_id)
    if not src or src.conversation_id != c.id or src.org_id != actor.org_id or src.deleted_at:
        raise HTTPException(404, "Message not found")
    targets = [cid for cid in dict.fromkeys(body.conversation_ids) if cid != c.id]
    if not targets:
        raise HTTPException(400, "Choose at least one other conversation")
    resolved = []
    for cid in targets:
        tc, tp = _participant(db, actor, cid)
        resolved.append((tc, tp))
    src_atts = list(db.scalars(select(Attachment).where(Attachment.message_id == src.id)).all())
    now = datetime.now(timezone.utc)
    created_pairs: list[tuple[Conversation, Message]] = []
    for tc, tp in resolved:
        copy = Message(org_id=actor.org_id, conversation_id=tc.id, sender_user_id=actor.user.id,
                       body=src.body, kind=src.kind, reply_to_id=None, forwarded_from_id=src.id,
                       created_at=now, meta={"forwarded": True, "forwarded_from": src.id})
        db.add(copy)
        db.flush()
        for a in src_atts:
            db.add(Attachment(org_id=actor.org_id, uploader_id=actor.user.id, storage_key=a.storage_key,
                              filename=a.filename, mime=a.mime, size_bytes=a.size_bytes, checksum=a.checksum,
                              scan_status=a.scan_status, scan_engine=a.scan_engine, scan_detail=a.scan_detail,
                              scanned_at=a.scanned_at, kind=a.kind, duration_ms=a.duration_ms, message_id=copy.id))
        tc.updated_at = now
        _mark_read(db, tc, tp, copy.id)
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="message.forwarded",
              resource_type="message", resource_id=str(copy.id),
              metadata={"source_message_id": src.id, "conversation_id": tc.id}, request=request)
        created_pairs.append((tc, copy))
    db.commit()
    result = []
    for tc, copy in created_pairs:
        out = _message_one(db, actor, tc, copy)
        _emit(db, actor.org_id, tc.id, {"type": "message.created", "data": out})
        result.append({"conversation_id": tc.id, "message": out})
    return {"ok": True, "created": result}


@router.get("/chat/search")
def search_messages(q: str = Query(min_length=1, max_length=100), limit: int = Query(default=30, ge=1, le=100),
                    actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    needle = q.strip()
    if not needle:
        return []
    conv_ids = select(ConversationParticipant.conversation_id).where(
        ConversationParticipant.user_id == actor.user.id,
        ConversationParticipant.left_at.is_(None))
    rows = list(db.scalars(select(Message).join(
        Conversation, Conversation.id == Message.conversation_id).where(
        Message.org_id == actor.org_id, Message.deleted_at.is_(None),
        Message.conversation_id.in_(conv_ids), Message.body.ilike(f"%{needle}%"),
        Conversation.archived_at.is_(None),
    ).order_by(desc(Message.id)).limit(limit)).all())
    if not rows:
        return []
    convs = {c.id: c for c in db.scalars(select(Conversation).where(
        Conversation.id.in_({m.conversation_id for m in rows}))).all()}
    out = []
    for m in rows:
        c = convs.get(m.conversation_id)
        if not c:
            continue
        msg = _message_one(db, actor, c, m)
        cd = _conv_dict(db, c, actor)
        out.append({"conversation_id": c.id, "conversation_title": cd["title"],
                    "conversation_type": c.type, "message": msg})
    return out


@router.get("/chat/starred")
def list_starred(limit: int = Query(default=50, ge=1, le=100),
                 actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    rows = list(db.scalars(select(MessageStar).where(
        MessageStar.user_id == actor.user.id, MessageStar.org_id == actor.org_id
    ).order_by(desc(MessageStar.created_at)).limit(limit)).all())
    out = []
    for star in rows:
        m = db.get(Message, star.message_id)
        if not m or m.deleted_at or m.org_id != actor.org_id:
            continue
        try:
            c, _ = _participant(db, actor, m.conversation_id)
        except HTTPException:
            continue
        cd = _conv_dict(db, c, actor)
        out.append({"conversation_id": c.id, "conversation_title": cd["title"],
                    "message": _message_one(db, actor, c, m)})
    return out


# ---------------------------------------------------------------------------
# Attachments / voice notes
# ---------------------------------------------------------------------------
def _media_root() -> Path:
    return Path(settings.tf_media_dir)


def _remove_media_file(storage_key: str) -> None:
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{1,8}", storage_key or ""):
        return
    try:
        (_media_root() / storage_key).unlink(missing_ok=True)
    except OSError:
        log.warning("Could not remove media file")


def _sanitize_filename(raw: str) -> str:
    name = os.path.basename((raw or "file").replace("\\", "/"))
    name = re.sub(r"[\x00-\x1f\x7f\"<>|:*?]", "", name).strip().strip(".")
    if not name:
        name = "file"
    return name[:160]


def _normalize_mime(raw: str, filename: str) -> str:
    mime = (raw or "").split(";")[0].strip().lower()
    if not mime or mime == "application/octet-stream":
        ext = os.path.splitext(filename)[1].lower()
        for table in (_MIME_IMAGE, _MIME_AUDIO, _MIME_VIDEO, _MIME_OTHER):
            for m, e in table.items():
                if e == ext:
                    return m
    aliases = {"image/jpg": "image/jpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav",
               "audio/mp3": "audio/mpeg", "text/x-csv": "text/csv"}
    return aliases.get(mime, mime)


def _magic_ok(mime: str, data: bytes) -> bool:
    if mime == "image/jpeg":
        return data[:3] == b"\xff\xd8\xff"
    if mime == "image/png":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if mime == "image/gif":
        return data[:6] in (b"GIF87a", b"GIF89a")
    if mime == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if mime == "audio/webm" or mime == "video/webm":
        return data[:4] == b"\x1aE\xdf\xa3"
    if mime == "audio/ogg":
        return data[:4] == b"OggS"
    if mime in ("audio/mp4", "video/mp4", "video/quicktime"):
        return len(data) >= 12 and data[4:8] == b"ftyp"
    if mime == "audio/mpeg":
        return data[:3] == b"ID3" or (len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0)
    if mime == "audio/wav":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE"
    if mime == "application/pdf":
        return data[:5] == b"%PDF-"
    if mime == "application/zip":
        return data[:4] in (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
    if mime in ("text/plain", "text/csv"):
        if b"\x00" in data[:4096]:
            return False
        try:
            data[:65536].decode("utf-8")
            return True
        except UnicodeDecodeError:
            return False
    return False


def _attachment_kind(mime: str) -> str:
    if mime in _MIME_IMAGE:
        return "image"
    if mime in _MIME_AUDIO:
        return "voice"
    if mime in _MIME_VIDEO:
        return "video"
    return "file"


@router.post("/conversations/{conversation_id}/attachments", status_code=201)
async def upload_attachment(conversation_id: int, request: Request,
                            filename: str = Query(default="file", max_length=200),
                            kind: str = Query(default="file"),
                            caption: str = Query(default="", max_length=4000),
                            duration_ms: Optional[int] = Query(default=None, ge=0, le=3_600_000),
                            reply_to_id: Optional[int] = Query(default=None),
                            client_msg_id: Optional[str] = Query(default=None, max_length=80),
                            actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, p = _participant(db, actor, conversation_id)
    if kind not in ("image", "file", "voice", "video"):
        raise HTTPException(400, "Invalid attachment kind")
    length_header = request.headers.get("content-length")
    if length_header and length_header.isdigit() and int(length_header) > settings.chat_upload_max_bytes:
        raise HTTPException(413, f"File exceeds the {settings.chat_upload_max_bytes // (1024 * 1024)} MB upload limit")
    data = await request.body()
    if not data:
        raise HTTPException(400, "File is empty")
    if len(data) > settings.chat_upload_max_bytes:
        raise HTTPException(413, f"File exceeds the {settings.chat_upload_max_bytes // (1024 * 1024)} MB upload limit")
    safe_name = _sanitize_filename(filename)
    mime = _normalize_mime(request.headers.get("content-type", ""), safe_name)
    ext = (_MIME_IMAGE | _MIME_AUDIO | _MIME_VIDEO | _MIME_OTHER).get(mime)
    if not ext:
        raise HTTPException(415, "Unsupported file type")
    if not _magic_ok(mime, data):
        raise HTTPException(415, "File content does not match its type")
    inferred = _attachment_kind(mime)
    if kind == "voice" and inferred != "voice":
        raise HTTPException(400, "Voice notes must be an allowed audio format")
    if kind == "image" and inferred != "image":
        raise HTTPException(400, "Image uploads must be JPEG, PNG, WebP or GIF")
    if kind == "video" and inferred != "video":
        raise HTTPException(400, "Video uploads must be MP4, WebM or QuickTime")
    if caption.strip():
        if len(caption.strip()) > settings.chat_message_max_chars:
            raise HTTPException(400, "Caption is too long")
    if reply_to_id is not None:
        target = db.get(Message, reply_to_id)
        if not target or target.conversation_id != c.id:
            raise HTTPException(400, "Reply target not found in conversation")
    if client_msg_id:
        existing = db.scalar(select(Message).where(
            Message.conversation_id == c.id, Message.sender_user_id == actor.user.id,
            Message.client_msg_id == client_msg_id))
        if existing:
            return _message_one(db, actor, c, existing)

    checksum = hashlib.sha256(data).hexdigest()
    # Scan bytes before they are written to the served media volume. Unscanned or
    # failed scans are never silently treated as trusted.
    scan = await asyncio.to_thread(security_scan.scan_upload, data)
    now = datetime.now(timezone.utc)
    scan_detail = (scan.detail or (f"signature:{scan.signature}" if scan.signature else "ok"))[:200]
    if scan.status == "infected":
        try:
            quarantine_key = await asyncio.to_thread(security_scan.quarantine_bytes, data)
        except security_scan.QuarantineError as exc:
            audit(db, org_id=actor.org_id, actor_user_id=actor.user.id,
                  action="message.attachment_quarantine_failed", resource_type="conversation",
                  resource_id=str(c.id),
                  metadata={"conversation_id": c.id, "mime": mime, "size_bytes": len(data),
                            "engine": scan.engine, "reason": str(exc)[:120]},
                  request=request)
            db.commit()
            raise HTTPException(503, "Malware was detected but quarantine storage is unavailable; upload rejected")
        db.add(UploadQuarantine(
            org_id=actor.org_id, uploader_id=actor.user.id, conversation_id=c.id,
            filename=safe_name, mime=mime, size_bytes=len(data), checksum=checksum,
            storage_key=quarantine_key, signature=(scan.signature or "malware")[:200],
            engine=scan.engine, status="quarantined", created_at=now))
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id,
              action="message.attachment_quarantined", resource_type="conversation",
              resource_id=str(c.id),
              metadata={"conversation_id": c.id, "mime": mime, "size_bytes": len(data),
                        "engine": scan.engine, "signature": (scan.signature or "malware")[:200]},
              request=request)
        db.commit()
        raise HTTPException(422, "File failed malware scanning and was quarantined")
    if scan.status == "error" and settings.clamav_fail_closed:
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id,
              action="message.attachment_scan_failed", resource_type="conversation",
              resource_id=str(c.id),
              metadata={"conversation_id": c.id, "mime": mime, "size_bytes": len(data),
                        "engine": scan.engine, "detail": scan_detail},
              request=request)
        db.commit()
        raise HTTPException(503, "Malware scanning is unavailable; upload rejected")
    storage_key = f"{uuid.uuid4().hex}{ext}"
    root = _media_root()
    root.mkdir(parents=True, exist_ok=True)
    path = root / storage_key
    await asyncio.to_thread(path.write_bytes, data)
    try:
        os.chmod(path, 0o640)
    except OSError:
        pass
    stored_status = scan.status if scan.status in ("clean", "unscanned", "error") else "scan_failed"
    if stored_status == "error":
        stored_status = "scan_failed"
    try:
        m = Message(org_id=actor.org_id, conversation_id=c.id, sender_user_id=actor.user.id,
                    body=caption.strip(), kind=kind,
                    reply_to_id=reply_to_id, client_msg_id=(client_msg_id or "").strip() or None,
                    created_at=now, meta={"duration_ms": duration_ms} if duration_ms is not None else {})
        db.add(m)
        db.flush()
        db.add(Attachment(org_id=actor.org_id, uploader_id=actor.user.id, storage_key=storage_key,
                          filename=safe_name, mime=mime, size_bytes=len(data), checksum=checksum,
                          scan_status=stored_status, scan_engine=scan.engine, scan_detail=scan_detail,
                          scanned_at=now if scan.status == "clean" else None, kind=kind,
                          duration_ms=duration_ms, message_id=m.id))
        c.updated_at = now
        _mark_read(db, c, p, m.id)
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="message.attachment_uploaded",
              resource_type="message", resource_id=str(m.id),
              metadata={"conversation_id": c.id, "kind": kind, "mime": mime, "size_bytes": len(data),
                        "scan_status": stored_status, "scan_engine": scan.engine},
              request=request)
        db.commit()
    except Exception:
        db.rollback()
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    out = _message_one(db, actor, c, m)
    _emit(db, actor.org_id, c.id, {"type": "message.created", "data": out})
    return out


@router.get("/attachments/{attachment_id}")
def download_attachment(attachment_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    att = db.get(Attachment, attachment_id)
    if not att or att.org_id != actor.org_id:
        raise HTTPException(404, "Attachment not found")
    msg = db.get(Message, att.message_id) if att.message_id else None
    if not msg or msg.org_id != actor.org_id or msg.deleted_at:
        raise HTTPException(404, "Attachment not found")
    _participant(db, actor, msg.conversation_id)
    if settings.clamav_require_clean_download and att.scan_status != "clean":
        raise HTTPException(409, "Attachment has not passed malware scanning")
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-z0-9]{1,8}", att.storage_key or ""):
        raise HTTPException(404, "Attachment not found")
    path = _media_root() / att.storage_key
    if not path.is_file():
        raise HTTPException(404, "Attachment file is unavailable")
    inline = att.mime in _MIME_IMAGE or att.mime in _MIME_AUDIO or att.mime in _MIME_VIDEO
    response = FileResponse(path, media_type=att.mime, filename=att.filename,
                            content_disposition_type="inline" if inline else "attachment",
                            headers={"Cache-Control": "private, no-store",
                                     "X-Content-Type-Options": "nosniff",
                                     "Content-Security-Policy": "sandbox"})
    return response


# ---------------------------------------------------------------------------
# Calls (signalling only; media is peer-to-peer WebRTC)
# ---------------------------------------------------------------------------
class CallIn(BaseModel):
    kind: str = "audio"


def _call_dict(db: Session, call: CallSession, actor: Actor) -> dict:
    rows = list(db.scalars(select(CallParticipant).where(CallParticipant.call_id == call.id)
                           .order_by(CallParticipant.id)).all())
    names = _names(db, {r.user_id for r in rows} | {call.initiator_id})
    c = db.get(Conversation, call.conversation_id)
    parts = _active_participants(db, c.id) if c else []
    mine = next((r for r in rows if r.user_id == actor.user.id), None)
    return {
        "id": call.id, "conversation_id": call.conversation_id,
        "conversation_title": _conv_title(c, parts, names, actor) if c else None,
        "kind": call.kind, "status": call.status, "initiator_id": call.initiator_id,
        "initiator_name": names.get(call.initiator_id, {}).get("name", "Member"),
        "created_at": _iso(call.created_at), "accepted_at": _iso(call.accepted_at),
        "started_at": _iso(call.started_at), "ended_at": _iso(call.ended_at),
        "ended_by": call.ended_by,
        "my_status": mine.status if mine else None,
        "participants": [{
            "user_id": r.user_id, "name": names.get(r.user_id, {}).get("name", "Member"),
            "status": r.status, "joined_at": _iso(r.joined_at), "left_at": _iso(r.left_at),
            "online": hub.is_online(actor.org_id, r.user_id),
        } for r in rows],
    }


def _call_access(db: Session, actor: Actor, call_id: int) -> tuple[CallSession, CallParticipant]:
    _require_chat(actor)
    call = db.get(CallSession, call_id)
    if not call or call.org_id != actor.org_id:
        raise HTTPException(404, "Call not found")
    _participant(db, actor, call.conversation_id)
    cp = db.scalar(select(CallParticipant).where(
        CallParticipant.call_id == call.id, CallParticipant.user_id == actor.user.id))
    if not cp:
        raise HTTPException(404, "Call not found")
    return call, cp


def _call_emit(db: Session, call: CallSession, event_type: str, extra: Optional[dict] = None) -> None:
    rows = list(db.scalars(select(CallParticipant).where(CallParticipant.call_id == call.id)).all())
    data = {"call_id": call.id, "conversation_id": call.conversation_id, "status": call.status}
    if extra:
        data.update(extra)
    hub.broadcast_threadsafe(call.org_id, [r.user_id for r in rows],
                             {"type": event_type, "data": data})


@router.get("/chat/ice-config")
def ice_config(actor: Actor = Depends(resolve_actor)):
    _require_chat(actor)
    servers: list[dict] = []
    stun_urls = [u.strip() for u in (settings.webrtc_stun_urls or "").split(",") if u.strip()]
    if stun_urls:
        servers.append({"urls": stun_urls})
    turn_urls = [u.strip() for u in ((settings.webrtc_turn_urls or settings.webrtc_turn_url or "")).split(",")
                 if u.strip()]
    turn_username = settings.webrtc_turn_username
    turn_credential = settings.webrtc_turn_credential
    turn_ephemeral = False
    turn_ttl = max(60, int(settings.webrtc_turn_ttl_seconds))
    if turn_urls and settings.webrtc_turn_shared_secret:
        expiry = int(datetime.now(timezone.utc).timestamp()) + turn_ttl
        turn_username = f"{expiry}:{actor.user.id}"
        digest = hmac.new(settings.webrtc_turn_shared_secret.encode("utf-8"),
                          turn_username.encode("utf-8"), hashlib.sha1).digest()
        turn_credential = base64.b64encode(digest).decode("ascii")
        turn_ephemeral = True
    turn_configured = bool(turn_urls and turn_username and turn_credential)
    if turn_configured:
        entry: dict[str, Any] = {"urls": turn_urls if len(turn_urls) > 1 else turn_urls[0],
                                 "username": turn_username, "credential": turn_credential}
        if turn_ephemeral:
            entry["ttl_seconds"] = turn_ttl
        servers.append(entry)
    return {
        "ice_servers": servers, "stun_configured": bool(stun_urls), "turn_configured": turn_configured,
        "turn_ephemeral": turn_ephemeral,
        "turn_ttl_seconds": turn_ttl if turn_configured else None,
        "sfu": {"configured": False,
                "note": settings.webrtc_sfu_note or
                        "WebRTC peer-to-peer mesh only; no SFU is deployed. Large group calls are not supported."},
        "note": ("WebRTC media is peer-to-peer. No E2EE claim is made beyond WebRTC transport security. "
                 "Configure STUN/TURN for reliable calls across networks; without TURN some calls will fail. "
                 "Calls are limited to 4 participants and rely on an in-process single-instance signalling hub."),
    }


@router.post("/conversations/{conversation_id}/calls", status_code=201)
def start_call(conversation_id: int, body: CallIn, request: Request,
               actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor, write=True)
    c, _ = _participant(db, actor, conversation_id)
    if body.kind not in ("audio", "video"):
        raise HTTPException(400, "Call kind must be audio or video")
    parts = _active_participants(db, c.id)
    if len(parts) < 2:
        raise HTTPException(400, "There is nobody else in this conversation to call")
    if len(parts) > settings.call_max_participants:
        raise HTTPException(400, f"Group calls support up to {settings.call_max_participants} participants")
    active = db.scalar(select(CallSession.id).where(
        CallSession.conversation_id == c.id,
        CallSession.status.in_(("ringing", "active"))).limit(1))
    if active:
        raise HTTPException(409, "There is already an active call in this conversation")
    now = datetime.now(timezone.utc)
    call = CallSession(org_id=actor.org_id, conversation_id=c.id, initiator_id=actor.user.id,
                       kind=body.kind, status="ringing", started_at=now, created_at=now, meta={})
    db.add(call)
    db.flush()
    db.add(CallParticipant(org_id=actor.org_id, call_id=call.id, user_id=actor.user.id,
                           status="accepted", joined_at=now, created_at=now))
    for p in parts:
        if p.user_id != actor.user.id:
            db.add(CallParticipant(org_id=actor.org_id, call_id=call.id, user_id=p.user_id,
                                   status="invited", created_at=now))
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="call.started",
          resource_type="call", resource_id=str(call.id),
          metadata={"conversation_id": c.id, "kind": body.kind, "participants": len(parts)}, request=request)
    db.commit()
    out = _call_dict(db, call, actor)
    _call_emit(db, call, "call.incoming", {"call": out})
    return out


@router.get("/calls/{call_id}")
def get_call(call_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    call, _ = _call_access(db, actor, call_id)
    return _call_dict(db, call, actor)


@router.get("/conversations/{conversation_id}/calls")
def list_calls(conversation_id: int, limit: int = Query(default=20, ge=1, le=50),
               actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_chat(actor)
    c, _ = _participant(db, actor, conversation_id)
    rows = list(db.scalars(select(CallSession).where(
        CallSession.conversation_id == c.id, CallSession.org_id == actor.org_id
    ).order_by(desc(CallSession.id)).limit(limit)).all())
    return [_call_dict(db, r, actor) for r in rows]


@router.post("/calls/{call_id}/accept")
def accept_call(call_id: int, request: Request, actor: Actor = Depends(resolve_actor),
                db: Session = Depends(get_db)):
    call, cp = _call_access(db, actor, call_id)
    if "chat.use" not in actor.permissions:
        raise HTTPException(403, "Insufficient permission")
    if call.status not in ("ringing", "active"):
        raise HTTPException(400, "This call is no longer available")
    if cp.status == "declined":
        raise HTTPException(400, "You already declined this call")
    if cp.status == "left":
        raise HTTPException(400, "You already left this call")
    active_count = int(db.scalar(select(func.count(CallParticipant.id)).where(
        CallParticipant.call_id == call.id, CallParticipant.status == "accepted")) or 0)
    if cp.status != "accepted" and active_count >= settings.call_max_participants:
        raise HTTPException(400, "Call is full")
    now = datetime.now(timezone.utc)
    cp.status = "accepted"
    cp.joined_at = cp.joined_at or now
    if call.status == "ringing":
        call.status = "active"
        call.accepted_at = now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="call.accepted",
          resource_type="call", resource_id=str(call.id), request=request)
    db.commit()
    out = _call_dict(db, call, actor)
    _call_emit(db, call, "call.accepted", {"user_id": actor.user.id, "call": out})
    return out


@router.post("/calls/{call_id}/decline")
def decline_call(call_id: int, request: Request, actor: Actor = Depends(resolve_actor),
                 db: Session = Depends(get_db)):
    call, cp = _call_access(db, actor, call_id)
    if "chat.use" not in actor.permissions:
        raise HTTPException(403, "Insufficient permission")
    if call.status not in ("ringing", "active"):
        raise HTTPException(400, "This call is no longer available")
    if cp.status == "accepted":
        raise HTTPException(400, "Leave or end the call instead")
    now = datetime.now(timezone.utc)
    cp.status = "declined"
    cp.left_at = now
    remaining = db.scalar(select(CallParticipant.id).where(
        CallParticipant.call_id == call.id,
        CallParticipant.status.in_(("invited", "accepted"))).limit(1))
    if not remaining:
        call.status = "declined" if call.status == "ringing" else "ended"
        call.ended_at = now
        call.ended_by = actor.user.id
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="call.declined",
          resource_type="call", resource_id=str(call.id), request=request)
    db.commit()
    out = _call_dict(db, call, actor)
    _call_emit(db, call, "call.declined", {"user_id": actor.user.id, "call": out})
    if call.status in ("declined", "ended"):
        _call_emit(db, call, "call.ended", {"reason": "declined", "call": out})
    return out


@router.post("/calls/{call_id}/end")
def end_call(call_id: int, request: Request, actor: Actor = Depends(resolve_actor),
             db: Session = Depends(get_db)):
    call, cp = _call_access(db, actor, call_id)
    if call.status not in ("ringing", "active"):
        return _call_dict(db, call, actor)
    if cp.status not in ("accepted", "invited"):
        raise HTTPException(403, "You are not part of this call")
    now = datetime.now(timezone.utc)
    call.status = "ended"
    call.ended_at = now
    call.ended_by = actor.user.id
    for row in db.scalars(select(CallParticipant).where(CallParticipant.call_id == call.id)).all():
        if row.status in ("invited", "accepted"):
            row.status = "left" if row.status == "accepted" else "missed"
            row.left_at = now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="call.ended",
          resource_type="call", resource_id=str(call.id), request=request)
    db.commit()
    out = _call_dict(db, call, actor)
    _call_emit(db, call, "call.ended", {"user_id": actor.user.id, "call": out})
    return out


# ---------------------------------------------------------------------------
# WebSocket gateway (live messages, typing, presence, read receipts, call signalling)
# ---------------------------------------------------------------------------
def _ws_load_actor(token: str, org_id: Optional[int]) -> Actor:
    with SessionLocal() as db:
        user, data = auth_module._load_user(db, token)
        actor = auth_module.actor_for_token(db, user, data, str(org_id) if org_id else None)
        if not any(p in actor.permissions for p in ("chat.use", "chat.use_readonly")):
            raise HTTPException(403, "Chat access is not available for your role")
        return actor


def _ws_peer_ids(user_id: int, org_id: int) -> list[int]:
    with SessionLocal() as db:
        set_context(db, org_id=org_id, user_id=user_id)
        conv_ids = db.scalars(select(ConversationParticipant.conversation_id).where(
            ConversationParticipant.user_id == user_id,
            ConversationParticipant.left_at.is_(None))).all()
        peers = set(db.scalars(select(ConversationParticipant.user_id).where(
            ConversationParticipant.conversation_id.in_(conv_ids),
            ConversationParticipant.left_at.is_(None))).all()) if conv_ids else {user_id}
        peers.add(user_id)
        return sorted(peers)


def _ws_conversation_ids(user_id: int, org_id: int) -> list[int]:
    with SessionLocal() as db:
        set_context(db, org_id=org_id, user_id=user_id)
        return list(db.scalars(select(ConversationParticipant.conversation_id).where(
            ConversationParticipant.user_id == user_id,
            ConversationParticipant.left_at.is_(None))).all())


def _ws_is_participant(user_id: int, org_id: int, conversation_id: int) -> bool:
    with SessionLocal() as db:
        set_context(db, org_id=org_id, user_id=user_id)
        row = db.scalar(select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.user_id == user_id,
            ConversationParticipant.left_at.is_(None)).join(
            Conversation, Conversation.id == ConversationParticipant.conversation_id).where(
            Conversation.org_id == org_id, Conversation.archived_at.is_(None)).limit(1))
        return bool(row)


def _ws_conversation_peers(org_id: int, conversation_id: int, exclude: int) -> list[int]:
    with SessionLocal() as db:
        set_context(db, org_id=org_id, user_id=exclude)
        rows = db.scalars(select(ConversationParticipant.user_id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.left_at.is_(None))).all()
        return [u for u in rows if u != exclude]


def _ws_signal_allowed(call_id: int, from_user_id: int, to_user_id: int, org_id: int) -> bool:
    with SessionLocal() as db:
        set_context(db, org_id=org_id, user_id=from_user_id)
        call = db.get(CallSession, call_id)
        if not call or call.org_id != org_id or call.status not in ("ringing", "active"):
            return False
        a = db.scalar(select(CallParticipant.id).where(
            CallParticipant.call_id == call_id, CallParticipant.user_id == from_user_id))
        b = db.scalar(select(CallParticipant.id).where(
            CallParticipant.call_id == call_id, CallParticipant.user_id == to_user_id))
        return bool(a and b)


def _ws_revalidate(token: str, org_id: int, user_id: int) -> bool:
    """Re-check revocation/membership/org status for an established socket.

    Access-token expiry alone does not close the socket (the session id/token_version
    must still be valid); REST token refresh continues independently. Revocation,
    logout, org suspension/closure or membership removal closes it within one
    revalidation interval.
    """
    try:
        data = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"],
                          options={"verify_exp": False})
        if data.get("type") != "access":
            return False
        uid = int(data["sub"])
        tv = int(data.get("tv", 0))
    except Exception:
        return False
    if uid != user_id:
        return False
    with SessionLocal() as db:
        try:
            set_context(db, user_id=uid)
            user = db.get(User, uid)
            if not user or user.status != "active" or int(user.token_version) != tv:
                return False
            sid = data.get("sid")
            if sid:
                sess = db.get(SessionRecord, int(sid))
                if not sess or sess.user_id != uid or sess.revoked_at:
                    return False
            actor = auth_module.actor_for_token(db, user, data, str(org_id))
            if not any(p in actor.permissions for p in ("chat.use", "chat.use_readonly")):
                return False
            return actor.user.id == user_id and actor.org_id == org_id
        except HTTPException:
            return False
        except Exception:
            return False


@router.websocket("/ws/chat")
async def chat_websocket(websocket: WebSocket):
    await websocket.accept()
    conn: Optional[Connection] = None
    try:
        try:
            first = await asyncio.wait_for(websocket.receive_json(), timeout=8.0)
        except Exception:
            await websocket.close(code=4408, reason="Authentication timeout")
            return
        if not isinstance(first, dict) or first.get("type") != "auth" or not isinstance(first.get("token"), str):
            await websocket.close(code=4401, reason="Authentication required")
            return
        org_raw = first.get("org_id")
        org_id_req = int(org_raw) if isinstance(org_raw, (int, str)) and str(org_raw).isdigit() else None
        try:
            actor = await asyncio.to_thread(_ws_load_actor, first["token"], org_id_req)
        except HTTPException:
            await websocket.close(code=4401, reason="Invalid session")
            return
        except Exception:
            await websocket.close(code=4401, reason="Invalid session")
            return
        user_id, org_id = actor.user.id, actor.org_id
        ws_token = first["token"]
        max_conns = max(1, int(settings.ws_max_connections_per_user))
        if hub.connection_count(org_id=org_id, user_id=user_id) >= max_conns:
            await websocket.close(code=4429, reason="Too many concurrent connections")
            return
        peers = await asyncio.to_thread(_ws_peer_ids, user_id, org_id)
        conv_ids = await asyncio.to_thread(_ws_conversation_ids, user_id, org_id)
        conn = Connection(websocket=websocket, user_id=user_id, org_id=org_id)
        first_connection = hub.register(conn)
        online = hub.online_user_ids(org_id, set(peers))
        await conn.send({
            "type": "ready", "data": {
                "user_id": user_id, "org_id": org_id, "online": online,
                "conversations": conv_ids, "first_connection": first_connection,
                "server_time": datetime.now(timezone.utc).isoformat(),
                "transport_note": "In-process single-instance realtime hub; REST remains source of truth.",
            },
        })
        if first_connection:
            await hub.send_to_users(org_id, peers, {
                "type": "presence", "data": {"user_id": user_id, "online": True}}, exclude_ws=websocket)

        idle_timeout = max(10.0, float(settings.ws_idle_timeout_seconds))
        recheck_interval = max(5.0, float(settings.ws_auth_recheck_seconds))
        last_auth_check = time.monotonic()
        while True:
            try:
                msg = await asyncio.wait_for(websocket.receive_json(), timeout=idle_timeout)
            except asyncio.TimeoutError:
                try:
                    await websocket.close(code=4408, reason="Idle timeout")
                except Exception:
                    pass
                break
            except WebSocketDisconnect:
                break
            except Exception:
                break
            if time.monotonic() - last_auth_check >= recheck_interval:
                still_valid = await asyncio.to_thread(_ws_revalidate, ws_token, org_id, user_id)
                if not still_valid:
                    try:
                        await websocket.close(code=4401, reason="Session no longer valid")
                    except Exception:
                        pass
                    break
                last_auth_check = time.monotonic()
            if not isinstance(msg, dict):
                continue
            mtype = msg.get("type")
            if mtype == "ping":
                await conn.send({"type": "pong", "data": {"time": datetime.now(timezone.utc).isoformat()}})
                continue
            if mtype == "typing":
                cid = msg.get("conversation_id")
                if not isinstance(cid, int):
                    continue
                allowed = await asyncio.to_thread(_ws_is_participant, user_id, org_id, cid)
                if not allowed:
                    continue
                targets = await asyncio.to_thread(_ws_conversation_peers, org_id, cid, user_id)
                await hub.send_to_users(org_id, targets, {
                    "type": "typing", "data": {
                        "conversation_id": cid, "user_id": user_id,
                        "name": actor.user.name or "Member", "typing": bool(msg.get("typing")),
                    }}, exclude_ws=websocket)
                continue
            if mtype == "call.signal":
                call_id = msg.get("call_id")
                to_user = msg.get("to_user_id")
                data = msg.get("data")
                if not isinstance(call_id, int) or not isinstance(to_user, int) or not isinstance(data, dict):
                    continue
                if len(json.dumps(data, default=str)) > 20000:
                    continue
                if data.get("type") not in ("offer", "answer", "ice", "renegotiate", "media-state",
                                            "ice-restart", "network-change"):
                    continue
                allowed = await asyncio.to_thread(_ws_signal_allowed, call_id, user_id, to_user, org_id)
                if not allowed:
                    continue
                await hub.send_to_users(org_id, [to_user], {
                    "type": "call.signal", "data": {
                        "call_id": call_id, "from_user_id": user_id,
                        "from_name": actor.user.name or "Member", "signal": data,
                    }})
                continue
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        log.warning("Chat WebSocket closed with an unexpected error: %s: %s", type(exc).__name__, str(exc)[:200])
    finally:
        if conn is not None:
            removed, went_offline = hub.unregister(websocket)
            if removed and went_offline:
                try:
                    peers = await asyncio.to_thread(_ws_peer_ids, conn.user_id, conn.org_id)
                    await hub.send_to_users(conn.org_id, peers, {
                        "type": "presence", "data": {"user_id": conn.user_id, "online": False}})
                except Exception:
                    pass
            try:
                await websocket.close()
            except Exception:
                pass
