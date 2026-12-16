// turn-credentials — short-lived TURN relay credentials for voice calls.
//
// Phones on mobile data or behind strict routers can't reach each other directly, so calls
// go through a TURN relay. The relay only ever sees encrypted call audio (DTLS-SRTP), and
// relaying also hides each person's IP address from the other. Credentials last 2 hours, so
// the long-term key never ships inside the app.
//
// Uses Cloudflare Realtime TURN (dash.cloudflare.com → Realtime → TURN Server).
// Secrets: CF_TURN_KEY_ID, CF_TURN_API_TOKEN. Without them this returns 503 and the app
// falls back to direct connections only.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const TTL_SECONDS = 2 * 60 * 60;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const keyId = Deno.env.get("CF_TURN_KEY_ID");
  const token = Deno.env.get("CF_TURN_API_TOKEN");
  if (!keyId || !token) return json({ error: "TURN is not configured" }, 503);

  const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials`;
  const init = {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ttl: TTL_SECONDS }),
  };
  // Newer endpoint returns a ready list of ICE servers; older one returns a single entry.
  let res = await fetch(`${base}/generate-ice-servers`, init);
  if (res.status === 404) res = await fetch(`${base}/generate`, init);
  if (!res.ok) {
    console.error("[turn-credentials] Cloudflare error", res.status, await res.text());
    return json({ error: "Couldn't get relay credentials" }, 502);
  }
  const data = await res.json();
  const iceServers = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
  return json({ iceServers, expiresAt: Date.now() + TTL_SECONDS * 1000 });
});
