import { DragEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, download, fetchBlob } from "../api";
import { LoadError, LcSkeleton } from "../lifecycle/kit";
import { useLive } from "../live";
import { useSession } from "../session";
import { toast } from "../ui";
import "./Wallet.css";

type CategoryKey = "equipment" | "learning" | "workspace" | "travel";

type CategoryStat = {
  category: CategoryKey;
  label: string;
  hint: string;
  limit_cents: number;
  approved_cents: number;
  paid_cents: number;
  pending_cents: number;
  remaining_cents: number;
};

type Claim = {
  id: string;
  user_id: string;
  user_name?: string;
  user_role?: string;
  category: CategoryKey;
  merchant: string;
  description: string;
  amount_cents: number;
  currency: string;
  incurred_on: string;
  receipt_name: string;
  receipt_mime: string;
  status: "pending" | "approved" | "rejected" | "paid";
  reviewer_name?: string | null;
  review_note?: string;
  created_at: string;
};

type Summary = {
  total_limit_cents: number;
  approved_cents: number;
  paid_cents: number;
  pending_cents: number;
  remaining_cents: number;
  categories: CategoryStat[];
  claims: Claim[];
  can_manage: boolean;
  can_edit_policy: boolean;
  team_claims: Claim[];
  team_stats: {
    member_count: number;
    company_pool_cents: number;
    approved_cents: number;
    paid_cents: number;
    pending_cents: number;
    pending_count: number;
  } | null;
};

const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(
    cents / 100
  );

const moneyExact = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).format(cents / 100);

function CategoryGlyph({ cat }: { cat: CategoryKey }) {
  const paths: Record<CategoryKey, string[]> = {
    equipment: ["M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M8 21h8", "M12 17v4"],
    learning: ["M4 19.5A2.5 2.5 0 0 1 6.5 17H20", "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"],
    workspace: ["M5 12.55a11 11 0 0 1 14.08 0", "M1.42 9a16 16 0 0 1 21.16 0", "M8.53 16.11a6 6 0 0 1 6.95 0", "M12 20h.01"],
    travel: ["M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"],
  };
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[cat].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

const SAMPLE_INVOICES: { name: string; merchant: string; amount: string; cat: CategoryKey; desc: string }[] = [
  { name: "caldigit_ts4_dock.svg", merchant: "CalDigit Store", amount: "279.00", cat: "equipment", desc: "Thunderbolt 4 Pro Desk Dock" },
  { name: "pragmatic_k8s_course.svg", merchant: "Linux Foundation Training", amount: "189.00", cat: "learning", desc: "Kubernetes Security Essentials Lab" },
  { name: "wework_day_pass.svg", merchant: "WeWork All Access", amount: "49.00", cat: "workspace", desc: "Downtown Co-working Day Pass" },
];

export default function Wallet() {
  const { project, me } = useSession();
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [mode, setMode] = useState<"mine" | "team">("mine");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Composer state
  const [category, setCategory] = useState<CategoryKey>("equipment");
  const [merchant, setMerchant] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [incurredOn, setIncurredOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState("");
  const [fileInfo, setFileInfo] = useState<{ name: string; mime: string; base64: string; previewUrl: string | null } | null>(null);
  const [parsing, setParsing] = useState(false);
  const [aiFilled, setAiFilled] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sampleIdx, setSampleIdx] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Receipt viewer modal
  const [viewing, setViewing] = useState<{ claim: Claim; url: string | null; mime: string; loading: boolean } | null>(null);

  const load = useCallback(() => {
    api<Summary>(`/reimbursements/summary?project_id=${encodeURIComponent(project.id)}`)
      .then((res) => {
        setData(res);
        setError(null);
      })
      .catch((e) => setError(e));
  }, [project.id]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  useLive(["wallet"], load);

  useEffect(() => {
    return () => {
      if (fileInfo?.previewUrl) URL.revokeObjectURL(fileInfo.previewUrl);
      if (viewing?.url) URL.revokeObjectURL(viewing.url);
    };
  }, [fileInfo?.previewUrl, viewing?.url]);

  const draftCents = useMemo(() => {
    const n = Number.parseFloat(amountStr);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
  }, [amountStr]);

  async function ingestFile(file: File) {
    if (file.size > 10 * 1024 * 1024) {
      toast("Receipt exceeds the 10 MB limit", "error");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("Could not read file"));
      r.readAsDataURL(file);
    });
    const base64 = dataUrl.includes(",") ? dataUrl.split(",", 2)[1] : dataUrl;
    const mime = file.type || "application/pdf";
    const previewUrl = mime.startsWith("image/") ? URL.createObjectURL(file) : null;
    if (fileInfo?.previewUrl) URL.revokeObjectURL(fileInfo.previewUrl);
    setFileInfo({ name: file.name, mime, base64, previewUrl });
    setParsing(true);
    setAiFilled(null);
    try {
      const parsed = await api<{
        merchant: string;
        amount_cents: number;
        category: CategoryKey;
        incurred_on: string;
        description: string;
        source: string;
      }>("/reimbursements/parse-receipt", {
        method: "POST",
        body: JSON.stringify({
          project_id: project.id,
          file_name: file.name,
          file_mime: mime,
          file_base64: base64,
        }),
      });
      if (parsed.merchant) setMerchant(parsed.merchant);
      if (parsed.amount_cents > 0) setAmountStr((parsed.amount_cents / 100).toFixed(2));
      if (parsed.category) setCategory(parsed.category);
      if (parsed.incurred_on) setIncurredOn(parsed.incurred_on);
      if (parsed.description) setDescription(parsed.description);
      setAiFilled(parsed.source === "ai" ? "AI extracted from bill" : "Auto-filled from bill");
    } catch {
      // Keep manual fields editable if parsing fails
    } finally {
      setParsing(false);
    }
  }

  function loadSampleInvoice() {
    const s = SAMPLE_INVOICES[sampleIdx % SAMPLE_INVOICES.length];
    setSampleIdx((n) => n + 1);
    const todayIso = new Date().toISOString().slice(0, 10);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320">
      <rect width="480" height="320" rx="16" fill="#f8fafc"/>
      <rect x="20" y="20" width="440" height="280" rx="12" fill="#ffffff" stroke="#cbd5e1"/>
      <text x="44" y="66" font-family="sans-serif" font-size="11" font-weight="700" fill="#0d9488">TAX INVOICE</text>
      <text x="44" y="98" font-family="sans-serif" font-size="22" font-weight="700" fill="#0f172a">${s.merchant}</text>
      <text x="44" y="126" font-family="monospace" font-size="13" fill="#64748b">Date: ${todayIso}</text>
      <text x="44" y="176" font-family="sans-serif" font-size="15" fill="#1e293b">${s.desc}</text>
      <text x="436" y="246" text-anchor="end" font-family="monospace" font-size="26" font-weight="700" fill="#0f172a">Total $${s.amount}</text>
    </svg>`;
    const blob = new Blob([svg], { type: "image/svg+xml" });
    const file = new File([blob], s.name, { type: "image/svg+xml" });
    void ingestFile(file);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void ingestFile(f);
  }

  async function submitBill(e: FormEvent) {
    e.preventDefault();
    if (!fileInfo) {
      toast("Drop or attach a bill receipt first", "error");
      return;
    }
    if (!merchant.trim() || draftCents <= 0) {
      toast("Enter the merchant and bill amount", "error");
      return;
    }
    setSubmitting(true);
    try {
      await api("/reimbursements", {
        method: "POST",
        body: JSON.stringify({
          project_id: project.id,
          category,
          merchant: merchant.trim(),
          description: description.trim(),
          amount_cents: draftCents,
          currency: "USD",
          incurred_on: incurredOn,
          file_name: fileInfo.name,
          file_mime: fileInfo.mime,
          file_base64: fileInfo.base64,
        }),
      });
      toast("Bill submitted for reimbursement");
      setMerchant("");
      setAmountStr("");
      setDescription("");
      setAiFilled(null);
      if (fileInfo.previewUrl) URL.revokeObjectURL(fileInfo.previewUrl);
      setFileInfo(null);
      load();
    } catch (err: any) {
      toast(err?.message || "Could not submit bill", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function openReceipt(claim: Claim) {
    if (viewing?.url) URL.revokeObjectURL(viewing.url);
    setViewing({ claim, url: null, mime: claim.receipt_mime, loading: true });
    try {
      const blob = await fetchBlob(`/reimbursements/${encodeURIComponent(claim.id)}/receipt`);
      const url = URL.createObjectURL(blob);
      setViewing({ claim, url, mime: blob.type || claim.receipt_mime, loading: false });
    } catch (err: any) {
      setViewing(null);
      toast(err?.message || "Could not load receipt", "error");
    }
  }

  async function decide(claim: Claim, status: "approved" | "paid" | "rejected") {
    try {
      await api(`/reimbursements/${encodeURIComponent(claim.id)}/decide`, {
        method: "POST",
        body: JSON.stringify({ status, note: "" }),
      });
      toast(`Marked ${status}`);
      load();
    } catch (err: any) {
      toast(err?.message || "Could not update claim", "error");
    }
  }

  if (error) return <section className="wl-shell"><LoadError error={error} retry={load} /></section>;
  if (!data) return <section className="wl-shell"><LcSkeleton rows={6} /></section>;

  const selectedCat = data.categories.find((c) => c.category === category) ?? data.categories[0];
  const overCat = draftCents > selectedCat.remaining_cents;
  const overTotal = draftCents > data.remaining_cents;
  const isOver = overCat || overTotal;

  // Radial gauge geometry
  const radius = 80;
  const circ = 2 * Math.PI * radius;
  const tot = Math.max(1, data.total_limit_cents);
  const approvedArc = (data.approved_cents / tot) * circ;
  const pendingArc = (data.pending_cents / tot) * circ;

  const sourceClaims = mode === "team" && data.can_manage ? data.team_claims : data.claims;
  const visibleClaims = statusFilter === "all" ? sourceClaims : sourceClaims.filter((c) => c.status === statusFilter);

  return (
    <section className="wl-shell">
      <header className="wl-head">
        <div className="wl-title-row">
          <h1>Wallet</h1>
          <span className="wl-pill-subtle">{money(data.total_limit_cents)} / yr benefit</span>
        </div>
        {data.can_manage && (
          <div className="wl-seg" role="tablist" aria-label="Wallet view">
            <button type="button" className={mode === "mine" ? "active" : ""} onClick={() => setMode("mine")}>
              My allowance
            </button>
            <button type="button" className={mode === "team" ? "active" : ""} onClick={() => setMode("team")}>
              Team review
              {(data.team_stats?.pending_count ?? 0) > 0 && (
                <span className="wl-badge-warn">{data.team_stats?.pending_count}</span>
              )}
            </button>
          </div>
        )}
      </header>

      {/* Visual Hero Bento */}
      <div className="wl-bento">
        <div className="wl-gauge-card">
          <div className="wl-ring-wrap">
            <svg className="wl-ring-svg" width="196" height="196" viewBox="0 0 196 196" aria-hidden="true">
              <circle cx="98" cy="98" r={radius} fill="none" stroke="var(--line)" strokeWidth="14" />
              {approvedArc > 0 && (
                <circle
                  cx="98"
                  cy="98"
                  r={radius}
                  fill="none"
                  stroke="var(--primary-fill)"
                  strokeWidth="14"
                  strokeLinecap="round"
                  strokeDasharray={`${approvedArc} ${circ}`}
                />
              )}
              {pendingArc > 0 && (
                <circle
                  cx="98"
                  cy="98"
                  r={radius}
                  fill="none"
                  stroke="var(--warning)"
                  strokeWidth="14"
                  strokeDasharray={`${pendingArc} ${circ}`}
                  strokeDashoffset={-approvedArc}
                />
              )}
            </svg>
            <div className="wl-ring-center">
              <span className="wl-ring-eyebrow">Available</span>
              <span className="wl-ring-amount">{money(data.remaining_cents)}</span>
              <span className="wl-ring-cap">of {money(data.total_limit_cents)}</span>
            </div>
          </div>

          <div className="wl-legend-strip">
            <div className="wl-legend-item">
              <span className="wl-legend-dot"><i style={{ background: "var(--primary-fill)" }} />Approved</span>
              <span className="wl-legend-val">{money(data.approved_cents)}</span>
            </div>
            <div className="wl-legend-item">
              <span className="wl-legend-dot"><i style={{ background: "var(--warning)" }} />In review</span>
              <span className="wl-legend-val">{money(data.pending_cents)}</span>
            </div>
            <div className="wl-legend-item">
              <span className="wl-legend-dot"><i style={{ background: "var(--success)" }} />Paid out</span>
              <span className="wl-legend-val">{money(data.paid_cents)}</span>
            </div>
          </div>
        </div>

        <div className="wl-cats-grid">
          {data.categories.map((cat) => {
            const cap = Math.max(1, cat.limit_cents);
            const pApproved = Math.min(100, (cat.approved_cents / cap) * 100);
            const pPending = Math.min(100 - pApproved, (cat.pending_cents / cap) * 100);
            const pDraft =
              cat.category === category && draftCents > 0
                ? Math.min(100 - pApproved - pPending, (draftCents / cap) * 100)
                : 0;
            return (
              <button
                key={cat.category}
                type="button"
                className={`wl-cat-card${category === cat.category ? " selected" : ""}`}
                onClick={() => setCategory(cat.category)}
              >
                <div className="wl-cat-top">
                  <div style={{ display: "flex", gap: 11, alignItems: "center" }}>
                    <span className="wl-cat-icon"><CategoryGlyph cat={cat.category} /></span>
                    <span>
                      <span className="wl-cat-name">{cat.label}</span>
                      <span className="wl-cat-sub">{cat.hint}</span>
                    </span>
                  </div>
                  <div className="wl-cat-nums">
                    <span className="wl-cat-rem">{money(cat.remaining_cents)}</span>
                    <span className="wl-cat-tot">of {money(cat.limit_cents)}</span>
                  </div>
                </div>
                <div className="wl-bar-track" aria-hidden="true">
                  <span className="wl-bar-seg approved" style={{ width: `${pApproved}%` }} />
                  <span className="wl-bar-seg pending" style={{ width: `${pPending}%` }} />
                  {pDraft > 0 && <span className="wl-bar-seg draft" style={{ width: `${pDraft}%` }} />}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Portal + Ledger */}
      <div className="wl-main-grid">
        <form className="wl-portal-card" onSubmit={submitBill}>
          <div className="wl-portal-head">
            <h2>Upload bill</h2>
            <button type="button" className="wl-sample-btn" onClick={loadSampleInvoice}>
              ✨ Try sample invoice
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.webp,.svg,.txt"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void ingestFile(f);
              e.target.value = "";
            }}
          />

          <div
            className={`wl-dropzone${dragging ? " dragging" : ""}${fileInfo ? " has-file" : ""}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInputRef.current?.click(); } }}
          >
            {fileInfo ? (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  {fileInfo.previewUrl ? (
                    <img className="wl-drop-thumb" src={fileInfo.previewUrl} alt="" />
                  ) : (
                    <span className="wl-cat-icon"><CategoryGlyph cat={category} /></span>
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div className="wl-drop-title" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {fileInfo.name}
                    </div>
                    <div className="wl-drop-hint">{parsing ? "Scanning bill…" : "Click to replace file"}</div>
                  </div>
                </div>
                <span className="wl-pill-subtle">Ready</span>
              </>
            ) : (
              <>
                <span className="wl-cat-icon"><CategoryGlyph cat={category} /></span>
                <span className="wl-drop-title">Drop receipt or click to browse</span>
                <span className="wl-drop-hint">PDF, PNG, JPG, WEBP or SVG · max 10 MB</span>
              </>
            )}
          </div>

          {aiFilled && <span className="wl-ai-chip">✦ {aiFilled}</span>}

          <div className="wl-field-row">
            <div className="wl-field">
              <label htmlFor="wl-cat">Category</label>
              <select id="wl-cat" value={category} onChange={(e) => setCategory(e.target.value as CategoryKey)}>
                {data.categories.map((c) => (
                  <option key={c.category} value={c.category}>{c.label}</option>
                ))}
              </select>
            </div>
            <div className="wl-field">
              <label htmlFor="wl-amt">Amount (USD)</label>
              <input
                id="wl-amt"
                className="mono"
                type="number"
                step="0.01"
                min="0.50"
                placeholder="0.00"
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="wl-field-row">
            <div className="wl-field">
              <label htmlFor="wl-merchant">Merchant</label>
              <input
                id="wl-merchant"
                type="text"
                placeholder="Apple, O'Reilly, Sonic…"
                value={merchant}
                onChange={(e) => setMerchant(e.target.value)}
                required
              />
            </div>
            <div className="wl-field">
              <label htmlFor="wl-date">Bill date</label>
              <input
                id="wl-date"
                type="date"
                value={incurredOn}
                max={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setIncurredOn(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="wl-field">
            <label htmlFor="wl-desc">Short label</label>
            <input
              id="wl-desc"
              type="text"
              placeholder="27-inch USB-C monitor"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className={`wl-meter-pill${isOver ? " over" : ""}`}>
            <span>{selectedCat.label} left after bill</span>
            <strong style={{ fontFamily: "var(--code)" }}>
              {isOver
                ? "Exceeds cap"
                : moneyExact(Math.max(0, selectedCat.remaining_cents - draftCents))}
            </strong>
          </div>

          <button type="submit" className="wl-submit-btn" disabled={submitting || isOver || !fileInfo}>
            {submitting ? "Submitting…" : draftCents > 0 ? `Submit ${moneyExact(draftCents)} bill` : "Submit for reimbursement"}
          </button>
        </form>

        {/* Visual History Ledger */}
        <div className="wl-ledger-card">
          <div className="wl-ledger-head">
            <h2>{mode === "team" && data.can_manage ? "Project bills" : "Reimbursement history"}</h2>
            <div className="wl-filter-pills">
              {(["all", "pending", "approved", "paid", "rejected"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={statusFilter === st ? "active" : ""}
                  onClick={() => setStatusFilter(st)}
                >
                  {st === "all" ? "All" : st.charAt(0).toUpperCase() + st.slice(1)}
                </button>
              ))}
            </div>
          </div>

          {visibleClaims.length === 0 ? (
            <div className="wl-empty">No bills in this view yet.</div>
          ) : (
            <div className="wl-claim-list">
              {visibleClaims.map((c) => {
                const canReviewRow =
                  data.can_manage && (c.user_id !== me.id || me.role === "admin");
                return (
                  <div key={c.id} className="wl-claim-row">
                    <span className="wl-cat-icon"><CategoryGlyph cat={c.category} /></span>
                    <div className="wl-claim-main">
                      <div className="wl-claim-merchant">
                        <span>{c.merchant}</span>
                        {mode === "team" && c.user_name && (
                          <span className="wl-claim-person">{c.user_name.replace(/\s*\(.*?\)/g, "")}</span>
                        )}
                      </div>
                      <div className="wl-claim-meta">
                        <span>{c.incurred_on}</span>
                        {c.description && <span>· {c.description}</span>}
                      </div>
                    </div>
                    <div className="wl-claim-end">
                      <button type="button" className="wl-bill-btn" onClick={() => void openReceipt(c)}>
                        Bill
                      </button>
                      <span className={`wl-status ${c.status}`}>{c.status}</span>
                      <span className="wl-claim-amt">{moneyExact(c.amount_cents)}</span>
                      {mode === "team" && canReviewRow && c.status === "pending" && (
                        <span className="wl-mgr-actions">
                          <button type="button" className="wl-act-btn approve" onClick={() => void decide(c, "approved")}>
                            Approve
                          </button>
                          <button type="button" className="wl-act-btn reject" onClick={() => void decide(c, "rejected")}>
                            Reject
                          </button>
                        </span>
                      )}
                      {mode === "team" && canReviewRow && c.status === "approved" && (
                        <button type="button" className="wl-act-btn pay" onClick={() => void decide(c, "paid")}>
                          Mark paid
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Receipt Lightbox */}
      {viewing && (
        <div className="wl-modal-backdrop" onClick={() => setViewing(null)}>
          <div className="wl-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Receipt preview">
            <div className="wl-modal-head">
              <h3>{viewing.claim.merchant} · {moneyExact(viewing.claim.amount_cents)}</h3>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="wl-bill-btn"
                  onClick={() => void download(`/reimbursements/${encodeURIComponent(viewing.claim.id)}/receipt`, viewing.claim.receipt_name)}
                >
                  Download
                </button>
                <button type="button" className="wl-bill-btn" onClick={() => setViewing(null)}>
                  Close
                </button>
              </div>
            </div>
            <div className="wl-modal-body">
              {viewing.loading ? (
                <span className="wl-drop-hint">Loading receipt…</span>
              ) : viewing.url && viewing.mime.startsWith("image/") ? (
                <img src={viewing.url} alt={`Receipt from ${viewing.claim.merchant}`} />
              ) : viewing.url && viewing.mime === "application/pdf" ? (
                <iframe src={viewing.url} title="PDF receipt" />
              ) : (
                <span className="wl-drop-hint">Receipt ready — click Download above to view locally.</span>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
