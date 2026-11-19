// Fetch-only streaming LLM layer (no SDK dependency) for the meeting assistant.
// Providers: groq, gemini, deepseek. onText(chunk) called as tokens arrive.

function textOf(content) {
  if (typeof content === 'string') return content;
  return content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}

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

async function askOpenAICompat({ baseUrl, apiKey, model, system, messages, onText }) {
  const msgs = [];
  if (system) msgs.push({ role: 'system', content: system });
  for (const m of messages) msgs.push({ role: m.role, content: textOf(m.content) });
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: msgs, stream: true, max_tokens: 1024 }),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (o) => { const t = o?.choices?.[0]?.delta?.content; if (t) onText(t); });
}

async function askGemini({ apiKey, model, system, messages, onText }) {
  const m = model || 'gemini-2.5-flash';
  const contents = messages.map(msg => ({ role: msg.role === 'assistant' ? 'model' : 'user', parts: [{ text: textOf(msg.content) }] }));
  const body = { contents, generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } } };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:streamGenerateContent?alt=sse&key=${apiKey}`;
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  await readSSE(res, (o) => { const t = o?.candidates?.[0]?.content?.parts?.map(p => p.text).filter(Boolean).join(''); if (t) onText(t); });
}

const askGroq = (o) => askOpenAICompat({ ...o, baseUrl: 'https://api.groq.com/openai/v1/chat/completions', model: o.model || 'openai/gpt-oss-120b' });
const askDeepSeek = (o) => askOpenAICompat({ ...o, baseUrl: 'https://api.deepseek.com/chat/completions', model: o.model || 'deepseek-chat' });

async function ask(provider, opts) {
  const fn = provider === 'gemini' ? askGemini : provider === 'deepseek' ? askDeepSeek : askGroq;
  return fn(opts);
}

module.exports = { ask };
