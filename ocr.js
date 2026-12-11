// Windows built-in OCR (Windows.Media.Ocr): free, offline, nothing uploaded.
// Used as a last-resort fallback when no AI can "see" the screenshot: the screen is turned
// into text here, and that text goes to the normal text AI.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PS = String.raw`
param([string]$Image)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`" + String.raw`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Image)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { [Console]::Out.Write('{"error":"no-language"}'); exit 0 }
$res = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
$lines = @()
foreach ($l in $res.Lines) {
  $ws = @($l.Words)
  if ($ws.Count -eq 0) { continue }
  $x = ($ws | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
  $r = ($ws | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
  $y = ($ws | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
  $b = ($ws | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
  $lines += [pscustomobject]@{ t = $l.Text; x = [double]$x; w = [double]($r - $x); y = [double]$y; h = [double]($b - $y) }
}
[Console]::Out.Write((ConvertTo-Json -InputObject @{ lines = @($lines) } -Compress -Depth 4))
`;

let scriptPath = null;
function ensureScript() {
  if (scriptPath && fs.existsSync(scriptPath)) return scriptPath;
  scriptPath = path.join(os.tmpdir(), 'talkbini-ocr.ps1');
  fs.writeFileSync(scriptPath, '﻿' + PS, 'utf8'); // BOM so Windows PowerShell reads it as UTF-8
  return scriptPath;
}

// Rebuild line breaks and code indentation from each piece's position on screen.
// Pieces stay in the OCR's own reading order (so side-by-side columns do not get mixed);
// only neighbours on the same row with a small gap are joined (the OCR sometimes splits one row).
function layout(pieces) {
  const widths = pieces.filter((l) => l.t.length >= 6 && l.w > 0).map((l) => l.w / l.t.length).sort((a, b) => a - b);
  const charW = widths.length ? widths[Math.floor(widths.length / 2)] : 8;

  const rows = [];
  for (const p of pieces) {
    const prev = rows[rows.length - 1];
    const last = prev && prev.items[prev.items.length - 1];
    const sameRow = last && Math.abs((last.y + last.h / 2) - (p.y + p.h / 2)) < Math.min(last.h, p.h) * 0.45;
    const gap = last ? p.x - (last.x + last.w) : 0;
    if (sameRow && gap > -3 && gap < charW * 6) prev.items.push(p);
    else rows.push({ items: [p], y: p.y, h: p.h, x: p.x });
  }

  // Blocks of nearby lines (one column / one editor); indentation is measured inside a block.
  const blocks = [];
  for (const r of rows) {
    const b = blocks[blocks.length - 1];
    const lastRow = b && b.rows[b.rows.length - 1];
    const sameBlock = lastRow && r.y >= lastRow.y - lastRow.h && Math.abs(r.x - lastRow.x) < charW * 40;
    if (sameBlock) { b.rows.push(r); b.minX = Math.min(b.minX, r.x); } else blocks.push({ rows: [r], minX: r.x });
  }

  const out = [];
  for (const b of blocks) {
    for (const r of b.rows) {
      let line = ' '.repeat(Math.max(0, Math.min(40, Math.round((r.x - b.minX) / charW))));
      let cursor = r.items[0].x;
      r.items.forEach((it, i) => {
        const gap = Math.round((it.x - cursor) / charW);
        line += (i ? ' '.repeat(Math.max(1, Math.min(12, gap))) : '') + it.t;
        cursor = it.x + it.w;
      });
      out.push(line);
    }
    out.push('');
  }
  return out.join('\n').trim();
}

/** pngBuffer: PNG bytes. Resolves { ok, text } or { ok:false, error }. */
function recognize(pngBuffer, timeoutMs = 20000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'OCR is only available on Windows.' });
    let script, img;
    try {
      script = ensureScript();
      img = path.join(os.tmpdir(), 'talkbini-ocr-' + Date.now() + '.png');
      fs.writeFileSync(img, pngBuffer);
    } catch (e) { return resolve({ ok: false, error: String(e.message || e) }); }
    const done = (r) => { try { fs.unlinkSync(img); } catch {} resolve(r); };
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Image', img], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { ps.kill(); } catch {} done({ ok: false, error: 'OCR took too long.' }); }, timeoutMs);
    ps.stdout.on('data', (d) => { out += d; });
    ps.stderr.on('data', (d) => { err += d; });
    ps.on('error', (e) => { clearTimeout(timer); done({ ok: false, error: String(e.message || e) }); });
    ps.on('close', () => {
      clearTimeout(timer);
      try {
        // Icons on screen come back as control characters (e.g. a bell), which break JSON: drop them.
        const j = JSON.parse(out.replace(/[\u0000-\u001F\u007F]/g, ' ').trim());
        if (j.error === 'no-language') return done({ ok: false, error: 'Windows has no OCR language installed.' });
        const lines = (j.lines || []).filter((l) => l && l.t && l.t.trim());
        if (!lines.length) return done({ ok: false, error: 'No text found on screen.' });
        done({ ok: true, text: layout(lines) });
      } catch { done({ ok: false, error: 'OCR failed. ' + (String(err).slice(0, 160) || 'Unreadable result.') }); }
    });
  });
}

module.exports = { recognize };
