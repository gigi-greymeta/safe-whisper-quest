// WebRTC plumbing for voice calls. Media is encrypted peer-to-peer (DTLS-SRTP); call setup
// messages travel end-to-end encrypted over the contact's relay queue.
//
// Relay (TURN) servers come from the `turn-credentials` Edge Function (short-lived Cloudflare
// TURN credentials), or from VITE_TURN_URLS / VITE_TURN_USERNAME / VITE_TURN_CREDENTIAL.
// With a relay, calls are forced through it ("relay" policy): they connect on any network and
// neither person learns the other's IP address. Without one, calls connect directly, which
// usually only works when both phones are on the same Wi-Fi.

import { supabase } from "@/integrations/supabase/client";

const env = import.meta.env;
const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const STUN: RTCIceServer = { urls: list(env.VITE_STUN_URLS).length ? list(env.VITE_STUN_URLS) : ["stun:stun.cloudflare.com:3478"] };

let cached: { servers: RTCIceServer[]; expiresAt: number } | null = null;

/** Relay servers for a call, or null if none are available (direct connections only). */
async function relayServers(): Promise<RTCIceServer[] | null> {
  const turnUrls = list(env.VITE_TURN_URLS);
  if (turnUrls.length) return [{ urls: turnUrls, username: env.VITE_TURN_USERNAME, credential: env.VITE_TURN_CREDENTIAL }];
  if (cached && cached.expiresAt - Date.now() > 10 * 60 * 1000) return cached.servers;
  try {
    const { data, error } = await supabase.functions.invoke("turn-credentials", { body: {} });
    if (error || !Array.isArray(data?.iceServers) || !data.iceServers.length) return null;
    cached = { servers: data.iceServers as RTCIceServer[], expiresAt: Number(data.expiresAt) || Date.now() + 3600_000 };
    return cached.servers;
  } catch {
    return null;
  }
}

/** Fetch relay credentials ahead of time (e.g. when a chat opens) so calls start quickly. */
export const prefetchRelay = () => void relayServers();

export async function createPeerConnection(): Promise<{ pc: RTCPeerConnection; relayed: boolean }> {
  const relay = await relayServers();
  const pc = relay
    ? new RTCPeerConnection({ iceServers: relay, iceTransportPolicy: "relay" })
    : new RTCPeerConnection({ iceServers: [STUN] });
  return { pc, relayed: !!relay };
}

/**
 * Wait until ICE gathering finishes, so the SDP carries every candidate and the call needs
 * one offer and one answer, not a stream of relay messages.
 */
export function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 4000): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener("icegatheringstatechange", check);
  });
}
