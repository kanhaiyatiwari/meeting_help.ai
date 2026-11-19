// Multi-provider streaming LLM layer.
// Each function calls onText(textChunk) as tokens stream in.
// messages: Anthropic-style [{role, content: string | [{type:'text'|'image', ...}]}]

const Anthropic = require('@anthropic-ai/sdk');

// fetch with a hard timeout so a hung request fails instead of spinning forever.
async function fetchT(url, opts, ms = 25000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  catch (e) { if (e.name === 'AbortError') throw new Error('timeout: model took too long (try again)'); throw e; }
  finally { clearTimeout(t); }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}
function imageOf(content) {
  if (typeof content === 'string') return null;
  const img = content.find(b => b.type === 'image');
  return img ? img.source : null; // { type:'base64', media_type, data }
}

// ---- Anthropic ----
async function askAnthropic({ apiKey, model, system, messages, onText }) {
  const client = new Anthropic({ apiKey });
  const stream = client.messages.stream({ model: model || 'claude-sonnet-5-5', max_tokens: 4096, system, messages });
  stream.on('text', onText);
  await stream.finalMessage();
}

// ---- Gemini (REST, SSE) ----
async function askGemini({ apiKey, model, system, messages, onText }) {
  const m = model || 'gemini-2.5-flash';
  const contents = messages.map(msg => {
    const parts = [];
    const img = imageOf(msg.content);
    if (img) parts.push({ inline_data: { mime_type: img.media_type, data: img.data } });
    parts.push({ text: textOf(msg.content) });
    return { role: msg.role === 'assistant' ? 'model' : 'user', parts };
  });
  const body = { contents, generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 0 } } };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:streamGenerateContent?alt=sse&key=${apiKey}`;
  const res = await fetchT(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (obj) => {
    const t = obj?.candidates?.[0]?.content?.parts?.map(p => p.text).filter(Boolean).join('');
    if (t) onText(t);
  });
}

// ---- OpenAI-compatible (DeepSeek, Groq). No vision. ----
async function askOpenAICompat({ baseUrl, apiKey, model, system, messages, onText }) {
  const msgs = [];
  if (system) msgs.push({ role: 'system', content: system });
  for (const msg of messages) msgs.push({ role: msg.role, content: textOf(msg.content) });
  const res = await fetchT(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: msgs, stream: true, max_tokens: 2048 }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (obj) => {
    const t = obj?.choices?.[0]?.delta?.content;
    if (t) onText(t);
  });
}
const askDeepSeek = (o) => askOpenAICompat({ ...o, baseUrl: 'https://api.deepseek.com/chat/completions', model: o.model || 'deepseek-chat' });
const askGroq = (o) => askOpenAICompat({ ...o, baseUrl: 'https://api.groq.com/openai/v1/chat/completions', model: o.model || 'openai/gpt-oss-120b' });

// Parse a Server-Sent-Events stream, calling cb(parsedJson) per data line.
async function readSSE(res, cb) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('data:')) continue;
      const payload = s.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try { cb(JSON.parse(payload)); } catch {}
    }
  }
}

function isTransient(err) {
  const s = String(err && err.message || err);
  return /\b(429|500|502|503|529|overloaded|high demand|rate limit)\b/i.test(s);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function ask(provider, opts) {
  const fn = provider === 'gemini' ? askGemini
    : provider === 'deepseek' ? askDeepSeek
    : provider === 'groq' ? askGroq
    : askAnthropic;
  let lastErr;
  let emitted = false;
  // Wrap onText so we know if any text already streamed (don't retry mid-answer).
  const wrapped = { ...opts, onText: (t) => { emitted = true; opts.onText(t); } };
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await fn(wrapped); }
    catch (err) {
      lastErr = err;
      if (emitted || !isTransient(err)) throw err;
      await sleep(600 * (attempt + 1));
    }
  }
  throw lastErr;
}

module.exports = { ask };
