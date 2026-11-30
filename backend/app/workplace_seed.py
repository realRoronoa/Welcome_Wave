"""Rich, idempotent demo & showcase seed data for Reimbursements, Leave, and Team Chat."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Callable

from app.adapters import workplace_store as ws


def _next_weekday(d: date) -> date:
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def _add_business_days(d: date, n: int) -> date:
    cur = _next_weekday(d)
    left = max(0, n - 1)
    while left > 0:
        cur += timedelta(days=1)
        if cur.weekday() < 5:
            left -= 1
    return cur


def seed_workplace(
    store,
    lc,
    *,
    org_id: str,
    project_id: str,
    id_fn: Callable[[str], str] = lambda s: s,
) -> None:
    """Idempotently seeds reimbursements, leave requests, and strict team-scoped chat conversations."""
    if ws.list_claims(store, org_id, project_id):
        return

    today = date.today()
    now = datetime.now(timezone.utc)

    u_priya = id_fn("u-priya")
    u_ravi = id_fn("u-ravi")
    u_meera = id_fn("u-meera")
    u_vijay = id_fn("u-vijay")
    u_arjun = id_fn("u-arjun")
    u_sara = id_fn("u-sara")
    u_tom = id_fn("u-tom")

    # 1. Reimbursements & Bill Portal (Wallet)
    claims = [
        {
            "claim_id": id_fn("clm-vijay-paid"),
            "user_id": u_vijay,
            "category": "equipment",
            "merchant": "Keychron & Dell Direct",
            "description": "Q1 Pro mechanical keyboard + 27-inch 4K USB-C desk monitor",
            "amount_cents": 42_000,
            "incurred_on": today - timedelta(days=9),
            "receipt_uri": "builtin://keychron-dell-invoice.svg",
            "receipt_name": "keychron_dell_invoice.svg",
            "receipt_mime": "image/svg+xml",
            "status": "paid",
            "reviewer_id": u_priya,
            "review_note": "Approved under Day-1 home office setup allowance.",
            "reviewed_at": now - timedelta(days=7),
            "created_at": now - timedelta(days=9),
        },
        {
            "claim_id": id_fn("clm-vijay-approved"),
            "user_id": u_vijay,
            "category": "learning",
            "merchant": "O'Reilly & Pragmatic Bookshelf",
            "description": "Kubernetes Admission Control + Designing Data-Intensive Applications",
            "amount_cents": 14_900,
            "incurred_on": today - timedelta(days=5),
            "receipt_uri": "builtin://oreilly-books.svg",
            "receipt_name": "oreilly_books_receipt.svg",
            "receipt_mime": "image/svg+xml",
            "status": "approved",
            "reviewer_id": u_priya,
            "review_note": "Queued for Friday payroll payout.",
            "reviewed_at": now - timedelta(days=3),
            "created_at": now - timedelta(days=5),
        },
        {
            "claim_id": id_fn("clm-vijay-pending"),
            "user_id": u_vijay,
            "category": "workspace",
            "merchant": "Sonic Fiber Broadband",
            "description": "Monthly gigabit home-office internet bill",
            "amount_cents": 7_900,
            "incurred_on": today - timedelta(days=1),
            "receipt_uri": "builtin://sonic-fiber-bill.svg",
            "receipt_name": "sonic_fiber_nov.svg",
            "receipt_mime": "image/svg+xml",
            "status": "pending",
            "created_at": now - timedelta(hours=14),
        },
        {
            "claim_id": id_fn("clm-sara-pending"),
            "user_id": u_sara,
            "category": "learning",
            "merchant": "CNCF Linux Foundation",
            "description": "CKAD Certified Kubernetes Application Developer exam voucher",
            "amount_cents": 39_500,
            "incurred_on": today - timedelta(days=2),
            "receipt_uri": "builtin://cncf-ckad-exam.svg",
            "receipt_name": "cncf_ckad_voucher.svg",
            "receipt_mime": "image/svg+xml",
            "status": "pending",
            "created_at": now - timedelta(hours=22),
        },
        {
            "claim_id": id_fn("clm-arjun-paid"),
            "user_id": u_arjun,
            "category": "equipment",
            "merchant": "Logitech Store",
            "description": "MX Master 3S ergonomic mouse + Brio webcam",
            "amount_cents": 24_800,
            "incurred_on": today - timedelta(days=3),
            "receipt_uri": "builtin://logitech-gear.svg",
            "receipt_name": "logitech_setup.svg",
            "receipt_mime": "image/svg+xml",
            "status": "paid",
            "reviewer_id": u_priya,
            "review_note": "Reimbursed.",
            "reviewed_at": now - timedelta(days=1),
            "created_at": now - timedelta(days=3),
        },
    ]
    for row in claims:
        ws.create_claim(store, org_id=org_id, project_id=project_id, **row)

    # 2. Leave Portal & Balance Planner (Time off)
    past_mon = _next_weekday(today - timedelta(days=10))
    past_tue = _add_business_days(past_mon, 2)
    next_wk_start = _next_weekday(today + timedelta(days=6))
    next_wk_end = _add_business_days(next_wk_start, 2)
    sara_start = _next_weekday(today + timedelta(days=3))
    sara_end = _add_business_days(sara_start, 3)
    ravi_day = _next_weekday(today + timedelta(days=9))
    arjun_day = _next_weekday(today + timedelta(days=12))

    leaves = [
        {
            "leave_id": id_fn("lv-vijay-used"),
            "user_id": u_vijay,
            "leave_type": "annual",
            "start_date": past_mon,
            "end_date": past_tue,
            "half_day": False,
            "days": 2.0,
            "reason": "Apartment move-in & utility setup",
            "handover_to": u_ravi,
            "status": "approved",
            "reviewer_id": u_priya,
            "review_note": "Enjoy the new place!",
            "reviewed_at": now - timedelta(days=11),
            "created_at": now - timedelta(days=12),
        },
        {
            "leave_id": id_fn("lv-vijay-pending"),
            "user_id": u_vijay,
            "leave_type": "annual",
            "start_date": next_wk_start,
            "end_date": next_wk_end,
            "half_day": False,
            "days": 2.0,
            "reason": "Family wedding travel",
            "handover_to": u_ravi,
            "status": "pending",
            "created_at": now - timedelta(hours=9),
        },
        {
            "leave_id": id_fn("lv-sara-approved"),
            "user_id": u_sara,
            "leave_type": "annual",
            "start_date": sara_start,
            "end_date": sara_end,
            "half_day": False,
            "days": 3.0,
            "reason": "Coastal hike & recharge",
            "handover_to": u_meera,
            "status": "approved",
            "reviewer_id": u_priya,
            "review_note": "Approved — Meera covering webhook reviews.",
            "reviewed_at": now - timedelta(days=2),
            "created_at": now - timedelta(days=4),
        },
        {
            "leave_id": id_fn("lv-ravi-approved"),
            "user_id": u_ravi,
            "leave_type": "personal",
            "start_date": ravi_day,
            "end_date": ravi_day,
            "half_day": False,
            "days": 1.0,
            "reason": "Personal appointment",
            "status": "approved",
            "reviewer_id": u_priya,
            "reviewed_at": now - timedelta(days=1),
            "created_at": now - timedelta(days=2),
        },
        {
            "leave_id": id_fn("lv-arjun-pending"),
            "user_id": u_arjun,
            "leave_type": "personal",
            "start_date": arjun_day,
            "end_date": arjun_day,
            "half_day": True,
            "days": 0.5,
            "reason": "Morning DMV appointment",
            "status": "pending",
            "created_at": now - timedelta(hours=5),
        },
    ]
    for row in leaves:
        ws.create_leave_request(store, org_id=org_id, project_id=project_id, **row)

    # 3. Strict Team Chat Application
    ch_general = ws.ensure_channel(
        store,
        channel_id=id_fn("ch-general"),
        org_id=org_id,
        project_id=project_id,
        kind="project",
        slug="general",
        name="general",
        topic="Project-wide announcements, standups & architecture sync",
        created_by=u_priya,
        created_at=now - timedelta(days=14),
    )
    ch_ship = ws.ensure_channel(
        store,
        channel_id=id_fn("ch-ship-log"),
        org_id=org_id,
        project_id=project_id,
        kind="project",
        slug="ship-log",
        name="ship-log",
        topic="Merged PRs, KT highlights & weekly wins",
        created_by=u_priya,
        created_at=now - timedelta(days=14),
    )

    teams_by_name = {t.name: t for t in (lc.teams(org_id, project_id) if lc else [])}
    t_engine = teams_by_name.get("Policy Engine")
    t_webhooks = teams_by_name.get("Admission Webhooks")

    ch_engine = ws.ensure_channel(
        store,
        channel_id=id_fn("ch-policy-engine"),
        org_id=org_id,
        project_id=project_id,
        team_id=t_engine.id if t_engine else None,
        kind="team",
        slug="team-policy-engine",
        name="policy-engine",
        topic="Private squad room for Policy Engine (Ravi, Vijay, Tom & Priya)",
        created_by=u_ravi,
        created_at=now - timedelta(days=12),
    )
    ch_webhooks = ws.ensure_channel(
        store,
        channel_id=id_fn("ch-admission-webhooks"),
        org_id=org_id,
        project_id=project_id,
        team_id=t_webhooks.id if t_webhooks else None,
        kind="team",
        slug="team-admission-webhooks",
        name="admission-webhooks",
        topic="Private squad room for Admission Webhooks (Meera, Sara, Arjun & Priya)",
        created_by=u_meera,
        created_at=now - timedelta(days=12),
    )

    pair_rv = sorted([u_ravi, u_vijay])
    ch_dm = ws.ensure_channel(
        store,
        channel_id=id_fn("ch-dm-ravi-vijay"),
        org_id=org_id,
        project_id=project_id,
        kind="dm",
        slug=f"dm-{pair_rv[0][:12]}-{pair_rv[1][:12]}",
        name="Ravi (Senior)",
        topic="Direct encrypted workspace thread",
        dm_key=f"{pair_rv[0]}:{pair_rv[1]}",
        dm_participants=pair_rv,
        created_by=u_ravi,
        created_at=now - timedelta(days=6),
    )

    # Messages in #general
    m_gen_1 = ws.create_message(
        store,
        message_id=id_fn("cmsg-gen-1"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_general["id"],
        sender_id=u_priya,
        body="Morning team! Reminder: submit equipment & learning bills in Wallet before Friday payroll cutoff, and log December PTO in Time off.",
        pinned=True,
        reactions={"👍": [u_ravi, u_vijay, u_sara], "✅": [u_meera]},
        created_at=now - timedelta(hours=18),
    )
    ws.create_message(
        store,
        message_id=id_fn("cmsg-gen-2"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_general["id"],
        sender_id=u_sara,
        body="Just uploaded my CKAD exam voucher in Wallet — super smooth!",
        parent_id=m_gen_1["id"],
        attachment={"kind": "wallet", "label": "CKAD Exam Voucher · $395.00", "href": "/wallet", "meta": "Pending review"},
        reactions={"🎉": [u_priya, u_vijay]},
        created_at=now - timedelta(hours=16),
    )

    # Messages in #ship-log
    ws.create_message(
        store,
        message_id=id_fn("cmsg-ship-1"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_ship["id"],
        sender_id=u_tom,
        body="Automated the staging policy reload alert — zero false positives over the past 48h.",
        attachment={"kind": "code", "label": "engine/policy.py", "href": "/code", "meta": "SLO 99.95%"},
        reactions={"🔥": [u_priya, u_ravi, u_vijay], "🚀": [u_sara]},
        pinned=True,
        created_at=now - timedelta(hours=26),
    )

    # Messages in private #policy-engine (Vijay's squad — strictly hidden from Arjun & Sara!)
    m_eng_1 = ws.create_message(
        store,
        message_id=id_fn("cmsg-eng-1"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_engine["id"],
        sender_id=u_ravi,
        body="Rule of thumb for Policy Engine PRs: check_privileged and check_labels always return violation strings — never raise inside validation.",
        attachment={"kind": "code", "label": "engine/validate.py · check_privileged", "href": "/code", "meta": "Core invariant"},
        reactions={"🔥": [u_vijay, u_tom], "✅": [u_priya]},
        pinned=True,
        created_at=now - timedelta(hours=11),
    )
    ws.create_message(
        store,
        message_id=id_fn("cmsg-eng-2"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_engine["id"],
        sender_id=u_vijay,
        body="Got it! Extending check_privileged to inspect spec.initContainers now — will push a draft PR before standup.",
        parent_id=m_eng_1["id"],
        attachment={"kind": "task", "label": "Issue #12 · Validate privileged init containers", "href": "/tasks", "meta": "In progress"},
        reactions={"👍": [u_ravi]},
        created_at=now - timedelta(hours=8),
    )
    ws.create_message(
        store,
        message_id=id_fn("cmsg-eng-3"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_engine["id"],
        sender_id=u_tom,
        body="Ping me when the branch is up, happy to pair-test the initContainer fixtures with you!",
        reactions={"❤️": [u_vijay]},
        created_at=now - timedelta(hours=2),
    )

    # Messages in private #admission-webhooks (Arjun & Sara's squad — strictly hidden from Vijay & Tom!)
    ws.create_message(
        store,
        message_id=id_fn("cmsg-web-1"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_webhooks["id"],
        sender_id=u_meera,
        body="Admission Webhooks squad sync: keep webhook handler p99 below 120ms so API server retries never cascade.",
        pinned=True,
        reactions={"✅": [u_sara, u_arjun]},
        created_at=now - timedelta(hours=10),
    )
    ws.create_message(
        store,
        message_id=id_fn("cmsg-web-2"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_webhooks["id"],
        sender_id=u_arjun,
        body="Local webhook test suite is green on my machine! Ready to pick my first issue with Meera.",
        reactions={"🎉": [u_meera, u_sara]},
        created_at=now - timedelta(hours=4),
    )

    # Direct Message between Ravi & Vijay
    ws.create_message(
        store,
        message_id=id_fn("cmsg-dm-1"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_dm["id"],
        sender_id=u_ravi,
        body="Hey Vijay — happy to cover handover for your 2-day trip next week once Priya approves it!",
        attachment={"kind": "leave", "label": f"Handover buddy · {next_wk_start.isoformat()}", "href": "/leave", "meta": "2d Annual PTO"},
        reactions={"👍": [u_vijay]},
        created_at=now - timedelta(hours=3),
    )

    # Mark Vijay's general read slightly earlier so #policy-engine and DM show crisp unread badges on first visit
    ws.mark_channel_read(store, org_id, project_id, ch_general["id"], u_vijay, at=now - timedelta(hours=1))
    ws.mark_channel_read(store, org_id, project_id, ch_engine["id"], u_vijay, at=now - timedelta(hours=5))
