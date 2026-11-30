"""End-to-end tests for Reimbursements & Bill Portal, Strict Leave Planner, and Strict Team Chat."""
from __future__ import annotations

import base64
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import create_app

PID = "proj-demo"


def _next_weekday(d: date) -> date:
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def _next_saturday(d: date) -> date:
    while d.weekday() != 5:
        d += timedelta(days=1)
    return d


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_ENABLED", "false")
    get_settings.cache_clear()
    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_reimbursements_portal_caps_receipts_and_approvals(client):
    vijay = {"X-Demo-User": "u-vijay"}
    arjun = {"X-Demo-User": "u-arjun"}
    priya = {"X-Demo-User": "u-priya"}

    s = client.get(f"/api/reimbursements/summary?project_id={PID}", headers=vijay)
    assert s.status_code == 200, s.text
    body = s.json()
    assert body["total_limit_cents"] == 300_000
    assert body["approved_cents"] == 56_900
    assert body["pending_cents"] == 7_900
    assert body["remaining_cents"] == 235_200

    # Parse receipt auto-fills fields
    sample = b"CalDigit Store\nDate: 2026-01-15\nThunderbolt Dock\nTotal $279.00"
    b64 = base64.b64encode(sample).decode()
    parsed = client.post(
        "/api/reimbursements/parse-receipt",
        json={"project_id": PID, "file_name": "caldigit_dock.txt", "file_mime": "text/plain", "file_base64": b64},
        headers=vijay,
    )
    assert parsed.status_code == 200, parsed.text
    assert parsed.json()["amount_cents"] == 27_900

    #Exceeding equipment cap ($1,500 - $420 = $1,080 left) is strictly refused with 409
    over = client.post(
        "/api/reimbursements",
        json={
            "project_id": PID,
            "category": "equipment",
            "merchant": "Apple Store",
            "description": "Studio Display",
            "amount_cents": 159_900,
            "currency": "USD",
            "incurred_on": date.today().isoformat(),
            "file_name": "apple.txt",
            "file_mime": "text/plain",
            "file_base64": b64,
        },
        headers=vijay,
    )
    assert over.status_code == 409
    assert over.json()["detail"]["code"] == "allowance_exceeded"

    # Valid bill upload succeeds and stores receipt
    created = client.post(
        "/api/reimbursements",
        json={
            "project_id": PID,
            "category": "equipment",
            "merchant": "CalDigit Store",
            "description": "Thunderbolt 4 Dock",
            "amount_cents": 27_900,
            "currency": "USD",
            "incurred_on": date.today().isoformat(),
            "file_name": "caldigit_dock.txt",
            "file_mime": "text/plain",
            "file_base64": b64,
        },
        headers=vijay,
    )
    assert created.status_code == 200, created.text
    cid = created.json()["id"]

    # Owner and manager can view receipt; unrelated hire gets 404
    assert client.get(f"/api/reimbursements/{cid}/receipt", headers=vijay).status_code == 200
    assert client.get(f"/api/reimbursements/{cid}/receipt", headers=priya).status_code == 200
    assert client.get(f"/api/reimbursements/{cid}/receipt", headers=arjun).status_code == 404

    # Manager approves and marks paid
    dec = client.post(f"/api/reimbursements/{cid}/decide", json={"status": "paid", "note": "Reimbursed"}, headers=priya)
    assert dec.status_code == 200
    assert dec.json()["status"] == "paid"


def test_strict_leave_rules_and_manager_decisions(client):
    vijay = {"X-Demo-User": "u-vijay"}
    priya = {"X-Demo-User": "u-priya"}
    today = date.today()

    s = client.get(f"/api/leave/summary?project_id={PID}", headers=vijay).json()
    annual = next(b for b in s["balances"] if b["leave_type"] == "annual")
    assert annual["annual_days"] == 20.0
    assert annual["used_days"] == 2.0
    assert annual["pending_days"] == 2.0
    assert annual["remaining_days"] == 16.0

    # 1. Past annual leave rejected
    past = today - timedelta(days=3)
    while past.weekday() >= 5:
        past -= timedelta(days=1)
    r_past = client.post(
        "/api/leave/requests",
        json={"project_id": PID, "leave_type": "annual", "start_date": past.isoformat(), "end_date": past.isoformat()},
        headers=vijay,
    )
    assert r_past.status_code == 409
    assert r_past.json()["detail"]["code"] == "past_dates"

    # 2. Weekend-only range rejected
    sat = _next_saturday(today + timedelta(days=2))
    sun = sat + timedelta(days=1)
    r_wknd = client.post(
        "/api/leave/requests",
        json={"project_id": PID, "leave_type": "annual", "start_date": sat.isoformat(), "end_date": sun.isoformat()},
        headers=vijay,
    )
    assert r_wknd.status_code == 422
    assert r_wknd.json()["detail"]["code"] == "weekend_only"

    # 3. 3+ day annual leave without handover buddy rejected
    mon = _next_weekday(today + timedelta(days=25))
    while mon.weekday() != 0:
        mon += timedelta(days=1)
    wed = mon + timedelta(days=2)
    r_no_ho = client.post(
        "/api/leave/requests",
        json={"project_id": PID, "leave_type": "annual", "start_date": mon.isoformat(), "end_date": wed.isoformat()},
        headers=vijay,
    )
    assert r_no_ho.status_code == 422
    assert r_no_ho.json()["detail"]["code"] == "handover_required"

    # With handover buddy -> succeeds (3 business days)
    r_ok = client.post(
        "/api/leave/requests",
        json={
            "project_id": PID,
            "leave_type": "annual",
            "start_date": mon.isoformat(),
            "end_date": wed.isoformat(),
            "handover_to": "u-ravi",
            "reason": "Spring break",
        },
        headers=vijay,
    )
    assert r_ok.status_code == 200, r_ok.text
    lid = r_ok.json()["id"]
    assert r_ok.json()["days"] == 3.0

    # 4. Overlapping date rejected
    r_overlap = client.post(
        "/api/leave/requests",
        json={"project_id": PID, "leave_type": "personal", "start_date": wed.isoformat(), "end_date": wed.isoformat()},
        headers=vijay,
    )
    assert r_overlap.status_code == 409
    assert r_overlap.json()["detail"]["code"] == "overlapping_leave"

    # 5. Exceeding personal balance (5d max) rejected
    p_mon = mon + timedelta(days=14)
    p_WED = p_mon + timedelta(days=2)
    # Personal max_consecutive_days is 3, let's test exceeding max consecutive (4 days)
    p_thu = p_mon + timedelta(days=3)
    r_consec = client.post(
        "/api/leave/requests",
        json={"project_id": PID, "leave_type": "personal", "start_date": p_mon.isoformat(), "end_date": p_thu.isoformat()},
        headers=vijay,
    )
    assert r_consec.status_code == 409
    assert r_consec.json()["detail"]["code"] == "max_consecutive_exceeded"
    _ = p_WED

    # Manager approves Vijay's 3-day request; Vijay can still cancel future approved leave
    dec = client.post(f"/api/leave/requests/{lid}/decide", json={"status": "approved", "note": "Have fun"}, headers=priya)
    assert dec.status_code == 200
    assert dec.json()["status"] == "approved"

    canc = client.post(f"/api/leave/requests/{lid}/cancel", headers=vijay)
    assert canc.status_code == 200
    assert canc.json()["status"] == "cancelled"


def test_strict_team_chat_isolation_and_dms(client):
    vijay = {"X-Demo-User": "u-vijay"}   # Policy Engine hire
    arjun = {"X-Demo-User": "u-arjun"}   # Admission Webhooks hire
    meera = {"X-Demo-User": "u-meera"}   # Admission Webhooks mentor
    priya = {"X-Demo-User": "u-priya"}   # Project manager

    v_chans = client.get(f"/api/team-chat/channels?project_id={PID}", headers=vijay).json()["channels"]
    a_chans = client.get(f"/api/team-chat/channels?project_id={PID}", headers=arjun).json()["channels"]
    p_chans = client.get(f"/api/team-chat/channels?project_id={PID}", headers=priya).json()["channels"]

    v_slugs = {c["slug"] for c in v_chans}
    a_slugs = {c["slug"] for c in a_chans}
    p_slugs = {c["slug"] for c in p_chans}

    assert "team-policy-engine" in v_slugs
    assert "team-admission-webhooks" not in v_slugs

    assert "team-admission-webhooks" in a_slugs
    assert "team-policy-engine" not in a_slugs

    # Manager oversees both squad channels, but NOT Ravi<->Vijay's private 1:1 DM!
    assert {"team-policy-engine", "team-admission-webhooks"} <= p_slugs
    assert not any(c["kind"] == "dm" for c in p_chans)

    # Direct URL access across teams is strictly refused with 403
    assert client.get("/api/team-chat/channels/ch-admission-webhooks/messages", headers=vijay).status_code == 403
    assert client.post("/api/team-chat/channels/ch-admission-webhooks/messages", json={"body": "Sneak"}, headers=vijay).status_code == 403
    assert client.get("/api/team-chat/channels/ch-policy-engine/messages", headers=arjun).status_code == 403
    assert client.get("/api/team-chat/channels/ch-policy-engine/messages", headers=meera).status_code == 403

    # Even a manager cannot read someone else's 1:1 DM
    assert client.get("/api/team-chat/channels/ch-dm-ravi-vijay/messages", headers=priya).status_code == 403

    # Posting + reacting inside own squad channel works
    msg = client.post(
        "/api/team-chat/channels/ch-policy-engine/messages",
        json={"body": "Init container unit tests passing locally!"},
        headers=vijay,
    )
    assert msg.status_code == 200, msg.text
    mid = msg.json()["id"]

    rx = client.post(f"/api/team-chat/messages/{mid}/react", json={"emoji": "🔥"}, headers=vijay)
    assert rx.status_code == 200
    assert "u-vijay" in rx.json()["reactions"]["🔥"]
