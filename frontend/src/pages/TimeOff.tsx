import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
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
  status: "pending" | "approved" | "declined" | "cancelled";
  reviewer_name?: string | null;
  review_note?: string;
};

type LeaveSummary = {
  today: string;
  balances: Balance[];
  my_requests: LeaveRow[];
  team_calendar: LeaveRow[];
  teammates: { id: string; name: string; role: string }[];
  can_manage: boolean;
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

export default function TimeOff() {
  const { project, me } = useSession();
  const [data, setData] = useState<LeaveSummary | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [tab, setTab] = useState<"planner" | "approvals">("planner");

  const [leaveType, setLeaveType] = useState<LeaveType>("annual");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [clickAnchor, setClickAnchor] = useState<string | null>(null);
  const [halfDay, setHalfDay] = useState(false);
  const [handoverTo, setHandoverTo] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [viewMonth, setViewMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  const load = useCallback(() => {
    api<LeaveSummary>(`/leave/summary?project_id=${encodeURIComponent(project.id)}`)
      .then((res) => {
        setData(res);
        setError(null);
        setStartDate((prev) => prev || nextWeekdayIso(res.today, 2));
        setEndDate((prev) => prev || nextWeekdayIso(res.today, 2));
      })
      .catch((e) => setError(e));
  }, [project.id]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  useLive(["leave"], load);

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
    } else {
      setStartDate(clickAnchor);
      setEndDate(iso);
      if (iso !== clickAnchor) setHalfDay(false);
    }
    setClickAnchor(null);
  }

  const requestedDays = useMemo(
    () => calcBusinessDays(startDate, endDate, halfDay),
    [startDate, endDate, halfDay]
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
        }),
      });
      toast("Leave request submitted");
      setReason("");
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
      toast("Leave cancelled");
      load();
    } catch (err: any) {
      toast(err?.message || "Could not cancel leave", "error");
    }
  }

  async function decideRequest(id: string, status: "approved" | "declined") {
    try {
      await api(`/leave/requests/${encodeURIComponent(id)}/decide`, {
        method: "POST",
        body: JSON.stringify({ status, note: "" }),
      });
      toast(`Request ${status}`);
      load();
    } catch (err: any) {
      toast(err?.message || "Could not update leave request", "error");
    }
  }

  if (error) return <section className="lv-shell"><LoadError error={error} retry={load} /></section>;
  if (!data) return <section className="lv-shell"><LcSkeleton rows={6} /></section>;

  const activeBal = data.balances.find((b) => b.leave_type === leaveType) ?? data.balances[0];

  // Live client-side mirror of strict backend enforcement
  const isPastInvalid =
    (leaveType !== "sick" && startDate < data.today) || endDate < startDate;
  const hasWeekdays = requestedDays > 0 && !isPastInvalid;
  const withinCap =
    requestedDays > 0 &&
    requestedDays <= activeBal.remaining_days &&
    requestedDays <= activeBal.max_consecutive_days;
  const hasOverlap = data.my_requests.some(
    (r) =>
      (r.status === "pending" || r.status === "approved") &&
      r.start_date <= endDate &&
      r.end_date >= startDate
  );
  const needsHandover = leaveType === "annual" && requestedDays >= 3;
  const handoverOk = !needsHandover || Boolean(handoverTo);
  const canSubmit = hasWeekdays && withinCap && !hasOverlap && handoverOk && !submitting;

  const strokeFor = (lt: LeaveType) =>
    lt === "annual" ? "var(--primary-fill)" : lt === "sick" ? "var(--warning)" : "var(--info)";

  const monthLabel = new Date(viewMonth.year, viewMonth.month, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  return (
    <section className="lv-shell">
      <header className="lv-head">
        <div className="lv-head-left">
          <h1>Time off</h1>
          <span className="lv-rule-chip">Mon–Fri business days</span>
          <span className="lv-rule-chip">Zero overlap</span>
          <span className="lv-rule-chip">3d+ handover guard</span>
        </div>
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
      </header>

      {/* 3 Radial Balance Dials */}
      <div className="lv-dials-grid">
        {data.balances.map((b) => {
          const r = 31;
          const c = 2 * Math.PI * r;
          const pct = b.annual_days > 0 ? Math.max(0, Math.min(1, b.remaining_days / b.annual_days)) : 0;
          return (
            <button
              key={b.leave_type}
              type="button"
              className={`lv-dial-card${leaveType === b.leave_type ? " selected" : ""}`}
              onClick={() => setLeaveType(b.leave_type)}
            >
              <div className="lv-dial-ring">
                <svg width="78" height="78" viewBox="0 0 78 78" aria-hidden="true">
                  <circle cx="39" cy="39" r={r} fill="none" stroke="var(--line)" strokeWidth="7" />
                  <circle
                    cx="39"
                    cy="39"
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
                </div>
                <span className="lv-dial-cap">
                  {b.annual_days}d / yr · max {b.max_consecutive_days}d streak
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {tab === "approvals" && data.can_manage ? (
        <div className="lv-list-card">
          <div className="lv-list-head">
            <h2>Team leave queue</h2>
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
                        {r.user_name?.replace(/\s*\(.*?\)/g, "")} · {r.start_date}
                        {r.end_date !== r.start_date ? ` → ${r.end_date}` : ""}
                        {r.half_day ? " (½ day)" : ""}
                      </div>
                      <div className="lv-req-sub">
                        {r.leave_type.toUpperCase()}
                        {r.handover_name ? ` · Handover: ${r.handover_name.replace(/\s*\(.*?\)/g, "")}` : ""}
                        {r.reason ? ` · ${r.reason}` : ""}
                      </div>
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
                      <span className="wl-mgr-actions">
                        <button type="button" className="wl-act-btn approve" onClick={() => void decideRequest(r.id, "approved")}>
                          Approve
                        </button>
                        <button type="button" className="wl-act-btn reject" onClick={() => void decideRequest(r.id, "declined")}>
                          Decline
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <>
          {/* Interactive Visual Month Calendar + Smart Booking Dock */}
          <div className="lv-planner-grid">
            <div className="lv-cal-card">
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

              <div className="lv-days-grid">
                {calendarCells.map((cell) => {
                  const inSel = Boolean(startDate && endDate && cell.iso >= startDate && cell.iso <= endDate);
                  const isEdge = cell.iso === startDate || cell.iso === endDate;
                  const dayEntries = data.team_calendar.filter(
                    (e) => !cell.weekend && e.start_date <= cell.iso && e.end_date >= cell.iso
                  );
                  return (
                    <button
                      key={cell.iso}
                      type="button"
                      className={`lv-day${cell.inMonth ? "" : " outside"}${cell.weekend ? " weekend" : ""}${
                        inSel ? " in-range" : ""
                      }${isEdge ? " edge" : ""}${cell.iso === data.today ? " today" : ""}`}
                      onClick={() => onSelectDay(cell.iso)}
                    >
                      <span className="lv-day-num">{cell.day}</span>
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
                                title={`${e.user_name?.replace(/\s*\(.*?\)/g, "")} (${e.status})`}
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

              <div className="lv-cal-foot">
                <span>
                  {clickAnchor ? `Pick end date (from ${clickAnchor})…` : "Click any two dates to select a trip"}
                </span>
                <span>Badges show squad out-of-office coverage</span>
              </div>
            </div>

            {/* Strict Booking Dock */}
            <form className="lv-dock" onSubmit={submitLeave}>
              <h2>Book {activeBal.label}</h2>

              <div className="lv-range-banner">
                <div>
                  <div className="lv-range-dates">
                    {startDate} {endDate && endDate !== startDate ? `→ ${endDate}` : ""}
                  </div>
                  <div className="wl-drop-hint">Weekends skipped automatically</div>
                </div>
                <span className="lv-range-days">{requestedDays}d</span>
              </div>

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
                  Handover buddy {needsHandover ? "(required for 3d+)" : "(optional)"}
                </label>
                <select
                  id="lv-handover"
                  value={handoverTo}
                  onChange={(e) => setHandoverTo(e.target.value)}
                >
                  <option value="">Select teammate…</option>
                  {data.teammates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name.replace(/\s*\(.*?\)/g, "")} ({t.role.replace("_", " ")})
                    </option>
                  ))}
                </select>
              </div>

              <div className="wl-field">
                <label htmlFor="lv-reason">Short context</label>
                <input
                  id="lv-reason"
                  type="text"
                  placeholder="Family travel, recharge, appointment…"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>

              {/* Live Strict Policy Checks */}
              <div className="lv-checks-grid">
                <span className={`lv-check-pill${hasWeekdays ? "" : " bad"}`}>
                  {hasWeekdays ? "✓" : "✕"} {isPastInvalid ? "Future date" : "Weekdays"}
                </span>
                <span className={`lv-check-pill${withinCap ? "" : " bad"}`}>
                  {withinCap ? "✓" : "✕"} Balance ({activeBal.remaining_days}d)
                </span>
                <span className={`lv-check-pill${!hasOverlap ? "" : " bad"}`}>
                  {!hasOverlap ? "✓" : "✕"} {hasOverlap ? "Overlaps" : "No overlap"}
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
                          {r.handover_name ? ` · Handover: ${r.handover_name.replace(/\s*\(.*?\)/g, "")}` : ""}
                          {r.reason ? ` · ${r.reason}` : ""}
                        </div>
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
    </section>
  );
}
