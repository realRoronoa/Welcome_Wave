import { useCallback, useEffect, useRef, useState } from "react";
import type { IAgoraRTCClient, IMicrophoneAudioTrack, IRemoteAudioTrack } from "agora-rtc-sdk-ng";
import { api, errorMessage } from "../api";

type Credential = { app_id: string; channel: string; uid: number; token: string; expires_at: number };
type Call = { channelId: string; client: IAgoraRTCClient; track: IMicrophoneAudioTrack; timer?: number; heartbeat?: number; audio: Set<IRemoteAudioTrack> };
const endpoint = (id: string) => `/team-chat/channels/${encodeURIComponent(id)}/huddle`;
const action = (id: string, value: string, keepalive = false, extra: Record<string, unknown> = {}) => api<any>(endpoint(id), {
  method: "POST", body: JSON.stringify({ action: value, ...extra }), keepalive,
});

/** Real peer audio. Each token is authorised against channel membership on the server. */
export function useHuddleAudio(projectId: string, update: (channelId: string, state: any) => void) {
  const [channelId, setChannelId] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "connecting" | "connected" | "reconnecting">("idle");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const call = useRef<Call | null>(null);
  const revision = useRef(0);
  const busy = useRef(false);
  const notify = useRef(update); notify.current = update;

  const dispose = useCallback(async (session: Call) => {
    clearInterval(session.timer); clearInterval(session.heartbeat);
    session.track.stop(); session.track.close();
    session.audio.forEach(track => track.stop());
    session.client.removeAllListeners();
    try { await session.client.leave(); } catch { /* the microphone is already closed */ }
    try { const state = await action(session.channelId, "leave", true); notify.current(session.channelId, state); } catch { /* disconnected */ }
  }, []);

  const leave = useCallback(async () => {
    revision.current++;
    const session = call.current; call.current = null;
    setChannelId(null); setPhase("idle"); setMuted(false);
    if (session) await dispose(session);
  }, [dispose]);

  useEffect(() => {
    const onExit = () => { void leave(); };
    window.addEventListener("pagehide", onExit);
    return () => { window.removeEventListener("pagehide", onExit); void leave(); };
  }, [projectId, leave]);

  const join = useCallback(async (id: string) => {
    if (busy.current || call.current?.channelId === id) return;
    busy.current = true;
    await leave();
    const version = ++revision.current;
    setPhase("connecting"); setError("");
    let session: Call | null = null;
    let track: IMicrophoneAudioTrack | null = null;
    try {
      const credentials = await action(id, "connect") as Credential;
      const { default: AgoraRTC } = await import("agora-rtc-sdk-ng");
      if (revision.current !== version) return;
      track = await AgoraRTC.createMicrophoneAudioTrack();
      if (revision.current !== version) { track.close(); return; }
      const client = AgoraRTC.createClient({ mode: "rtc", codec: "vp8" });
      session = { channelId: id, client, track, audio: new Set() };
      const active = session;
      call.current = session;
      client.on("user-published", async (peer, mediaType) => {
        if (mediaType !== "audio") return;
        try {
          await client.subscribe(peer, "audio");
          if (call.current === active && peer.audioTrack) { active.audio.add(peer.audioTrack); peer.audioTrack.play(); }
        } catch { if (call.current === active) setError("Could not receive a teammate's audio. Leave and rejoin the huddle."); }
      });
      client.on("user-unpublished", peer => { peer.audioTrack?.stop(); });
      client.on("connection-state-change", (state, previous, reason) => {
        if (call.current !== active) return;
        if (state === "RECONNECTING") setPhase("reconnecting");
        if (state === "CONNECTED") setPhase("connected");
        if (state === "DISCONNECTED" && previous !== "DISCONNECTED") {
          setError(reason === "UID_BANNED" ? "This account joined the huddle in another tab." : "Huddle disconnected. Join again to reconnect.");
          void leave();
        }
      });
      const renew = async () => {
        if (call.current !== active) return;
        try {
          const next = await action(id, "connect") as Credential;
          if (call.current === active) await client.renewToken(next.token);
        } catch { if (call.current === active) { setError("Huddle authorisation expired. Join again."); void leave(); } }
      };
      client.on("token-privilege-will-expire", () => { void renew(); });
      client.on("token-privilege-did-expire", () => { void renew(); });
      await client.join(credentials.app_id, credentials.channel, credentials.token, credentials.uid);
      if (revision.current !== version) { await dispose(active); return; }
      await client.publish(track);
      const state = await action(id, "join", false, { muted: false });
      if (revision.current !== version) { await dispose(active); return; }
      notify.current(id, state);
      active.heartbeat = window.setInterval(() => {
        void action(id, "join").then(state => { if (call.current === active) notify.current(id, state); }).catch((e) => {
          if (call.current === active && (e?.status === 401 || e?.status === 403 || e?.status === 404)) {
            setError("You no longer have access to this huddle."); void leave();
          }
        });
      }, 30000);
      active.timer = window.setInterval(() => { void renew(); }, 45 * 60 * 1000);
      setChannelId(id); setPhase("connected"); setMuted(false);
    } catch (e) {
      if (session) { if (call.current === session) call.current = null; await dispose(session); }
      else track?.close();
      if (revision.current === version) {
        const name = (e as { name?: string; code?: string })?.name;
        setError(name === "NotAllowedError" || /PERMISSION_DENIED/.test(String((e as { code?: string })?.code))
          ? "Allow microphone access in your browser, then join again." : errorMessage(e));
        setPhase("idle"); setChannelId(null);
      }
    } finally { busy.current = false; }
  }, [dispose, leave]);

  const toggleMute = useCallback(async () => {
    const session = call.current;
    if (!session) return;
    try {
      const next = !session.track.muted;
      await session.track.setMuted(next);
      setMuted(next);
      const state = await action(session.channelId, "toggle_mute", false, { muted: next });
      notify.current(session.channelId, state);
    } catch (e) { setError(errorMessage(e)); }
  }, []);

  return { channelId, phase, muted, error, join, leave, toggleMute };
}
