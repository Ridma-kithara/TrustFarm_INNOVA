"""Communication platform integration, tenancy, media validation, calls and WebSocket tests.

Run against the live Docker Compose stack: python3 tests/communication_test.py
Uses synthetic qa-e2e organisations so the standard QA cleanup removes all fixtures.
"""
from __future__ import annotations

import base64
import json
import sys
import traceback
import urllib.error
import urllib.parse
import urllib.request

from harness import (
    API, _compose_exec_probe, admin_credentials, call, cleanup_qa, expect, login, new_suffix, owner_exec, wait_health,
)

STEPS = 0
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlGQAAAAASUVORK5CYII=")
WEBM_STUB = b"\x1aE\xdf\xa3" + b"\x00" * 64
MP4_STUB = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64


def ok(label: str, detail: str = ""):
    global STEPS
    STEPS += 1
    print(f"  PASS {STEPS:03d} {label}" + (f" — {detail}" if detail else ""))


def raw_request(method: str, path: str, data: bytes | None, token: str | None, headers: dict | None = None,
                timeout: int = 30):
    h = {"Accept": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    if headers:
        h.update(headers)
    req = urllib.request.Request(API + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            payload = r.read()
            code = r.status
            rh = {k.lower(): v for k, v in r.headers.items()}
    except urllib.error.HTTPError as e:
        payload = e.read()
        code = e.code
        rh = {k.lower(): v for k, v in e.headers.items()}
    try:
        parsed = json.loads(payload.decode()) if payload and "json" in rh.get("content-type", "application/json") else payload
    except Exception:
        parsed = payload
    return code, parsed, rh, payload


def upload(token: str, conv_id: int, data: bytes, content_type: str, **params):
    q = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
    return raw_request("POST", f"/conversations/{conv_id}/attachments?{q}", data, token,
                       {"Content-Type": content_type})


def create_tenant(platform_token: str, suffix: str, tag: str, password: str, name: str):
    email = f"qa_e2e_{suffix}_{tag}_owner@trustfarm-qa.com"
    org = expect(call("POST", "/platform/customers", {
        "name": name, "slug": f"qa-e2e-{suffix}-{tag}", "country": "LK",
        "plan_code": "qa-plan", "owner_email": email}, token=platform_token), 201, f"create customer {tag}")
    expect(call("POST", "/auth/invitations/accept", {
        "token": org["owner_invite_token"], "password": password, "name": f"{tag} Owner"}, None),
        200, f"accept invite {tag}")
    session = expect(login(email, password), 200, f"login owner {tag}")
    expect(call("POST", f"/platform/customers/{org['id']}/status", {
        "status": "active", "reason": "QA activation"}, token=platform_token), 200, f"activate {tag}")
    return {"id": org["id"], "email": email, "token": session["token"], "user": session["user"]}


def invite(token: str, email: str, role: str, farm_ids=None):
    inv = expect(call("POST", "/invitations", {
        "email": email, "role": role, "farm_ids": farm_ids or []}, token=token), 201, f"invite {role}")
    expect(call("POST", "/auth/invitations/accept", {
        "token": inv["invite_token"], "password": "Qa-e2e-Strong-Pass-2026!", "name": email.split("@")[0]}, None),
        200, f"accept invite {role}")
    s = expect(login(email, "Qa-e2e-Strong-Pass-2026!"), 200, f"login {role}")
    return s


def run():
    suffix = new_suffix()
    password = "Qa-e2e-Strong-Pass-2026!"
    wait_health()
    cleanup_qa()
    admin_email, admin_pw = admin_credentials()
    demo = expect(login(admin_email, admin_pw), 200, "platform login")
    platform_org = next(m["org_id"] for m in demo["user"]["memberships"] if m["org_type"] == "platform")
    platform = expect(login(admin_email, admin_pw, org_id=platform_org), 200, "platform workspace login")
    p_tok = platform["token"]
    tenant = create_tenant(p_tok, suffix, "comm", password, f"QA Comm {suffix}")
    a_tok = tenant["token"]
    farm = expect(call("POST", "/farms", {"name": "QA Comm Farm", "crop": "Tea"}, token=a_tok), 201, "farm")
    zone = expect(call("POST", f"/farms/{farm['id']}/zones", {"name": "QA Comm Zone"}, token=a_tok), 201, "zone")
    member_email = f"qa_e2e_{suffix}_field@trustfarm-qa.com"
    viewer_email = f"qa_e2e_{suffix}_viewer@trustfarm-qa.com"
    outsider_email = f"qa_e2e_{suffix}_outsider@trustfarm-qa.com"
    member = invite(a_tok, member_email, "field_employee", [farm["id"]])
    viewer = invite(a_tok, viewer_email, "viewer", [farm["id"]])
    outsider = invite(a_tok, outsider_email, "field_employee", [])
    m_tok, v_tok, o_tok = member["token"], viewer["token"], outsider["token"]
    owner_id = tenant["user"]["id"]
    member_id = member["user"]["id"]
    viewer_id = viewer["user"]["id"]
    outsider_id = outsider["user"]["id"]

    # Contacts are minimised and scoped to the organisation.
    contacts = expect(call("GET", "/chat/contacts", token=m_tok), 200, "contacts")
    ids = {c["user_id"] for c in contacts}
    assert {owner_id, viewer_id, outsider_id} <= ids and member_id not in ids
    assert all("email" not in c for c in contacts)
    expect(call("GET", "/chat/contacts", token=v_tok), 200, "readonly viewer can list contacts")
    ok("chat contacts minimised to active organisation members")

    # Direct conversation: creation, dedupe, forbidden self/other tenant, farm-scoped group.
    direct = expect(call("POST", "/conversations", {
        "type": "direct", "participant_user_ids": [member_id]}, token=a_tok), 201, "direct conversation")
    again = expect(call("POST", "/conversations", {
        "type": "direct", "participant_user_ids": [member_id]}, token=a_tok), 201, "dedupe direct")
    assert again["id"] == direct["id"] and direct["member_count"] == 2
    assert direct["title"] and direct["participants"]
    expect(call("GET", f"/conversations/{direct['id']}", token=v_tok), 404, "non-participant cannot read conversation")
    expect(call("POST", f"/conversations/{direct['id']}/messages", {"body": "intrusion"}, token=v_tok), 403,
           "readonly viewer cannot post")
    expect(call("POST", "/conversations", {"type": "group", "name": "Unassigned", "farm_id": farm["id"],
                                           "participant_user_ids": [outsider_id]}, token=a_tok), 400,
           "unassigned employee rejected for farm group")
    expect(call("POST", "/conversations", {"type": "group", "name": "Missing"}, token=a_tok), 400,
           "group requires participants")
    group = expect(call("POST", "/conversations", {
        "type": "group", "name": "QA Comm Group", "description": "Field coordination", "farm_id": farm["id"],
        "participant_user_ids": [member_id, viewer_id]}, token=a_tok), 201, "group conversation")
    assert group["member_count"] == 3 and group["type"] == "group"
    expect(call("PATCH", f"/conversations/{group['id']}", {"name": "Member rename attempt"}, token=m_tok), 403,
           "member cannot rename group")
    renamed = expect(call("PATCH", f"/conversations/{group['id']}", {
        "name": "QA Comm Group Renamed", "description": "Updated"}, token=a_tok), 200, "owner renames group")
    assert renamed["name"] == "QA Comm Group Renamed"
    expect(call("POST", f"/conversations/{group['id']}/participants", {"user_id": outsider_id}, token=m_tok), 403,
           "non-manager cannot add participant")
    expect(call("POST", f"/conversations/{group['id']}/participants", {"user_id": outsider_id}, token=a_tok), 400,
           "unassigned employee cannot be added to farm conversation")
    expect(call("DELETE", f"/conversations/{group['id']}/participants/{viewer_id}", token=a_tok), 200,
           "manager removes participant")
    expect(call("DELETE", f"/conversations/{group['id']}/participants/{outsider_id}", token=m_tok), 403,
           "non-manager cannot remove participant")
    expect(call("DELETE", f"/conversations/{group['id']}/participants/{viewer_id}", token=a_tok), 404,
           "removing non-participant returns 404")
    added = expect(call("POST", f"/conversations/{group['id']}/participants", {"user_id": viewer_id},
                        token=a_tok), 201, "manager adds assigned participant")
    assert added["member_count"] == 3
    expect(call("POST", f"/conversations/{group['id']}/participants", {"user_id": viewer_id}, token=a_tok), 400,
           "duplicate participant rejected")

    # Messages: idempotency, reply, edit rules, receipts, reactions, star, pin, search, forward.
    m1 = expect(call("POST", f"/conversations/{direct['id']}/messages", {
        "body": "Check the north zone", "client_msg_id": "c-1"}, token=a_tok), 201, "send text message")
    dup = expect(call("POST", f"/conversations/{direct['id']}/messages", {
        "body": "Duplicate should not create", "client_msg_id": "c-1"}, token=a_tok), 201, "idempotent send")
    assert dup["id"] == m1["id"] and dup["body"] == "Check the north zone"
    expect(call("POST", f"/conversations/{direct['id']}/messages", {"body": "   "}, token=a_tok), 400, "empty rejected")
    m2 = expect(call("POST", f"/conversations/{direct['id']}/messages", {
        "body": "On it — checking now", "reply_to_id": m1["id"]}, token=m_tok), 201, "reply")
    assert m2["reply_to"]["id"] == m1["id"] and m2["reply_to"]["sender_name"]
    m3 = expect(call("POST", f"/conversations/{direct['id']}/messages", {
        "body": "Latest update for the team"}, token=a_tok), 201, "third message")
    msgs = expect(call("GET", f"/conversations/{direct['id']}/messages", token=m_tok), 200, "list messages")
    assert [m["id"] for m in msgs] == [m1["id"], m2["id"], m3["id"]]
    owner_view = expect(call("GET", f"/conversations/{direct['id']}/messages", token=a_tok), 200, "owner messages")
    lookup = {m["id"]: m for m in owner_view}
    assert lookup[m3["id"]]["read_by"] == [], "unread message should not claim read receipt"
    expect(call("POST", f"/conversations/{direct['id']}/read", {"last_message_id": m3["id"]}, token=m_tok),
           200, "member reads up to latest message")
    owner_view = expect(call("GET", f"/conversations/{direct['id']}/messages", token=a_tok), 200, "owner after read")
    lookup = {m["id"]: m for m in owner_view}
    assert any(r["user_id"] == member_id for r in lookup[m3["id"]]["read_by"])
    assert all(r["user_id"] != owner_id for r in lookup[m3["id"]]["read_by"]), "sender is not in read_by"
    convs = expect(call("GET", "/conversations", token=a_tok), 200, "conversations list")
    direct_item = next(c for c in convs if c["id"] == direct["id"])
    assert direct_item["unread"] == 0 and direct_item["last_message"]["id"] == m3["id"]

    edited = expect(call("PATCH", f"/conversations/{direct['id']}/messages/{m1['id']}", {
        "body": "Check the north zone before noon"}, token=a_tok), 200, "sender edits")
    assert edited["edited_at"] and edited["body"].endswith("noon")
    expect(call("PATCH", f"/conversations/{direct['id']}/messages/{m1['id']}", {"body": "hijack"}, token=m_tok),
           403, "other participant cannot edit")
    expect(call("DELETE", f"/conversations/{direct['id']}/messages/{m1['id']}", token=m_tok), 403,
           "non-sender non-admin cannot delete")

    rx = expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/reactions", {
        "emoji": "👍"}, token=m_tok), 200, "add reaction")
    assert rx["added"] is True and rx["reactions"][0]["count"] == 1 and rx["reactions"][0]["mine"] is True
    rx = expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/reactions", {
        "emoji": "👍"}, token=m_tok), 200, "toggle reaction off")
    assert rx["added"] is False and rx["reactions"] == []
    expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/reactions", {
        "emoji": "<script>"}, token=m_tok), 400, "unsupported reaction rejected")
    st = expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/star", {}, token=a_tok),
                200, "star message")
    assert st["starred"] is True
    starred = expect(call("GET", "/chat/starred", token=a_tok), 200, "starred list")
    assert any(s["message"]["id"] == m1["id"] for s in starred)
    expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/star", {}, token=a_tok),
           200, "unstar message")
    pin = expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/pin", {}, token=m_tok),
                200, "participant pins message")
    assert pin["pinned"] is True
    pins = expect(call("GET", f"/conversations/{direct['id']}/pins", token=a_tok), 200, "pins list")
    assert any(p["id"] == m1["id"] for p in pins)
    found = expect(call("GET", "/chat/search?q=before%20noon", token=m_tok), 200, "search messages")
    assert any(r["message"]["id"] == m1["id"] for r in found)
    fwd = expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/forward", {
        "conversation_ids": [group["id"]]}, token=a_tok), 200, "forward message")
    assert fwd["created"] and fwd["created"][0]["conversation_id"] == group["id"]
    assert fwd["created"][0]["message"]["forwarded_from_id"] == m1["id"]
    expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/forward", {
        "conversation_ids": [group["id"]]}, token=v_tok), 403, "readonly non-participant cannot forward")
    expect(call("POST", f"/conversations/{direct['id']}/messages/{m1['id']}/forward", {
        "conversation_ids": [999999999]}, token=a_tok), 404, "cannot forward to inaccessible conversation")

    # Per-user conversation state: mute, pin, archive/unarchive.
    state = expect(call("PUT", f"/conversations/{direct['id']}/state", {
        "muted": True, "pinned": True}, token=m_tok), 200, "mute and pin")
    assert state["muted"] is True and state["pinned"] is True
    expect(call("PUT", f"/conversations/{direct['id']}/state", {"archived": True}, token=m_tok),
           200, "archive conversation")
    visible = expect(call("GET", "/conversations", token=m_tok), 200, "visible conversations")
    assert all(c["id"] != direct["id"] for c in visible)
    archived = expect(call("GET", "/conversations?archived=true", token=m_tok), 200, "archived conversations")
    assert any(c["id"] == direct["id"] for c in archived)
    expect(call("PUT", f"/conversations/{direct['id']}/state", {
        "archived": False, "muted": False, "pinned": False}, token=m_tok), 200, "unarchive")
    owner_side = next(c for c in expect(call("GET", "/conversations", token=a_tok), 200, "owner list")
                      if c["id"] == direct["id"])
    assert owner_side["archived"] is False and owner_side["muted"] is False, "per-user state is isolated"
    ok("messages: idempotency, replies, edits, receipts, reactions, star, pin, search, forward, state")

    # Media uploads: validation, authenticated downloads, access isolation, deletion cleanup.
    code, att_msg, _, _ = upload(a_tok, direct["id"], PNG_1X1, "image/png", filename="zone.png",
                                 kind="image", caption="Leaf spot photo", client_msg_id="img-1")
    assert code == 201, (code, att_msg)
    assert att_msg["kind"] == "image" and len(att_msg["attachments"]) == 1
    att = att_msg["attachments"][0]
    assert att["mime"] == "image/png" and att["scan_status"] == "unscanned"
    assert att["filename"] == "zone.png" and att["checksum"]
    dcode, body, headers, _ = raw_request("GET", f"/attachments/{att['id']}", None, m_tok)
    assert dcode == 200 and body == PNG_1X1
    assert headers.get("content-type", "").startswith("image/png")
    assert headers.get("x-content-type-options") == "nosniff" and "sandbox" in headers.get("content-security-policy", "")
    assert headers.get("cache-control") == "private, no-store"
    v_code, _, _, _ = raw_request("GET", f"/attachments/{att['id']}", None, v_tok)
    assert v_code == 404, "non-participant viewer must not download attachment"
    o_code, _, _, _ = raw_request("GET", f"/attachments/{att['id']}", None, o_tok)
    assert o_code == 404, "removed/outsider must not download attachment"
    code, voice_msg, _, _ = upload(m_tok, direct["id"], WEBM_STUB, "audio/webm;codecs=opus",
                                   filename="voice-note.webm", kind="voice", duration_ms=1450)
    assert code == 201 and voice_msg["kind"] == "voice", (code, voice_msg)
    vatt = voice_msg["attachments"][0]
    assert vatt["kind"] == "voice" and vatt["duration_ms"] == 1450 and vatt["mime"] == "audio/webm"
    dcode, vbody, vheaders, _ = raw_request("GET", f"/attachments/{vatt['id']}", None, a_tok)
    assert dcode == 200 and vbody == WEBM_STUB and vheaders.get("content-type", "").startswith("audio/webm")
    code, file_msg, _, _ = upload(a_tok, direct["id"], MP4_STUB, "video/mp4",
                                  filename="scouting.mp4", kind="video", caption="Scouting clip")
    assert code == 201 and file_msg["kind"] == "video" and file_msg["attachments"][0]["kind"] == "video"
    bad_cases = [
        (b"<html><script>alert(1)</script></html>", "text/html", "evil.html", "file", 415, "html rejected"),
        (b"not really a png", "image/png", "fake.png", "image", 415, "magic mismatch rejected"),
        (b"hello", "text/plain", "note.txt", "voice", 400, "kind/mime mismatch rejected"),
        (b"", "image/png", "empty.png", "image", 400, "empty file rejected"),
    ]
    for data, ctype, fname, kind, want, label in bad_cases:
        c, _, _, _ = upload(a_tok, direct["id"], data, ctype, filename=fname, kind=kind)
        assert c == want, f"{label}: got {c}"
    expect(call("POST", f"/conversations/{direct['id']}/messages/{att_msg['id']}/forward", {
        "conversation_ids": [group["id"]]}, token=a_tok), 200, "forward media message")
    expect(call("DELETE", f"/conversations/{direct['id']}/messages/{att_msg['id']}", token=a_tok),
           200, "delete media message")
    after_del, _, _, _ = raw_request("GET", f"/attachments/{att['id']}", None, m_tok)
    assert after_del == 404, "deleted message attachment is unavailable"
    code, _, _, _ = upload(v_tok, group["id"], PNG_1X1, "image/png", filename="ro.png", kind="image")
    assert code == 403, "readonly viewer cannot upload"
    ok("media: magic-byte validation, voice notes, authenticated download, access isolation, deletion")

    # Calls: signalling lifecycle, ICE config honesty, single active call per conversation.
    ice = expect(call("GET", "/chat/ice-config", token=m_tok), 200, "ice config")
    assert isinstance(ice["ice_servers"], list) and "turn_configured" in ice and "note" in ice
    c1 = expect(call("POST", f"/conversations/{direct['id']}/calls", {"kind": "audio"}, token=a_tok),
                201, "start audio call")
    assert c1["status"] == "ringing" and c1["my_status"] == "accepted"
    member_cp = next(p for p in c1["participants"] if p["user_id"] == member_id)
    assert member_cp["status"] == "invited"
    expect(call("POST", f"/conversations/{direct['id']}/calls", {"kind": "video"}, token=m_tok), 409,
           "second concurrent call rejected")
    expect(call("GET", f"/calls/{c1['id']}", token=v_tok), 404, "non-participant cannot view call")
    expect(call("POST", f"/calls/{c1['id']}/accept", {}, token=v_tok), 404, "non-participant cannot accept")
    accepted = expect(call("POST", f"/calls/{c1['id']}/accept", {}, token=m_tok), 200, "member accepts call")
    assert accepted["status"] == "active" and accepted["accepted_at"]
    ended = expect(call("POST", f"/calls/{c1['id']}/end", {}, token=a_tok), 200, "owner ends call")
    assert ended["status"] == "ended" and ended["ended_at"]
    expect(call("POST", f"/calls/{c1['id']}/end", {}, token=a_tok), 200, "ending ended call is idempotent")
    c2 = expect(call("POST", f"/conversations/{group['id']}/calls", {"kind": "video"}, token=a_tok),
                201, "group video call")
    assert c2["participants"] and all(p["user_id"] in {owner_id, member_id, viewer_id, outsider_id}
                                      for p in c2["participants"])
    dec = expect(call("POST", f"/calls/{c2['id']}/decline", {}, token=m_tok), 200, "member declines group call")
    assert next(p for p in dec["participants"] if p["user_id"] == member_id)["status"] == "declined"
    expect(call("POST", f"/calls/{c2['id']}/accept", {}, token=m_tok), 400, "declined participant cannot accept")
    expect(call("POST", f"/calls/{c2['id']}/end", {}, token=a_tok), 200, "end group call")
    history = expect(call("GET", f"/conversations/{group['id']}/calls", token=v_tok), 200, "call history")
    assert history and history[0]["id"] == c2["id"]
    ok("calls: start/incoming/accept/decline/end lifecycle, ICE config, history")

    # WebSocket realtime probe inside backend container.
    ws_result = _compose_exec_probe("comm_ws_probe.py", {
        "org_id": tenant["id"], "conv_id": direct["id"],
        "owner_token": a_tok, "member_token": m_tok, "outsider_token": o_tok,
        "owner_id": owner_id, "member_id": member_id, "outsider_id": outsider_id,
    }, timeout=90)
    assert ws_result.get("ok") is True, ws_result
    ok("websocket: auth rejection, presence, typing, live delivery, call signalling relay")

    # Cross-tenant isolation against a second customer.
    tenant_b = create_tenant(p_tok, suffix, "commb", password, f"QA Comm B {suffix}")
    b_tok = tenant_b["token"]
    expect(call("GET", f"/conversations/{direct['id']}", token=b_tok), 404, "B cannot read A conversation")
    expect(call("GET", f"/conversations/{direct['id']}/messages", token=b_tok), 404, "B cannot read A messages")
    expect(call("POST", f"/conversations/{direct['id']}/messages", {"body": "inject"}, token=b_tok), 404,
           "B cannot post to A conversation")
    expect(call("POST", f"/conversations/{direct['id']}/read", {}, token=b_tok), 404, "B cannot mark A read")
    expect(call("DELETE", f"/conversations/{direct['id']}/messages/{m1['id']}", token=b_tok), 404,
           "B cannot delete A message")
    b_code, _, _, _ = raw_request("GET", f"/attachments/{vatt['id']}", None, b_tok)
    assert b_code == 404, "B cannot download A attachment"
    assert expect(call("GET", "/chat/search?q=before%20noon", token=b_tok), 200, "B search") == []
    assert expect(call("GET", "/chat/starred", token=b_tok), 200, "B starred") == []
    expect(call("POST", "/chat/contacts", {}, token=b_tok), 405, "contacts is read-only")
    expect(call("GET", "/calls/" + str(c1["id"]), token=b_tok), 404, "B cannot view A call")
    expect(call("POST", "/conversations", {"type": "direct", "participant_user_ids": [member_id]}, token=b_tok),
           400, "B cannot add A member")
    rls = owner_exec(
        "DO $$ DECLARE t TEXT; BEGIN "
        "FOREACH t IN ARRAY ARRAY['message_reactions','message_stars','conversation_pins','call_sessions','call_participants'] LOOP "
        "IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname=t AND relrowsecurity AND relforcerowsecurity) THEN "
        "RAISE EXCEPTION 'RLS missing on %', t; END IF; END LOOP; END $$;")
    assert rls is not None
    ok("cross-tenant isolation + forced RLS on new communication tables")

    print(f"\nALL {STEPS} COMMUNICATION CHECKS PASSED")
    return True


if __name__ == "__main__":
    failed = None
    try:
        run()
    except Exception:
        failed = traceback.format_exc()
        print("\nFAILED:\n" + failed)
    finally:
        try:
            cleanup_qa()
            print("synthetic QA data cleaned up")
        except Exception as exc:
            print(f"WARNING cleanup failed: {exc}")
            if not failed:
                failed = f"cleanup failed: {exc}"
    sys.exit(1 if failed else 0)
