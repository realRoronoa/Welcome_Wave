"""Employee Reimbursements & Bill Portal, Strict Leave Planner, and Team-Scoped Chat APIs."""
from __future__ import annotations

import base64
import binascii
import html
import io
import re
import uuid
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from app.adapters import workplace_store as ws
from app.agents.core.llm import call_budget
from app.api.auth import check_project, container, require
from app.ports import User

router = APIRouter()

_CONTAINER = Depends(container)
_MEMBER = Depends(require("manager", "expert", "new_hire"))
_MANAGER = Depends(require("manager"))
_MOD = Depends(require("manager", "expert"))
_ADMIN = Depends(require("admin"))

MAX_RECEIPT_BYTES = 10 * 1024 * 1024
ALLOWED_RECEIPT_MIMES = frozenset({
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/svg+xml",
    "text/plain",
})

CATEGORY_META: dict[str, dict[str, str]] = {
    "equipment": {"label": "Home Office & Gear", "hint": "Monitors, keyboards, chairs, headsets"},
    "learning": {"label": "Learning & Books", "hint": "Technical books, courses, certifications"},
    "workspace": {"label": "Internet & Workspace", "hint": "Broadband stipend, co-working passes"},
    "travel": {"label": "Transit & Team Meals", "hint": "Offsite travel, metro, team lunches"},
}

LEAVE_META: dict[str, dict[str, str]] = {
    "annual": {"label": "Annual PTO", "accent": "teal"},
    "sick": {"label": "Wellness & Sick", "accent": "amber"},
    "personal": {"label": "Floating Personal", "accent": "navy"},
}

ALLOWED_REACTIONS = frozenset({"👍", "🔥", "🎉", "✅", "❤️", "👀", "🚀"})


def _slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:60] or "team"


def _safe_filename(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", (name or "receipt").strip())
    return (cleaned[:96] or "receipt.pdf").lstrip(".")


def _decode_receipt(file_base64: str, file_mime: str, file_name: str) -> tuple[bytes, str, str]:
    payload = file_base64.strip()
    if payload.startswith("data:") and "," in payload:
        header, payload = payload.split(",", 1)
        m = re.match(r"data:([^;]+);base64", header)
        if m and not file_mime:
            file_mime = m.group(1)
    try:
        raw = base64.b64decode(payload, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "Invalid receipt file encoding.") from exc
    if not raw:
        raise HTTPException(422, "Attach a valid bill or receipt file.")
    if len(raw) > MAX_RECEIPT_BYTES:
        raise HTTPException(413, "Receipt file exceeds the 10 MB limit.")
    mime = (file_mime or "application/octet-stream").lower().strip()
    if mime == "image/jpg":
        mime = "image/jpeg"
    if mime not in ALLOWED_RECEIPT_MIMES:
        ext = (file_name.rsplit(".", 1)[-1].lower() if "." in file_name else "")
        inferred = {
            "pdf": "application/pdf",
            "png": "image/png",
            "jpg": "image/jpeg",
            "jpeg": "image/jpeg",
            "webp": "image/webp",
            "svg": "image/svg+xml",
            "txt": "text/plain",
        }.get(ext)
        if not inferred:
            raise HTTPException(422, "Supported bill formats: PDF, PNG, JPG, WEBP, SVG, or TXT.")
        mime = inferred
    return raw, mime, _safe_filename(file_name)


def _extract_receipt_text(raw: bytes, mime: str, file_name: str) -> str:
    if mime in {"text/plain", "image/svg+xml"}:
        return raw.decode("utf-8", errors="ignore")[:4000]
    if mime == "application/pdf":
        try:
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(raw))
            pages = [(p.extract_text() or "") for p in reader.pages[:3]]
            joined = "\n".join(pages).strip()
            if joined:
                return joined[:4000]
        except Exception:  # noqa: BLE001
            pass
    # Fallback: readable ASCII runs embedded in PDF/image metadata + filename
    runs = re.findall(rb"[A-Za-z0-9$.,:/#&()\- ]{4,}", raw[:65536])
    ascii_hint = " ".join(r.decode("latin-1", errors="ignore") for r in runs[:80])
    return f"{file_name}\n{ascii_hint}"[:3000]


class _ParsedReceipt(BaseModel):
    merchant: str = Field(default="")
    amount_dollars: float = Field(default=0.0)
    category: Literal["equipment", "learning", "workspace", "travel"] = "equipment"
    incurred_on: str = Field(default="")
    description: str = Field(default="")


def _heuristic_parse(text: str, file_name: str) -> dict:
    stem = re.sub(r"\.[A-Za-z0-9]{2,5}$", "", file_name)
    stem_clean = re.sub(r"[_\-]+", " ", stem).strip()
    lower = f"{stem_clean} {text}".lower()

    category = "equipment"
    if any(w in lower for w in ("udemy", "coursera", "oreilly", "o'reilly", "book", "course", "exam", "cert", "pragmatic", "manning")):
        category = "learning"
    elif any(w in lower for w in ("wework", "cowork", "internet", "broadband", "comcast", "fiber", "airtel", "jio", "wifi")):
        category = "workspace"
    elif any(w in lower for w in ("uber", "lyft", "flight", "hotel", "delta", "united", "meal", "lunch", "dinner", "cafe", "coffee", "transit")):
        category = "travel"

    amounts: list[float] = []
    for m in re.finditer(r"(?:total|amount|paid|usd|\$)\s*[:=]?\s*\$?\s*(\d{1,4}(?:,\d{3})*(?:\.\d{2})?)", text, flags=re.IGNORECASE):
        try:
            val = float(m.group(1).replace(",", ""))
            if 1.0 <= val <= 10000.0:
                amounts.append(val)
        except ValueError:
            pass
    if not amounts:
        for m in re.finditer(r"\b(\d{1,4}\.\d{2})\b", f"{stem_clean} {text}"):
            val = float(m.group(1))
            if 1.0 <= val <= 10000.0:
                amounts.append(val)
    amount_cents = round((max(amounts) if amounts else 0.0) * 100)

    incurred = date.today().isoformat()
    dm = re.search(r"\b(202\d-\d{2}-\d{2})\b", f"{stem_clean} {text}")
    if dm:
        incurred = dm.group(1)

    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and len(ln.strip()) <= 64]
    merchant = ""
    for ln in lines[:6]:
        if not re.search(r"^(receipt|invoice|tax|bill|date|order|total)\b", ln, flags=re.IGNORECASE):
            merchant = ln
            break
    if not merchant:
        words = [w for w in re.split(r"\s+", stem_clean) if not re.match(r"^\d", w)]
        merchant = " ".join(words[:4]).title() or "Vendor Receipt"

    return {
        "merchant": merchant[:80],
        "amount_cents": amount_cents,
        "category": category,
        "incurred_on": incurred,
        "description": f"{CATEGORY_META[category]['label']} — {merchant[:50]}",
        "source": "heuristic",
    }


def _builtin_receipt_svg(claim: dict) -> bytes:
    merchant = html.escape(str(claim.get("merchant") or "Receipt"))
    desc = html.escape(str(claim.get("description") or ""))
    cat = html.escape(CATEGORY_META.get(str(claim.get("category")), {}).get("label", str(claim.get("category") or "")))
    dt = html.escape(str(claim.get("incurred_on") or ""))
    status = html.escape(str(claim.get("status") or "pending").upper())
    dollars = f"${int(claim.get('amount_cents') or 0) / 100:,.2f}"
    cid = html.escape(str(claim.get("id") or "")[:8].upper())
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="520" height="640" viewBox="0 0 520 640">
  <rect width="520" height="640" rx="20" fill="#f8fafc"/>
  <rect x="28" y="28" width="464" height="584" rx="16" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <rect x="28" y="28" width="464" height="8" rx="4" fill="#0d9488"/>
  <text x="60" y="84" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" font-weight="700" letter-spacing="1.5" fill="#0d9488">VERIFIED TAX INVOICE · #{cid}</text>
  <text x="60" y="122" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="26" font-weight="700" fill="#0f172a">{merchant}</text>
  <text x="60" y="150" font-family="ui-monospace, SFMono-Regular, monospace" font-size="13" fill="#64748b">Issued {dt} · {cat}</text>
  <line x1="60" y1="182" x2="460" y2="182" stroke="#e2e8f0" stroke-dasharray="4 4"/>
  <text x="60" y="222" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600" fill="#475569">ITEM DESCRIPTION</text>
  <text x="460" y="222" text-anchor="end" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600" fill="#475569">AMOUNT</text>
  <text x="60" y="262" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15" fill="#0f172a">{desc[:48]}</text>
  <text x="460" y="262" text-anchor="end" font-family="ui-monospace, SFMono-Regular, monospace" font-size="16" font-weight="600" fill="#0f172a">{dollars}</text>
  <line x1="60" y1="310" x2="460" y2="310" stroke="#e2e8f0"/>
  <rect x="60" y="340" width="400" height="88" rx="12" fill="#f0fdfa" stroke="#99f6e4"/>
  <text x="84" y="376" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600" fill="#0f766e">TOTAL PAID (USD)</text>
  <text x="436" y="396" text-anchor="end" font-family="ui-monospace, SFMono-Regular, monospace" font-size="30" font-weight="700" fill="#0f172a">{dollars}</text>
  <rect x="60" y="462" width="132" height="32" rx="16" fill="#0f172a"/>
  <text x="126" y="483" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, monospace" font-size="12" font-weight="700" fill="#ffffff">{status}</text>
  <text x="60" y="548" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" fill="#94a3b8">Welcome Wave Reimbursement Vault · Tamper-evident receipt record</text>
</svg>"""
    return svg.encode("utf-8")


# ================================================================ 1. REIMBURSEMENTS
def _wallet_summary_for(claims: list[dict], limits: dict[str, int]) -> dict:
    categories = []
    tot_limit = tot_approved = tot_paid = tot_pending = 0
    for cat, meta in CATEGORY_META.items():
        lim = int(limits.get(cat, ws.DEFAULT_REIMBURSEMENT_LIMITS[cat]))
        cat_claims = [r for r in claims if r["category"] == cat]
        approved = sum(int(r["amount_cents"]) for r in cat_claims if r["status"] in {"approved", "paid"})
        paid = sum(int(r["amount_cents"]) for r in cat_claims if r["status"] == "paid")
        pending = sum(int(r["amount_cents"]) for r in cat_claims if r["status"] == "pending")
        rem = max(0, lim - approved - pending)
        tot_limit += lim
        tot_approved += approved
        tot_paid += paid
        tot_pending += pending
        categories.append({
            "category": cat,
            "label": meta["label"],
            "hint": meta["hint"],
            "limit_cents": lim,
            "approved_cents": approved,
            "paid_cents": paid,
            "pending_cents": pending,
            "remaining_cents": rem,
        })
    return {
        "total_limit_cents": tot_limit,
        "approved_cents": tot_approved,
        "paid_cents": tot_paid,
        "pending_cents": tot_pending,
        "remaining_cents": max(0, tot_limit - tot_approved - tot_pending),
        "categories": categories,
    }


@router.get("/reimbursements/summary")
def reimbursements_summary(project_id: str, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, project_id)
    limits = ws.get_reimbursement_policies(c.store, user.org_id)
    mine = ws.list_claims(c.store, user.org_id, project_id, user_id=user.id)
    wallet = _wallet_summary_for(mine, limits)
    can_manage = user.role in {"admin", "manager"}
    team_claims: list[dict] = []
    team_stats = None
    if can_manage:
        team_claims = ws.list_claims(c.store, user.org_id, project_id)
        active_members = [m for m in c.store.members(project_id) if m.status == "active" and m.role != "executive"]
        team_stats = {
            "member_count": len(active_members),
            "company_pool_cents": wallet["total_limit_cents"] * max(1, len(active_members)),
            "approved_cents": sum(int(r["amount_cents"]) for r in team_claims if r["status"] in {"approved", "paid"}),
            "paid_cents": sum(int(r["amount_cents"]) for r in team_claims if r["status"] == "paid"),
            "pending_cents": sum(int(r["amount_cents"]) for r in team_claims if r["status"] == "pending"),
            "pending_count": sum(1 for r in team_claims if r["status"] == "pending"),
        }
    return {
        **wallet,
        "claims": mine,
        "can_manage": can_manage,
        "can_edit_policy": user.role == "admin",
        "team_claims": team_claims,
        "team_stats": team_stats,
    }


class ParseReceiptIn(BaseModel):
    project_id: str
    file_name: str = Field(min_length=1, max_length=180)
    file_mime: str = Field(default="application/pdf", max_length=80)
    file_base64: str = Field(min_length=4)


@router.post("/reimbursements/parse-receipt")
def parse_receipt(body: ParseReceiptIn, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, body.project_id)
    raw, mime, safe_name = _decode_receipt(body.file_base64, body.file_mime, body.file_name)
    text = _extract_receipt_text(raw, mime, safe_name)
    fallback = _heuristic_parse(text, safe_name)
    if c.settings.ai_ready and text.strip():
        try:
            with call_budget(2):
                parsed = c.deps.llm.structured(
                    "Extract reimbursement receipt fields from the text below. "
                    "Pick category from equipment, learning, workspace, or travel. "
                    "Use YYYY-MM-DD for incurred_on if present.\n\n"
                    f"Filename: {safe_name}\nReceipt text:\n{text[:2500]}",
                    _ParsedReceipt,
                )
            if parsed and (parsed.merchant or parsed.amount_dollars > 0):
                dt = fallback["incurred_on"]
                if re.match(r"^\d{4}-\d{2}-\d{2}$", parsed.incurred_on or ""):
                    dt = parsed.incurred_on
                return {
                    "merchant": (parsed.merchant.strip() or fallback["merchant"])[:80],
                    "amount_cents": round(parsed.amount_dollars * 100) if parsed.amount_dollars > 0 else fallback["amount_cents"],
                    "category": parsed.category,
                    "incurred_on": dt,
                    "description": (parsed.description.strip() or fallback["description"])[:200],
                    "source": "ai",
                }
        except Exception:  # noqa: BLE001
            pass
    return fallback


class ClaimCreateIn(BaseModel):
    project_id: str
    category: Literal["equipment", "learning", "workspace", "travel"]
    merchant: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=600)
    amount_cents: int = Field(gt=0, le=10_000_000)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    incurred_on: date
    file_name: str = Field(min_length=1, max_length=180)
    file_mime: str = Field(default="application/pdf", max_length=80)
    file_base64: str = Field(min_length=4)


@router.post("/reimbursements")
def submit_reimbursement(body: ClaimCreateIn, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, body.project_id)
    if body.incurred_on > date.today() + timedelta(days=1):
        raise HTTPException(422, "Bill date cannot be in the future.")
    raw, mime, safe_name = _decode_receipt(body.file_base64, body.file_mime, body.file_name)

    limits = ws.get_reimbursement_policies(c.store, user.org_id)
    mine = ws.list_claims(c.store, user.org_id, body.project_id, user_id=user.id)
    wallet = _wallet_summary_for(mine, limits)
    cat_row = next(r for r in wallet["categories"] if r["category"] == body.category)
    if body.amount_cents > cat_row["remaining_cents"]:
        rem = cat_row["remaining_cents"] / 100
        raise HTTPException(
            409,
            detail={
                "code": "allowance_exceeded",
                "message": f"Exceeds your remaining {cat_row['label']} allowance (${rem:,.2f} available).",
            },
        )
    if body.amount_cents > wallet["remaining_cents"]:
        rem = wallet["remaining_cents"] / 100
        raise HTTPException(
            409,
            detail={
                "code": "allowance_exceeded",
                "message": f"Exceeds your total remaining reimbursement allowance (${rem:,.2f} available).",
            },
        )

    cid = str(uuid.uuid4())
    uri = c.deps.blobs.put(f"gs://local/receipts/{body.project_id}/{cid}/{safe_name}", raw, mime)
    claim = ws.create_claim(
        c.store,
        claim_id=cid,
        org_id=user.org_id,
        project_id=body.project_id,
        user_id=user.id,
        category=body.category,
        merchant=body.merchant.strip(),
        description=body.description.strip(),
        amount_cents=body.amount_cents,
        currency=body.currency.upper(),
        incurred_on=body.incurred_on,
        receipt_uri=uri,
        receipt_name=safe_name,
        receipt_mime=mime,
    )
    c.store.audit(user.org_id, user.id, "reimbursement.submitted", cid, {
        "project_id": body.project_id,
        "category": body.category,
        "amount_cents": body.amount_cents,
        "merchant": body.merchant.strip(),
    })
    dollars = f"${body.amount_cents / 100:,.2f}"
    for m in c.store.members(body.project_id):
        if m.status == "active" and m.role in {"manager", "admin"} and m.id != user.id:
            c.store.notify(m.id, "reimbursement", f"{user.name} submitted a {dollars} bill ({body.merchant.strip()})", "/wallet")
    return claim


@router.get("/reimbursements/{claim_id}/receipt")
def download_receipt(claim_id: str, user: User = _MEMBER, c=_CONTAINER):
    claim = ws.get_claim(c.store, claim_id)
    if not claim:
        raise HTTPException(404, "Claim not found")
    check_project(c, user, claim["project_id"])
    if claim["user_id"] != user.id and user.role not in {"admin", "manager"}:
        raise HTTPException(404, "Claim not found")
    uri = str(claim.get("receipt_uri") or "")
    if uri.startswith("builtin://"):
        data = _builtin_receipt_svg(claim)
        mime = "image/svg+xml"
        fname = _safe_filename(str(claim.get("receipt_name") or "receipt.svg"))
    else:
        try:
            data = c.deps.blobs.get(uri)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(404, "Receipt file not found") from exc
        mime = str(claim.get("receipt_mime") or "application/octet-stream")
        fname = _safe_filename(str(claim.get("receipt_name") or "receipt"))
    return Response(
        content=data,
        media_type=mime,
        headers={"Content-Disposition": f'inline; filename="{fname}"'},
    )


class ClaimDecideIn(BaseModel):
    status: Literal["approved", "paid", "rejected"]
    note: str = Field(default="", max_length=400)


@router.post("/reimbursements/{claim_id}/decide")
def decide_reimbursement(claim_id: str, body: ClaimDecideIn, user: User = _MANAGER, c=_CONTAINER):
    claim = ws.get_claim(c.store, claim_id)
    if not claim:
        raise HTTPException(404, "Claim not found")
    check_project(c, user, claim["project_id"])
    if claim["user_id"] == user.id and user.role != "admin":
        raise HTTPException(403, "Another manager or admin must review your own claim.")
    updated = ws.decide_claim(c.store, claim_id, status=body.status, reviewer_id=user.id, review_note=body.note.strip())
    c.store.audit(user.org_id, user.id, "reimbursement.decided", claim_id, {
        "project_id": claim["project_id"],
        "status": body.status,
        "amount_cents": claim["amount_cents"],
    })
    if claim["user_id"] != user.id:
        dollars = f"${int(claim['amount_cents']) / 100:,.2f}"
        c.store.notify(claim["user_id"], "reimbursement", f"Your {dollars} claim ({claim['merchant']}) was {body.status}.", "/wallet")
    return updated


class PolicyPatchIn(BaseModel):
    limits: dict[Literal["equipment", "learning", "workspace", "travel"], int]


@router.patch("/reimbursements/policies")
def update_reimbursement_policies(body: PolicyPatchIn, user: User = _ADMIN, c=_CONTAINER):
    out = ws.get_reimbursement_policies(c.store, user.org_id)
    for cat, cents in body.limits.items():
        if cents < 0 or cents > 10_000_000:
            raise HTTPException(422, "Allowance cap must be between $0 and $100,000.")
        out = ws.upsert_reimbursement_policy(c.store, user.org_id, cat, cents)
    c.store.audit(user.org_id, user.id, "reimbursement.policy_updated", user.org_id, {"limits": out})
    return {"limits": out}


# ================================================================ 2. STRICT LEAVE PORTAL
def _business_days_between(start: date, end: date, half_day: bool) -> float:
    if end < start:
        return 0.0
    if half_day:
        if start != end:
            raise HTTPException(422, "Half-day leave must be a single date.")
        return 0.5 if start.weekday() < 5 else 0.0
    days = 0
    cur = start
    while cur <= end:
        if cur.weekday() < 5:
            days += 1
        cur += timedelta(days=1)
    return float(days)


def _user_team_id(c, project_id: str, user_id: str) -> str | None:
    if c.lifecycle is None:
        return None
    for ob in c.store.onboardings(project_id):
        if ob.new_hire_id == user_id and ob.status == "active":
            prog = c.lifecycle.get_program(ob.id)
            if prog and prog.team_id:
                return prog.team_id
    return None


def _team_member_ids(c, project_id: str, team_id: str) -> set[str]:
    if c.lifecycle is None:
        return set()
    members: set[str] = set()
    for ob in c.store.onboardings(project_id):
        if ob.status != "active":
            continue
        prog = c.lifecycle.get_program(ob.id)
        if prog and prog.team_id == team_id:
            members.add(ob.new_hire_id)
            if prog.mentor_id:
                members.add(prog.mentor_id)
    return members


def _leave_balances_for(requests: list[dict], policies: dict[str, dict]) -> list[dict]:
    out = []
    for lt, meta in LEAVE_META.items():
        pol = policies.get(lt, ws.DEFAULT_LEAVE_POLICIES[lt])
        entitled = round(float(pol["annual_days"]), 1)
        used = round(sum(float(r["days"]) for r in requests if r["leave_type"] == lt and r["status"] == "approved"), 1)
        pending = round(sum(float(r["days"]) for r in requests if r["leave_type"] == lt and r["status"] == "pending"), 1)
        rem = round(max(0.0, entitled - used - pending), 1)
        out.append({
            "leave_type": lt,
            "label": meta["label"],
            "accent": meta["accent"],
            "annual_days": entitled,
            "used_days": used,
            "pending_days": pending,
            "remaining_days": rem,
            "max_consecutive_days": int(pol["max_consecutive_days"]),
            "min_notice_days": int(pol["min_notice_days"]),
        })
    return out


@router.get("/leave/summary")
def leave_summary(project_id: str, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, project_id)
    policies = ws.get_leave_policies(c.store, user.org_id)
    all_reqs = ws.list_leave_requests(c.store, user.org_id, project_id)
    mine = [r for r in all_reqs if r["user_id"] == user.id]
    balances = _leave_balances_for(mine, policies)
    can_manage = user.role in {"admin", "manager"}

    window_start = (date.today() - timedelta(days=31)).isoformat()
    window_end = (date.today() + timedelta(days=95)).isoformat()
    calendar_entries = [
        {
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_role": r["user_role"],
            "leave_type": r["leave_type"],
            "start_date": r["start_date"],
            "end_date": r["end_date"],
            "half_day": r["half_day"],
            "days": r["days"],
            "status": r["status"],
        }
        for r in all_reqs
        if r["status"] in {"approved", "pending"} and r["end_date"] >= window_start and r["start_date"] <= window_end
    ]
    teammates = [
        {"id": m.id, "name": m.name, "role": m.role}
        for m in c.store.members(project_id)
        if m.status == "active" and m.id != user.id and m.role != "executive"
    ]
    return {
        "today": date.today().isoformat(),
        "balances": balances,
        "my_requests": mine,
        "team_calendar": calendar_entries,
        "teammates": sorted(teammates, key=lambda x: x["name"]),
        "can_manage": can_manage,
        "pending_approvals": [r for r in all_reqs if r["status"] == "pending"] if can_manage else [],
        "team_requests": all_reqs if can_manage else [],
    }


class LeaveCreateIn(BaseModel):
    project_id: str
    leave_type: Literal["annual", "sick", "personal"]
    start_date: date
    end_date: date
    half_day: bool = False
    reason: str = Field(default="", max_length=500)
    handover_to: str | None = None


@router.post("/leave/requests")
def request_leave(body: LeaveCreateIn, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, body.project_id)
    if body.end_date < body.start_date:
        raise HTTPException(422, detail={"code": "invalid_dates", "message": "End date must be on or after start date."})

    days = _business_days_between(body.start_date, body.end_date, body.half_day)
    if days <= 0:
        raise HTTPException(422, detail={"code": "weekend_only", "message": "Selected dates fall on weekends only (0 business days)."})

    today = date.today()
    if body.leave_type in {"annual", "personal"} and body.start_date < today:
        raise HTTPException(409, detail={"code": "past_dates", "message": "Annual and personal leave cannot be booked in the past."})
    if body.leave_type == "sick" and body.start_date < today - timedelta(days=7):
        raise HTTPException(409, detail={"code": "past_dates", "message": "Sick leave can only be logged up to 7 days retroactively."})

    policies = ws.get_leave_policies(c.store, user.org_id)
    pol = policies[body.leave_type]
    if days > int(pol["max_consecutive_days"]):
        raise HTTPException(
            409,
            detail={
                "code": "max_consecutive_exceeded",
                "message": f"Maximum {pol['max_consecutive_days']} consecutive business days per {body.leave_type} request.",
            },
        )

    if body.leave_type == "annual" and days >= 3.0 and not body.handover_to:
        raise HTTPException(
            422,
            detail={"code": "handover_required", "message": "Annual leave of 3+ business days requires selecting a handover teammate."},
        )

    handover_id = body.handover_to.strip() if body.handover_to else None
    if handover_id:
        if handover_id == user.id:
            raise HTTPException(422, "Pick another teammate for handover coverage.")
        if not c.store.is_member(body.project_id, handover_id):
            raise HTTPException(422, "Handover teammate must belong to this project.")

    all_reqs = ws.list_leave_requests(c.store, user.org_id, body.project_id)
    mine = [r for r in all_reqs if r["user_id"] == user.id]
    s_iso, e_iso = body.start_date.isoformat(), body.end_date.isoformat()
    for r in mine:
        if r["status"] in {"pending", "approved"} and r["start_date"] <= e_iso and r["end_date"] >= s_iso:
            raise HTTPException(
                409,
                detail={
                    "code": "overlapping_leave",
                    "message": f"Overlaps with your {r['status']} {r['leave_type']} request ({r['start_date']} → {r['end_date']}).",
                },
            )

    balances = {b["leave_type"]: b for b in _leave_balances_for(mine, policies)}
    rem = balances[body.leave_type]["remaining_days"]
    if days > rem:
        raise HTTPException(
            409,
            detail={
                "code": "insufficient_balance",
                "message": f"Insufficient {LEAVE_META[body.leave_type]['label']} balance ({rem:g}d remaining, {days:g}d requested).",
            },
        )

    # Strict team coverage check: never allow 100% of a multi-person squad to be out on the same weekday
    team_id = _user_team_id(c, body.project_id, user.id)
    if team_id:
        squad = _team_member_ids(c, body.project_id, team_id)
        if len(squad) >= 2:
            cur = body.start_date
            while cur <= body.end_date:
                if cur.weekday() < 5:
                    d_iso = cur.isoformat()
                    out_peers = {
                        r["user_id"]
                        for r in all_reqs
                        if r["user_id"] in squad
                        and r["user_id"] != user.id
                        and r["status"] == "approved"
                        and r["start_date"] <= d_iso <= r["end_date"]
                    }
                    if len(out_peers) + 1 >= len(squad):
                        raise HTTPException(
                            409,
                            detail={
                                "code": "team_capacity_conflict",
                                "message": f"Every member of your squad would be out on {d_iso}. Coordinate coverage first.",
                            },
                        )
                cur += timedelta(days=1)

    created = ws.create_leave_request(
        c.store,
        org_id=user.org_id,
        project_id=body.project_id,
        user_id=user.id,
        leave_type=body.leave_type,
        start_date=body.start_date,
        end_date=body.end_date,
        half_day=body.half_day,
        days=days,
        reason=body.reason.strip(),
        handover_to=handover_id,
    )
    c.store.audit(user.org_id, user.id, "leave.requested", created["id"], {
        "project_id": body.project_id,
        "leave_type": body.leave_type,
        "days": days,
        "start_date": s_iso,
        "end_date": e_iso,
    })
    for m in c.store.members(body.project_id):
        if m.status == "active" and m.role in {"manager", "admin"} and m.id != user.id:
            c.store.notify(m.id, "leave", f"{user.name} requested {days:g}d {body.leave_type} leave ({s_iso})", "/leave")
    if handover_id:
        c.store.notify(handover_id, "leave", f"{user.name} listed you as handover buddy ({s_iso} → {e_iso})", "/leave")
    return created


@router.post("/leave/requests/{leave_id}/cancel")
def cancel_leave(leave_id: str, user: User = _MEMBER, c=_CONTAINER):
    req = ws.get_leave_request(c.store, leave_id)
    if not req:
        raise HTTPException(404, "Leave request not found")
    check_project(c, user, req["project_id"])
    if req["user_id"] != user.id:
        raise HTTPException(404, "Leave request not found")
    if req["status"] not in {"pending", "approved"}:
        raise HTTPException(409, "That leave request is already closed.")
    if req["status"] == "approved" and req["start_date"] < date.today().isoformat():
        raise HTTPException(409, "Past approved leave cannot be cancelled.")
    updated = ws.update_leave_status(c.store, leave_id, status="cancelled")
    c.store.audit(user.org_id, user.id, "leave.cancelled", leave_id, {"project_id": req["project_id"]})
    return updated


class LeaveDecideIn(BaseModel):
    status: Literal["approved", "declined"]
    note: str = Field(default="", max_length=400)


@router.post("/leave/requests/{leave_id}/decide")
def decide_leave(leave_id: str, body: LeaveDecideIn, user: User = _MANAGER, c=_CONTAINER):
    req = ws.get_leave_request(c.store, leave_id)
    if not req:
        raise HTTPException(404, "Leave request not found")
    check_project(c, user, req["project_id"])
    if req["user_id"] == user.id and user.role != "admin":
        raise HTTPException(403, "Another manager or admin must review your own leave request.")
    if req["status"] not in {"pending", "approved", "declined"}:
        raise HTTPException(409, "Cancelled leave requests cannot be decided.")
    updated = ws.update_leave_status(c.store, leave_id, status=body.status, reviewer_id=user.id, review_note=body.note.strip())
    c.store.audit(user.org_id, user.id, "leave.decided", leave_id, {
        "project_id": req["project_id"],
        "status": body.status,
    })
    if req["user_id"] != user.id:
        c.store.notify(req["user_id"], "leave", f"Your {req['days']:g}d leave ({req['start_date']}) was {body.status}.", "/leave")
    return updated


# ================================================================ 3. STRICT TEAM CHAT
def _team_roster_by_team(c, org_id: str, project_id: str) -> dict[str, set[str]]:
    """Strict team membership map: team_id -> set of allowed non-manager user_ids (active/past hires + assigned mentors)."""
    rosters: dict[str, set[str]] = {}
    if c.lifecycle is None:
        return rosters
    for t in c.lifecycle.teams(org_id, project_id):
        rosters.setdefault(t.id, set())
    for ob in c.store.onboardings(project_id):
        prog = c.lifecycle.get_program(ob.id)
        if prog and prog.team_id:
            s = rosters.setdefault(prog.team_id, set())
            s.add(ob.new_hire_id)
            if prog.mentor_id:
                s.add(prog.mentor_id)
    return rosters


def _ensure_default_channels(c, org_id: str, project_id: str) -> None:
    ws.ensure_channel(
        c.store,
        org_id=org_id,
        project_id=project_id,
        kind="project",
        slug="general",
        name="general",
        topic="Project-wide announcements, standups & architecture sync",
    )
    ws.ensure_channel(
        c.store,
        org_id=org_id,
        project_id=project_id,
        kind="project",
        slug="ship-log",
        name="ship-log",
        topic="Merged PRs, KT highlights & weekly wins",
    )
    if c.lifecycle is not None:
        for team in c.lifecycle.teams(org_id, project_id):
            ws.ensure_channel(
                c.store,
                org_id=org_id,
                project_id=project_id,
                team_id=team.id,
                kind="team",
                slug=f"team-{_slugify(team.name)}",
                name=_slugify(team.name),
                topic=f"Private squad room for {team.name} (strictly scoped to squad members & mentors)",
            )


def _user_allowed_in_channel(c, user: User, ch: dict, rosters: dict[str, set[str]] | None = None) -> bool:
    kind = ch.get("kind")
    if kind == "project":
        return True
    if kind == "team":
        if user.role in {"admin", "manager"}:
            return True
        rmap = rosters if rosters is not None else _team_roster_by_team(c, user.org_id, ch["project_id"])
        return user.id in rmap.get(str(ch.get("team_id") or ""), set())
    if kind == "dm":
        return user.id in set(ch.get("dm_participants") or [])
    return False


def _require_channel_access(c, user: User, channel_id: str) -> dict:
    ch = ws.get_channel(c.store, channel_id)
    if not ch:
        raise HTTPException(404, "Channel not found")
    check_project(c, user, ch["project_id"])
    if not _user_allowed_in_channel(c, user, ch):
        raise HTTPException(403, "Strict squad lock: only members of this team can view or post here.")
    return ch


def _decorate_channel(c, user: User, ch: dict, stats: dict[str, dict], rosters: dict[str, set[str]], members_by_id: dict[str, User]) -> dict:
    st = stats.get(ch["id"], {})
    kind = ch["kind"]
    display_name = ch["name"]
    dm_peer = None
    member_ids: list[str] = []
    if kind == "dm":
        peers = [uid for uid in ch.get("dm_participants", []) if uid != user.id]
        peer_id = peers[0] if peers else user.id
        peer_u = members_by_id.get(peer_id) or c.store.get_user(peer_id)
        if peer_u:
            display_name = peer_u.name
            dm_peer = {"id": peer_u.id, "name": peer_u.name, "role": peer_u.role}
        member_ids = list(ch.get("dm_participants", []))
    elif kind == "team":
        mgr_ids = [m.id for m in members_by_id.values() if m.role in {"admin", "manager"}]
        member_ids = sorted(set(rosters.get(str(ch.get("team_id") or ""), set())) | set(mgr_ids))
    else:
        member_ids = sorted(members_by_id.keys())

    return {
        **ch,
        "display_name": display_name,
        "dm_peer": dm_peer,
        "private": kind in {"team", "dm"},
        "member_count": len(member_ids),
        "members_preview": [
            {"id": uid, "name": members_by_id[uid].name, "role": members_by_id[uid].role}
            for uid in member_ids[:8]
            if uid in members_by_id
        ],
        "unread_count": int(st.get("unread_count") or 0),
        "message_count": int(st.get("message_count") or 0),
        "last_body": st.get("last_body"),
        "last_at": st.get("last_at"),
        "last_sender": st.get("last_sender"),
    }


@router.get("/team-chat/channels")
def list_team_channels(project_id: str, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, project_id)
    _ensure_default_channels(c, user.org_id, project_id)
    rosters = _team_roster_by_team(c, user.org_id, project_id)
    active_members = [m for m in c.store.members(project_id) if m.status == "active" and m.role != "executive"]
    members_by_id = {m.id: m for m in active_members}
    if user.id not in members_by_id:
        members_by_id[user.id] = user
    stats = ws.channel_stats_for_user(c.store, user.org_id, project_id, user.id)
    channels = [
        _decorate_channel(c, user, ch, stats, rosters, members_by_id)
        for ch in ws.list_channels(c.store, user.org_id, project_id)
        if _user_allowed_in_channel(c, user, ch, rosters)
    ]

    teams_by_id = {t.id: t.name for t in (c.lifecycle.teams(user.org_id, project_id) if c.lifecycle else [])}
    user_team_names: dict[str, str] = {}
    for tid, uids in rosters.items():
        tname = teams_by_id.get(tid, "")
        for uid in uids:
            if tname:
                user_team_names[uid] = tname

    directory = [
        {
            "id": m.id,
            "name": m.name,
            "role": m.role,
            "team_name": user_team_names.get(m.id) or ("Leadership" if m.role in {"admin", "manager"} else "Engineering"),
        }
        for m in sorted(active_members, key=lambda x: x.name)
        if m.id != user.id
    ]
    return {
        "channels": channels,
        "directory": directory,
        "my_team_names": [teams_by_id[tid] for tid, uids in rosters.items() if user.id in uids and tid in teams_by_id],
    }


class OpenDmIn(BaseModel):
    project_id: str
    peer_id: str


@router.post("/team-chat/dm")
def open_dm(body: OpenDmIn, user: User = _MEMBER, c=_CONTAINER):
    check_project(c, user, body.project_id)
    if body.peer_id == user.id:
        raise HTTPException(409, "Choose another teammate for a direct message.")
    peer = c.store.get_user(body.peer_id)
    if not peer or peer.org_id != user.org_id or peer.status != "active" or peer.role == "executive":
        raise HTTPException(404, "Teammate not found")
    if peer.role != "admin" and not c.store.is_member(body.project_id, peer.id):
        raise HTTPException(404, "Teammate not found")

    pair = sorted([user.id, peer.id])
    dm_key = f"{pair[0]}:{pair[1]}"
    slug = f"dm-{pair[0][:12]}-{pair[1][:12]}"
    ch = ws.ensure_channel(
        c.store,
        org_id=user.org_id,
        project_id=body.project_id,
        kind="dm",
        slug=slug,
        name=peer.name,
        topic="Direct encrypted workspace thread",
        dm_key=dm_key,
        dm_participants=pair,
        created_by=user.id,
    )
    rosters = _team_roster_by_team(c, user.org_id, body.project_id)
    members_by_id = {m.id: m for m in c.store.members(body.project_id) if m.status == "active"}
    members_by_id[user.id] = user
    members_by_id[peer.id] = peer
    stats = ws.channel_stats_for_user(c.store, user.org_id, body.project_id, user.id)
    return _decorate_channel(c, user, ch, stats, rosters, members_by_id)


@router.get("/team-chat/channels/{channel_id}/messages")
def get_channel_messages(channel_id: str, user: User = _MEMBER, c=_CONTAINER):
    ch = _require_channel_access(c, user, channel_id)
    msgs = ws.list_messages(c.store, channel_id, limit=150)
    ws.mark_channel_read(c.store, user.org_id, ch["project_id"], channel_id, user.id)
    return {
        "channel": ch,
        "messages": msgs,
        "pinned": [m for m in msgs if m.get("pinned")],
    }


class AttachmentIn(BaseModel):
    kind: Literal["task", "code", "leave", "wallet", "note"]
    label: str = Field(min_length=1, max_length=140)
    href: str = Field(default="", max_length=200)
    meta: str = Field(default="", max_length=140)


class MessageCreateIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    parent_id: str | None = None
    attachment: AttachmentIn | None = None


@router.post("/team-chat/channels/{channel_id}/messages")
def post_channel_message(channel_id: str, body: MessageCreateIn, user: User = _MEMBER, c=_CONTAINER):
    ch = _require_channel_access(c, user, channel_id)
    text = body.body.strip()
    if not text:
        raise HTTPException(422, "Message cannot be empty.")
    parent = None
    if body.parent_id:
        parent = ws.get_message(c.store, body.parent_id)
        if not parent or parent["channel_id"] != channel_id:
            raise HTTPException(404, "Reply target not found in this channel.")
    msg = ws.create_message(
        c.store,
        org_id=user.org_id,
        project_id=ch["project_id"],
        channel_id=channel_id,
        sender_id=user.id,
        body=text,
        parent_id=body.parent_id,
        attachment=body.attachment.model_dump() if body.attachment else None,
    )
    ws.mark_channel_read(c.store, user.org_id, ch["project_id"], channel_id, user.id)
    if ch["kind"] == "dm":
        for pid in ch.get("dm_participants", []):
            if pid != user.id:
                c.store.notify(pid, "teamchat", f"Direct message from {user.name}: {text[:72]}", "/team-chat")
    elif parent and parent["sender_id"] != user.id:
        c.store.notify(parent["sender_id"], "teamchat", f"{user.name} replied in #{ch['name']}: {text[:72]}", "/team-chat")
    return msg


class ReactIn(BaseModel):
    emoji: str = Field(min_length=1, max_length=8)


@router.post("/team-chat/messages/{chat_message_id}/react")
def react_to_message(chat_message_id: str, body: ReactIn, user: User = _MEMBER, c=_CONTAINER):
    msg = ws.get_message(c.store, chat_message_id)
    if not msg:
        raise HTTPException(404, "Message not found")
    _require_channel_access(c, user, msg["channel_id"])
    emoji = body.emoji.strip()
    if emoji not in ALLOWED_REACTIONS:
        raise HTTPException(422, "Unsupported reaction emoji.")
    updated = ws.toggle_reaction(c.store, chat_message_id, emoji, user.id)
    return updated


class PinIn(BaseModel):
    pinned: bool


@router.post("/team-chat/messages/{chat_message_id}/pin")
def pin_message(chat_message_id: str, body: PinIn, user: User = _MOD, c=_CONTAINER):
    msg = ws.get_message(c.store, chat_message_id)
    if not msg:
        raise HTTPException(404, "Message not found")
    _require_channel_access(c, user, msg["channel_id"])
    updated = ws.set_pinned(c.store, chat_message_id, body.pinned)
    return updated
