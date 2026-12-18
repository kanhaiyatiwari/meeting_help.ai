// Interview history and the "About you" summary, kept on this computer only.
// One file per account, so people sharing a PC never see each other's interviews.
const fs = require('fs');
const path = require('path');

const MAX_SESSIONS = 200;
const MAX_ITEMS = 200; // questions per interview
let dir = null;
let uid = null;
let data = null;
let writing = Promise.resolve();

function init(userDataDir) { dir = userDataDir; }

function file() { return path.join(dir, 'history-' + String(uid || 'local').replace(/[^a-z0-9-]/gi, '') + '.json'); }

function load(userId) {
  if (data && userId === uid) return data;
  uid = userId;
  try { data = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { data = {}; }
  if (!Array.isArray(data.sessions)) data.sessions = [];
  if (!data.profile) data.profile = { text: '', on: true };
  return data;
}

// Written in the background (never in the way of an answer), via a temp file so a crash
// cannot leave a half-written history.
function save() {
  const target = file();
  const text = JSON.stringify(data);
  writing = writing.then(async () => {
    await fs.promises.writeFile(target + '.tmp', text);
    await fs.promises.rename(target + '.tmp', target);
  }).catch((e) => console.error('history save failed:', e.message));
}

const find = (id) => data.sessions.find((s) => s.id === id);

function add(userId, { sessionId, q, a }) {
  load(userId);
  if (!sessionId || !q || !a) return;
  let s = find(String(sessionId));
  if (!s) {
    s = { id: String(sessionId), started: Date.now(), items: [], summarised: 0 };
    data.sessions.unshift(s);
    data.sessions.length = Math.min(data.sessions.length, MAX_SESSIONS);
  }
  if (s.items.length >= MAX_ITEMS) return;
  s.items.push({ q: String(q).slice(0, 2000), a: String(a).slice(0, 20000), at: Date.now() });
  save();
}

function list(userId) {
  return load(userId).sessions.map((s) => ({ id: s.id, started: s.started, count: s.items.length, title: s.items[0] ? s.items[0].q.slice(0, 90) : '' }));
}
function get(userId, id) { load(userId); return find(id) || null; }
function remove(userId, id) { load(userId); data.sessions = data.sessions.filter((s) => s.id !== id); save(); }
// "Delete all" also forgets the summary that was built from those interviews.
function clear(userId) { load(userId); data.sessions = []; data.profile = { text: '', on: data.profile.on }; save(); }

function getProfile(userId) { return load(userId).profile; }
function setProfile(userId, p) {
  load(userId);
  data.profile = { text: String(p.text || '').slice(0, 400), on: p.on !== false };
  save();
}

// The newest interview not yet reflected in the summary (at least 3 questions).
function pending(userId) {
  const s = load(userId).sessions.find((x) => x.items.length >= 3 && x.items.length > (x.summarised || 0));
  if (!s) return null;
  return { id: s.id, count: s.items.length, questions: s.items.slice(-30).map((i) => i.q.slice(0, 150)) };
}
function summarised(userId, id, count) { load(userId); const s = find(id); if (s) { s.summarised = count; save(); } }

module.exports = { init, add, list, get, remove, clear, getProfile, setProfile, pending, summarised };
