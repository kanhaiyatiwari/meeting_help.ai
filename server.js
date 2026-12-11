// Tiny LAN control server for the phone remote.
// Phone (same Wi-Fi) opens http://<desktop-ip>:<port>/?t=<token>
// - GET /            -> phone control page
// - GET /events?t=.. -> Server-Sent Events: status + answer stream to phone
// - POST /cmd?t=..   -> commands from phone -> desktop (via onCmd callback)
// No external deps; uses Node's built-in http.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function lanIP() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const i of ifaces[name]) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return '127.0.0.1';
}

// Persist the pairing token so the phone URL stays the same across restarts.
// dataDir: a writable folder (the installed app's own folder is read-only).
function stableToken(dataDir) {
  const file = path.join(dataDir || __dirname, '.pairing');
  try { const t = fs.readFileSync(file, 'utf8').trim(); if (t) return t; } catch {}
  const t = crypto.randomBytes(4).toString('hex');
  try { fs.writeFileSync(file, t); } catch {}
  return t;
}

function start({ port = 17321, onCmd, dataDir }) {
  const token = stableToken(dataDir); // same token every launch → bookmark the URL once
  const clients = new Set();
  const page = fs.readFileSync(path.join(__dirname, 'phone.html'), 'utf8');
  let state = { listening: false, question: '', answer: '' }; // current snapshot

  const ok = (req) => {
    const u = new URL(req.url, 'http://x');
    return u.searchParams.get('t') === token;
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');

    if (u.pathname === '/' ) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page);
    }

    if (u.pathname === '/events') {
      if (!ok(req)) { res.writeHead(403); return res.end('bad token'); }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      res.write('\n');
      clients.add(res);
      // Send current state immediately so a freshly opened phone is in sync.
      try { res.write(`data: ${JSON.stringify(state)}\n\n`); } catch {}
      req.on('close', () => clients.delete(res));
      return;
    }

    if (u.pathname === '/cmd' && req.method === 'POST') {
      if (!ok(req)) { res.writeHead(403); return res.end('bad token'); }
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        try { onCmd(JSON.parse(body || '{}')); } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }

    res.writeHead(404); res.end('not found');
  });

  server.on('error', (e) => { try { console.error('control server error:', e && e.message); } catch {} });
  server.listen(port, '0.0.0.0');

  function broadcast(obj) {
    // Keep a merged snapshot so new clients can be caught up on connect.
    for (const k of Object.keys(obj)) if (obj[k] !== undefined) state[k] = obj[k];
    const line = `data: ${JSON.stringify(obj)}\n\n`;
    for (const c of clients) { try { c.write(line); } catch {} }
  }

  const host = os.hostname();
  return {
    token, ip: lanIP(), port, broadcast,
    url: `http://${lanIP()}:${port}/?t=${token}`,
    hostUrl: `http://${host}:${port}/?t=${token}`,
  };
}

module.exports = { start };
