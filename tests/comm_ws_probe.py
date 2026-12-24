"""Container-side probe: WebSocket auth, presence, typing, live message and call signalling."""
from __future__ import annotations

import json
import sys
import time
import uuid

import httpx
from websockets.sync.client import connect

cfg = json.loads(sys.argv[1])
BASE = "http://127.0.0.1:8000/v1"
WS = "ws://127.0.0.1:8000/v1/ws/chat"


def auth_headers(token, org_id):
    return {"Authorization": f"Bearer {token}", "X-Org-Id": str(org_id), "Accept": "application/json"}


def recv_until(ws, wanted, timeout=6.0, pred=None):
    deadline = time.time() + timeout
    seen = []
    while time.time() < deadline:
        try:
            raw = ws.recv(timeout=max(0.1, deadline - time.time()))
        except TimeoutError:
            break
        msg = json.loads(raw)
        seen.append(msg.get("type"))
        if msg.get("type") == wanted and (pred is None or pred(msg)):
            return msg, seen
    raise AssertionError(f"Did not receive {wanted}; saw {seen}")


def connect_ws(token, org_id):
    ws = connect(WS, open_timeout=5, close_timeout=2)
    ws.send(json.dumps({"type": "auth", "token": token, "org_id": org_id}))
    ready, _ = recv_until(ws, "ready")
    return ws, ready["data"]


def main():
    org_id = cfg["org_id"]
    owner_tok, member_tok, outsider_tok = cfg["owner_token"], cfg["member_token"], cfg["outsider_token"]
    conv_id = cfg["conv_id"]
    owner_id, member_id, outsider_id = cfg["owner_id"], cfg["member_id"], cfg["outsider_id"]
    out = {}

    # Invalid auth frame is rejected by closing the socket.
    bad = connect(WS, open_timeout=5, close_timeout=2)
    bad.send(json.dumps({"type": "auth", "token": "not-a-token", "org_id": org_id}))
    try:
        bad.recv(timeout=3)
        raise AssertionError("invalid token socket was not closed")
    except Exception:
        out["invalid_auth_rejected"] = True
    finally:
        try:
            bad.close()
        except Exception:
            pass

    owner_ws, owner_ready = connect_ws(owner_tok, org_id)
    member_ws, member_ready = connect_ws(member_tok, org_id)
    member_online_event, _ = recv_until(owner_ws, "presence",
                                        pred=lambda m: m["data"].get("user_id") == member_id and m["data"].get("online") is True)
    outsider_ws, outsider_ready = connect_ws(outsider_tok, org_id)
    try:
        out["ready"] = {
            "owner": owner_ready.get("user_id") == owner_id,
            "member": member_ready.get("user_id") == member_id,
            "online_contains": owner_id in member_ready.get("online", []),
            "presence_push": member_online_event["data"]["user_id"] == member_id,
        }
        assert all(out["ready"].values()), out["ready"]

        # Typing from owner reaches member (same conversation) but not outsider.
        owner_ws.send(json.dumps({"type": "typing", "conversation_id": conv_id, "typing": True}))
        typing, _ = recv_until(member_ws, "typing", pred=lambda m: m["data"].get("conversation_id") == conv_id)
        assert typing["data"]["user_id"] == owner_id and typing["data"]["typing"] is True
        out["typing_delivered"] = True

        # Non-participant typing is ignored.
        outsider_ws.send(json.dumps({"type": "typing", "conversation_id": conv_id, "typing": True}))
        try:
            member_ws.recv(timeout=0.7)
            raise AssertionError("outsider typing should not be delivered")
        except TimeoutError:
            out["outsider_typing_blocked"] = True

        # Live message created through REST is pushed to member.
        probe_text = "ws-probe-" + uuid.uuid4().hex[:8]
        r = httpx.post(f"{BASE}/conversations/{conv_id}/messages",
                       json={"body": probe_text, "client_msg_id": "probe-" + probe_text},
                       headers=auth_headers(owner_tok, org_id), timeout=10)
        r.raise_for_status()
        created = r.json()
        pushed, _ = recv_until(member_ws, "message.created",
                               pred=lambda m: m["data"].get("id") == created["id"])
        assert pushed["data"]["body"] == probe_text
        out["message_push"] = True

        # Call start emits incoming event; WebRTC offer is relayed only between call participants.
        r = httpx.post(f"{BASE}/conversations/{conv_id}/calls", json={"kind": "audio"},
                       headers=auth_headers(owner_tok, org_id), timeout=10)
        r.raise_for_status()
        call = r.json()
        incoming, _ = recv_until(member_ws, "call.incoming",
                                 pred=lambda m: m["data"].get("call_id") == call["id"])
        assert incoming["data"]["status"] == "ringing"
        member_ws.send(json.dumps({"type": "call.signal", "call_id": call["id"], "to_user_id": owner_id,
                                   "data": {"type": "offer", "sdp": "v=0-test-offer"}}))
        sig, _ = recv_until(owner_ws, "call.signal", pred=lambda m: m["data"].get("call_id") == call["id"])
        assert sig["data"]["from_user_id"] == member_id and sig["data"]["signal"]["sdp"] == "v=0-test-offer"
        owner_ws.send(json.dumps({"type": "call.signal", "call_id": call["id"], "to_user_id": outsider_id,
                                  "data": {"type": "offer", "sdp": "v=0-blocked"}}))
        try:
            outsider_ws.recv(timeout=0.8)
            raise AssertionError("signal to non-participant should be rejected")
        except TimeoutError:
            out["signal_non_participant_blocked"] = True
        out["signal_relayed"] = True

        r = httpx.post(f"{BASE}/calls/{call['id']}/end", headers=auth_headers(owner_tok, org_id), timeout=10)
        r.raise_for_status()
        ended, _ = recv_until(member_ws, "call.ended", pred=lambda m: m["data"].get("call_id") == call["id"])
        assert ended["data"]["status"] == "ended"
        out["call_end_event"] = True
    finally:
        for ws in (owner_ws, member_ws, outsider_ws):
            try:
                ws.close()
            except Exception:
                pass
        time.sleep(0.3)
    out["ok"] = True
    print(json.dumps(out))


if __name__ == "__main__":
    main()
