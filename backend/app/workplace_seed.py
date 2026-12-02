"""Rich, idempotent demo & showcase seed data for Reimbursements, Leave, and Team Chat."""
from __future__ import annotations

import hashlib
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


def _seed_hash(tag: str) -> str:
    return hashlib.sha256(f"welcome-wave-seed:{tag}".encode()).hexdigest()


def _authentic_analysis(
    tag: str,
    *,
    merchant: str,
    amount_cents: int,
    incurred_on: date,
    invoice_no: str,
    payment: str,
    score: int,
    now: datetime,
    file_name: str,
) -> dict:
    sub = round(amount_cents / 1.08)
    tax = amount_cents - sub
    rhash = _seed_hash(tag)
    return {
        "verdict": "authentic",
        "score": score,
        "risk_level": "low",
        "recommendation": "Recommended for fast-track approval",
        "summary": f"All cryptographic, metadata, tax-math, and invoice checks passed for {merchant}.",
        "engine": "forensic-engine",
        "receipt_hash": rhash,
        "analyzed_at": now.isoformat(),
        "pass_count": 6,
        "warn_count": 0,
        "fail_count": 0,
        "checks": [
            {"id": "duplicate_check", "label": "Cryptographic duplicate fingerprint", "status": "pass", "impact": 0,
             "detail": "Unique receipt fingerprint — no duplicate claims found across project history.", "evidence": f"SHA-256 {rhash[:16]}…"},
            {"id": "file_integrity", "label": "File signature & binary integrity", "status": "pass", "impact": 0,
             "detail": "Valid structured invoice signature verified.", "evidence": f"image/svg+xml · {file_name}"},
            {"id": "metadata_forensics", "label": "Metadata & editing-tool forensics", "status": "pass", "impact": 0,
             "detail": "No Photoshop, Canva, GIMP, AI-generator, or PDF post-editing traces found.", "evidence": "Clean vendor-issued export"},
            {"id": "math_audit", "label": "Line-item & tax math reconciliation", "status": "pass", "impact": 2,
             "detail": f"Subtotal + tax balances accurately to ${amount_cents/100:,.2f} (8.0% tax).",
             "evidence": f"${sub/100:,.2f} + ${tax/100:,.2f} = ${amount_cents/100:,.2f}"},
            {"id": "structure_chronology", "label": "Commercial invoice & payment proof", "status": "pass", "impact": 2,
             "detail": "Contains verified commercial invoice markers (reference ID, date, and settled payment proof).",
             "evidence": f"Ref {invoice_no} · Payment: {payment}"},
            {"id": "security_policy", "label": "Adversarial tamper & policy guard", "status": "pass", "impact": 0,
             "detail": "Clean of hidden text, prompt-injection payloads, and restricted expense categories.",
             "evidence": "Policy aligned"},
        ],
        "flags": [],
        "extracted": {
            "merchant": merchant,
            "amount_cents": amount_cents,
            "subtotal_cents": sub,
            "tax_cents": tax,
            "incurred_on": incurred_on.isoformat(),
            "invoice_number": invoice_no,
            "payment_method": payment,
            "tax_id": "EIN 94-3829104",
            "line_items": [],
        },
        "file_meta": {"file_name": file_name, "mime": "image/svg+xml", "byte_size": 2140, "pdf_pages": None, "pdf_producer": "", "pdf_creator": ""},
    }


def _flagged_analysis(tag: str, *, merchant: str, amount_cents: int, incurred_on: date, now: datetime, file_name: str) -> dict:
    rhash = _seed_hash(tag)
    return {
        "verdict": "likely_fake",
        "score": 26,
        "risk_level": "critical",
        "recommendation": "High forgery risk — reject or request original vendor PDF",
        "summary": "Receipt total ($640.00) does NOT match subtotal + tax ($216.00) and Adobe Photoshop editing metadata was detected.",
        "engine": "forensic-engine",
        "receipt_hash": rhash,
        "analyzed_at": now.isoformat(),
        "pass_count": 2,
        "warn_count": 1,
        "fail_count": 3,
        "checks": [
            {"id": "duplicate_check", "label": "Cryptographic duplicate fingerprint", "status": "pass", "impact": 0,
             "detail": "Unique receipt fingerprint — no duplicate claims found.", "evidence": f"SHA-256 {rhash[:16]}…"},
            {"id": "file_integrity", "label": "File signature & binary integrity", "status": "pass", "impact": 0,
             "detail": "Valid document container.", "evidence": f"image/svg+xml · {file_name}"},
            {"id": "metadata_forensics", "label": "Metadata & editing-tool forensics", "status": "fail", "impact": -38,
             "detail": "Adobe Photoshop image editor signature detected in file metadata", "evidence": "Detected signatures: Photoshop"},
            {"id": "math_audit", "label": "Line-item & tax math reconciliation", "status": "fail", "impact": -42,
             "detail": "Receipt total ($640.00) does NOT match subtotal + tax ($216.00) — $424.00 discrepancy!",
             "evidence": "Subtotal $200.00 + Tax $16.00 ≠ Total $640.00"},
            {"id": "structure_chronology", "label": "Commercial invoice & payment proof", "status": "fail", "impact": -30,
             "detail": "Document is marked as Draft or Unpaid", "evidence": 'Matched wording: "DRAFT INVOICE"'},
            {"id": "security_policy", "label": "Adversarial tamper & policy guard", "status": "warn", "impact": -8,
             "detail": "Missing standard settled payment authorization code.", "evidence": "No card/bank settlement ID"},
        ],
        "flags": [
            "Adobe Photoshop image editor signature detected in file metadata",
            "Receipt total ($640.00) does NOT match subtotal + tax ($216.00) — $424.00 discrepancy!",
            "Document is marked as Draft or Unpaid",
        ],
        "extracted": {
            "merchant": merchant,
            "amount_cents": amount_cents,
            "subtotal_cents": 20_000,
            "tax_cents": 1_600,
            "incurred_on": incurred_on.isoformat(),
            "invoice_number": "",
            "payment_method": "",
            "tax_id": "",
            "line_items": [],
        },
        "file_meta": {"file_name": file_name, "mime": "image/svg+xml", "byte_size": 1820, "pdf_pages": None, "pdf_producer": "Adobe Photoshop CC", "pdf_creator": ""},
    }


def seed_workplace(
    store,
    lc,
    *,
    org_id: str,
    project_id: str,
    id_fn: Callable[[str], str] = lambda s: s,
    issue_number: int = 12,
    repo_full_name: str = "demo/mini-policy-engine",
) -> None:
    """Idempotently seeds reimbursements, leave requests, and strict team-scoped chat conversations (and backfills v2 upgrades)."""
    existing_claims = ws.list_claims(store, org_id, project_id)
    if existing_claims and any(c.get("ai_analysis") for c in existing_claims):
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
            "receipt_hash": _seed_hash("clm-vijay-paid"),
            "ai_analysis": _authentic_analysis(
                "clm-vijay-paid", merchant="Keychron & Dell Direct", amount_cents=42_000,
                incurred_on=today - timedelta(days=9), invoice_no="INV-KD-98412",
                payment="Visa ending in 4242", score=97, now=now - timedelta(days=9),
                file_name="keychron_dell_invoice.svg",
            ),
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
            "receipt_hash": _seed_hash("clm-vijay-approved"),
            "ai_analysis": _authentic_analysis(
                "clm-vijay-approved", merchant="O'Reilly & Pragmatic Bookshelf", amount_cents=14_900,
                incurred_on=today - timedelta(days=5), invoice_no="ORD-OR-77219",
                payment="Mastercard **** 8810", score=96, now=now - timedelta(days=5),
                file_name="oreilly_books_receipt.svg",
            ),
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
            "receipt_hash": _seed_hash("clm-vijay-pending"),
            "ai_analysis": _authentic_analysis(
                "clm-vijay-pending", merchant="Sonic Fiber Broadband", amount_cents=7_900,
                incurred_on=today - timedelta(days=1), invoice_no="INV-SF-202611",
                payment="AutoPay Visa **** 4242", score=95, now=now - timedelta(hours=14),
                file_name="sonic_fiber_nov.svg",
            ),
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
            "receipt_hash": _seed_hash("clm-sara-pending"),
            "ai_analysis": _authentic_analysis(
                "clm-sara-pending", merchant="CNCF Linux Foundation", amount_cents=39_500,
                incurred_on=today - timedelta(days=2), invoice_no="INV-CNCF-44108",
                payment="Stripe Paid · Visa **** 1928", score=98, now=now - timedelta(hours=22),
                file_name="cncf_ckad_voucher.svg",
            ),
            "status": "pending",
            "created_at": now - timedelta(hours=22),
        },
        {
            "claim_id": id_fn("clm-tom-flagged"),
            "user_id": u_tom,
            "category": "equipment",
            "merchant": "Apex Desk Pro",
            "description": "Standing desk converter (requires manual verification — math & editor alert)",
            "amount_cents": 64_000,
            "incurred_on": today - timedelta(days=1),
            "receipt_uri": "builtin://flagged-desk-draft.svg",
            "receipt_name": "apex_desk_edited_draft.svg",
            "receipt_mime": "image/svg+xml",
            "receipt_hash": _seed_hash("clm-tom-flagged"),
            "ai_analysis": _flagged_analysis(
                "clm-tom-flagged", merchant="Apex Desk Pro", amount_cents=64_000,
                incurred_on=today - timedelta(days=1), now=now - timedelta(hours=6),
                file_name="apex_desk_edited_draft.svg",
            ),
            "status": "pending",
            "created_at": now - timedelta(hours=6),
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
            "receipt_hash": _seed_hash("clm-arjun-paid"),
            "ai_analysis": _authentic_analysis(
                "clm-arjun-paid", merchant="Logitech Store", amount_cents=24_800,
                incurred_on=today - timedelta(days=3), invoice_no="ORD-LG-55102",
                payment="Apple Pay · Amex **** 3001", score=96, now=now - timedelta(days=3),
                file_name="logitech_setup.svg",
            ),
            "status": "paid",
            "reviewer_id": u_priya,
            "review_note": "Reimbursed.",
            "reviewed_at": now - timedelta(days=1),
            "created_at": now - timedelta(days=3),
        },
    ]
    for row in claims:
        created = ws.create_claim(store, org_id=org_id, project_id=project_id, **row)
        if created and not created.get("ai_analysis") and row.get("ai_analysis"):
            ws.update_claim_analysis(
                store,
                row["claim_id"],
                ai_analysis=row["ai_analysis"],
                receipt_hash=row.get("receipt_hash"),
            )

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
            "handover_notes": "All unit tests green on feat/label-check; Ravi watching staging alerts.",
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
            "handover_notes": f"Issue #{issue_number} initContainer validation draft pushed; Ravi has branch context & test fixtures.",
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
            "handover_notes": "Webhook latency dashboard pinned in #admission-webhooks; Meera owns p99 triage.",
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
            "handover_notes": "Policy Engine on-call covered by Tom for the afternoon.",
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
            "handover_notes": "Back online by 1:00 PM for webhook PR walkthrough.",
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
        topic="Project-wide announcements, live polls, standups & architecture sync",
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
        topic="Merged PRs, KT highlights & weekly engineering wins",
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
        body="Morning team! Reminder: upload equipment & learning receipts in **Wallet** before Friday payroll cutoff (our new AI Bill Forensics scanner verifies invoices instantly!), and log upcoming PTO in **Time off**.",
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
        body="Just uploaded my CKAD exam voucher in Wallet — scored **98/100 Authentic** in under a second!",
        parent_id=m_gen_1["id"],
        attachment={"kind": "wallet", "label": "CKAD Exam Voucher · $395.00", "href": "/wallet", "meta": "AI Verified · 98/100"},
        reactions={"🎉": [u_priya, u_vijay], "🚀": [u_ravi]},
        created_at=now - timedelta(hours=16),
    )
    ws.create_message(
        store,
        message_id=id_fn("cmsg-gen-poll"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_general["id"],
        sender_id=u_priya,
        body="Quick pulse check for Friday's Engineering Architecture Demo — which deep-dive should we run first?",
        poll={
            "question": "Friday Engineering Demo — First Deep-Dive?",
            "multiple": False,
            "options": [
                {"id": "opt-1", "label": "Policy Engine initContainer Guardrails", "votes": [u_ravi, u_vijay]},
                {"id": "opt-2", "label": "Webhook p99 Latency Profiling (<120ms)", "votes": [u_meera, u_sara, u_arjun]},
                {"id": "opt-3", "label": "AI Bill Forensics & Receipt Verification Lab", "votes": [u_priya, u_tom]},
            ],
        },
        reactions={"🔥": [u_vijay, u_sara]},
        created_at=now - timedelta(hours=5),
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
    if repo_full_name != "demo/mini-policy-engine":
        ws.create_message(
            store,
            message_id=id_fn("cmsg-ship-2"),
            org_id=org_id,
            project_id=project_id,
            channel_id=ch_ship["id"],
            sender_id=u_meera,
            body=(
                f"Live on GitHub (`github.com/{repo_full_name}`): PR #1 (Prometheus admission metrics by @Tom), "
                "PR #2 (1 MiB webhook request limit by @Sara), and PR #3 (CLI validator & Admission Playground) "
                "are all merged on `main`. Open issues #4–#7 are ready for newcomer picks!"
            ),
            attachment={"kind": "code", "label": f"{repo_full_name} · main", "href": "/code", "meta": "PRs #1–#3 merged"},
            reactions={"🚀": [u_priya, u_ravi, u_vijay, u_sara, u_tom], "🔥": [u_arjun]},
            created_at=now - timedelta(hours=12),
        )

    # Messages in private #policy-engine (Vijay's squad — strictly hidden from Arjun & Sara!)
    m_eng_1 = ws.create_message(
        store,
        message_id=id_fn("cmsg-eng-1"),
        org_id=org_id,
        project_id=project_id,
        channel_id=ch_engine["id"],
        sender_id=u_ravi,
        body="Rule of thumb for Policy Engine PRs: `check_privileged` and `check_labels` always return violation strings — never raise inside validation.\n```python\ndef check_privileged(pod: dict) -> list[str]:\n    containers = pod.get('containers', []) + pod.get('initContainers', [])\n    return [f\"{c['name']}: privileged\" for c in containers if c.get('privileged')]\n```",
        attachment={"kind": "code", "label": "engine/validate.py · check_privileged", "href": "/code", "meta": "Core invariant"},
        metadata={"kind": "decision", "title": "Validation functions return violation lists, never raise"},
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
        body="Got it @Ravi! Extending `check_privileged` to inspect `spec.initContainers` now — will push a draft PR before standup.",
        parent_id=m_eng_1["id"],
        attachment={"kind": "task", "label": f"Issue #{issue_number} · Validate privileged init containers", "href": "/tasks", "meta": "In progress"},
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
        body="Ping me when the branch is up @Vijay — happy to pair-test the `initContainer` fixtures with you in a quick Huddle!",
        parent_id=m_eng_1["id"],
        reactions={"❤️": [u_vijay], "🚀": [u_ravi]},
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
        body="Admission Webhooks squad sync: keep webhook handler p99 below **120ms** so API server retries never cascade.",
        metadata={"kind": "decision", "title": "Webhook latency budget: p99 < 120ms"},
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
        body="Local webhook test suite is green on my machine! Ready to pick my first issue with @Meera.",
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

    # Bookmark Ravi's pinned invariant message for Vijay so Bookmarks tab is immediately populated
    ws.toggle_bookmark(store, org_id, project_id, m_eng_1["id"], u_vijay)

    # Mark Vijay's general read slightly earlier so #policy-engine and DM show crisp unread badges on first visit
    ws.mark_channel_read(store, org_id, project_id, ch_general["id"], u_vijay, at=now - timedelta(hours=1))
    ws.mark_channel_read(store, org_id, project_id, ch_engine["id"], u_vijay, at=now - timedelta(hours=5))
