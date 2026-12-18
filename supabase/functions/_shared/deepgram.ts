// A SHORT-LIVED Deepgram token, so the real DEEPGRAM_API_KEY never leaves the server.
// It only needs to be valid when the app opens its connection.
const TTL_SECONDS = 60;

export async function grantSpeechToken(): Promise<{ access_token: string; expires_in: number } | null> {
  const key = Deno.env.get("DEEPGRAM_API_KEY");
  if (!key) return null;
  try {
    const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl_seconds: TTL_SECONDS }),
    });
    if (!res.ok) { console.error("deepgram grant failed:", res.status, await res.text()); return null; }
    const data = await res.json();
    return { access_token: data.access_token, expires_in: data.expires_in ?? TTL_SECONDS };
  } catch (e) {
    console.error("deepgram grant failed:", String(e));
    return null;
  }
}
