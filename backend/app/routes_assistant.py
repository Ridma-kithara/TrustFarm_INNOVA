"""Advisory-only Farm Assistant API: threads, messages, streaming, feedback and metering.

No provider branding is exposed in the domain contract; the configured provider
adapter is Gemini Developer API and is only called server-side.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from . import assistant
from .auth import Actor, audit, can_access_farm, resolve_actor
from .config import settings
from .db import SessionLocal, get_db, set_context
from .models import AssistantMessage, AssistantThread, Farm, Membership, Zone

log = logging.getLogger("trustfarm.assistant_api")
router = APIRouter(tags=["assistant"])

ASSISTANT_PERMS = ("assistant.use", "assistant.use_limited")
MAX_MESSAGE_CHARS = 4000


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt else None


def _require_assistant(actor: Actor) -> None:
    if not any(p in actor.permissions for p in ASSISTANT_PERMS):
        raise HTTPException(403, "Assistant access is not available for your role")


def _ensure_enabled(db: Session, actor: Actor) -> None:
    if not assistant.org_assistant_enabled(db, actor.org):
        raise HTTPException(
            403,
            "The Farm Assistant is not enabled for this organisation. "
            "Enablement requires owner-approved policy and tenant entitlement.",
        )


def _thread_for_actor(db: Session, actor: Actor, thread_id: int, include_archived: bool = False) -> AssistantThread:
    thread = db.get(AssistantThread, thread_id)
    if (not thread or thread.org_id != actor.org_id or thread.user_id != actor.user.id
            or (thread.archived_at and not include_archived)):
        # Same response for missing and cross-tenant threads to avoid existence leaks.
        raise HTTPException(404, "Assistant thread not found")
    return thread


def _message_dict(m: AssistantMessage) -> dict:
    meta = m.provider_meta or {}
    return {
        "id": m.id, "role": m.role, "content": m.content, "citations": m.citations or [],
        "provider_meta": {k: v for k, v in meta.items() if k in ("provider", "model", "degraded", "reason", "attempts")},
        "tokens_in": m.tokens_in, "tokens_out": m.tokens_out,
        "feedback": m.feedback, "feedback_note": m.feedback_note,
        "created_at": _iso(m.created_at),
    }


def _thread_dict(t: AssistantThread) -> dict:
    return {"id": t.id, "title": t.title, "scope": t.scope or {}, "created_at": _iso(t.created_at),
            "archived_at": _iso(t.archived_at)}


def _thread_history(db: Session, thread_id: int) -> list[dict]:
    rows = db.scalars(
        select(AssistantMessage).where(AssistantMessage.thread_id == thread_id)
        .order_by(desc(AssistantMessage.id)).limit(12)
    ).all()
    return [{"role": m.role, "content": m.content} for m in reversed(rows) if m.role in ("user", "assistant")]


def _validate_scope(db: Session, actor: Actor, body: "ThreadIn") -> dict:
    farms = [f for f in db.scalars(select(Farm).where(Farm.org_id == actor.org_id, Farm.status != "archived")).all()
             if can_access_farm(actor, f.id)]
    accessible_farm_ids = {f.id for f in farms}
    farm_ids: list[int] = []
    if body.farm_ids:
        for fid in dict.fromkeys(body.farm_ids):
            if fid not in accessible_farm_ids:
                raise HTTPException(404, "Farm not found")
            farm_ids.append(fid)
    accessible_zones = list(db.scalars(select(Zone).where(Zone.org_id == actor.org_id, Zone.status != "archived")).all())
    accessible_zone_ids = {z.id for z in accessible_zones if z.farm_id in accessible_farm_ids}
    zone_ids: list[int] = []
    if body.zone_ids:
        for zid in dict.fromkeys(body.zone_ids):
            if zid not in accessible_zone_ids:
                raise HTTPException(404, "Zone not found")
            zone_ids.append(zid)
    if farm_ids and zone_ids:
        allowed_for_farms = {z.id for z in accessible_zones if z.farm_id in set(farm_ids)}
        if any(zid not in allowed_for_farms for zid in zone_ids):
            raise HTTPException(400, "Zone is not part of the selected farm scope")
    return {"farm_ids": farm_ids, "zone_ids": zone_ids}


def _scoped_zone_ids(db: Session, actor: Actor, scope: dict) -> Optional[list[int]]:
    accessible_farms = {f.id for f in db.scalars(select(Farm).where(Farm.org_id == actor.org_id, Farm.status != "archived")).all()
                        if can_access_farm(actor, f.id)}
    if scope.get("zone_ids"):
        return [int(z) for z in scope["zone_ids"]]
    if scope.get("farm_ids"):
        allowed_farms = accessible_farms & {int(f) for f in scope["farm_ids"]}
        zones = db.scalars(select(Zone.id).where(Zone.org_id == actor.org_id, Zone.farm_id.in_(allowed_farms or [-1]),
                                                  Zone.status != "archived")).all()
        return list(zones)
    return None


def _assistant_context(db: Session, actor: Actor, thread: AssistantThread) -> dict:
    scope = thread.scope or {}
    zone_ids = _scoped_zone_ids(db, actor, scope)
    return assistant.build_context(db, actor, zone_ids=zone_ids)


class ThreadIn(BaseModel):
    title: Optional[str] = Field(default=None, max_length=120)
    farm_ids: list[int] = Field(default_factory=list)
    zone_ids: list[int] = Field(default_factory=list)


class MessageIn(BaseModel):
    content: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)


class FeedbackIn(BaseModel):
    feedback: str
    note: Optional[str] = Field(default=None, max_length=1000)


@router.get("/assistant/status")
def assistant_status(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    enabled = assistant.org_assistant_enabled(db, actor.org)
    sub = None
    from .models import Subscription
    s = db.scalar(select(Subscription).where(Subscription.org_id == actor.org_id).order_by(desc(Subscription.id)).limit(1))
    if s:
        sub = {"plan_code": s.plan_code, "status": s.status,
               "assistant_enabled": bool((s.entitlements or {}).get("assistant_enabled", False))}
    return {
        "org_enabled": enabled,
        "org_status": actor.org.status,
        "subscription": sub,
        "provider": assistant.provider_status(),
        "usage": assistant.usage_summary(db, actor.org_id, actor.user.id),
        "org_usage_today": (assistant.usage_summary(db, actor.org_id)
                            if "assistant.use" in actor.permissions else None),
        "limits": {
            "daily_requests_per_user": settings.assistant_daily_requests_per_user,
            "daily_tokens_per_org": settings.assistant_daily_tokens_per_org,
            "max_message_chars": MAX_MESSAGE_CHARS,
            "timeout_seconds": settings.assistant_timeout_seconds,
        },
        "advisory_only": True,
        "safety_notice": assistant.ADVISORY_DISCLAIMER,
        "note": "Assistant use is gated per organisation by owner-approved policy (D4/D29).",
    }


@router.get("/assistant/models")
def assistant_models(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if "assistant.models" not in actor.permissions:
        raise HTTPException(403, "Platform assistant model inspection permission required")
    models = assistant.provider.list_models() if assistant.provider.configured else []
    return {"provider": "gemini", "configured": assistant.provider.configured,
            "configured_model": settings.gemini_model or None,
            "available_models": models, "discovered": bool(models),
            "note": "Model discovery uses the server-side provider key; set GEMINI_MODEL to pin a verified model."}


@router.get("/assistant/usage")
def assistant_usage(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    out = {
        "user": assistant.usage_summary(db, actor.org_id, actor.user.id),
        "org": (assistant.usage_summary(db, actor.org_id)
                if "assistant.use" in actor.permissions else None),
        "limits": {"daily_requests_per_user": settings.assistant_daily_requests_per_user,
                   "daily_tokens_per_org": settings.assistant_daily_tokens_per_org},
    }
    if actor.has("org.manage", "assistant.models") or actor.role in ("owner", "admin"):
        from .models import AssistantUsage
        rows = db.scalars(select(AssistantUsage).where(AssistantUsage.org_id == actor.org_id)
                          .order_by(desc(AssistantUsage.period)).limit(30)).all()
        out["recent"] = [{"period": r.period.isoformat(), "user_id": r.user_id, "requests": r.requests,
                          "tokens_in": r.tokens_in, "tokens_out": r.tokens_out,
                          "estimated_cost_cents": r.estimated_cost_cents, "limit_state": r.limit_state} for r in rows]
    return out


@router.get("/assistant/threads")
def list_threads(q: Optional[str] = Query(default=None, max_length=100),
                 actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    query = select(AssistantThread).where(
        AssistantThread.org_id == actor.org_id, AssistantThread.user_id == actor.user.id,
        AssistantThread.archived_at.is_(None))
    if q and q.strip():
        query = query.where(AssistantThread.title.ilike(f"%{q.strip()}%"))
    rows = db.scalars(query.order_by(desc(AssistantThread.id)).limit(100)).all()
    out = []
    for t in rows:
        item = _thread_dict(t)
        last = db.scalar(select(AssistantMessage).where(AssistantMessage.thread_id == t.id)
                         .order_by(desc(AssistantMessage.id)).limit(1))
        item["last_message"] = None if not last else {"role": last.role, "content": last.content[:160],
                                                       "created_at": _iso(last.created_at)}
        item["message_count"] = db.query(AssistantMessage).filter_by(thread_id=t.id).count()
        out.append(item)
    return out


@router.post("/assistant/threads", status_code=201)
def create_thread(body: ThreadIn, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    _ensure_enabled(db, actor)
    scope = _validate_scope(db, actor, body)
    t = AssistantThread(org_id=actor.org_id, user_id=actor.user.id,
                        title=(body.title or "").strip()[:120] or "Farm Assistant conversation", scope=scope)
    db.add(t)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="assistant.thread_created",
          resource_type="assistant_thread", resource_id=str(t.id), metadata={"scope": scope})
    db.commit()
    return _thread_dict(t)


@router.get("/assistant/threads/{thread_id}")
def get_thread(thread_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    t = _thread_for_actor(db, actor, thread_id)
    out = _thread_dict(t)
    rows = db.scalars(select(AssistantMessage).where(AssistantMessage.thread_id == t.id)
                      .order_by(AssistantMessage.id).limit(200)).all()
    out["messages"] = [_message_dict(m) for m in rows]
    out["org_enabled"] = assistant.org_assistant_enabled(db, actor.org)
    return out


@router.get("/assistant/threads/{thread_id}/messages")
def list_thread_messages(thread_id: int, limit: int = Query(default=100, ge=1, le=300),
                         actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    t = _thread_for_actor(db, actor, thread_id)
    rows = db.scalars(select(AssistantMessage).where(AssistantMessage.thread_id == t.id)
                      .order_by(desc(AssistantMessage.id)).limit(limit)).all()
    return [_message_dict(m) for m in reversed(list(rows))]


class ThreadPatch(BaseModel):
    title: str = Field(min_length=1, max_length=120)


@router.patch("/assistant/threads/{thread_id}")
def rename_thread(thread_id: int, body: ThreadPatch, actor: Actor = Depends(resolve_actor),
                  db: Session = Depends(get_db)):
    _require_assistant(actor)
    t = _thread_for_actor(db, actor, thread_id)
    title = body.title.strip()
    if not title:
        raise HTTPException(400, "Title cannot be empty")
    t.title = title[:120]
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="assistant.thread_renamed",
          resource_type="assistant_thread", resource_id=str(t.id))
    db.commit()
    return _thread_dict(t)


@router.delete("/assistant/threads/{thread_id}")
def archive_thread(thread_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_assistant(actor)
    t = _thread_for_actor(db, actor, thread_id)
    t.archived_at = datetime.now(timezone.utc)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="assistant.thread_archived",
          resource_type="assistant_thread", resource_id=str(t.id))
    db.commit()
    return {"ok": True}


def _prepare_exchange(db: Session, actor: Actor, thread: AssistantThread, content: str) -> dict:
    content = content.strip()
    if not content:
        raise HTTPException(400, "Message is empty")
    if len(content) > MAX_MESSAGE_CHARS:
        raise HTTPException(400, f"Message exceeds {MAX_MESSAGE_CHARS} characters")
    _ensure_enabled(db, actor)
    context = _assistant_context(db, actor, thread)
    history = _thread_history(db, thread.id)
    refusal = assistant.detect_refusal(content)
    # Atomically reserve this request against the daily quota before any provider call.
    quota_ok, quota_reason = assistant.reserve_request(db, actor.org_id, actor.user.id)
    if refusal:
        mode, reason = "refusal", "safety_refusal"
    elif not quota_ok:
        mode, reason = "fallback", "quota_exceeded"
    elif not assistant.provider.configured:
        mode, reason = "fallback", "provider_unavailable"
    else:
        mode, reason = "provider", "ok"
    user_msg = AssistantMessage(org_id=actor.org_id, thread_id=thread.id, role="user", content=content,
                               provider_meta={})
    db.add(user_msg)
    if thread.title == "Farm Assistant conversation" or not thread.title:
        thread.title = content[:60] + ("…" if len(content) > 60 else "")
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="assistant.message_sent",
          resource_type="assistant_thread", resource_id=str(thread.id),
          metadata={"mode": mode, "reason": reason, "zone_count": len(context.get("zones", []))})
    db.commit()
    return {
        "content": content, "context": context, "history": history, "refusal": refusal,
        "mode": mode, "reason": reason, "quota_reason": quota_reason,
        "user_message_id": user_msg.id, "thread_id": thread.id,
        "org_id": actor.org_id, "user_id": actor.user.id,
    }


def _fallback_reason_for_error(exc: Exception) -> str:
    msg = str(exc).lower()
    if any(k in msg for k in ("429", "quota", "rate")):
        return "quota_exceeded"
    return "provider_error"


def _save_assistant_reply(*, org_id: int, user_id: int, thread_id: int, content: str,
                          citations: list, provider_meta: dict, tokens_in: int, tokens_out: int,
                          quota_hit: Optional[str] = None) -> tuple[int, str]:
    now = datetime.now(timezone.utc)
    with SessionLocal() as s:
        set_context(s, org_id=org_id, user_id=user_id)
        thread = s.get(AssistantThread, thread_id)
        if not thread or thread.org_id != org_id or thread.user_id != user_id:
            raise RuntimeError("Thread disappeared while replying")
        msg = AssistantMessage(
            org_id=org_id, thread_id=thread_id, role="assistant", content=content,
            citations=citations, provider_meta=provider_meta, tokens_in=int(tokens_in or 0),
            tokens_out=int(tokens_out or 0), created_at=now,
        )
        s.add(msg)
        # Request count was atomically reserved in _prepare_exchange; only add response tokens.
        assistant.record_tokens(s, org_id, user_id, int(tokens_in or 0), int(tokens_out or 0), quota_hit)
        s.flush()
        msg_id = msg.id
        s.commit()
        return msg_id, now.isoformat()


def _build_provider_meta(provider_meta: dict, mode: str, reason: str, citations: list) -> dict:
    meta = dict(provider_meta or {})
    meta.setdefault("provider", "deterministic")
    meta["degraded"] = mode != "provider"
    meta["reason"] = reason
    meta["citation_count"] = len(citations)
    return meta


@router.post("/assistant/threads/{thread_id}/messages", status_code=201)
def post_assistant_message(thread_id: int, body: MessageIn, actor: Actor = Depends(resolve_actor),
                           db: Session = Depends(get_db)):
    _require_assistant(actor)
    thread = _thread_for_actor(db, actor, thread_id)
    prep = _prepare_exchange(db, actor, thread, body.content)
    context = prep["context"]
    citations = context.get("citations", [])
    tokens_in = tokens_out = 0
    if prep["mode"] == "refusal":
        content = prep["refusal"]
        provider_meta = {"provider": "policy", "model": None, "degraded": True, "reason": "safety_refusal"}
        mode, reason = "refusal", "safety_refusal"
    elif prep["mode"] == "fallback":
        content = assistant.deterministic_answer(prep["content"], context, reason=prep["reason"])
        provider_meta = {"provider": "deterministic", "model": None, "degraded": True, "reason": prep["reason"]}
        mode, reason = "fallback", prep["reason"]
    else:
        try:
            result = assistant.provider.generate(assistant.context_facts_text(context), prep["history"], prep["content"])
            content = (result.get("content") or "").strip()
            if not content:
                raise RuntimeError("provider_empty_response")
            tokens_in = int(result.get("tokens_in", 0))
            tokens_out = int(result.get("tokens_out", 0))
            provider_meta = {"provider": result.get("provider", "gemini"), "model": result.get("model"),
                             "attempts": result.get("attempts", 1)}
            mode, reason = "provider", "ok"
        except Exception as exc:
            log.warning("Assistant provider failed; serving deterministic fallback: %s", type(exc).__name__)
            fallback_reason = _fallback_reason_for_error(exc)
            content = assistant.deterministic_answer(prep["content"], context, reason=fallback_reason)
            provider_meta = {"provider": "deterministic", "model": None, "degraded": True, "reason": fallback_reason}
            mode, reason = "fallback", fallback_reason
    provider_meta = _build_provider_meta(provider_meta, mode, reason, citations)
    quota_hit = prep["quota_reason"] if prep["reason"] == "quota_exceeded" else None
    msg_id, created_at = _save_assistant_reply(
        org_id=prep["org_id"], user_id=prep["user_id"], thread_id=prep["thread_id"],
        content=content, citations=citations, provider_meta=provider_meta,
        tokens_in=tokens_in, tokens_out=tokens_out, quota_hit=quota_hit,
    )
    return {
        "thread_id": prep["thread_id"],
        "user_message_id": prep["user_message_id"],
        "assistant_message": {
            "id": msg_id, "role": "assistant", "content": content, "citations": citations,
            "provider_meta": provider_meta, "tokens_in": tokens_in, "tokens_out": tokens_out,
            "created_at": created_at,
        },
        "mode": mode, "degraded": mode != "provider", "reason": reason,
        "advisory_only": True,
        "disclaimer": assistant.ADVISORY_DISCLAIMER,
    }


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str, ensure_ascii=False)}\n\n"


@router.post("/assistant/threads/{thread_id}/messages/stream")
def stream_assistant_message(thread_id: int, body: MessageIn, actor: Actor = Depends(resolve_actor),
                             db: Session = Depends(get_db)):
    _require_assistant(actor)
    thread = _thread_for_actor(db, actor, thread_id)
    prep = _prepare_exchange(db, actor, thread, body.content)
    context = prep["context"]
    citations = context.get("citations", [])
    facts = assistant.context_facts_text(context)

    def generator():
        tokens_in = tokens_out = 0
        provider_meta: dict = {}
        mode, reason = prep["mode"], prep["reason"]
        full_content = ""
        saved = False

        def persist_reply(meta_override: Optional[dict] = None) -> tuple[int, str, dict]:
            nonlocal saved
            meta = _build_provider_meta(provider_meta, mode, reason, citations)
            if meta_override:
                meta.update(meta_override)
            quota_hit = prep["quota_reason"] if prep["reason"] == "quota_exceeded" else None
            msg_id, created_at = _save_assistant_reply(
                org_id=prep["org_id"], user_id=prep["user_id"], thread_id=prep["thread_id"],
                content=full_content, citations=citations, provider_meta=meta,
                tokens_in=tokens_in, tokens_out=tokens_out, quota_hit=quota_hit,
            )
            saved = True
            return msg_id, created_at, meta

        try:
            yield _sse("start", {"thread_id": prep["thread_id"], "user_message_id": prep["user_message_id"],
                                 "mode": mode, "advisory_only": True})
            if mode == "refusal":
                full_content = prep["refusal"] or ""
                provider_meta = {"provider": "policy", "model": None}
                for i in range(0, len(full_content), 80):
                    yield _sse("delta", {"text": full_content[i:i + 80]})
            elif mode == "fallback":
                full_content = assistant.deterministic_answer(prep["content"], context, reason=prep["reason"])
                provider_meta = {"provider": "deterministic", "model": None}
                for i in range(0, len(full_content), 80):
                    yield _sse("delta", {"text": full_content[i:i + 80]})
            else:
                emitted = False
                started = False
                try:
                    for ev in assistant.provider.stream(facts, prep["history"], prep["content"]):
                        if ev.get("type") == "delta":
                            text = ev.get("text") or ""
                            if text:
                                started = True
                                emitted = True
                                full_content += text
                                yield _sse("delta", {"text": text})
                        elif ev.get("type") == "done":
                            full_content = ev.get("content") or full_content
                            tokens_in = int(ev.get("tokens_in", 0))
                            tokens_out = int(ev.get("tokens_out", 0))
                            provider_meta = {"provider": ev.get("provider", "gemini"), "model": ev.get("model")}
                except Exception as exc:
                    log.warning("Assistant streaming failed: %s", type(exc).__name__)
                    fallback_reason = _fallback_reason_for_error(exc)
                    if emitted:
                        # Mid-stream failure: surface an explicit finite notice and keep partial text marked degraded.
                        notice = ("\n\n[The AI provider connection ended unexpectedly. This is a partial response only; "
                                  "verify field conditions and try again. " + assistant.ADVISORY_DISCLAIMER + "]")
                        full_content += notice
                        yield _sse("delta", {"text": notice})
                        reason = "provider_error"
                        provider_meta = {"provider": "gemini", "model": None, "partial": True}
                        mode = "fallback"
                    else:
                        mode = "fallback"
                        reason = fallback_reason
                        full_content = assistant.deterministic_answer(prep["content"], context, reason=fallback_reason)
                        provider_meta = {"provider": "deterministic", "model": None}
                        for i in range(0, len(full_content), 80):
                            yield _sse("delta", {"text": full_content[i:i + 80]})
                if mode == "provider" and not full_content.strip():
                    mode = "fallback"
                    reason = "provider_error"
                    full_content = assistant.deterministic_answer(prep["content"], context, reason="provider_error")
                    provider_meta = {"provider": "deterministic", "model": None}
                    yield _sse("delta", {"text": full_content})
            try:
                msg_id, created_at, meta = persist_reply()
                yield _sse("done", {
                    "thread_id": prep["thread_id"], "assistant_message_id": msg_id,
                    "content": full_content, "citations": citations, "provider_meta": meta,
                    "tokens_in": tokens_in, "tokens_out": tokens_out, "created_at": created_at,
                    "mode": mode, "degraded": mode != "provider", "reason": reason,
                    "advisory_only": True, "disclaimer": assistant.ADVISORY_DISCLAIMER,
                })
            except Exception as exc:
                log.error("Failed to persist assistant reply: %s", type(exc).__name__)
                yield _sse("error", {"message": "Reply could not be saved. Please retry.", "code": "persist_failed"})
        except GeneratorExit:
            # Client disconnected mid-stream: persist any partial answer without yielding.
            if not saved and full_content.strip():
                try:
                    persist_reply({"partial": True, "reason": "client_disconnected", "degraded": True})
                except Exception:
                    log.warning("Failed to persist partial assistant reply after client disconnect")
            raise

    return StreamingResponse(
        generator(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive",
                 "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/assistant/messages/{message_id}/feedback")
def assistant_feedback(message_id: int, body: FeedbackIn, actor: Actor = Depends(resolve_actor),
                       db: Session = Depends(get_db)):
    _require_assistant(actor)
    msg = db.get(AssistantMessage, message_id)
    if not msg or msg.org_id != actor.org_id or msg.role != "assistant":
        raise HTTPException(404, "Assistant message not found")
    thread = db.get(AssistantThread, msg.thread_id)
    if not thread or thread.org_id != actor.org_id or thread.user_id != actor.user.id:
        raise HTTPException(404, "Assistant message not found")
    if body.feedback not in ("helpful", "not_helpful", "inaccurate", "unsafe"):
        raise HTTPException(400, "Invalid feedback value")
    msg.feedback = body.feedback
    msg.feedback_note = body.note
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="assistant.feedback",
          resource_type="assistant_message", resource_id=str(msg.id),
          metadata={"feedback": body.feedback})
    db.commit()
    return {"ok": True, "id": msg.id, "feedback": msg.feedback}
