import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { LoadError, LcSkeleton } from "../lifecycle/kit";
import { useLive } from "../live";
import { useSession } from "../session";
import { toast } from "../ui";
import "./Wallet.css";
import "./TeamChat.css";

type Channel = {
  id: string;
  kind: "project" | "team" | "dm";
  slug: string;
  name: string;
  display_name: string;
  topic: string;
  team_id?: string | null;
  private: boolean;
  member_count: number;
  members_preview: { id: string; name: string; role: string }[];
  unread_count: number;
  message_count: number;
  last_body?: string | null;
  dm_peer?: { id: string; name: string; role: string } | null;
};

type Attachment = {
  kind: "task" | "code" | "leave" | "wallet" | "note";
  label: string;
  href: string;
  meta: string;
};

type ChatMessage = {
  id: string;
  channel_id: string;
  sender_id: string;
  sender_name?: string;
  sender_role?: string;
  body: string;
  parent_id?: string | null;
  parent_body?: string | null;
  parent_sender_name?: string | null;
  attachment?: Attachment | null;
  reactions: Record<string, string[]>;
  pinned: boolean;
  created_at: string;
};

type ChannelsPayload = {
  channels: Channel[];
  directory: { id: string; name: string; role: string; team_name: string }[];
  my_team_names: string[];
};

const QUICK_EMOJIS = ["👍", "🔥", "🎉", "✅"];

const CONTEXT_PRESETS: Attachment[] = [
  { kind: "code", label: "engine/validate.py", href: "#/code", meta: "Code module" },
  { kind: "task", label: "Active milestone board", href: "#/board", meta: "Onboarding" },
  { kind: "wallet", label: "Reimbursement bill", href: "#/wallet", meta: "Wallet" },
  { kind: "leave", label: "Time-off coverage", href: "#/leave", meta: "Leave" },
];

function initialsOf(name?: string): string {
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

function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function TeamChat() {
  const { project, me } = useSession();
  const [meta, setMeta] = useState<ChannelsPayload | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [sending, setSending] = useState(false);
  const [showDmPicker, setShowDmPicker] = useState(false);

  const streamEndRef = useRef<HTMLDivElement>(null);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;

  const loadMessages = useCallback(async (cid: string) => {
    try {
      const res = await api<{ channel: Channel; messages: ChatMessage[] }>(
        `/team-chat/channels/${encodeURIComponent(cid)}/messages`
      );
      if (activeIdRef.current === cid) {
        setMessages(res.messages);
      }
    } catch (err: any) {
      toast(err?.message || "Could not load channel messages", "error");
    }
  }, []);

  const loadChannels = useCallback(async () => {
    try {
      const res = await api<ChannelsPayload>(`/team-chat/channels?project_id=${encodeURIComponent(project.id)}`);
      setMeta(res);
      setError(null);
      const current = activeIdRef.current;
      const stillValid = current && res.channels.some((c) => c.id === current);
      const preferred =
        stillValid
          ? current
          : (res.channels.find((c) => c.kind === "team") ?? res.channels[0])?.id ?? null;
      if (preferred && preferred !== current) {
        setActiveId(preferred);
      } else if (preferred) {
        void loadMessages(preferred);
      }
    } catch (e: any) {
      setError(e);
    }
  }, [project.id, loadMessages]);

  useEffect(() => {
    setMeta(null);
    setActiveId(null);
    setMessages([]);
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    if (!activeId) return;
    setPinnedOnly(false);
    setReplyTo(null);
    void loadMessages(activeId).then(() => {
      // Clear unread counter in local state after reading
      setMeta((prev) =>
        prev
          ? {
              ...prev,
              channels: prev.channels.map((c) => (c.id === activeId ? { ...c, unread_count: 0 } : c)),
            }
          : prev
      );
    });
  }, [activeId, loadMessages]);

  useLive(["teamchat"], () => {
    void loadChannels();
  });

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, activeId]);

  async function sendMessage(e: FormEvent) {
    e.preventDefault();
    if (!activeId || !draft.trim()) return;
    setSending(true);
    try {
      const created = await api<ChatMessage>(`/team-chat/channels/${encodeURIComponent(activeId)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          body: draft.trim(),
          parent_id: replyTo?.id ?? null,
          attachment: attachment
            ? {
                ...attachment,
                href: attachment.href.startsWith("#") ? attachment.href.slice(1) : attachment.href,
              }
            : null,
        }),
      });
      setMessages((prev) => (prev.some((m) => m.id === created.id) ? prev : [...prev, created]));
      setDraft("");
      setReplyTo(null);
      setAttachment(null);
    } catch (err: any) {
      toast(err?.message || "Could not send message", "error");
    } finally {
      setSending(false);
    }
  }

  async function toggleReaction(msgId: string, emoji: string) {
    try {
      const updated = await api<ChatMessage>(`/team-chat/messages/${encodeURIComponent(msgId)}/react`, {
        method: "POST",
        body: JSON.stringify({ emoji }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? updated : m)));
    } catch (err: any) {
      toast(err?.message || "Could not react", "error");
    }
  }

  async function togglePin(msg: ChatMessage) {
    try {
      const updated = await api<ChatMessage>(`/team-chat/messages/${encodeURIComponent(msg.id)}/pin`, {
        method: "POST",
        body: JSON.stringify({ pinned: !msg.pinned }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? updated : m)));
      toast(updated.pinned ? "Pinned to channel" : "Unpinned");
    } catch (err: any) {
      toast(err?.message || "Could not update pin", "error");
    }
  }

  async function startDm(peerId: string) {
    try {
      const ch = await api<Channel>("/team-chat/dm", {
        method: "POST",
        body: JSON.stringify({ project_id: project.id, peer_id: peerId }),
      });
      setShowDmPicker(false);
      await loadChannels();
      setActiveId(ch.id);
    } catch (err: any) {
      toast(err?.message || "Could not open direct message", "error");
    }
  }

  if (error) return <section className="wl-shell"><LoadError error={error} retry={() => void loadChannels()} /></section>;
  if (!meta) return <section className="wl-shell"><LcSkeleton rows={6} /></section>;

  const activeChannel = meta.channels.find((c) => c.id === activeId) ?? meta.channels[0] ?? null;
  const teamChans = meta.channels.filter((c) => c.kind === "team");
  const projectChans = meta.channels.filter((c) => c.kind === "project");
  const dmChans = meta.channels.filter((c) => c.kind === "dm");
  const canPin = me.role === "admin" || me.role === "manager" || me.role === "expert";

  const pinnedMsgs = messages.filter((m) => m.pinned);
  const shownMessages = pinnedOnly ? pinnedMsgs : messages;

  return (
    <section className="tc-shell">
      <div className="tc-frame">
        {/* Left Channel Rail */}
        <aside className="tc-sidebar">
          <div className="tc-side-head">
            <h1>Squad chat</h1>
            {meta.my_team_names[0] && <span className="tc-squad-tag">{meta.my_team_names[0]}</span>}
          </div>

          <div className="tc-nav-scroll">
            {teamChans.length > 0 && (
              <div>
                <div className="tc-group-head">
                  <span>Squad rooms (strict)</span>
                </div>
                {teamChans.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    className={`tc-chan-btn${ch.id === activeChannel?.id ? " active" : ""}`}
                    onClick={() => setActiveId(ch.id)}
                  >
                    <span className="tc-chan-left">
                      <span className="tc-chan-glyph" title="Strictly isolated to squad members">🔒</span>
                      <span className="tc-chan-name">{ch.display_name}</span>
                    </span>
                    {ch.unread_count > 0 && <span className="tc-unread">{ch.unread_count}</span>}
                  </button>
                ))}
              </div>
            )}

            <div>
              <div className="tc-group-head">
                <span>Project</span>
              </div>
              {projectChans.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={`tc-chan-btn${ch.id === activeChannel?.id ? " active" : ""}`}
                  onClick={() => setActiveId(ch.id)}
                >
                  <span className="tc-chan-left">
                    <span className="tc-chan-glyph">#</span>
                    <span className="tc-chan-name">{ch.display_name}</span>
                  </span>
                  {ch.unread_count > 0 && <span className="tc-unread">{ch.unread_count}</span>}
                </button>
              ))}
            </div>

            <div>
              <div className="tc-group-head">
                <span>Direct</span>
                <button
                  type="button"
                  className="tc-plus-btn"
                  onClick={() => setShowDmPicker((v) => !v)}
                  title="New direct message"
                  aria-label="New direct message"
                >
                  +
                </button>
              </div>

              {showDmPicker && (
                <div className="tc-dm-picker">
                  {meta.directory.map((p) => (
                    <button key={p.id} type="button" className="tc-dm-option" onClick={() => void startDm(p.id)}>
                      <span>{cleanName(p.name)}</span>
                      <span className="tc-role-chip">{p.team_name}</span>
                    </button>
                  ))}
                </div>
              )}

              {dmChans.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={`tc-chan-btn${ch.id === activeChannel?.id ? " active" : ""}`}
                  onClick={() => setActiveId(ch.id)}
                >
                  <span className="tc-chan-left">
                    <span className="tc-chan-glyph">{initialsOf(ch.display_name)}</span>
                    <span className="tc-chan-name">{cleanName(ch.display_name)}</span>
                  </span>
                  {ch.unread_count > 0 && <span className="tc-unread">{ch.unread_count}</span>}
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Main Conversation Stage */}
        {activeChannel && (
          <div className="tc-stage">
            <header className="tc-stage-head">
              <div className="tc-stage-title">
                <h2>
                  {activeChannel.kind === "dm"
                    ? cleanName(activeChannel.display_name)
                    : `#${activeChannel.display_name}`}
                </h2>
                {activeChannel.kind === "team" && (
                  <span className="tc-lock-badge">🔒 Squad-isolated</span>
                )}
                {activeChannel.kind === "dm" && (
                  <span className="tc-lock-badge">1:1 Private</span>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {pinnedMsgs.length > 0 && (
                  <button
                    type="button"
                    className={`wl-bill-btn${pinnedOnly ? " active" : ""}`}
                    onClick={() => setPinnedOnly((v) => !v)}
                  >
                    📌 {pinnedMsgs.length} {pinnedOnly ? "Show all" : "Pinned"}
                  </button>
                )}
                <div className="tc-avatars" title={`${activeChannel.member_count} members`}>
                  {activeChannel.members_preview.slice(0, 5).map((m) => (
                    <span key={m.id} className="tc-av" title={cleanName(m.name)}>
                      {initialsOf(m.name)}
                    </span>
                  ))}
                </div>
              </div>
            </header>

            {pinnedMsgs.length > 0 && !pinnedOnly && (
              <div className="tc-pinned-bar">
                <strong>📌 Pinned</strong>
                <span>{cleanName(pinnedMsgs[pinnedMsgs.length - 1].sender_name)}:</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  {pinnedMsgs[pinnedMsgs.length - 1].body}
                </span>
              </div>
            )}

            <div className="tc-stream">
              {shownMessages.length === 0 ? (
                <div className="wl-empty">Start the conversation in #{activeChannel.display_name}.</div>
              ) : (
                shownMessages.map((m) => {
                  const isMine = m.sender_id === me.id;
                  const rxEntries = Object.entries(m.reactions || {}).filter(([, u]) => u.length > 0);
                  return (
                    <div key={m.id} className={`tc-msg${isMine ? " mine" : ""}`}>
                      <span className="tc-msg-avatar">{initialsOf(m.sender_name)}</span>
                      <div className="tc-msg-body-wrap">
                        <div className="tc-msg-meta">
                          <span className="tc-sender">{cleanName(m.sender_name)}</span>
                          {m.sender_role && (
                            <span className="tc-role-chip">{m.sender_role.replace("_", " ")}</span>
                          )}
                          <span className="tc-time">{shortTime(m.created_at)}</span>
                          {m.pinned && <span className="tc-role-chip">📌 Pinned</span>}
                          <span className="tc-msg-actions">
                            <button type="button" className="tc-mini-btn" onClick={() => setReplyTo(m)}>
                              Reply
                            </button>
                            {canPin && (
                              <button type="button" className="tc-mini-btn" onClick={() => void togglePin(m)}>
                                {m.pinned ? "Unpin" : "Pin"}
                              </button>
                            )}
                          </span>
                        </div>

                        {m.parent_body && (
                          <div className="tc-quote">
                            ↳ <strong>{cleanName(m.parent_sender_name)}:</strong> {m.parent_body}
                          </div>
                        )}

                        <div className="tc-text">{m.body}</div>

                        {m.attachment && (
                          <a
                            className="tc-att-card"
                            href={
                              m.attachment.href.startsWith("#")
                                ? m.attachment.href
                                : `#${m.attachment.href || "/home"}`
                            }
                          >
                            <span className="tc-att-kind">{m.attachment.kind}</span>
                            <span>{m.attachment.label}</span>
                            {m.attachment.meta && <span className="tc-att-meta">· {m.attachment.meta}</span>}
                          </a>
                        )}

                        <div className="tc-reactions">
                          {rxEntries.map(([emoji, users]) => (
                            <button
                              key={emoji}
                              type="button"
                              className={`tc-rx-pill${users.includes(me.id) ? " mine" : ""}`}
                              onClick={() => void toggleReaction(m.id, emoji)}
                            >
                              <span>{emoji}</span>
                              <span>{users.length}</span>
                            </button>
                          ))}
                          <span className="tc-rx-quick">
                            {QUICK_EMOJIS.map((em) => (
                              <button
                                key={em}
                                type="button"
                                onClick={() => void toggleReaction(m.id, em)}
                                aria-label={`React ${em}`}
                              >
                                {em}
                              </button>
                            ))}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={streamEndRef} />
            </div>

            {/* Bottom Composer */}
            <form className="tc-composer" onSubmit={sendMessage}>
              {(replyTo || attachment) && (
                <div className="tc-composer-banners">
                  {replyTo && (
                    <span className="tc-banner-chip">
                      Replying to {cleanName(replyTo.sender_name)}
                      <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply">✕</button>
                    </span>
                  )}
                  {attachment && (
                    <span className="tc-banner-chip">
                      Card: {attachment.label}
                      <button type="button" onClick={() => setAttachment(null)} aria-label="Remove card">✕</button>
                    </span>
                  )}
                </div>
              )}

              <div className="tc-input-bar">
                <input
                  type="text"
                  placeholder={
                    activeChannel.kind === "dm"
                      ? `Message ${cleanName(activeChannel.display_name)}…`
                      : `Message #${activeChannel.display_name}…`
                  }
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <button type="submit" className="wl-submit-btn" style={{ padding: "7px 14px" }} disabled={sending || !draft.trim()}>
                  Send
                </button>
              </div>

              <div className="tc-quick-chips">
                <span className="wl-drop-hint" style={{ marginRight: 2 }}>Link card:</span>
                {CONTEXT_PRESETS.map((p) => (
                  <button key={p.kind} type="button" onClick={() => setAttachment(p)}>
                    + {p.label}
                  </button>
                ))}
              </div>
            </form>
          </div>
        )}
      </div>
    </section>
  );
}
