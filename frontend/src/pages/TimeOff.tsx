import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { LoadError, LcSkeleton } from "../lifecycle/kit";
import { useLive } from "../live";
import { useSession } from "../session";
import { toast } from "../ui";
import "./Wallet.css";
import "./TimeOff.css";

type LeaveType = "annual" | "sick" | "personal";

type Balance = {
  leave_type: LeaveType;
  label: string;
  accent: string;
  annual_days: number;
  used_days: number;
  pending_days: number;
  remaining_days: number;
  max_consecutive_days: number;
  min_notice_days: number;
};

type LeaveRow = {
  id: string;
  user_id: string;
  user_name?: string;
  user_role?: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  half_day: boolean;
  days: number;
  reason: string;
  handover_to?: string | null;
  handover_name?: string | null;
  handover_notes?: string;
  status: "pending" | "approved" | "declined" | "cancelled";
  reviewer_name?: string | null;
  review_note?: string;
};

type Teammate = {
  id: string;
  name: string;
  role: string;
  team_name?: string;
  in_my_squad?: boolean;
};

type LeaveSummary = {
  allowance_year: number;
  balances_by_year: Record<string, Balance[]>;
  today: string;
  balances: Balance[];
  my_requests: LeaveRow[];
  team_calendar: LeaveRow[];
  teammates: Teammate[];
  my_squad_name?: string;
  squad_member_ids?: string[];
  can_manage: boolean;
  can_edit_policy?: boolean;
  pending_approvals: LeaveRow[];
  team_requests: LeaveRow[];
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function toIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDaysIso(baseIso: string, n: number): string {
  const d = parseIso(baseIso);
  d.setDate(d.getDate() + n);
  return toIso(d);
}

function nextWeekdayIso(baseIso: string, offsetDays = 1): string {
  const d = parseIso(baseIso);
  d.setDate(d.getDate() + offsetDays);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return toIso(d);
}

function calcBusinessDays(startIso: string, endIso: string, halfDay: boolean): number {
  if (!startIso || !endIso || endIso < startIso) return 0;
  if (halfDay) {
    if (startIso !== endIso) return 0;
    const wd = parseIso(startIso).getDay();
    return wd === 0 || wd === 6 ? 0 : 0.5;
  }
  let count = 0;
  const cur = parseIso(startIso);
  const end = parseIso(endIso);
  while (cur <= end) {
    const wd = cur.getDay();
    if (wd !== 0 && wd !== 6) count += 1;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

function shortInitials(name?: string): string {
  if (!name) return "?";
  return name
    .replace(/\(.*?\)/g, "")
    .trim()
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function cleanName(name?: string | null): string {
  return (name || "Member").replace(/\s*\(.*?\)/g, "").trim();
}

function exportLeaveIcs(req: LeaveRow, projectName: string) {
  // Calendar TEXT values escape separators and newlines so user text cannot create extra event fields.
  const escapeText = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
  const dtStart = req.start_date.replace(/-/g, "");
  const nextDay = addDaysIso(req.end_date, 1).replace(/-/g, "");
  const summary = `Out of Office (${req.leave_type.toUpperCase()}) · ${projectName}`;
  const desc = [
    req.reason ? `Reason: ${req.reason}` : "",
    req.handover_name ? `Handover buddy: ${cleanName(req.handover_name)}` : "",
    req.handover_notes ? `Handover notes: ${req.handover_notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Welcome Wave//Time Off//EN",
    "BEGIN:VEVENT",
    `UID:${req.id}@welcome-wave`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}`,
    `DTSTART;VALUE=DATE:${dtStart}`,
    `DTEND;VALUE=DATE:${nextDay}`,
    `SUMMARY:${escapeText(summary)}`,
    `DESCRIPTION:${escapeText(desc || "Approved time off")}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n") + "\r\n";
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ooo-${req.start_date}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export default function TimeOff() {
  const { project, me } = useSession();
  const [data, setData] = useState<LeaveSummary | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [tab, setTab] = useState<"planner" | "approvals">("planner");
  const [calView, setCalView] = useState<"month" | "timeline">("month");

  const [leaveType, setLeaveType] = useState<LeaveType>("annual");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [clickAnchor, setClickAnchor] = useState<string | null>(null);
  const [hoverIso, setHoverIso] = useState<string | null>(null);
  const [halfDay, setHalfDay] = useState(false);
  const [handoverTo, setHandoverTo] = useState("");
  const [handoverNotes, setHandoverNotes] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [selectedOoo, setSelectedOoo] = useState<LeaveRow | null>(null);

  // Manager review notes per leave id
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  // Admin policy modal
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<Record<LeaveType, { annual_days: string; max_consecutive_days: string; min_notice_days: string }>>({
    annual: { annual_days: "20", max_consecutive_days: "10", min_notice_days: "2" },
    sick: { annual_days: "10", max_consecutive_days: "10", min_notice_days: "0" },
    personal: { annual_days: "5", max_consecutive_days: "3", min_notice_days: "1" },
  });
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [viewMonth, setViewMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  const loadVersion = useRef(0);
  const allowanceYear = Number(startDate.slice(0, 4)) || new Date().getFullYear();
  const load = useCallback(() => {
    const version = ++loadVersion.current;
    api<LeaveSummary>(`/leave/summary?project_id=${encodeURIComponent(project.id)}&year=${allowanceYear}`)
      .then((res) => {
        if (loadVersion.current !== version) return;
        setData(res);
        setError(null);
        setStartDate((prev) => prev || nextWeekdayIso(res.today, 2));
        setEndDate((prev) => prev || nextWeekdayIso(res.today, 2));
      })
      .catch((e) => { if (loadVersion.current === version) setError(e); });
  }, [project.id, allowanceYear]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  useLive(["leave"], load);

  // Deep-link support (#/leave?date=YYYY-MM-DD from Squad chat handover cards)
  useEffect(() => {
    const query = location.hash.split("?")[1] || "";
    const dt = new URLSearchParams(query).get("date");
    if (dt && /^\d{4}-\d{2}-\d{2}$/.test(dt)) {
      const d = parseIso(dt);
      setViewMonth({ year: d.getFullYear(), month: d.getMonth() });
      setStartDate(dt);
      setEndDate(dt);
    }
  }, []);

  const calendarCells = useMemo(() => {
    const first = new Date(viewMonth.year, viewMonth.month, 1);
    const startOffset = (first.getDay() + 6) % 7; // Monday = 0
    const gridStart = new Date(viewMonth.year, viewMonth.month, 1 - startOffset);
    const cells: { iso: string; day: number; inMonth: boolean; weekend: boolean }[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      const wd = d.getDay();
      cells.push({
        iso: toIso(d),
        day: d.getDate(),
        inMonth: d.getMonth() === viewMonth.month,
        weekend: wd === 0 || wd === 6,
      });
    }
    return cells;
  }, [viewMonth]);

  // 18 upcoming weekdays for the Squad Timeline Gantt view
  const timelineDays = useMemo(() => {
    const base = data?.today || toIso(new Date());
    const out: { iso: string; dow: string; label: string }[] = [];
    let cur = parseIso(base);
    while (out.length < 18) {
      const wd = cur.getDay();
      if (wd !== 0 && wd !== 6) {
        out.push({
          iso: toIso(cur),
          dow: cur.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 2),
          label: `${cur.getMonth() + 1}/${cur.getDate()}`,
        });
      }
      cur.setDate(cur.getDate() + 1);
    }
    return out;
  }, [data?.today]);

  function onSelectDay(iso: string) {
    if (!clickAnchor) {
      setClickAnchor(iso);
      setStartDate(iso);
      setEndDate(iso);
      return;
    }
    if (iso < clickAnchor) {
      setStartDate(iso);
      setEndDate(clickAnchor);
      if (iso !== clickAnchor) setHalfDay(false);
    } else {
      setStartDate(clickAnchor);
      setEndDate(iso);
      if (iso !== clickAnchor) setHalfDay(false);
    }
    setClickAnchor(null);
    setHoverIso(null);
  }

  function applyRange(s: string, e: string, half = false) {
    setClickAnchor(null);
    setHoverIso(null);
    setStartDate(s);
    setEndDate(e);
    setHalfDay(half);
    const d = parseIso(s);
    setViewMonth({ year: d.getFullYear(), month: d.getMonth() });
  }

  function pickPreset(kind: "friday" | "long_weekend" | "week" | "half_day" | "safest") {
    if (!data) return;
    const today = parseIso(data.today);
    if (kind === "half_day") {
      const nxt = nextWeekdayIso(data.today, 1);
      applyRange(nxt, nxt, true);
      return;
    }
    if (kind === "friday") {
      const d = new Date(today);
      d.setDate(d.getDate() + 1);
      while (d.getDay() !== 5) d.setDate(d.getDate() + 1);
      const iso = toIso(d);
      applyRange(iso, iso, false);
      return;
    }
    if (kind === "long_weekend") {
      const d = new Date(today);
      d.setDate(d.getDate() + 1);
      while (d.getDay() !== 5) d.setDate(d.getDate() + 1);
      const fri = toIso(d);
      const mon = addDaysIso(fri, 3);
      applyRange(fri, mon, false);
      return;
    }
    if (kind === "week") {
      const d = new Date(today);
      d.setDate(d.getDate() + 1);
      while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
      const mon = toIso(d);
      const fri = addDaysIso(mon, 4);
      applyRange(mon, fri, false);
      return;
    }
    // Smart safest 2-day window: pass 1 prefers zero project-wide OOO; pass 2 prefers zero squad OOO
    const squadSet = new Set(data.squad_member_ids || []);
    for (const requireAllClear of [true, false]) {
      for (let offset = 2; offset < 45; offset++) {
        const s = nextWeekdayIso(data.today, offset);
        const d1 = parseIso(s);
        if (d1.getDay() === 5) continue;
        const e = addDaysIso(s, 1);
        if (parseIso(e).getDay() === 0 || parseIso(e).getDay() === 6) continue;
        const myBusy = data.my_requests.some(
          (r) => (r.status === "pending" || r.status === "approved") && r.start_date <= e && r.end_date >= s
        );
        if (myBusy) continue;
        const peersOut = data.team_calendar.some((r) => {
          if (r.user_id === me.id) return false;
          if (!(r.start_date <= e && r.end_date >= s)) return false;
          return requireAllClear || squadSet.has(r.user_id);
        });
        if (!peersOut) {
          applyRange(s, e, false);
          toast(`Selected cleanest 100%-coverage window: ${s} → ${e}`);
          return;
        }
      }
    }
    toast("No 100%-clear window found in next 45 days", "error");
  }

  const previewRange = useMemo(() => {
    if (!clickAnchor || !hoverIso) return null;
    return hoverIso < clickAnchor ? { s: hoverIso, e: clickAnchor } : { s: clickAnchor, e: hoverIso };
  }, [clickAnchor, hoverIso]);

  const activeStart = previewRange ? previewRange.s : startDate;
  const activeEnd = previewRange ? previewRange.e : endDate;

  const requestedDays = useMemo(
    () => calcBusinessDays(activeStart, activeEnd, halfDay && !previewRange),
    [activeStart, activeEnd, halfDay, previewRange]
  );

  async function submitLeave(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api("/leave/requests", {
        method: "POST",
        body: JSON.stringify({
          project_id: project.id,
          leave_type: leaveType,
          start_date: startDate,
          end_date: endDate,
          half_day: halfDay,
          reason: reason.trim(),
          handover_to: handoverTo || null,
          handover_notes: handoverNotes.trim(),
        }),
      });
      toast("Leave request submitted");
      setReason("");
      setHandoverNotes("");
      setClickAnchor(null);
      load();
    } catch (err: any) {
      toast(err?.message || "Could not submit leave request", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelRequest(id: string) {
    try {
      await api(`/leave/requests/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      toast("Leave cancelled — balance restored");
      load();
    } catch (err: any) {
      toast(err?.message || "Could not cancel leave", "error");
    }
  }

  async function decideRequest(id: string, status: "approved" | "declined") {
    try {
      await api(`/leave/requests/${encodeURIComponent(id)}/decide`, {
        method: "POST",
        body: JSON.stringify({ status, note: (reviewNotes[id] || "").trim() }),
      });
      toast(`Request ${status}`);
      load();
    } catch (err: any) {
      toast(err?.message || "Could not update leave request", "error");
    }
  }

  async function shareHandoverToChat(req: LeaveRow) {
    setSharingId(req.id);
    try {
      const chRes = await api<{ channels: { id: string; kind: string; display_name: string }[] }>(
        `/team-chat/channels?project_id=${encodeURIComponent(project.id)}`
      );
      const target = chRes.channels.find((c) => c.kind === "team") ?? chRes.channels.find((c) => c.kind === "project");
      if (!target) {
        toast("No squad channel available", "error");
        return;
      }
      const rangeStr = req.end_date !== req.start_date ? `${req.start_date} → ${req.end_date}` : req.start_date;
      const buddy = req.handover_name ? `Handover buddy: **@${cleanName(req.handover_name)}**` : "Coverage logged";
      const brief = req.handover_notes ? `\n> ${req.handover_notes}` : "";
      await api(`/team-chat/channels/${encodeURIComponent(target.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          body: `Heads-up team — I'll be out on **${req.leave_type} leave** (${rangeStr}, ${req.days}d). ${buddy}.${brief}`,
          attachment: {
            kind: "leave",
            label: `${cleanName(me.name)} OOO · ${rangeStr}`,
            href: "/leave",
            meta: req.handover_name ? `Buddy: ${cleanName(req.handover_name)}` : `${req.days}d ${req.leave_type}`,
          },
        }),
      });
      toast(`Shared handover notice in #${target.display_name}`);
    } catch (err: any) {
      toast(err?.message || "Could not post to Squad chat", "error");
    } finally {
      setSharingId(null);
    }
  }

  function openPolicyStudio() {
    if (!data) return;
    const next = { ...policyDraft };
    for (const b of data.balances) {
      next[b.leave_type] = {
        annual_days: String(b.annual_days),
        max_consecutive_days: String(b.max_consecutive_days),
        min_notice_days: String(b.min_notice_days),
      };
    }
    setPolicyDraft(next);
    setPolicyOpen(true);
  }

  async function savePolicies(e: FormEvent) {
    e.preventDefault();
    setSavingPolicy(true);
    try {
      const policies = {
        annual: {
          annual_days: Number(policyDraft.annual.annual_days || 20),
          max_consecutive_days: Number(policyDraft.annual.max_consecutive_days || 10),
          min_notice_days: Number(policyDraft.annual.min_notice_days || 2),
        },
        sick: {
          annual_days: Number(policyDraft.sick.annual_days || 10),
          max_consecutive_days: Number(policyDraft.sick.max_consecutive_days || 10),
          min_notice_days: Number(policyDraft.sick.min_notice_days || 0),
        },
        personal: {
          annual_days: Number(policyDraft.personal.annual_days || 5),
          max_consecutive_days: Number(policyDraft.personal.max_consecutive_days || 3),
          min_notice_days: Number(policyDraft.personal.min_notice_days || 1),
        },
      };
      await api("/leave/policies", { method: "PATCH", body: JSON.stringify({ policies }) });
      toast("Leave policies updated");
      setPolicyOpen(false);
      load();
    } catch (err: any) {
      toast(err?.message || "Could not update leave policies", "error");
    } finally {
      setSavingPolicy(false);
    }
  }

  if (error) return <section className="lv-shell"><LoadError error={error} retry={load} /></section>;
  if (!data) return <section className="lv-shell"><LcSkeleton rows={6} /></section>;

  const activeBal = data.balances.find((b) => b.leave_type === leaveType) ?? data.balances[0];
  const squadIds = new Set(data.squad_member_ids || []);
  const squadSize = squadIds.size;

  // Compute worst-case squad coverage across selected range
  let maxPeersOut = 0;
  let squadConflictDay: string | null = null;
  if (squadSize >= 2 && startDate && endDate && endDate >= startDate) {
    const cur = parseIso(startDate);
    const end = parseIso(endDate);
    while (cur <= end) {
      if (cur.getDay() !== 0 && cur.getDay() !== 6) {
        const dIso = toIso(cur);
        const peers = new Set(
          data.team_calendar
            .filter(
              (r) =>
                squadIds.has(r.user_id) &&
                r.user_id !== me.id &&
                r.status === "approved" &&
                r.start_date <= dIso &&
                r.end_date >= dIso
            )
            .map((r) => r.user_id)
        );
        if (peers.size > maxPeersOut) maxPeersOut = peers.size;
        if (peers.size + 1 >= squadSize) squadConflictDay = dIso;
      }
      cur.setDate(cur.getDate() + 1);
    }
  }
  const coveragePct = squadSize >= 2 ? Math.max(0, Math.round(((squadSize - 1 - maxPeersOut) / squadSize) * 100)) : 100;

  // Check handover buddy availability during selected range
  const oooDuringSelection = new Set(
    data.team_calendar
      .filter((r) => r.start_date <= endDate && r.end_date >= startDate && r.user_id !== me.id)
      .map((r) => r.user_id)
  );
  const handoverBuddyBusy = Boolean(handoverTo && oooDuringSelection.has(handoverTo));

  // Live client-side mirror of strict backend enforcement
  const minSickDate = addDaysIso(data.today, -7);
  const isPastInvalid =
    (leaveType !== "sick" && startDate < data.today) ||
    (leaveType === "sick" && startDate < minSickDate) ||
    endDate < startDate;
  const hasNotice = leaveType === "sick" || startDate >= addDaysIso(data.today, activeBal.min_notice_days);
  const hasWeekdays = requestedDays > 0 && !isPastInvalid;
  const allocationYears = startDate && endDate ? Array.from({ length: Math.max(0, Math.min(2, Number(endDate.slice(0, 4)) - Number(startDate.slice(0, 4)) + 1)) }, (_, i) => Number(startDate.slice(0, 4)) + i) : [];
  const withinYearlyBalances = allocationYears.every((year) => {
    const balance = data.balances_by_year[String(year)]?.find(b => b.leave_type === leaveType);
    const start = startDate > `${year}-01-01` ? startDate : `${year}-01-01`;
    const end = endDate < `${year}-12-31` ? endDate : `${year}-12-31`;
    return !!balance && calcBusinessDays(start, end, halfDay) <= balance.remaining_days;
  });
  const withinCap = requestedDays > 0 && requestedDays <= activeBal.max_consecutive_days && withinYearlyBalances;
  const hasOverlap = data.my_requests.some(
    (r) =>
      (r.status === "pending" || r.status === "approved") &&
      r.start_date <= endDate &&
      r.end_date >= startDate
  );
  const needsHandover = leaveType === "annual" && requestedDays >= 3;
  const handoverOk = !needsHandover || Boolean(handoverTo);
  const canSubmit = hasWeekdays && hasNotice && withinCap && !hasOverlap && handoverOk && !squadConflictDay && !submitting;

  const strokeFor = (lt: LeaveType) =>
    lt === "annual" ? "var(--primary-fill)" : lt === "sick" ? "var(--warning)" : "var(--info)";

  const monthLabel = new Date(viewMonth.year, viewMonth.month, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  // People rows for Squad Timeline Gantt view
  const timelinePeople = [
    { id: me.id, name: `${cleanName(me.name)} (You)`, team_name: data.my_squad_name || "Your squad" },
    ...data.teammates.map((t) => ({ id: t.id, name: cleanName(t.name), team_name: t.team_name || "Engineering" })),
  ];

  return (
    <section className="lv-shell">
      <header className="lv-head">
        <div className="lv-head-left">
          <h1>Time off</h1>
          {data.my_squad_name && <span className="wl-pill-subtle">{data.my_squad_name}</span>}
        </div>
        <div className="wl-head-actions">
          {data.can_edit_policy && (
            <button type="button" className="wl-ghost-btn" onClick={openPolicyStudio}>
              ⚙ Leave policies
            </button>
          )}
          {data.can_manage && (
            <div className="wl-seg" role="tablist" aria-label="Time off view">
              <button type="button" className={tab === "planner" ? "active" : ""} onClick={() => setTab("planner")}>
                Planner
              </button>
              <button type="button" className={tab === "approvals" ? "active" : ""} onClick={() => setTab("approvals")}>
                Approvals
                {data.pending_approvals.length > 0 && (
                  <span className="wl-badge-warn">{data.pending_approvals.length}</span>
                )}
              </button>
            </div>
          )}
        </div>
      </header>

      {/* 3 Interactive Radial Balance Dials */}
      <div className="lv-dials-grid">
        {data.balances.map((b) => {
          const r = 32;
          const c = 2 * Math.PI * r;
          const isSelected = leaveType === b.leave_type;
          const projected = isSelected ? Math.max(0, b.remaining_days - requestedDays) : b.remaining_days;
          const pct = b.annual_days > 0 ? Math.max(0, Math.min(1, projected / b.annual_days)) : 0;
          return (
            <button
              key={b.leave_type}
              type="button"
              className={`lv-dial-card${isSelected ? " selected" : ""}`}
              title={`${b.annual_days}d / yr · max ${b.max_consecutive_days} consecutive weekdays`}
              onClick={() => setLeaveType(b.leave_type)}
            >
              <div className="lv-dial-ring">
                <svg width="80" height="80" viewBox="0 0 80 80" aria-hidden="true">
                  <circle cx="40" cy="40" r={r} fill="none" stroke="var(--line)" strokeWidth="7" />
                  <circle
                    cx="40"
                    cy="40"
                    r={r}
                    fill="none"
                    stroke={strokeFor(b.leave_type)}
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={`${pct * c} ${c}`}
                  />
                </svg>
                <span className="lv-dial-num">
                  {b.remaining_days}
                  <small>days</small>
                </span>
              </div>
              <div className="lv-dial-meta">
                <span className="lv-dial-label">{b.label}</span>
                <div className="lv-dial-stats">
                  <span>{b.used_days}d used</span>
                  {b.pending_days > 0 && <span>· {b.pending_days}d pending</span>}
                  {isSelected && requestedDays > 0 && (
                    <span style={{ color: "var(--primary-text)", fontWeight: 700 }}>→ {projected}d left</span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {tab === "approvals" && data.can_manage ? (
        <div className="lv-list-card">
          <div className="lv-list-head">
            <h2>Team leave queue</h2>
            <span className="wl-drop-hint">{data.pending_approvals.length} waiting for review</span>
          </div>
          {data.team_requests.length === 0 ? (
            <div className="wl-empty">No leave requests yet.</div>
          ) : (
            data.team_requests.map((r) => {
              const canDecide = r.user_id !== me.id || me.role === "admin";
              return (
                <div key={r.id} className="lv-req-row">
                  <div className="lv-req-left">
                    <span className="lv-days-badge">{r.days}d</span>
                    <div>
                      <div className="lv-req-dates">
                        {cleanName(r.user_name)} · {r.start_date}
                        {r.end_date !== r.start_date ? ` → ${r.end_date}` : ""}
                        {r.half_day ? " (½ day)" : ""}
                      </div>
                      <div className="lv-req-sub">
                        {r.leave_type.toUpperCase()}
                        {r.handover_name ? ` · Handover: ${cleanName(r.handover_name)}` : ""}
                        {r.reason ? ` · ${r.reason}` : ""}
                      </div>
                      {r.handover_notes && <div className="lv-req-brief">{r.handover_notes}</div>}
                    </div>
                  </div>
                  <div className="wl-claim-end">
                    <span
                      className={`wl-status ${
                        r.status === "approved" ? "approved" : r.status === "pending" ? "pending" : "rejected"
                      }`}
                    >
                      {r.status}
                    </span>
                    {canDecide && r.status === "pending" && (
                      <>
                        <input
                          type="text"
                          className="lv-note-inline"
                          placeholder="Optional manager note…"
                          value={reviewNotes[r.id] || ""}
                          onChange={(e) => setReviewNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                        />
                        <span className="wl-mgr-actions">
                          <button type="button" className="wl-act-btn approve" onClick={() => void decideRequest(r.id, "approved")}>
                            Approve
                          </button>
                          <button type="button" className="wl-act-btn reject" onClick={() => void decideRequest(r.id, "declined")}>
                            Decline
                          </button>
                        </span>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <>
          {/* Smart Quick Presets + View Switcher */}
          <div className="lv-preset-bar">
            <div className="lv-presets">
              <button type="button" className="lv-preset-btn smart" onClick={() => pickPreset("safest")}>
                ✦ Suggest safest dates
              </button>
              <button type="button" className="lv-preset-btn" onClick={() => pickPreset("friday")}>
                Next Friday (1d)
              </button>
              <button type="button" className="lv-preset-btn" onClick={() => pickPreset("long_weekend")}>
                Long Weekend (Fri–Mon)
              </button>
              <button type="button" className="lv-preset-btn" onClick={() => pickPreset("week")}>
                Full Week (5d)
              </button>
              <button type="button" className="lv-preset-btn" onClick={() => pickPreset("half_day")}>
                ½ Day
              </button>
            </div>

            <div className="wl-seg" role="tablist" aria-label="Calendar mode">
              <button type="button" className={calView === "month" ? "active" : ""} onClick={() => setCalView("month")}>
                Month grid
              </button>
              <button type="button" className={calView === "timeline" ? "active" : ""} onClick={() => setCalView("timeline")}>
                Squad timeline
              </button>
            </div>
          </div>

          {/* Interactive Calendar / Gantt + Smart Booking Dock */}
          <div className="lv-planner-grid">
            <div className="lv-cal-card">
              {calView === "month" ? (
                <>
                  <div className="lv-cal-head">
                    <span className="lv-cal-month">{monthLabel}</span>
                    <div className="lv-cal-nav">
                      <button
                        type="button"
                        onClick={() =>
                          setViewMonth((m) =>
                            m.month === 0 ? { year: m.year - 1, month: 11 } : { year: m.year, month: m.month - 1 }
                          )
                        }
                        aria-label="Previous month"
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const d = parseIso(data.today);
                          setViewMonth({ year: d.getFullYear(), month: d.getMonth() });
                        }}
                      >
                        Today
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setViewMonth((m) =>
                            m.month === 11 ? { year: m.year + 1, month: 0 } : { year: m.year, month: m.month + 1 }
                          )
                        }
                        aria-label="Next month"
                      >
                        →
                      </button>
                    </div>
                  </div>

                  <div className="lv-weekdays">
                    {WEEKDAYS.map((w) => <span key={w}>{w}</span>)}
                  </div>

                  <div className="lv-days-grid" onMouseLeave={() => setHoverIso(null)}>
                    {calendarCells.map((cell) => {
                      const inSel = Boolean(activeStart && activeEnd && cell.iso >= activeStart && cell.iso <= activeEnd);
                      const isEdge = cell.iso === activeStart || cell.iso === activeEnd;
                      const isHoverPreview = Boolean(previewRange && inSel && !isEdge);
                      const isPastMuted =
                        leaveType === "sick" ? cell.iso < minSickDate : cell.iso < data.today;
                      const dayEntries = data.team_calendar.filter(
                        (e) => !cell.weekend && e.start_date <= cell.iso && e.end_date >= cell.iso
                      );
                      const squadOutCount = dayEntries.filter((e) => squadIds.has(e.user_id) && e.user_id !== me.id).length;
                      return (
                        <button
                          key={cell.iso}
                          type="button"
                          className={`lv-day${cell.inMonth ? "" : " outside"}${cell.weekend ? " weekend" : ""}${
                            isPastMuted && !inSel ? " past-muted" : ""
                          }${inSel ? " in-range" : ""}${isHoverPreview ? " hover-preview" : ""}${
                            isEdge ? " edge" : ""
                          }${cell.iso === data.today ? " today" : ""}`}
                          onClick={() => onSelectDay(cell.iso)}
                          aria-label={`${cell.iso}${dayEntries.length ? `, ${dayEntries.length} on leave` : ""}`}
                          aria-pressed={inSel}
                          onMouseEnter={() => { if (clickAnchor) setHoverIso(cell.iso); }}
                        >
                          <span className="lv-day-top">
                            <span className="lv-day-num">{cell.day}</span>
                            {squadSize >= 2 && squadOutCount > 0 && !isEdge && (
                              <span
                                className={`lv-heat-dot ${squadOutCount + 1 >= squadSize ? "full" : "warn"}`}
                                title={`${squadOutCount} squad peer(s) out on ${cell.iso}`}
                              />
                            )}
                          </span>
                          {dayEntries.length > 0 && (
                            <span className="lv-day-dots">
                              {dayEntries.slice(0, 3).map((e) => {
                                const mine = e.user_id === me.id;
                                return (
                                  <span
                                    key={e.id}
                                    className={`lv-mini-pip${
                                      mine ? (e.status === "approved" ? " mine-approved" : " mine-pending") : ""
                                    }`}
                                    title={`${cleanName(e.user_name)} (${e.status}${e.handover_name ? `, buddy: ${cleanName(e.handover_name)}` : ""}) — click for details`}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setSelectedOoo((prev) => (prev?.id === e.id ? null : e));
                                    }}
                                  >
                                    {mine ? "YOU" : shortInitials(e.user_name)}
                                  </span>
                                );
                              })}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {selectedOoo && (
                    <div className="lv-ooo-pop ww-panel">
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <strong style={{ fontSize: 13 }}>
                          {cleanName(selectedOoo.user_name)} · {selectedOoo.days}d {selectedOoo.leave_type.toUpperCase()} ({selectedOoo.status})
                        </strong>
                        <span className="lv-req-sub">
                          {selectedOoo.start_date}
                          {selectedOoo.end_date !== selectedOoo.start_date ? ` → ${selectedOoo.end_date}` : ""}
                          {selectedOoo.handover_name ? ` · Handover: ${cleanName(selectedOoo.handover_name)}` : ""}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <a className="wl-bill-btn" href="#/team-chat" style={{ textDecoration: "none" }}>
                          Squad chat
                        </a>
                        <button type="button" className="wl-bill-btn" onClick={() => setSelectedOoo(null)}>
                          ✕
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="lv-cal-head">
                    <span className="lv-cal-month">Squad Out-of-Office Timeline (Next 18 Weekdays)</span>
                    <span className="wl-drop-hint">Click any date column to book</span>
                  </div>
                  <div className="lv-gantt-wrap">
                    <table className="lv-gantt-table">
                      <thead>
                        <tr>
                          <th className="lv-gantt-person">Teammate</th>
                          {timelineDays.map((td) => (
                            <th key={td.iso} className={td.iso === data.today ? "today-col" : ""}>
                              <div>{td.dow}</div>
                              <div>{td.label}</div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {timelinePeople.map((person) => (
                          <tr key={person.id}>
                            <td className="lv-gantt-person">
                              <span className="lv-gantt-name">{person.name}</span>
                              <span className="lv-gantt-squad">{person.team_name}</span>
                            </td>
                            {timelineDays.map((td) => {
                              const hit = data.team_calendar.find(
                                (r) => r.user_id === person.id && r.start_date <= td.iso && r.end_date >= td.iso
                              );
                              const inSel = Boolean(startDate && endDate && td.iso >= startDate && td.iso <= endDate);
                              return (
                                <td
                                  key={td.iso}
                                  className={`lv-gantt-cell${inSel ? " selected-col" : ""}`}
                                  onClick={() => onSelectDay(td.iso)}
                                  style={{ cursor: "pointer" }}
                                  title={
                                    hit
                                      ? `${person.name}: ${hit.leave_type} (${hit.status})${hit.handover_name ? ` · Handover: ${cleanName(hit.handover_name)}` : ""}`
                                      : `Book ${td.iso}`
                                  }
                                >
                                  {hit && (
                                    <span className={`lv-gantt-bar ${hit.status}`}>
                                      {hit.half_day ? "½" : hit.leave_type.slice(0, 1)}
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="lv-cal-foot">
                    <span>Solid teal = Approved OOO · Dashed amber = Pending</span>
                    <span>Highlighted columns = Your selected dates</span>
                  </div>
                </>
              )}
            </div>

            {/* Strict Booking Dock (Navy ww-panel) */}
            <form className="lv-dock ww-panel" onSubmit={submitLeave}>
              <h2>Book {activeBal.label}</h2>
              <p className="en-hint">{data.allowance_year} allowance. Resets January 1; unused days do not carry over. Dates spanning New Year use each year’s balance.</p>

              <div className="lv-range-banner">
                <div>
                  <div className="lv-range-dates">
                    {activeStart} {activeEnd && activeEnd !== activeStart ? `→ ${activeEnd}` : ""}
                  </div>
                  <div className="wl-drop-hint">Weekends skipped automatically</div>
                </div>
                <span className="lv-range-days">{requestedDays}d</span>
              </div>

              {squadSize >= 2 && (
                <div className={`lv-coverage-bar${squadConflictDay ? " risk" : ""}`}>
                  <div className="lv-coverage-top">
                    <span>{data.my_squad_name || "Squad"} coverage during dates</span>
                    <span style={{ fontFamily: "var(--code)" }}>
                      {squadConflictDay ? `0% on ${squadConflictDay}` : `${coveragePct}% on deck`}
                    </span>
                  </div>
                  <div className="lv-coverage-track">
                    <div
                      className="lv-coverage-fill"
                      style={{
                        width: `${Math.max(8, coveragePct)}%`,
                        background: squadConflictDay
                          ? "var(--danger)"
                          : coveragePct <= 50
                            ? "var(--warning)"
                            : "var(--primary-fill)",
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="wl-field-row">
                <div className="wl-field">
                  <label htmlFor="lv-start">Start</label>
                  <input
                    id="lv-start"
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      if (endDate < e.target.value) setEndDate(e.target.value);
                      if (e.target.value !== endDate) setHalfDay(false);
                    }}
                    required
                  />
                </div>
                <div className="wl-field">
                  <label htmlFor="lv-end">End</label>
                  <input
                    id="lv-end"
                    type="date"
                    value={endDate}
                    min={startDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      if (e.target.value !== startDate) setHalfDay(false);
                    }}
                    required
                  />
                </div>
              </div>

              {startDate === endDate && (
                <label className="lv-toggle-row">
                  <span>Half day (0.5d)</span>
                  <input
                    type="checkbox"
                    checked={halfDay}
                    onChange={(e) => setHalfDay(e.target.checked)}
                  />
                </label>
              )}

              <div className="wl-field">
                <label htmlFor="lv-handover">
                  Handover buddy {needsHandover ? "(required for 3d+)" : "(recommended)"}
                </label>
                <select
                  id="lv-handover"
                  value={handoverTo}
                  onChange={(e) => setHandoverTo(e.target.value)}
                >
                  <option value="">Select teammate…</option>
                  {data.teammates.map((t) => {
                    const busy = oooDuringSelection.has(t.id);
                    return (
                      <option key={t.id} value={t.id}>
                        {cleanName(t.name)} ({t.in_my_squad ? "Your squad" : t.role.replace("_", " ")}){busy ? " — OOO on these dates!" : ""}
                      </option>
                    );
                  })}
                </select>
                {handoverBuddyBusy && (
                  <span style={{ fontSize: 11.5, color: "var(--warning)", fontWeight: 600 }}>
                    ⚠ Heads up: this teammate also has leave overlapping these dates.
                  </span>
                )}
              </div>

              <div className="wl-field">
                <label htmlFor="lv-reason">Short reason</label>
                <input
                  id="lv-reason"
                  type="text"
                  placeholder="Family travel, recharge, appointment…"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>

              <div className="wl-field">
                <label htmlFor="lv-brief">Handover brief (branches, on-call, PRs)</label>
                <textarea
                  id="lv-brief"
                  rows={2}
                  placeholder="Optional context for your handover buddy…"
                  value={handoverNotes}
                  onChange={(e) => setHandoverNotes(e.target.value)}
                />
              </div>

              {/* Live Strict Policy Checks */}
              <div className="lv-checks-grid">
                <span className={`lv-check-pill${hasNotice ? "" : " bad"}`}>
                  {hasNotice ? "✓" : "✕"} Notice ({activeBal.min_notice_days}d)
                </span>
                <span className={`lv-check-pill${hasWeekdays ? "" : " bad"}`}>
                  {hasWeekdays ? "✓" : "✕"} {isPastInvalid ? "Future date" : "Weekdays"}
                </span>
                <span className={`lv-check-pill${withinCap ? "" : " bad"}`}>
                  {withinCap ? "✓" : "✕"} Balance ({activeBal.remaining_days}d)
                </span>
                <span className={`lv-check-pill${!hasOverlap && !squadConflictDay ? "" : " bad"}`}>
                  {!hasOverlap && !squadConflictDay ? "✓" : "✕"}{" "}
                  {hasOverlap ? "Overlaps" : squadConflictDay ? "Squad 0%" : "No conflict"}
                </span>
                <span className={`lv-check-pill${handoverOk ? "" : " bad"}`}>
                  {handoverOk ? "✓" : "✕"} Handover
                </span>
              </div>

              <button type="submit" className="wl-submit-btn" disabled={!canSubmit}>
                {submitting ? "Requesting…" : `Request ${requestedDays}d ${activeBal.label}`}
              </button>
            </form>
          </div>

          {/* Personal Leave Timeline */}
          <div className="lv-list-card">
            <div className="lv-list-head">
              <h2>My leave requests</h2>
              <span className="wl-drop-hint">{data.my_requests.length} total requests</span>
            </div>
            {data.my_requests.length === 0 ? (
              <div className="wl-empty">No time off requested yet.</div>
            ) : (
              data.my_requests.map((r) => {
                const canCancel =
                  r.status === "pending" || (r.status === "approved" && r.start_date >= data.today);
                return (
                  <div key={r.id} className="lv-req-row">
                    <div className="lv-req-left">
                      <span className="lv-days-badge">{r.days}d</span>
                      <div>
                        <div className="lv-req-dates">
                          {r.start_date}
                          {r.end_date !== r.start_date ? ` → ${r.end_date}` : ""}
                          {r.half_day ? " · ½ day" : ""}
                        </div>
                        <div className="lv-req-sub">
                          {r.leave_type.toUpperCase()}
                          {r.handover_name ? ` · Handover: ${cleanName(r.handover_name)}` : ""}
                          {r.reason ? ` · ${r.reason}` : ""}
                        </div>
                        {r.handover_notes && <div className="lv-req-brief">{r.handover_notes}</div>}
                        {r.review_note && <div className="wl-review-note">Manager note: {r.review_note}</div>}
                      </div>
                    </div>
                    <div className="wl-claim-end">
                      <span
                        className={`wl-status ${
                          r.status === "approved" ? "approved" : r.status === "pending" ? "pending" : "rejected"
                        }`}
                      >
                        {r.status}
                      </span>
                      {r.status === "approved" && (
                        <button
                          type="button"
                          className="wl-bill-btn"
                          onClick={() => exportLeaveIcs(r, project.name)}
                        >
                          ↓ .ics
                        </button>
                      )}
                      {(r.status === "approved" || r.status === "pending") && (
                        <button
                          type="button"
                          className="wl-bill-btn"
                          onClick={() => void shareHandoverToChat(r)}
                          disabled={sharingId === r.id}
                        >
                          {sharingId === r.id ? "Posting…" : "↗ Share in chat"}
                        </button>
                      )}
                      {canCancel && (
                        <button type="button" className="wl-bill-btn" onClick={() => void cancelRequest(r.id)}>
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* Admin Leave Policy Modal */}
      {policyOpen && data.can_edit_policy && (
        <div className="wl-modal-backdrop" onClick={() => setPolicyOpen(false)}>
          <form className="wl-modal compact ww-panel" onClick={(e) => e.stopPropagation()} onSubmit={savePolicies} role="dialog" aria-modal="true" aria-label="Configure leave policies">
            <div className="wl-modal-head">
              <h3>Organization Leave Policies</h3>
              <button type="button" className="wl-bill-btn" onClick={() => setPolicyOpen(false)}>Close</button>
            </div>
            <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
              {(["annual", "sick", "personal"] as LeaveType[]).map((lt) => (
                <div key={lt} style={{ padding: 12, borderRadius: 10, background: "var(--field)", border: "1px solid var(--panel-line)", display: "flex", flexDirection: "column", gap: 8 }}>
                  <strong style={{ fontSize: 13, textTransform: "capitalize" }}>{lt} leave</strong>
                  <div className="wl-field-row">
                    <div className="wl-field">
                      <label htmlFor={`lp-days-${lt}`}>Annual days</label>
                      <input
                        id={`lp-days-${lt}`}
                        className="mono"
                        type="number"
                        step="0.5"
                        min="0"
                        max="90"
                        value={policyDraft[lt].annual_days}
                        onChange={(e) =>
                          setPolicyDraft((prev) => ({ ...prev, [lt]: { ...prev[lt], annual_days: e.target.value } }))
                        }
                      />
                    </div>
                    <div className="wl-field">
                      <label htmlFor={`lp-max-${lt}`}>Max consecutive</label>
                      <input
                        id={`lp-max-${lt}`}
                        className="mono"
                        type="number"
                        min="1"
                        max="60"
                        value={policyDraft[lt].max_consecutive_days}
                        onChange={(e) =>
                          setPolicyDraft((prev) => ({
                            ...prev,
                            [lt]: { ...prev[lt], max_consecutive_days: e.target.value },
                          }))
                        }
                      />
                    </div>
                    <div className="wl-field">
                      <label htmlFor={`lp-notice-${lt}`}>Notice (calendar days)</label>
                      <input id={`lp-notice-${lt}`} type="number" min="0" max="30" step="1"
                        value={policyDraft[lt].min_notice_days} disabled={lt === "sick"}
                        onChange={(e) => setPolicyDraft((prev) => ({ ...prev, [lt]: { ...prev[lt], min_notice_days: e.target.value } }))} />
                    </div>
                  </div>
                </div>
              ))}
              <button type="submit" className="wl-submit-btn" disabled={savingPolicy}>
                {savingPolicy ? "Saving…" : "Save leave policies"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
