import { FormEvent, Fragment, KeyboardEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { LoadError, LcSkeleton } from "../lifecycle/kit";
import { useLive } from "../live";
import { useSession } from "../session";
import { toast } from "../ui";
import "./Wallet.css";
import "./TeamChat.css";
import { useHuddleAudio } from "./useHuddleAudio";

type HuddleParticipant = {
  user_id: string;
  name: string;
  role: string;
  muted: boolean;
  hand_raised: boolean;
  joined_at: string;
};

type HuddleState = {
  channel_id: string;
  title: string;
  active: boolean;
  participants: HuddleParticipant[];
};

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
  huddle?: HuddleState | null;
};

type Attachment = {
  kind: "task" | "code" | "leave" | "wallet" | "note" | "decision";
  label: string;
  href: string;
  meta: string;
};

type PollOption = { id: string; label: string; votes: string[] };
type Poll = { question: string; multiple: boolean; options: PollOption[] };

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
  reply_count?: number;
  attachment?: Attachment | null;
  poll?: Poll | null;
  metadata?: { kind?: string; title?: string; language?: string } | null;
  edited_at?: string | null;
  reactions: Record<string, string[]>;
  pinned: boolean;
  created_at: string;
};

type OooInfo = { leave_type: string; end_date: string; handover_name?: string };

type ChannelsPayload = {
  channels: Channel[];
  directory: { id: string; name: string; role: string; team_name: string; ooo?: OooInfo | null }[];
  my_team_names: string[];
  my_teams?: { id: string; name: string }[];
  ooo_users?: Record<string, OooInfo>;
  bookmarked_ids?: string[];
};

type ChannelDigest = {
  channel_name: string;
  message_count: number;
  contributors: string[];
  headline: string;
  decisions: string[];
  action_items: string[];
  blockers: string[];
  source: string;
};

type DynamicContext = {
  code: Attachment[];
  tasks: Attachment[];
  wallet: Attachment[];
  leave: Attachment[];
};

const QUICK_EMOJIS = ["👍", "🔥", "🎉", "✅"];
const ALL_EMOJIS = ["👍", "🔥", "🎉", "✅", "❤️", "👀", "🚀", "💡", "👏", "⚡", "🙏", "💯"];
const STATUS_PRESETS = ["● Available", "⚡ Deep Work", "🚀 Shipping PR", "🎧 In KT"];

const SLASH_COMMANDS = [
  { cmd: "/poll", label: "Create live poll", hint: "Interactive team voting card" },
  { cmd: "/decision", label: "Log decision record", hint: "Highlighted teal architectural decision" },
  { cmd: "/code", label: "Insert code snippet", hint: "Formatted monospace block with Copy" },
  { cmd: "/standup", label: "Daily standup", hint: "Yesterday · Today · Blockers template" },
  { cmd: "/huddle", label: "Start or join huddle", hint: "Live squad audio room" },
  { cmd: "/summarize", label: "AI channel catch-up", hint: "Instant digest of decisions & actions" },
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

function plainPreview(body?: string | null): string {
  return (body || "")
    .replace(/```[\s\S]*?```/g, "[code snippet]")
    .replace(/[*`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function dayBucket(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (key(d) === key(now)) return "Today";
  if (key(d) === key(yest)) return "Yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function renderInline(
  text: string,
  channels: Channel[],
  onJumpChannel: (id: string) => void
): ReactNode[] {
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|@[A-Za-z][A-Za-z0-9_-]{1,24}|#[a-z0-9-]{2,32})/g;
  const parts: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) parts.push(<Fragment key={idx++}>{text.slice(last, m.index)}</Fragment>);
    const tok = m[0];
    if (tok.startsWith("`") && tok.endsWith("`")) {
      parts.push(<code key={idx++} className="tc-inline-code">{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      parts.push(<strong key={idx++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      parts.push(<em key={idx++}>{tok.slice(1, -1)}</em>);
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      parts.push(<del key={idx++}>{tok.slice(2, -2)}</del>);
    } else if (tok.startsWith("@")) {
      parts.push(<span key={idx++} className="tc-mention">{tok}</span>);
    } else if (tok.startsWith("#")) {
      const slug = tok.slice(1).toLowerCase();
      const hit = channels.find((c) => c.name.toLowerCase() === slug || c.display_name.toLowerCase() === slug);
      if (hit) {
        parts.push(
          <button key={idx++} type="button" className="tc-chan-link" onClick={() => onJumpChannel(hit.id)}>
            {tok}
          </button>
        );
      } else {
        parts.push(<Fragment key={idx++}>{tok}</Fragment>);
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(<Fragment key={idx++}>{text.slice(last)}</Fragment>);
  return parts;
}

function RichBody({
  body,
  channels,
  onJumpChannel,
}: {
  body: string;
  channels: Channel[];
  onJumpChannel: (id: string) => void;
}) {
  const blocks = body.split(/(```[\s\S]*?```)/g);
  return (
    <div className="tc-text">
      {blocks.map((blk, i) => {
        if (!blk) return null;
        if (blk.startsWith("```") && blk.endsWith("```")) {
          const inner = blk.slice(3, -3);
          const nl = inner.indexOf("\n");
          const lang = nl >= 0 ? inner.slice(0, nl).trim() || "code" : "code";
          const code = nl >= 0 ? inner.slice(nl + 1).replace(/\n$/, "") : inner;
          return (
            <div key={i} className="tc-code-block">
              <div className="tc-code-head">
                <span>{lang}</span>
                <button
                  type="button"
                  className="tc-code-copy"
                  onClick={() => {
                    navigator.clipboard?.writeText(code).then(
                      () => toast("Snippet copied"),
                      () => toast("Could not copy", "error")
                    );
                  }}
                >
                  Copy
                </button>
              </div>
              <pre><code>{code}</code></pre>
            </div>
          );
        }
        return blk.split("\n").map((line, li) => {
          if (!line.trim()) return null;
          if (line.startsWith("> ")) {
            return (
              <blockquote key={`${i}-${li}`} className="tc-blockquote">
                {renderInline(line.slice(2), channels, onJumpChannel)}
              </blockquote>
            );
          }
          return (
            <p key={`${i}-${li}`} className="tc-para">
              {renderInline(line, channels, onJumpChannel)}
            </p>
          );
        });
      })}
    </div>
  );
}

export default function TeamChat() {
  const { project, me } = useSession();
  const [meta, setMeta] = useState<ChannelsPayload | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [huddle, setHuddle] = useState<HuddleState | null>(null);
  const [bookmarks, setBookmarks] = useState<Set<string>>(new Set());

  // Navigation & filtering
  const [chanFilter, setChanFilter] = useState("");
  const [msgSearch, setMsgSearch] = useState("");
  const [msgFilter, setMsgFilter] = useState<"all" | "pinned" | "polls" | "decisions" | "code" | "saved">("all");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [myStatusIdx, setMyStatusIdx] = useState(0);

  // Sidebars & modals
  const [showDmPicker, setShowDmPicker] = useState(false);
  const [showNewChan, setShowNewChan] = useState(false);
  const [newChanName, setNewChanName] = useState("");
  const [newChanTopic, setNewChanTopic] = useState("");
  const [newChanKind, setNewChanKind] = useState<"project" | "team">("project");
  const [creatingChan, setCreatingChan] = useState(false);

  // Right Inspector Drawer
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<"thread" | "digest" | "roster" | "saved">("roster");
  const [threadRootId, setThreadRootId] = useState<string | null>(null);
  const [threadDraft, setThreadDraft] = useState("");
  const [digest, setDigest] = useState<ChannelDigest | null>(null);
  const [digestLoading, setDigestLoading] = useState(false);

  // Live dynamic workspace context picker
  const [ctxData, setCtxData] = useState<DynamicContext | null>(null);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [ctxTab, setCtxTab] = useState<keyof DynamicContext>("code");

  // Composer state
  const [draft, setDraft] = useState("");
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [sending, setSending] = useState(false);
  const [emojiMenuFor, setEmojiMenuFor] = useState<string | null>(null);

  // Inline Poll & Decision builders
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQ, setPollQ] = useState("");
  const [pollOpts, setPollOpts] = useState<string[]>(["", ""]);
  const [pollMulti, setPollMulti] = useState(false);
  const [decisionMode, setDecisionMode] = useState(false);
  const [decisionTitle, setDecisionTitle] = useState("");

  // Inline Message Edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  const streamEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;

  const audio = useHuddleAudio(project.id, (cid, state) => {
    if (activeIdRef.current === cid) setHuddle(state.active ? state : null);
  });

  const loadMessages = useCallback(async (cid: string) => {
    try {
      const res = await api<{
        channel: Channel;
        messages: ChatMessage[];
        huddle?: HuddleState | null;
        bookmarked_ids?: string[];
      }>(`/team-chat/channels/${encodeURIComponent(cid)}/messages`);
      if (activeIdRef.current === cid) {
        setMessages(res.messages);
        setHuddle(res.huddle ?? null);
        if (res.bookmarked_ids) setBookmarks(new Set(res.bookmarked_ids));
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
      if (res.bookmarked_ids) setBookmarks(new Set(res.bookmarked_ids));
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

  const loadContext = useCallback(() => {
    api<DynamicContext>(`/team-chat/context?project_id=${encodeURIComponent(project.id)}`)
      .then((res) => setCtxData(res))
      .catch(() => { /* keep previous context */ });
  }, [project.id]);

  useEffect(() => {
    setMeta(null);
    setActiveId(null);
    setMessages([]);
    setDigest(null);
    setThreadRootId(null);
    void loadChannels();
    loadContext();
  }, [loadChannels, loadContext]);

  useEffect(() => {
    if (!activeId) return;
    setMsgFilter("all");
    setMsgSearch("");
    setReplyTo(null);
    setDigest(null);
    setThreadRootId(null);
    setEmojiMenuFor(null);
    void loadMessages(activeId).then(() => {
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

  useLive(["teamchat", "leave", "wallet", "tasks"], () => {
    void loadChannels();
    loadContext();
  });

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, activeId]);

  const activeChannel = meta?.channels.find((c) => c.id === activeId) ?? meta?.channels[0] ?? null;

  const runSummarize = useCallback(async (cid: string) => {
    setInspectorOpen(true);
    setInspectorTab("digest");
    setDigestLoading(true);
    try {
      const res = await api<ChannelDigest>(`/team-chat/channels/${encodeURIComponent(cid)}/summarize`, { method: "POST" });
      setDigest(res);
    } catch (err: any) {
      toast(err?.message || "Could not summarize channel", "error");
    } finally {
      setDigestLoading(false);
    }
  }, []);

  const triggerHuddle = useCallback(
    async (action: "join" | "leave" | "toggle_mute" | "toggle_hand") => {
      if (!activeId) return;
      if (action === "join") { await audio.join(activeId); void loadChannels(); return; }
      if (action === "leave") { await audio.leave(); void loadChannels(); return; }
      if (action === "toggle_mute") { await audio.toggleMute(); return; }
      try {
        const updated = await api<HuddleState>(`/team-chat/channels/${encodeURIComponent(activeId)}/huddle`, {
          method: "POST",
          body: JSON.stringify({ action, title: `${activeChannel?.display_name || "Squad"} Huddle` }),
        });
        setHuddle(updated.active ? updated : null);
        void loadChannels();
      } catch (err: any) {
        toast(err?.message || "Could not update huddle", "error");
      }
    },
    [activeId, activeChannel?.display_name, loadChannels, audio.join, audio.leave, audio.toggleMute]
  );

  // Slash command & @mention triggers
  const slashMatches = useMemo(() => {
    if (paletteDismissed || !draft.startsWith("/")) return [];
    const q = draft.slice(1).toLowerCase().trim();
    if (q.includes(" ")) return [];
    return SLASH_COMMANDS.filter((c) => c.cmd.slice(1).startsWith(q) || c.label.toLowerCase().includes(q));
  }, [draft, paletteDismissed]);

  const mentionMatch = useMemo(() => {
    if (paletteDismissed) return null;
    const m = /(?:^|\s)@([A-Za-z0-9_-]{0,20})$/.exec(draft);
    if (!m || !meta) return null;
    const q = m[1].toLowerCase();
    const list = meta.directory.filter((p) => cleanName(p.name).toLowerCase().includes(q)).slice(0, 6);
    return { query: m[1], list };
  }, [draft, meta, paletteDismissed]);

  function executeSlash(cmd: string) {
    setDraft("");
    if (cmd === "/poll") {
      setPollOpen(true);
      setDecisionMode(false);
    } else if (cmd === "/decision") {
      setDecisionMode(true);
      setPollOpen(false);
    } else if (cmd === "/code") {
      setDraft("```python\n# paste snippet here\n```");
    } else if (cmd === "/standup") {
      setDraft("**Daily Standup**\n- Yesterday: \n- Today: \n- Blockers: None");
    } else if (cmd === "/summarize" && activeId) {
      void runSummarize(activeId);
    } else if (cmd === "/huddle") {
      void triggerHuddle("join");
    }
    inputRef.current?.focus();
  }

  function insertMention(name: string) {
    const first = cleanName(name).split(/\s+/)[0];
    setDraft((prev) => prev.replace(/@([A-Za-z0-9_-]{0,20})$/, `@${first} `));
    inputRef.current?.focus();
  }

  async function sendMessage(e?: FormEvent) {
    e?.preventDefault();
    if (!activeId) return;
    const trimmed = draft.trim();
    if (trimmed.startsWith("/") && slashMatches.length === 1) {
      executeSlash(slashMatches[0].cmd);
      return;
    }
    const cleanPollOpts = pollOpts.map((o) => o.trim()).filter(Boolean);
    const hasPoll = pollOpen && pollQ.trim().length >= 2 && cleanPollOpts.length >= 2;
    const finalBody = trimmed || (hasPoll ? pollQ.trim() : "");
    if (!finalBody) return;

    setSending(true);
    try {
      const created = await api<ChatMessage>(`/team-chat/channels/${encodeURIComponent(activeId)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          body: finalBody,
          parent_id: replyTo?.id ?? null,
          attachment: attachment
            ? {
                ...attachment,
                href: attachment.href.startsWith("#") ? attachment.href.slice(1) : attachment.href,
              }
            : null,
          poll: hasPoll ? { question: pollQ.trim(), options: cleanPollOpts, multiple: pollMulti } : null,
          metadata: decisionMode
            ? { kind: "decision", title: decisionTitle.trim() || finalBody.slice(0, 80) }
            : { kind: "normal" },
        }),
      });
      setMessages((prev) => (prev.some((m) => m.id === created.id) ? prev : [...prev, created]));
      setDraft("");
      setReplyTo(null);
      setAttachment(null);
      setPollOpen(false);
      setPollQ("");
      setPollOpts(["", ""]);
      setDecisionMode(false);
      setDecisionTitle("");
    } catch (err: any) {
      toast(err?.message || "Could not send message", "error");
    } finally {
      setSending(false);
    }
  }

  async function sendThreadReply(e: FormEvent) {
    e.preventDefault();
    if (!activeId || !threadRootId || !threadDraft.trim()) return;
    try {
      const created = await api<ChatMessage>(`/team-chat/channels/${encodeURIComponent(activeId)}/messages`, {
        method: "POST",
        body: JSON.stringify({ body: threadDraft.trim(), parent_id: threadRootId }),
      });
      setMessages((prev) => {
        const next = prev.some((m) => m.id === created.id) ? prev : [...prev, created];
        return next.map((m) => (m.id === threadRootId ? { ...m, reply_count: (m.reply_count || 0) + 1 } : m));
      });
      setThreadDraft("");
    } catch (err: any) {
      toast(err?.message || "Could not post thread reply", "error");
    }
  }

  async function saveEdit(msgId: string) {
    if (!editText.trim()) return;
    try {
      const updated = await api<ChatMessage>(`/team-chat/messages/${encodeURIComponent(msgId)}`, {
        method: "PATCH",
        body: JSON.stringify({ body: editText.trim() }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? updated : m)));
      setEditingId(null);
      toast("Message updated");
    } catch (err: any) {
      toast(err?.message || "Could not edit message", "error");
    }
  }

  async function deleteMsg(msgId: string) {
    try {
      await api(`/team-chat/messages/${encodeURIComponent(msgId)}`, { method: "DELETE" });
      setMessages((prev) => prev.filter((m) => m.id !== msgId));
      if (threadRootId === msgId) setThreadRootId(null);
      toast("Message deleted");
    } catch (err: any) {
      toast(err?.message || "Could not delete message", "error");
    }
  }

  async function votePoll(msgId: string, optionId: string) {
    try {
      const updated = await api<ChatMessage>(`/team-chat/messages/${encodeURIComponent(msgId)}/vote`, {
        method: "POST",
        body: JSON.stringify({ option_id: optionId }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? updated : m)));
    } catch (err: any) {
      toast(err?.message || "Could not submit vote", "error");
    }
  }

  async function toggleBookmark(msgId: string) {
    try {
      const res = await api<{ bookmarked: boolean }>(`/team-chat/messages/${encodeURIComponent(msgId)}/bookmark`, {
        method: "POST",
      });
      setBookmarks((prev) => {
        const next = new Set(prev);
        if (res.bookmarked) next.add(msgId);
        else next.delete(msgId);
        return next;
      });
      toast(res.bookmarked ? "Saved to bookmarks" : "Removed bookmark");
    } catch (err: any) {
      toast(err?.message || "Could not update bookmark", "error");
    }
  }

  async function toggleReaction(msgId: string, emoji: string) {
    setEmojiMenuFor(null);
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

  async function createChannel(e: FormEvent) {
    e.preventDefault();
    if (!newChanName.trim()) return;
    setCreatingChan(true);
    try {
      const ch = await api<Channel>("/team-chat/channels", {
        method: "POST",
        body: JSON.stringify({
          project_id: project.id,
          name: newChanName.trim(),
          topic: newChanTopic.trim(),
          kind: newChanKind,
          team_id: newChanKind === "team" ? meta?.my_teams?.[0]?.id ?? null : null,
        }),
      });
      setShowNewChan(false);
      setNewChanName("");
      setNewChanTopic("");
      await loadChannels();
      setActiveId(ch.id);
      toast(`Created #${ch.display_name}`);
    } catch (err: any) {
      toast(err?.message || "Could not create channel", "error");
    } finally {
      setCreatingChan(false);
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

  function jumpToMessage(msgId: string) {
    setMsgFilter("all");
    setMsgSearch("");
    setHighlightId(msgId);
    setTimeout(() => {
      document.getElementById(`tc-msg-${msgId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 40);
    setTimeout(() => setHighlightId((cur) => (cur === msgId ? null : cur)), 2400);
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Escape") {
      if (slashMatches.length > 0 || (mentionMatch && mentionMatch.list.length > 0)) {
        e.preventDefault();
        setPaletteDismissed(true);
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (slashMatches.length > 0 && draft.startsWith("/")) {
        executeSlash(slashMatches[0].cmd);
      } else if (mentionMatch && mentionMatch.list.length > 0) {
        insertMention(mentionMatch.list[0].name);
      } else {
        void sendMessage();
      }
    }
  }

  if (error) return <section className="wl-shell"><LoadError error={error} retry={() => void loadChannels()} /></section>;
  if (!meta) return <section className="wl-shell"><LcSkeleton rows={6} /></section>;

  const cf = chanFilter.trim().toLowerCase();
  const matchesChan = (c: Channel) => !cf || c.display_name.toLowerCase().includes(cf) || c.topic.toLowerCase().includes(cf);
  const teamChans = meta.channels.filter((c) => c.kind === "team" && matchesChan(c));
  const projectChans = meta.channels.filter((c) => c.kind === "project" && matchesChan(c));
  const dmChans = meta.channels.filter((c) => c.kind === "dm" && matchesChan(c));
  const canPin = me.role === "admin" || me.role === "manager" || me.role === "expert";
  const oooUsers = meta.ooo_users || {};

  const shownMessages = messages.filter((m) => {
    if (msgFilter === "pinned" && !m.pinned) return false;
    if (msgFilter === "polls" && !m.poll) return false;
    if (msgFilter === "decisions" && m.metadata?.kind !== "decision") return false;
    if (msgFilter === "code" && !m.body.includes("```") && m.attachment?.kind !== "code") return false;
    if (msgFilter === "saved" && !bookmarks.has(m.id)) return false;
    if (msgSearch.trim()) {
      const q = msgSearch.trim().toLowerCase();
      if (!`${m.body} ${m.sender_name || ""} ${m.attachment?.label || ""}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const pinnedMsgs = messages.filter((m) => m.pinned);
  const savedMsgs = messages.filter((m) => bookmarks.has(m.id));
  const threadRoot = threadRootId ? messages.find((m) => m.id === threadRootId) ?? null : null;
  const threadReplies = threadRoot ? messages.filter((m) => m.parent_id === threadRoot.id) : [];

  const myHuddleSeat = huddle?.participants.find((p) => p.user_id === me.id) ?? null;

  return (
    <section className="tc-shell">
      <div className={`tc-frame${inspectorOpen ? " with-inspector" : ""}`}>
        {/* 1. LEFT CHANNEL RAIL */}
        <aside className="tc-sidebar">
          <div className="tc-side-head">
            <div className="tc-side-top">
              <h1>Squad chat</h1>
              {meta.my_team_names[0] && <span className="tc-squad-tag">{meta.my_team_names[0]}</span>}
            </div>
            <input
              type="search"
              className="tc-side-search"
              placeholder="Filter channels & DMs…"
              value={chanFilter}
              onChange={(e) => setChanFilter(e.target.value)}
              aria-label="Filter channels"
            />
          </div>

          <div className="tc-nav-scroll">
            {/* Squad Rooms */}
            <div>
              <div className="tc-group-head">
                <span>Squad rooms (strict)</span>
                <button
                  type="button"
                  className="tc-plus-btn"
                  onClick={() => setShowNewChan((v) => !v)}
                  title="Create new channel"
                  aria-label="Create new channel"
                >
                  +
                </button>
              </div>

              {showNewChan && (
                <form className="tc-dm-picker ww-panel" onSubmit={createChannel}>
                  <input
                    type="text"
                    placeholder="channel-name"
                    value={newChanName}
                    onChange={(e) => setNewChanName(e.target.value)}
                    required
                  />
                  <input
                    type="text"
                    placeholder="Topic (optional)"
                    value={newChanTopic}
                    onChange={(e) => setNewChanTopic(e.target.value)}
                  />
                  <select value={newChanKind} onChange={(e) => setNewChanKind(e.target.value as "project" | "team")}>
                    <option value="project"># Public project room</option>
                    {(meta.my_teams?.length ?? 0) > 0 && <option value="team">🔒 Private squad room</option>}
                  </select>
                  <button type="submit" className="wl-submit-btn" style={{ padding: "6px 10px", fontSize: 12 }} disabled={creatingChan}>
                    {creatingChan ? "Creating…" : "Create room"}
                  </button>
                </form>
              )}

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
                  <span className="tc-chan-badges">
                    {ch.huddle?.active && <span className="tc-huddle-pip">● {ch.huddle.participants.length}</span>}
                    {ch.unread_count > 0 && <span className="tc-unread">{ch.unread_count}</span>}
                  </span>
                </button>
              ))}
            </div>

            {/* Project Rooms */}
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
                  <span className="tc-chan-badges">
                    {ch.huddle?.active && <span className="tc-huddle-pip">● {ch.huddle.participants.length}</span>}
                    {ch.unread_count > 0 && <span className="tc-unread">{ch.unread_count}</span>}
                  </span>
                </button>
              ))}
            </div>

            {/* Direct Messages */}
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
                <div className="tc-dm-picker ww-panel">
                  {meta.directory.map((p) => (
                    <button key={p.id} type="button" className="tc-dm-option" onClick={() => void startDm(p.id)}>
                      <span>{cleanName(p.name)}</span>
                      {p.ooo ? (
                        <span className="tc-ooo-chip">OOO</span>
                      ) : (
                        <span className="tc-role-chip">{p.team_name}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {dmChans.map((ch) => {
                const peerId = ch.dm_peer?.id;
                const peerOoo = peerId ? Boolean(oooUsers[peerId]) : false;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={`tc-chan-btn${ch.id === activeChannel?.id ? " active" : ""}`}
                    onClick={() => setActiveId(ch.id)}
                  >
                    <span className="tc-chan-left">
                      <span className="tc-chan-glyph">
                        {initialsOf(ch.display_name)}
                        <span className={`tc-presence-dot${peerOoo ? " ooo" : ""}`} />
                      </span>
                      <span className="tc-chan-name">{cleanName(ch.display_name)}</span>
                    </span>
                    <span className="tc-chan-badges">
                      {peerOoo && <span className="tc-ooo-chip">OOO</span>}
                      {ch.unread_count > 0 && <span className="tc-unread">{ch.unread_count}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Personal Presence Dock */}
          <div className="tc-me-dock">
            <div className="tc-me-info">
              <span className="tc-chan-glyph" style={{ background: "var(--primary)", color: "var(--on-primary)", borderColor: "transparent" }}>
                {initialsOf(me.name)}
              </span>
              <span className="tc-me-name">{cleanName(me.name)}</span>
            </div>
            <button
              type="button"
              className="tc-status-btn"
              onClick={() => setMyStatusIdx((n) => (n + 1) % STATUS_PRESETS.length)}
              title="Click to cycle your status"
            >
              {STATUS_PRESETS[myStatusIdx]}
            </button>
          </div>
        </aside>

        {/* 2. CENTER CONVERSATION STAGE */}
        {activeChannel && (
          <div className="tc-stage">
            <header className="tc-stage-head">
              <div className="tc-stage-title">
                <div className="tc-stage-title-row">
                  <h2 title={activeChannel.topic || undefined}>
                    {activeChannel.kind === "dm"
                      ? cleanName(activeChannel.display_name)
                      : `#${activeChannel.display_name}`}
                  </h2>
                  {activeChannel.kind === "team" && <span className="tc-lock-badge">🔒 Squad</span>}
                  {activeChannel.kind === "dm" && <span className="tc-lock-badge">1:1</span>}
                </div>
              </div>

              <div className="tc-head-tools">
                <input
                  type="search"
                  className="tc-msg-search"
                  placeholder="Search room…"
                  value={msgSearch}
                  onChange={(e) => setMsgSearch(e.target.value)}
                  aria-label="Search messages"
                />
                <button
                  type="button"
                  className={`tc-head-btn${huddle?.active ? " huddle-live" : ""}`}
                  disabled={audio.phase === "connecting"} onClick={() => void triggerHuddle(audio.channelId === activeId ? "leave" : "join")}
                >
                  🎧 {audio.phase === "connecting" ? "Connecting…" : huddle?.active ? (audio.channelId === activeId ? `In Huddle (${huddle.participants.length})` : `Join Huddle (${huddle.participants.length})`) : "Huddle"}
                </button>
                <button
                  type="button"
                  className="tc-head-btn"
                  onClick={() => void runSummarize(activeChannel.id)}
                  title="Generate AI catch-up digest"
                >
                  ✦ Catch-up
                </button>
                <button
                  type="button"
                  className={`tc-head-btn${inspectorOpen ? " active" : ""}`}
                  onClick={() => setInspectorOpen((v) => !v)}
                  title="Toggle inspector panel"
                >
                  ◫ {activeChannel.member_count}
                </button>
              </div>
            </header>

            {audio.error && <p className="error" role="alert">{audio.error}</p>}
            {audio.channelId && audio.channelId !== activeId && <div className="ww-panel" role="status">
              Connected to a huddle in another channel. <button type="button" onClick={() => void audio.leave()}>Leave call</button>
            </div>}
            {/* Peer audio and channel presence. */}
            {huddle?.active && (
              <div className="tc-huddle-bar ww-panel">
                <div className="tc-huddle-left">
                  <strong style={{ fontSize: 12.5 }}>{huddle.title || "Live Squad Huddle"}</strong>
                  <span style={{ fontSize: 12 }} role="status">{audio.channelId === activeId ? (audio.phase === "reconnecting" ? "Reconnecting audio…" : "Audio connected") : "Join to connect your microphone"}</span>
                  <div className="tc-huddle-peers">
                    {huddle.participants.map((p) => (
                      <span key={p.user_id} className="tc-huddle-chip">
                        {p.muted ? "🔇 " : "🎙️ "}{cleanName(p.name)}
                        {p.hand_raised && " ✋"}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="tc-huddle-actions">
                  {audio.channelId === activeId ? (
                    <>
                      <button type="button" className="tc-head-btn" aria-pressed={audio.muted} onClick={() => void audio.toggleMute()}>{audio.muted ? "Unmute" : "Mute"}</button>
                      <button type="button" className="tc-head-btn" onClick={() => void triggerHuddle("toggle_hand")}>
                        {myHuddleSeat?.hand_raised ? "Lower ✋" : "Raise ✋"}
                      </button>
                      <button type="button" className="wl-act-btn reject" onClick={() => void triggerHuddle("leave")}>
                        Leave
                      </button>
                    </>
                  ) : (
                    <button type="button" className="wl-act-btn approve" onClick={() => void triggerHuddle("join")}>
                      Join huddle
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Filter Strip */}
            <div className="tc-filter-bar">
              <div className="tc-filter-tabs">
                {(
                  [
                    ["all", `All (${messages.length})`],
                    ["pinned", `📌 Pinned (${pinnedMsgs.length})`],
                    ["polls", "📊 Polls"],
                    ["decisions", "✦ Decisions"],
                    ["code", "</> Code"],
                    ["saved", `★ Saved (${savedMsgs.length})`],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`tc-filter-tab${msgFilter === k ? " active" : ""}`}
                    onClick={() => setMsgFilter(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {msgSearch && <span className="wl-drop-hint">{shownMessages.length} matches</span>}
            </div>

            {/* Stream */}
            <div className="tc-stream">
              {shownMessages.length === 0 ? (
                <div className="wl-empty">
                  {msgFilter === "all" && !msgSearch
                    ? `Start the conversation in #${activeChannel.display_name}. Try typing /poll or /decision!`
                    : "No messages match this filter."}
                </div>
              ) : (
                shownMessages.map((m, idx) => {
                  const prev = idx > 0 ? shownMessages[idx - 1] : null;
                  const thisDay = dayBucket(m.created_at);
                  const prevDay = prev ? dayBucket(prev.created_at) : null;
                  const showDivider = thisDay !== prevDay;
                  const sameSenderClose =
                    !showDivider &&
                    prev &&
                    prev.sender_id === m.sender_id &&
                    !m.parent_id &&
                    !m.poll &&
                    m.metadata?.kind !== "decision" &&
                    Math.abs(new Date(m.created_at).getTime() - new Date(prev.created_at).getTime()) < 5 * 60_000;

                  const isMine = m.sender_id === me.id;
                  const canDelete = isMine || me.role === "admin" || me.role === "manager";
                  const isDecision = m.metadata?.kind === "decision";
                  const isSaved = bookmarks.has(m.id);
                  const senderOoo = oooUsers[m.sender_id];
                  const rxEntries = Object.entries(m.reactions || {}).filter(([, u]) => u.length > 0);
                  const totalVotes = m.poll
                    ? m.poll.options.reduce((acc, o) => acc + o.votes.length, 0)
                    : 0;

                  return (
                    <Fragment key={m.id}>
                      {showDivider && <div className="tc-day-divider">{thisDay}</div>}
                      <div
                        id={`tc-msg-${m.id}`}
                        className={`tc-msg${isMine ? " mine" : ""}${sameSenderClose ? " grouped" : ""}${
                          isDecision ? " decision-msg" : ""
                        }${highlightId === m.id ? " highlight" : ""}`}
                      >
                        {/* Floating Discord-beating Hover Dock */}
                        <div className={`tc-hover-dock${emojiMenuFor === m.id ? " open" : ""}`}>
                          {QUICK_EMOJIS.map((em) => (
                            <button
                              key={em}
                              type="button"
                              className="tc-dock-btn"
                              onClick={() => void toggleReaction(m.id, em)}
                              title={`React ${em}`}
                            >
                              {em}
                            </button>
                          ))}
                          <button
                            type="button"
                            className="tc-dock-btn"
                            onClick={() => setEmojiMenuFor((cur) => (cur === m.id ? null : m.id))}
                            title="More reactions"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className="tc-dock-btn"
                            onClick={() => {
                              setThreadRootId(m.parent_id || m.id);
                              setInspectorOpen(true);
                              setInspectorTab("thread");
                            }}
                            title="Open thread"
                          >
                            Thread
                          </button>
                          <button type="button" className="tc-dock-btn" onClick={() => setReplyTo(m)} title="Quote reply">
                            Reply
                          </button>
                          <button
                            type="button"
                            className="tc-dock-btn"
                            onClick={() => void toggleBookmark(m.id)}
                            title={isSaved ? "Remove bookmark" : "Bookmark message"}
                          >
                            {isSaved ? "★" : "☆"}
                          </button>
                          {canPin && (
                            <button type="button" className="tc-dock-btn" onClick={() => void togglePin(m)} title="Pin">
                              {m.pinned ? "Unpin" : "Pin"}
                            </button>
                          )}
                          {isMine && (
                            <button
                              type="button"
                              className="tc-dock-btn"
                              onClick={() => { setEditingId(m.id); setEditText(m.body); }}
                              title="Edit message"
                            >
                              Edit
                            </button>
                          )}
                          {canDelete && (
                            <button type="button" className="tc-dock-btn danger" onClick={() => void deleteMsg(m.id)} title="Delete">
                              Del
                            </button>
                          )}

                          {emojiMenuFor === m.id && (
                            <div className="tc-emoji-pop ww-panel">
                              {ALL_EMOJIS.map((em) => (
                                <button key={em} type="button" className="tc-dock-btn" onClick={() => void toggleReaction(m.id, em)}>
                                  {em}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {sameSenderClose ? (
                          <span className="tc-grouped-time">{shortTime(m.created_at)}</span>
                        ) : (
                          <span className="tc-msg-avatar">{initialsOf(m.sender_name)}</span>
                        )}

                        <div className="tc-msg-body-wrap">
                          {!sameSenderClose && (
                            <div className="tc-msg-meta">
                              <span className="tc-sender">{cleanName(m.sender_name)}</span>
                              {m.sender_role && (
                                <span className="tc-role-chip">{m.sender_role.replace("_", " ")}</span>
                              )}
                              {senderOoo && (
                                <span className="tc-ooo-chip" title={`Out until ${senderOoo.end_date}`}>
                                  OOO · back {senderOoo.end_date}
                                </span>
                              )}
                              {isDecision && <span className="tc-decision-pill">✦ Decision</span>}
                              <span className="tc-time">{shortTime(m.created_at)}</span>
                              {m.edited_at && <span className="tc-time">(edited)</span>}
                              {m.pinned && <span className="tc-role-chip">📌 Pinned</span>}
                            </div>
                          )}

                          {m.parent_body && (
                            <div
                              className="tc-quote"
                              onClick={() => m.parent_id && jumpToMessage(m.parent_id)}
                              title="Jump to original message"
                            >
                              ↳ <strong>{cleanName(m.parent_sender_name)}:</strong> {plainPreview(m.parent_body)}
                            </div>
                          )}

                          {isDecision && m.metadata?.title && (
                            <div className="tc-decision-title">{m.metadata.title}</div>
                          )}

                          {editingId === m.id ? (
                            <div className="tc-edit-box">
                              <textarea rows={2} value={editText} onChange={(e) => setEditText(e.target.value)} />
                              <div style={{ display: "flex", gap: 6 }}>
                                <button type="button" className="wl-act-btn approve" onClick={() => void saveEdit(m.id)}>
                                  Save edit
                                </button>
                                <button type="button" className="wl-bill-btn" onClick={() => setEditingId(null)}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <RichBody body={m.body} channels={meta.channels} onJumpChannel={(cid) => setActiveId(cid)} />
                          )}

                          {/* Interactive Live Poll */}
                          {m.poll && (
                            <div className="tc-poll-card ww-panel">
                              <div className="tc-poll-q">
                                <span>📊 {m.poll.question}</span>
                                <span className="tc-role-chip">{m.poll.multiple ? "Multi" : "Single"}</span>
                              </div>
                              {m.poll.options.map((opt) => {
                                const pct = totalVotes > 0 ? Math.round((opt.votes.length / totalVotes) * 100) : 0;
                                const voted = opt.votes.includes(me.id);
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    className={`tc-poll-opt${voted ? " voted" : ""}`}
                                    onClick={() => void votePoll(m.id, opt.id)}
                                  >
                                    <span className="tc-poll-fill" style={{ width: `${pct}%` }} />
                                    <span className="tc-poll-label">
                                      {voted ? "✓" : "○"} {opt.label}
                                    </span>
                                    <span className="tc-poll-stat">
                                      {pct}% ({opt.votes.length})
                                    </span>
                                  </button>
                                );
                              })}
                              <span className="tc-poll-foot">
                                {totalVotes} total vote{totalVotes === 1 ? "" : "s"} · click an option to vote
                              </span>
                            </div>
                          )}

                          {/* Rich Workspace Context Card */}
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

                          {/* Reactions + Thread Counter */}
                          {(rxEntries.length > 0 || (m.reply_count ?? 0) > 0) && (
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
                              {(m.reply_count ?? 0) > 0 && (
                                <button
                                  type="button"
                                  className="tc-thread-pill"
                                  onClick={() => {
                                    setThreadRootId(m.id);
                                    setInspectorOpen(true);
                                    setInspectorTab("thread");
                                  }}
                                >
                                  💬 {m.reply_count} {m.reply_count === 1 ? "reply" : "replies"} · Open thread →
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </Fragment>
                  );
                })
              )}
              <div ref={streamEndRef} />
            </div>

            {/* Supercharged Bottom Composer */}
            <form className="tc-composer" onSubmit={sendMessage}>
              {/* Slash Command Palette */}
              {slashMatches.length > 0 && (
                <div className="tc-slash-pop ww-panel" role="listbox" aria-label="Slash commands">
                  {slashMatches.map((sc, i) => (
                    <button
                      key={sc.cmd}
                      type="button"
                      className={`tc-slash-item${i === 0 ? " active" : ""}`}
                      onClick={() => executeSlash(sc.cmd)}
                    >
                      <span>
                        <strong style={{ fontFamily: "var(--code)", marginRight: 8 }}>{sc.cmd}</strong>
                        {sc.label}
                      </span>
                      <span className="wl-drop-hint">{sc.hint}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* @Mention Autocomplete */}
              {mentionMatch && mentionMatch.list.length > 0 && (
                <div className="tc-slash-pop ww-panel" role="listbox" aria-label="Mention teammate">
                  {mentionMatch.list.map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`tc-slash-item${i === 0 ? " active" : ""}`}
                      onClick={() => insertMention(p.name)}
                    >
                      <span>@{cleanName(p.name)}</span>
                      <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                        {p.ooo && <span className="tc-ooo-chip">OOO</span>}
                        <span className="tc-role-chip">{p.team_name}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Inline Poll Builder */}
              {pollOpen && (
                <div className="tc-builder-drawer ww-panel">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: 12.5 }}>📊 Live Poll Builder</strong>
                    <button type="button" className="wl-bill-btn" onClick={() => setPollOpen(false)}>Close</button>
                  </div>
                  <input
                    type="text"
                    placeholder="Ask a question (e.g., Ready to ship v2 to staging?)…"
                    value={pollQ}
                    onChange={(e) => setPollQ(e.target.value)}
                  />
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    {pollOpts.map((opt, idx) => (
                      <input
                        key={idx}
                        type="text"
                        placeholder={`Option ${idx + 1}`}
                        value={opt}
                        onChange={(e) =>
                          setPollOpts((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                        }
                      />
                    ))}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <label style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={pollMulti} onChange={(e) => setPollMulti(e.target.checked)} />
                      Allow multiple choices
                    </label>
                    {pollOpts.length < 5 && (
                      <button type="button" className="wl-bill-btn" onClick={() => setPollOpts((p) => [...p, ""])}>
                        + Option
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Decision Header Builder */}
              {decisionMode && (
                <div className="tc-builder-drawer ww-panel">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: 12.5, color: "var(--primary-text)" }}>✦ Architectural Decision Record</strong>
                    <button type="button" className="wl-bill-btn" onClick={() => setDecisionMode(false)}>Cancel</button>
                  </div>
                  <input
                    type="text"
                    placeholder="Decision headline (e.g., Keep webhook timeout at 120ms)…"
                    value={decisionTitle}
                    onChange={(e) => setDecisionTitle(e.target.value)}
                  />
                </div>
              )}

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
                <textarea
                  ref={inputRef}
                  rows={1}
                  placeholder={
                    activeChannel.kind === "dm"
                      ? `Message ${cleanName(activeChannel.display_name)}… (type / for commands, @ to mention)`
                      : `Message #${activeChannel.display_name}… (type / for commands, @ to mention)`
                  }
                  value={draft}
                  onChange={(e) => {
                    setPaletteDismissed(false);
                    setDraft(e.target.value);
                  }}
                  onKeyDown={onComposerKeyDown}
                />
                <button
                  type="submit"
                  className="wl-submit-btn"
                  style={{ padding: "7px 14px" }}
                  disabled={sending || (!draft.trim() && !(pollOpen && pollQ.trim()))}
                >
                  {sending ? "…" : "Send"}
                </button>
              </div>

              {/* Dynamic Live Workspace Context Picker */}
              {ctxOpen && (
                <div className="tc-builder-drawer ww-panel">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div className="tc-quick-chips">
                      {(
                        [
                          ["code", "Code"],
                          ["tasks", "Tasks"],
                          ["wallet", "Bills"],
                          ["leave", "Time off"],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={ctxTab === k ? "active" : ""}
                          onClick={() => setCtxTab(k)}
                        >
                          {lbl} ({ctxData?.[k]?.length ?? 0})
                        </button>
                      ))}
                    </div>
                    <button type="button" className="wl-bill-btn" onClick={() => setCtxOpen(false)}>✕</button>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 168, overflowY: "auto" }}>
                    {(ctxData?.[ctxTab] || []).length === 0 ? (
                      <span className="wl-drop-hint" style={{ padding: "8px 4px" }}>No live items in this section yet.</span>
                    ) : (
                      (ctxData?.[ctxTab] || []).map((item, idx) => (
                        <button
                          key={`${item.href}-${idx}`}
                          type="button"
                          className="tc-dm-option"
                          onClick={() => {
                            setAttachment(item);
                            setCtxOpen(false);
                            inputRef.current?.focus();
                          }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {item.label}
                          </span>
                          <span className="tc-role-chip">{item.meta}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              <div className="tc-composer-tools">
                <div className="tc-quick-chips">
                  <button
                    type="button"
                    className={ctxOpen ? "active" : ""}
                    onClick={() => {
                      setCtxOpen((v) => !v);
                      if (!ctxData) loadContext();
                    }}
                  >
                    + Link live item
                  </button>
                  <button type="button" className={pollOpen ? "active" : ""} onClick={() => setPollOpen((v) => !v)}>
                    📊 Poll
                  </button>
                  <button type="button" className={decisionMode ? "active" : ""} onClick={() => setDecisionMode((v) => !v)}>
                    ✦ Decision
                  </button>
                  <button type="button" onClick={() => executeSlash("/code")}>
                    {"</>"} Code
                  </button>
                  <button type="button" onClick={() => executeSlash("/standup")}>
                    Standup
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* 3. RIGHT CONTEXTUAL INSPECTOR */}
        {inspectorOpen && activeChannel && (
          <aside className="tc-inspector">
            <div className="tc-insp-tabs" role="tablist">
              {(
                [
                  ["thread", "Thread"],
                  ["digest", "AI Digest"],
                  ["roster", `Roster (${activeChannel.member_count})`],
                  ["saved", `Saved (${pinnedMsgs.length + savedMsgs.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`tc-insp-tab${inspectorTab === key ? " active" : ""}`}
                  onClick={() => {
                    setInspectorTab(key);
                    if (key === "digest" && !digest && !digestLoading) void runSummarize(activeChannel.id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {inspectorTab === "thread" && (
              <>
                <div className="tc-insp-body">
                  {!threadRoot ? (
                    <div className="wl-empty" style={{ padding: "24px 8px" }}>
                      Click <strong>Thread</strong> on any message to open a focused side discussion here.
                    </div>
                  ) : (
                    <>
                      <div className="tc-saved-card" style={{ cursor: "default" }}>
                        <div className="tc-msg-meta">
                          <span className="tc-sender">{cleanName(threadRoot.sender_name)}</span>
                          <span className="tc-time">{shortTime(threadRoot.created_at)}</span>
                        </div>
                        <RichBody body={threadRoot.body} channels={meta.channels} onJumpChannel={(cid) => setActiveId(cid)} />
                      </div>
                      <div className="tc-day-divider">{threadReplies.length} replies</div>
                      {threadReplies.map((r) => (
                        <div key={r.id} className="tc-saved-card" style={{ cursor: "default" }}>
                          <div className="tc-msg-meta">
                            <span className="tc-sender">{cleanName(r.sender_name)}</span>
                            <span className="tc-time">{shortTime(r.created_at)}</span>
                          </div>
                          <RichBody body={r.body} channels={meta.channels} onJumpChannel={(cid) => setActiveId(cid)} />
                        </div>
                      ))}
                    </>
                  )}
                </div>
                {threadRoot && (
                  <form className="tc-thread-composer" onSubmit={sendThreadReply}>
                    <input
                      type="text"
                      placeholder="Reply in thread…"
                      value={threadDraft}
                      onChange={(e) => setThreadDraft(e.target.value)}
                    />
                    <button type="submit" className="wl-submit-btn" style={{ padding: "6px 11px", fontSize: 12 }} disabled={!threadDraft.trim()}>
                      Send
                    </button>
                  </form>
                )}
              </>
            )}

            {inspectorTab === "digest" && (
              <div className="tc-insp-body">
                <button
                  type="button"
                  className="wl-submit-btn"
                  style={{ padding: "8px 12px", fontSize: 12.5 }}
                  onClick={() => void runSummarize(activeChannel.id)}
                  disabled={digestLoading}
                >
                  {digestLoading ? "Synthesizing channel…" : "✦ Refresh AI Catch-Up"}
                </button>
                {digest && (
                  <div className="tc-digest-card ww-panel">
                    <div style={{ fontSize: 13, fontWeight: 620, color: "var(--ink)" }}>{digest.headline}</div>
                    {digest.decisions.length > 0 && (
                      <div className="tc-digest-sec">
                        <h4>Confirmed decisions</h4>
                        <ul>{digest.decisions.map((d, i) => <li key={i}>{d}</li>)}</ul>
                      </div>
                    )}
                    {digest.action_items.length > 0 && (
                      <div className="tc-digest-sec">
                        <h4>Action items</h4>
                        <ul>{digest.action_items.map((a, i) => <li key={i}>{a}</li>)}</ul>
                      </div>
                    )}
                    {digest.blockers.length > 0 && (
                      <div className="tc-digest-sec">
                        <h4>Active blockers</h4>
                        <ul>{digest.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
                      </div>
                    )}
                    <span className="wl-drop-hint">
                      Contributors: {digest.contributors.join(", ")} · {digest.source}
                    </span>
                  </div>
                )}
              </div>
            )}

            {inspectorTab === "roster" && (
              <div className="tc-insp-body">
                {activeChannel.members_preview.map((m) => {
                  const ooo = oooUsers[m.id];
                  return (
                    <div key={m.id} className="tc-roster-row">
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <span className="tc-chan-glyph">
                          {initialsOf(m.name)}
                          <span className={`tc-presence-dot${ooo ? " ooo" : ""}`} />
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 630, color: "var(--ink)" }}>{cleanName(m.name)}</div>
                          <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                            <span className="tc-role-chip">{m.role.replace("_", " ")}</span>
                            {ooo && <span className="tc-ooo-chip">OOO</span>}
                          </div>
                        </div>
                      </div>
                      {m.id !== me.id && (
                        <button type="button" className="wl-bill-btn" onClick={() => void startDm(m.id)}>
                          DM
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {inspectorTab === "saved" && (
              <div className="tc-insp-body">
                <div className="tc-group-head" style={{ padding: 0 }}>
                  <span>📌 Pinned ({pinnedMsgs.length})</span>
                </div>
                {pinnedMsgs.length === 0 ? (
                  <span className="wl-drop-hint">No pinned messages in this channel.</span>
                ) : (
                  pinnedMsgs.map((pm) => (
                    <button key={pm.id} type="button" className="tc-saved-card" onClick={() => jumpToMessage(pm.id)}>
                      <span className="tc-sender" style={{ fontSize: 12 }}>{cleanName(pm.sender_name)}</span>
                      <span style={{ fontSize: 12, color: "var(--ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {plainPreview(pm.body)}
                      </span>
                    </button>
                  ))
                )}

                <div className="tc-group-head" style={{ padding: "8px 0 0" }}>
                  <span>★ My Bookmarks ({savedMsgs.length})</span>
                </div>
                {savedMsgs.length === 0 ? (
                  <span className="wl-drop-hint">Click ☆ on any message to save it here.</span>
                ) : (
                  savedMsgs.map((bm) => (
                    <button key={bm.id} type="button" className="tc-saved-card" onClick={() => jumpToMessage(bm.id)}>
                      <span className="tc-sender" style={{ fontSize: 12 }}>{cleanName(bm.sender_name)}</span>
                      <span style={{ fontSize: 12, color: "var(--ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {plainPreview(bm.body)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
