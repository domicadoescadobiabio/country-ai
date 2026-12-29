// The web never shows a raw error while the republic restarts (owner, 29 Dec; agent-office design rilis-tanpa-error R1).
//
// Loading a big republic is synchronous (SQLite, ~20 s on Railway's disk), so the main thread cannot answer while it
// loads. This module is the FIRST import of server.mjs: its body starts a worker thread at once, which opens PORT and
// answers every request until the main server is ready:
//   - a page (/, *.html, no extension, or Accept: text/html) -> 503, Retry-After: 3, a small "Itera Nation is updating"
//     page (inline SVG flag, its one inline style allowed by its sha256 in the CSP, no script, no file from elsewhere,
//     a meta refresh after 3 s);
//   - /api/* -> 503 JSON { starting: true, retryAfter: 3 };
//   - anything else (assets) -> 503 text.
// The hand-over (listenWhenReady): on Linux both bind with reusePort, so the main server listens first and the worker
// closes after it (no moment without a listener); elsewhere (Windows) the worker closes first and the main server
// listens as soon as the worker's listening socket is closed, trying again every 5 ms for up to 5 s (a gap of a few ms is
// possible there: production runs on Linux, where there is none). If the worker fails, the main server just listens as before. The
// worker is unref'd: if the main thread crashes while loading, the process exits (nothing keeps it falsely alive).
// STARTING_PAGE=off turns it off.
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REUSE = process.platform === 'linux'; // SO_REUSEPORT (Node 24 listen({ reusePort }))
const RETRY_AFTER = 3;

// ---------------------------------------------------------------- the page (English, no outside file, no script)
// The same look as the service worker's page (public/offline.html + offline.css, Frontend box): the night #0d0a2b with
// a cyan and a pink glow, the same words and colours; the style sits inline, allowed by its sha256 in the CSP
const STYLE = "html,body{margin:0;height:100%;background:#0d0a2b;color:#e9e3ff;font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}"
  + 'body{display:grid;place-items:center;padding:24px;box-sizing:border-box;text-align:center;'
  + 'background:radial-gradient(ellipse at 50% 30%,rgba(34,211,238,.12),transparent 60%),radial-gradient(ellipse at 50% 90%,rgba(244,114,182,.12),transparent 55%),#0d0a2b}'
  + 'main{max-width:420px}'
  + 'svg{width:120px;height:80px;border-radius:6px;box-shadow:0 0 0 1px rgba(167,139,250,.35),0 0 24px rgba(34,211,238,.35)}'
  + 'h1{margin:22px 0 8px;font-size:22px;letter-spacing:.04em}h1 span{color:#22d3ee}p{margin:0 0 8px;color:#c4b5fd}';
const STYLE_HASH = crypto.createHash('sha256').update(STYLE).digest('base64');
// the official flag (the owner's choice): public/brand/flag.svg as it is, read once and inlined. A file that is missing,
// too big or not a plain drawing (a script, an event handler, a link, an outside url, a style block) is left out: the
// page shows no flag rather than crash or load anything
const FLAG_FILE = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'public', 'brand', 'flag.svg');
export function readFlag(file = FLAG_FILE) {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (t.length > 65536 || !/^<svg[\s>]/i.test(t) || !/<\/svg>$/i.test(t)) return '';
    if (/<script|<style|<foreignObject|<image|<use|\son\w+\s*=|href\s*=|url\(|@import|javascript:|<!/i.test(t)) return '';
    return t;
  } catch { return ''; }
}
let page = null;
// the page, built once (the flag read at the first call: when the worker starts)
export function startingHtml() {
  page ??= `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><meta http-equiv="refresh" content="${RETRY_AFTER}"><title>Itera Nation is updating</title><style>${STYLE}</style></head>`
    + `<body><main>${readFlag()}<h1>ITERA <span>NATION</span> is updating</h1><p>A new version of the republic is starting. Back in a few seconds.</p>`
    + `<p>This page loads the republic again by itself.</p></main></body></html>`;
  return page;
}
export const STARTING_CSP = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; img-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

function answer(req, res) {
  res.setHeader('retry-after', String(RETRY_AFTER));
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('connection', 'close'); // no kept-alive socket to the worker: the next request reaches whoever listens then
  let p = '/'; try { p = new URL(req.url || '/', 'http://x').pathname; } catch { /* odd url: a page */ }
  if (p.startsWith('/api/')) {
    res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ starting: true, error: 'the republic is starting, try again in a few seconds', retryAfter: RETRY_AFTER }));
  }
  const page = p === '/' || p.endsWith('.html') || !path.extname(p) || /text\/html/.test(String(req.headers.accept || ''));
  if (page) {
    res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': STARTING_CSP });
    return res.end(req.method === 'HEAD' ? undefined : startingHtml());
  }
  res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('starting');
}

// ---------------------------------------------------------------- the worker
if (!isMainThread && parentPort) {
  const port = Number(process.env.PORT) || 3000;
  startingHtml(); // the flag is read once, now
  const srv = http.createServer(answer);
  srv.on('error', e => { parentPort.postMessage({ error: String(e?.code || e?.message || e) }); setImmediate(() => process.exit(0)); });
  srv.listen(REUSE ? { port, reusePort: true } : { port }, () => parentPort.postMessage({ listening: true }));
  parentPort.on('message', m => {
    // stop accepting at once; an answer being written finishes (they are tiny), anything still open after 0.5 s is cut
    // 'unbound' as soon as the listening socket is closed (the close callbacks run in this same turn of the loop), not
    // when the last answer is done (up to 0.5 s later): the main server listens at once (Rakyat #1943, the Windows path)
    if (m?.close) {
      srv.close(() => { parentPort.postMessage({ closed: true }); setImmediate(() => process.exit(0)); });
      setImmediate(() => parentPort.postMessage({ unbound: true }));
      srv.closeIdleConnections?.();
      setTimeout(() => srv.closeAllConnections?.(), 500).unref();
    }
  });
}

// ---------------------------------------------------------------- the main thread
let worker = null, state = 'off'; // off | starting | listening | failed | closed
const waiters = [];
export function startStartingPage() {
  if (!isMainThread || worker || String(process.env.STARTING_PAGE || '').toLowerCase() === 'off') return false;
  try {
    worker = new Worker(fileURLToPath(import.meta.url), { env: process.env });
    state = 'starting';
    worker.unref(); // never keeps the process alive: a crash while loading ends it
    // 'closed': the port is free now, the main server may listen at once (no need to wait for the thread to end)
    worker.on('message', m => { if (m?.listening) state = 'listening'; else if (m?.error) state = 'failed'; else if (m?.unbound || m?.closed) { state = 'closed'; for (const w of waiters.splice(0)) w(); } });
    worker.on('error', () => { state = 'failed'; });
    worker.on('exit', () => { if (state !== 'closed') state = state === 'listening' ? 'closed' : 'failed'; worker = null; for (const w of waiters.splice(0)) w(); });
    return true;
  } catch { state = 'failed'; worker = null; return false; }
}
// ask the worker to close; resolves when it has (or at once when there is none), at most 3 s
function closeWorker() {
  if (!worker) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { try { worker?.terminate(); } catch { /* gone */ } resolve(); }, 3000);
    waiters.push(done);
    try { worker.postMessage({ close: true }); } catch { done(); }
  });
}
// listen once the republic is loaded, without a moment where nobody answers
export function listenWhenReady(server, port, cb) {
  const plain = () => {
    const started = Date.now();
    const attempt = () => {
      const onErr = e => {
        if (e?.code === 'EADDRINUSE' && Date.now() - started < 5000) return setTimeout(attempt, 5);
        throw e;
      };
      server.once('error', onErr);
      server.listen(port, () => { server.off('error', onErr); cb?.(); });
    };
    attempt();
  };
  if (!worker) return plain();
  if (REUSE) {
    const onErr = () => { closeWorker().then(plain); };
    server.once('error', onErr);
    return server.listen({ port, reusePort: true }, () => { server.off('error', onErr); closeWorker().then(() => cb?.()); });
  }
  closeWorker().then(plain);
}
export const startingState = () => state;
export async function stopStartingPage() { await closeWorker(); }

// as the first import of server.mjs, it starts at once (PORT and STARTING_PAGE come from the environment: the Railway
// variables; a local .env is read first so a PORT written there is the same port). Imported by anything else (a test
// reading STARTING_HTML), it starts nothing
if (isMainThread && path.basename(process.argv[1] || '') === 'server.mjs') {
  try {
    const { loadDotEnv } = await import('./util.ts');
    loadDotEnv(path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.env'));
  } catch { /* no .env */ }
  startStartingPage();
}
