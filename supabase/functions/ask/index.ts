// POST /functions/v1/ask   (Authorization: Bearer <user access token>)
// Body: { system: string, messages: [{ role, content: string | blocks[] }] }
// Response: NDJSON stream — one JSON object per line:
//   {"t":"text chunk"}  ...  {"done":true}      or      {"error":"message"}
//
// The LLM keys live ONLY here, as Supabase secrets:
//   PROVIDER (groq|gemini|deepseek|anthropic, default groq), MODEL (optional),
//   GROQ_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY, ANTHROPIC_API_KEY
import { cors, json, requireActivePlan } from "../_shared/plan.ts";

type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };
type Msg = { role: "user" | "assistant"; content: string | Block[] };
type AskOpts = { apiKey: string; model: string; system: string; messages: Msg[]; onText: (t: string) => void };

const MAX_BODY_BYTES = 8 * 1024 * 1024; // screenshots are ~1-3 MB base64
const MAX_MESSAGES = 12;
const MAX_SYSTEM_CHARS = 30_000;
const TEXT_ONLY = new Set(["groq", "deepseek"]);

const env = (k: string) => Deno.env.get(k) || "";
const KEYS: Record<string, string> = {
  groq: env("GROQ_API_KEY"),
  gemini: env("GEMINI_API_KEY"),
  deepseek: env("DEEPSEEK_API_KEY"),
  anthropic: env("ANTHROPIC_API_KEY"),
};

function textOf(c: Msg["content"]): string {
  return typeof c === "string" ? c : c.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
}
function imageOf(c: Msg["content"]) {
  if (typeof c === "string") return null;
  const img = c.find((b) => b.type === "image") as Extract<Block, { type: "image" }> | undefined;
  return img ? img.source : null;
}

async function fetchT(url: string, opts: RequestInit, ms = 25_000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error("timeout: model took too long (try again)");
    throw e;
  } finally {
    clearTimeout(t);
  }
}

async function readSSE(res: Response, cb: (obj: any) => void) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop()!;
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith("data:")) continue;
      const payload = s.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try { cb(JSON.parse(payload)); } catch { /* ignore partial lines */ }
    }
  }
}

async function askOpenAICompat(baseUrl: string, o: AskOpts) {
  const msgs: { role: string; content: string }[] = [];
  if (o.system) msgs.push({ role: "system", content: o.system });
  for (const m of o.messages) msgs.push({ role: m.role, content: textOf(m.content) });
  const res = await fetchT(baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${o.apiKey}` },
    body: JSON.stringify({ model: o.model, messages: msgs, stream: true, max_tokens: 2048 }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (obj) => { const t = obj?.choices?.[0]?.delta?.content; if (t) o.onText(t); });
}

async function askGemini(o: AskOpts) {
  const contents = o.messages.map((m) => {
    const parts: unknown[] = [];
    const img = imageOf(m.content);
    if (img) parts.push({ inline_data: { mime_type: img.media_type, data: img.data } });
    parts.push({ text: textOf(m.content) });
    return { role: m.role === "assistant" ? "model" : "user", parts };
  });
  const body: Record<string, unknown> = { contents, generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 0 } } };
  if (o.system) body.systemInstruction = { parts: [{ text: o.system }] };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${o.model || "gemini-2.5-flash"}:streamGenerateContent?alt=sse`;
  const res = await fetchT(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": o.apiKey }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (obj) => {
    const t = obj?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text).filter(Boolean).join("");
    if (t) o.onText(t);
  });
}

async function askAnthropic(o: AskOpts) {
  const res = await fetchT("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": o.apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: o.model || "claude-sonnet-5-5", max_tokens: 4096, system: o.system, messages: o.messages, stream: true }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (obj) => { if (obj?.type === "content_block_delta" && obj.delta?.text) o.onText(obj.delta.text); });
}

function runProvider(provider: string, o: AskOpts) {
  if (provider === "gemini") return askGemini(o);
  if (provider === "anthropic") return askAnthropic(o);
  if (provider === "deepseek") return askOpenAICompat("https://api.deepseek.com/chat/completions", { ...o, model: o.model || "deepseek-chat" });
  return askOpenAICompat("https://api.groq.com/openai/v1/chat/completions", { ...o, model: o.model || "openai/gpt-oss-120b" });
}

const isTransient = (e: unknown) => /\b(429|500|502|503|529|overloaded|high demand|rate limit)\b/i.test(String((e as Error)?.message || e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function validMessages(x: unknown): x is Msg[] {
  return Array.isArray(x) && x.length > 0 && x.length <= MAX_MESSAGES &&
    x.every((m) => m && (m.role === "user" || m.role === "assistant") && (typeof m.content === "string" || Array.isArray(m.content)));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const gate = await requireActivePlan(req);
  if (gate instanceof Response) return gate;

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: "Request too large." }, 413);
  let body: { system?: unknown; messages?: unknown };
  try { body = JSON.parse(raw); } catch { return json({ error: "Bad JSON." }, 400); }
  const system = typeof body.system === "string" ? body.system.slice(0, MAX_SYSTEM_CHARS) : "";
  if (!validMessages(body.messages)) return json({ error: "Bad messages." }, 400);
  const messages = body.messages;

  // Build the list of providers to try, best first. If one is rate-limited, down or out of
  // credit, the next one answers instead, so the user never sees a failure mid-interview.
  //   text:    PROVIDER, then deepseek, groq, gemini, anthropic
  //   screens: gemini, then anthropic (only providers that can see images)
  const primary = (env("PROVIDER") || "groq").toLowerCase();
  const hasImage = messages.some((m) => imageOf(m.content));
  const wanted = hasImage ? ["gemini", "anthropic"] : [primary, "deepseek", "groq", "gemini", "anthropic"];
  const chain = [...new Set(wanted)].filter((p) => KEYS[p] && !(hasImage && TEXT_ONLY.has(p)));
  if (!chain.length) {
    return json({ error: hasImage ? "Screen reading is not available right now." : "AI service is not configured." }, 503);
  }
  // MODEL (optional override) only applies to the main provider on plain text questions.
  const modelFor = (p: string) => (p === primary && !hasImage ? env("MODEL") : p === "anthropic" && primary !== "anthropic" ? "claude-haiku-5-5" : "");

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
      let emitted = false;
      let lastErr: unknown;
      for (const provider of chain) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await runProvider(provider, { apiKey: KEYS[provider], model: modelFor(provider), system, messages, onText: (t) => { emitted = true; send({ t }); } });
            send({ done: true });
            controller.close();
            return;
          } catch (e) {
            lastErr = e;
            console.error(`ask: ${provider} failed (attempt ${attempt + 1}):`, String((e as Error)?.message || e).slice(0, 300));
            if (emitted) break;                   // already streamed part of an answer: can't switch silently
            if (!isTransient(e)) break;           // bad key / no credit: go straight to the next provider
            await sleep(500);
          }
        }
        if (emitted) break;
      }
      send({ error: emitted ? "The answer was cut off. Try again." : isTransient(lastErr) ? "The AI is busy right now. Try again in a moment." : "The AI request failed. Try again." });
      controller.close();
    },
  });

  return new Response(stream, { headers: { ...cors, "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } });
});
