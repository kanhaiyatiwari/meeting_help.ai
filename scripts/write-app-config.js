// Writes app-config.json — the PUBLIC settings baked into the installer.
// Reads SUPABASE_URL and SUPABASE_ANON_KEY from .env and refuses anything secret.
// Run automatically by `npm run dist`.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const env = {};
try {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2];
  }
} catch {}

const url = env.SUPABASE_URL || process.env.SUPABASE_URL;
const key = env.SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const fail = (msg) => { console.error('✗ write-app-config: ' + msg); process.exit(1); };

if (!url || !/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url)) fail('SUPABASE_URL missing or not https://<ref>.supabase.co');
if (!key) fail('SUPABASE_ANON_KEY missing');

// Safety: only a PUBLIC key may ever be shipped inside the app.
if (/^sb_secret_/.test(key)) fail('SUPABASE_ANON_KEY is a SECRET key. Use the anon/publishable key.');
if (!/^sb_publishable_/.test(key)) {
  let role = null;
  try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role; } catch {}
  if (role !== 'anon') fail(`SUPABASE_ANON_KEY must be the "anon" key (found role: ${role}). Never ship service_role.`);
}

fs.writeFileSync(path.join(root, 'app-config.json'), JSON.stringify({ SUPABASE_URL: url.replace(/\/$/, ''), SUPABASE_ANON_KEY: key }, null, 2));
console.log('✓ app-config.json written (public Supabase URL + anon key only)');
