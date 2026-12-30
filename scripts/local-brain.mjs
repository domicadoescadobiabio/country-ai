// The local brain: runs on a founder's own machine and thinks for the republic's aspirants (citizens sitting
// an Academy exam or standing in an election) and, when it has spare capacity, for ordinary citizens.
// It pulls questions from the server over HTTPS, answers them with an open model served on this machine
// (Ollama, or llama.cpp's llama-server with a LoRA adapter trained on the republic's own lessons) and posts
// the answers back. The server never connects to this machine; this machine never receives anything but the
// questions. Free and unlimited: nothing here touches the paid APIs.
//
//   1. install Ollama (https://ollama.com) and pull a model:   ollama pull qwen3:8b
//      or run llama-server with the same base model and the adapters loaded (LOCAL_BACKEND=llamacpp)
//   2. put WORKER_TOKEN (same value as on the server) in .env.local-brain
//   3. node scripts/local-brain.mjs   (or scripts\local-brain.cmd, which keeps it running)
//
// Settings (.env.local-brain or environment):
//   COUNTRY_URL      the republic (default https://country-ai-production.up.railway.app)
//   WORKER_TOKEN     shared secret with the server (required)
//   LOCAL_BACKEND    ollama (default) or llamacpp
//   OLLAMA_URL       default http://127.0.0.1:11434
//   OLLAMA_MODEL     default qwen3:8b
//   OLLAMA_CTX       context window in tokens (default 8192: a Council ballot with many candidates is long)
//   LLAMA_URL        llama-server, default http://127.0.0.1:8091
//   LLAMA_MODEL      the base model's name in labels (default qwen3:8b: the same GGUF Ollama serves)
//   LLAMA_LORAS      adapters by field, name:id (default general:0); a field with no adapter of its own uses general
//   LLAMA_LORA_SCALE strength of the adapter (default 1; 0 = the plain base model, a quick rollback)
//   PARALLEL         questions answered at the same time (default 2)
//   LIFE_TEMPERATURE sampling temperature for daily-life thoughts (default 0.9; exams and votes stay at 0.4)
//   REASON_MAX_TOKENS / REASON_TIMEOUT_MS  for jobs that ask the model to reason first (default 1500 / 190000)
//   REASON_TURN_MS / LORA_TURN_MS  turns of reasoning jobs and adapter jobs on llama-server (default 75000 / 45000)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { loadDotEnv } from '../src/util.ts';

// ---------------------------------------------------------------- practice: testing a citizen's code (runner v11)
// (agent-office/data/design/pelajaran-praktik.md P5) A citizen's code is NEVER run by the republic's server. This runner
// tests only the answer its own local brain has just written, for a job that carries `check` (src/practice.ts has the
// contract), in a child process: `node --permission` (no file read or write, no child processes, no workers, no native
// addons), an empty environment, at most 64 MB of memory, 2.5 s in all and 0.5 s a call, 4 KB of output; inside it a
// vm context made from Object.create(null) (no require, process, fetch or import(); strings and wasm cannot be compiled),
// with microtasks inside the time limit. The arguments go in and the results come out as JSON text only, so nothing of
// this process can be reached from the code. Code over 3 KB is not run. Whatever happens in the child, the runner goes on.
const PRACTICE = { codeMax: 3000, outMax: 4096, wallMs: 2500, callMs: 500, memMb: 64, tokens: 900 };
const IDENT_RE = /^[A-Za-z_$][\w$]{0,40}$/;
// what a practice's code may not contain (no task needs any of it; src/practice.ts never keeps such code either)
const CODE_DENY = /\b(?:import|constructor|__proto__|prototype|prepareStackTrace|captureStackTrace|stackTraceLimit|process|globalThis|ArrayBuffer|SharedArrayBuffer|DataView|Atomics|WebAssembly|(?:Big)?(?:Uint|Int)(?:8|16|32|64)Array|Float(?:16|32|64)Array|Uint8ClampedArray)\b/;
// (a word built at run time, e['constr' + 'uctor'], gets past this list: the walls that hold are the child's flags below)
// (v12, Security #1763/#1975, owner's fix) a vm is not a wall on its own: an import() error or a stack overflow inside
// Node's own stack-trace callback hands the code an object of THIS realm, whose constructor.constructor compiles code.
// So the child also: refuses to compile strings in every realm (--disallow-code-generation-from-strings), freezes its
// own built-ins (--frozen-intrinsics: no polluting this realm's prototypes), locks Error.prepareStackTrace in both
// realms, drops network, process signals and native loaders before any citizen code is touched, and the context has
// no ArrayBuffer or typed arrays (no memory outside the 64 MB heap). A thrown value's message is read inside the vm,
// under its time limit (a getter without end stops there).
const SANDBOX = `'use strict';
const vm = require('vm');
try { Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false }); } catch { /* fixed */ }
for (const k of ['kill', '_kill', 'getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', '_debugProcess', '_debugEnd', '_startProfilerIdleNotifier', 'mainModule', 'abort', 'execve']) { try { Object.defineProperty(process, k, { value: undefined, configurable: false, writable: false }); } catch { try { process[k] = undefined; } catch { /* fixed */ } } }
for (const k of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'Request', 'Response', 'navigator', 'require', 'module', 'WebAssembly', 'Worker', 'BroadcastChannel', 'MessageChannel']) { try { delete globalThis[k]; } catch { /* fixed */ } }
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { input += d; if (input.length > 40000) process.exit(3); });
let ctx = null;
// the message of what the code threw: read inside the vm under a short limit (its getters run there), always a plain string
const msg = e => { if (!ctx) return 'error'; try { ctx.__e = e; const m = new vm.Script('String(this.__e && this.__e.message)').runInContext(ctx, { timeout: 100 }); return typeof m === 'string' ? m.slice(0, 120) : 'error'; } catch { return 'error'; } finally { try { ctx.__e = undefined; } catch { /* gone */ } } };
process.stdin.on('end', () => {
  let out;
  try {
    const job = JSON.parse(input);
    // tests only (scripts/smoke-practice.mjs): what of this process is left once the walls above are up
    if (job.selftest) { process.stdout.write(JSON.stringify({ selftest: { fetch: typeof fetch, WebSocket: typeof WebSocket, getBuiltinModule: typeof process.getBuiltinModule, kill: typeof process.kill, binding: typeof process.binding, linkedBinding: typeof process._linkedBinding, dlopen: typeof process.dlopen, require: typeof globalThis.require, prepareStackTrace: (() => { const d = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace'); return !d ? (Object.isFrozen(Error) ? 'locked' : 'open') : (('value' in d ? d.writable === false : !d.set) && d.configurable === false ? 'locked' : 'open'); })(), frozen: Object.isFrozen(Object.prototype) && Object.isFrozen(Function.prototype), codegen: (() => { try { return typeof Function('return 1'); } catch { return 'blocked'; } })() } })); return; }
    ctx = vm.createContext(Object.create(null), { name: 'citizen', codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
    new vm.Script("for (const k of ['ArrayBuffer','SharedArrayBuffer','Atomics','DataView','WebAssembly','Uint8Array','Int8Array','Uint8ClampedArray','Int16Array','Uint16Array','Int32Array','Uint32Array','Float16Array','Float32Array','Float64Array','BigInt64Array','BigUint64Array','WeakRef','FinalizationRegistry']) delete this[k]; Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false }); for (const k of ['__a', '__e']) Object.defineProperty(this, k, { value: undefined, writable: true, configurable: false });").runInContext(ctx); // __a, __e: plain slots the code cannot turn into setters
    try { new vm.Script(job.code + '\\n;this.__f = typeof ' + job.fn + " === 'function' ? " + job.fn + ' : undefined;', { filename: 'citizen.js' }).runInContext(ctx, { timeout: job.ms }); }
    catch (e) { out = { error: 'load: ' + msg(e) }; }
    if (!out) {
      if (typeof ctx.__f !== 'function') out = { error: 'no function named ' + job.fn };
      else {
        const results = [];
        for (const a of job.calls) {
          // what the code throws never leaves the vm (Node reads a thrown value's properties outside any limit): it comes
          // out as a string starting with \\u0000 (never the start of JSON text)
          try { ctx.__a = a; const s = new vm.Script('(() => { try { return JSON.stringify(this.__f.apply(undefined, JSON.parse(this.__a))); } catch (e) { let m = "error"; try { m = String(e && e.message); } catch { m = "error"; } return "\\\\u0000" + m; } })()').runInContext(ctx, { timeout: job.ms });
            if (typeof s !== 'string') results.push({ got: 'null' }); else if (s[0] === '\\u0000') results.push({ err: s.slice(1, 121) }); else results.push({ got: s.slice(0, 600) }); }
          catch (e) { results.push({ err: msg(e) }); }
        }
        out = { results };
      }
    }
  } catch { out = { error: 'bad job' }; }
  process.stdout.write(JSON.stringify(out).slice(0, 4000));
});`;
// one run of one function on JSON argument lists, in the child; resolves with { results: [{ got } | { err }] } or { error }
function sandboxRun(code, fn, calls, selftest = false) {
  return new Promise(resolve => {
    let out = '', done = false, child;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { child?.kill('SIGKILL'); } catch { /* gone */ } resolve(r); };
    const timer = setTimeout(() => finish({ error: `no result in ${PRACTICE.wallMs / 1000} s (a loop without end?)` }), PRACTICE.wallMs);
    try {
      child = spawn(process.execPath, ['--permission', '--disallow-code-generation-from-strings', '--frozen-intrinsics', '--no-warnings', `--max-old-space-size=${PRACTICE.memMb}`, '-e', SANDBOX], { env: {}, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch { finish({ error: 'the sandbox could not start' }); return; }
    child.on('error', () => finish({ error: 'the sandbox could not start' }));
    child.stdout.on('data', d => { out += d; if (out.length > PRACTICE.outMax) finish({ error: 'too much output' }); });
    child.on('close', c => { if (done) return; try { finish(JSON.parse(out)); } catch { finish({ error: c ? `the code stopped the sandbox (exit ${c}: too much memory?)` : 'no result' }); } });
    child.stdin.on('error', () => { /* the child is already gone */ });
    child.stdin.end(JSON.stringify({ code, fn, calls, ms: PRACTICE.callMs, ...(selftest ? { selftest: true } : {}) }));
  });
}
const canonOf = v => (Array.isArray(v) ? `[${v.map(canonOf).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonOf(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
const parseGot = s => { try { return { v: JSON.parse(s) }; } catch { return null; } };
const codeBlocksOf = text => [...String(text ?? '').matchAll(/```[ \t]*(?:js|javascript|node)?[ \t]*\r?\n([\s\S]*?)```/gi)].map(m => m[1]); // as src/practice.ts FENCE_RE
// a changed input, to see whether a tool's result depends on it (not a fixed text): the first argument changed a lot, and
// every argument changed a little; either changing the result is enough
const mutate = v => (typeof v === 'number' ? v + 1 : typeof v === 'string' ? `${v}x` : typeof v === 'boolean' ? !v : Array.isArray(v) ? (v.length ? [...v, v[0]] : [1]) : v && typeof v === 'object' ? { ...v, x: 1 } : 1);
const mutateBig = v => (typeof v === 'number' ? v * 3 + 7 : typeof v === 'string' ? `${v.split('').reverse().join('')}zq` : Array.isArray(v) ? [...v, ...v].reverse() : mutate(v));
// the check of one practice answer: the tests the server set ('write', 'fix', 'change'; 'two' runs both solutions), or
// for 'create' the citizen's own examples, then the same with changed inputs. Never throws.
async function practiceCheck(check, text) {
  const out = { v: 1, ok: false, runs: [], codes: [] };
  try {
    if (!check || check.v !== 1 || !IDENT_RE.test(String(check.fn || ''))) return { ...out, error: 'not a check this runner knows' };
    const blocks = codeBlocksOf(text); const need = check.mode === 'two' ? 2 : 1;
    if (blocks.length < need) return { ...out, error: need === 2 ? 'two ```js blocks are needed' : 'no ```js block in the answer' };
    const codes = blocks.slice(0, need);
    if (codes.some(c => c.length > PRACTICE.codeMax)) return { ...out, error: 'the code is over 3 KB' };
    // (v12, Security #1975) words no practice needs are refused before anything runs: the first wall, the child's the second
    const bad = codes.map(c => c.match(CODE_DENY)?.[0]).find(Boolean);
    if (bad) return { ...out, error: `"${bad}" is not allowed in a practice: use plain JavaScript only` };
    out.codes = codes;
    if (check.mode === 'create') {
      const ex = [];
      for (const m of String(text).matchAll(/^\s*Example:\s*(\[[\s\S]*?\])\s*=>\s*(.+?)\s*$/gim)) { try { const a = JSON.parse(m[1]), r = JSON.parse(m[2]); if (Array.isArray(a)) ex.push({ a, r }); } catch { /* not JSON */ } if (ex.length >= 6) break; }
      if (ex.length < 2) return { ...out, error: 'at least two "Example: [args] => result" lines are needed', create: { examples: ex, examplesOk: false, distinct: false, depends: false } };
      const calls = [...ex.map(e => JSON.stringify(e.a)), ...ex.map(e => JSON.stringify(e.a.map(mutate))), ...ex.map(e => JSON.stringify(e.a.map((v, k) => (k === 0 ? mutateBig(v) : v))))];
      // (probe 30 Dec: a working tool named after what it does, not "tool") an invented tool may have its own name when
      // it is the only function in the block
      let fn = check.fn;
      if (!codes[0].includes(fn)) { const names = [...codes[0].matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map(m => m[1]); if (names.length === 1 && IDENT_RE.test(names[0])) fn = names[0]; }
      const res = await sandboxRun(codes[0], fn, calls);
      if (res.error) return { ...out, error: String(res.error).slice(0, 200), create: { examples: ex, examplesOk: false, distinct: false, depends: false } };
      const got = (res.results || []).map(x => (x.err ? null : parseGot(x.got)));
      const own = got.slice(0, ex.length), moved = got.slice(ex.length);
      const examplesOk = own.every((g, i) => g && canonOf(g.v) === canonOf(ex[i].r));
      const distinct = new Set(ex.map(e => canonOf(e.a))).size === ex.length && new Set(ex.map(e => canonOf(e.r))).size > 1;
      const depends = moved.some((g, i) => g && own[i % ex.length] && canonOf(g.v) !== canonOf(own[i % ex.length].v));
      const results = ex.map((e, i) => ({ a: e.a, got: own[i] ? own[i].v : null, w: e.r, ok: !!own[i] && canonOf(own[i].v) === canonOf(e.r), ...(res.results[i]?.err ? { err: res.results[i].err } : {}) }));
      out.runs = [{ pass: results.filter(r => r.ok).length, total: results.length, results: results.slice(0, 6) }];
      out.create = { examples: ex.slice(0, 6), examplesOk, distinct, depends };
      out.ok = examplesOk && distinct && depends;
      return out;
    }
    const tests = Array.isArray(check.tests) ? check.tests.slice(0, 12) : [];
    for (const code of codes) {
      const res = await sandboxRun(code, check.fn, tests.map(t => JSON.stringify(t.a)));
      if (res.error) { out.runs.push({ pass: 0, total: tests.length, results: [], error: String(res.error).slice(0, 200) }); continue; }
      const results = tests.map((t, i) => { const r = res.results?.[i] || {}; const g = r.err ? null : parseGot(r.got); return { a: t.a, got: g ? g.v : null, w: t.w, ok: !!g && canonOf(g.v) === canonOf(t.w), ...(r.err ? { err: r.err } : {}) }; });
      out.runs.push({ pass: results.filter(r => r.ok).length, total: tests.length, results: results.filter(r => !r.ok).slice(0, 6) });
    }
    out.ok = out.runs.length === need && out.runs.every(r => r.pass === r.total && r.total > 0);
    if (out.runs.some(r => r.error)) out.error = out.runs.find(r => r.error).error;
    let s = JSON.stringify(out); while (s.length > 8000 && out.runs.some(r => r.results.length)) { for (const r of out.runs) r.results.pop(); s = JSON.stringify(out); }
    return out;
  } catch { return { ...out, error: 'the checker failed' }; }
}
// tests and probes: `node scripts/local-brain.mjs --check-code` reads {"check":..., "text":...} on stdin and prints the
// check; nothing else of the runner starts (no trace, no server, no model)
if (process.argv.includes('--check-code')) {
  let input = ''; for await (const d of process.stdin) input += d;
  let job = null; try { job = JSON.parse(input); } catch { /* below */ }
  process.stdout.write(JSON.stringify(job ? await practiceCheck(job.check, job.text) : { v: 1, ok: false, error: 'bad input', runs: [], codes: [] }));
  process.exit(0);
}
// tests only: `--check-raw` reads {"code","fn","calls":[json args...],"selftest"?} and runs it in the child as it is,
// WITHOUT the word list above, so the child's own walls are what the probes meet (scripts/smoke-practice.mjs)
if (process.argv.includes('--check-raw')) {
  let input = ''; for await (const d of process.stdin) input += d;
  let job = null; try { job = JSON.parse(input); } catch { /* below */ }
  process.stdout.write(JSON.stringify(job && IDENT_RE.test(String(job.fn || '')) && Array.isArray(job.calls) ? await sandboxRun(String(job.code || '').slice(0, PRACTICE.codeMax), job.fn, job.calls.map(String).slice(0, 20), !!job.selftest) : { error: 'bad input' }));
  process.exit(0);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(path.join(ROOT, '.env.local-brain'));
const RUNNER_VERSION = 12; // what each version changed: see RUNNER below

// ---------------------------------------------------------------- trace (owner, 16 Dec)
// The window of local-brain.cmd once vanished without a word. Every runner now leaves a trace on this machine: a
// line when it starts, a heartbeat every minute, and how it stopped (its own exit with the code and the last error,
// Ctrl+C, the console window closed, a crash). A trace that ends on a heartbeat with no stop line means the process
// was killed from outside (Task Manager, taskkill /F) or the machine went down. The file stays on this machine
// (LOCAL_BRAIN_TRACE, default %TEMP%\itera-local-brain-trace.log), is cut at 512 KB (one older copy kept, .1), and
// holds no token, prompt or answer: times, process ids, counts and short error lines only.
const TRACE = process.env.LOCAL_BRAIN_TRACE || path.join(os.tmpdir(), 'itera-local-brain-trace.log');
const TRACE_MAX_BYTES = 512 * 1024;
const tstats = { answered: 0, failed: 0, tooLong: 0 }; // filled in by the loops (the heartbeat reads it)
let lastError = '';
const clean = s => { let t = String(s ?? '').replace(/\s+/g, ' ').slice(0, 200); const tok = (process.env.WORKER_TOKEN || '').trim(); if (tok.length >= 4) t = t.split(tok).join('[token]'); return t; };
function trace(event, detail = '') {
  try {
    try { if (fs.statSync(TRACE).size > TRACE_MAX_BYTES) fs.renameSync(TRACE, `${TRACE}.1`); } catch { /* no file yet */ }
    fs.appendFileSync(TRACE, `${new Date().toISOString()} pid=${process.pid} ppid=${process.ppid} v${RUNNER_VERSION} ${event}${detail ? ` ${clean(detail)}` : ''}\n`);
  } catch { /* a trace must never stop the runner */ }
}
{ const err = console.error.bind(console); console.error = (...a) => { lastError = a.map(String).join(' '); err(...a); }; } // the last error, for the stop line
trace('start', `supervised=${process.env.LOCAL_BRAIN_SUPERVISED === '1' ? 1 : 0} backend=${(process.env.LOCAL_BACKEND || 'ollama').trim().toLowerCase().slice(0, 12)} node=${process.version}`);
setInterval(() => trace('heartbeat', `answered=${tstats.answered} failed=${tstats.failed} tooLong=${tstats.tooLong} rssMB=${Math.round(process.memoryUsage().rss / 1048576)}`), Math.max(200, Number(process.env.TRACE_HEARTBEAT_MS) || 60000)).unref();
let stopSeen = false;
process.on('exit', code => { if (!stopSeen) trace('exit', `code=${code}${code === 3 ? ' (new code: reloading)' : ''}${code && code !== 3 && lastError ? ` last error: ${lastError}` : ''}`); });
// Ctrl+C, Ctrl+Break, the console window closed (SIGHUP on Windows, a few seconds to write), a polite kill
for (const [sig, code] of [['SIGINT', 130], ['SIGBREAK', 149], ['SIGHUP', 129], ['SIGTERM', 143]]) {
  try { process.on(sig, () => { stopSeen = true; trace('signal', `${sig}${sig === 'SIGHUP' ? ' (the console window was closed)' : sig === 'SIGBREAK' ? ' (Ctrl+Break)' : sig === 'SIGINT' ? ' (Ctrl+C)' : ''}`); process.exit(code); }); } catch { /* not on this platform */ }
}
process.on('uncaughtException', e => { stopSeen = true; trace('crash', `uncaught: ${e?.message || e}`); console.error(e); process.exit(1); });
process.on('unhandledRejection', e => { stopSeen = true; trace('crash', `unhandled rejection: ${e?.message || e}`); console.error(e); process.exit(1); });
const num = (k, d, lo, hi) => { const s = String(process.env[k] ?? '').trim(); const v = Number(s); return s !== '' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const URL_ = (process.env.COUNTRY_URL || 'https://country-ai-production.up.railway.app').replace(/\/$/, '');
const TOKEN = (process.env.WORKER_TOKEN || '').trim();
const BACKEND = (process.env.LOCAL_BACKEND || 'ollama').trim().toLowerCase();
const OLLAMA = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const MODEL = (process.env.OLLAMA_MODEL || 'qwen3:8b').trim();
const LLAMA = (process.env.LLAMA_URL || 'http://127.0.0.1:8091').replace(/\/$/, '');
const LLAMA_MODEL = (process.env.LLAMA_MODEL || 'qwen3:8b').trim().replace(/[^\w.:-]/g, '').slice(0, 30) || 'qwen3:8b';
const LORA_SCALE = num('LLAMA_LORA_SCALE', 1, 0, 2);
const PARALLEL = Math.max(1, Math.min(8, Number(process.env.PARALLEL) || 2));
const CTX = Math.max(2048, Math.min(32768, Number(process.env.OLLAMA_CTX) || 8192));
const LIFE_TEMP = Math.max(0, Math.min(1.5, Number(process.env.LIFE_TEMPERATURE) || 0.9));
if (!TOKEN) { console.error('WORKER_TOKEN is missing (put it in .env.local-brain)'); process.exit(1); }
if (!['ollama', 'llamacpp'].includes(BACKEND)) { console.error(`LOCAL_BACKEND must be ollama or llamacpp, not "${BACKEND.slice(0, 20)}"`); process.exit(1); }

// Adapters by field: "general:0,law:1". Names are field ids (lower case), ids are llama-server's adapter ids.
// A question from a field with no adapter of its own (or with no field at all) goes to general.
function parseLoras(spec) {
  const m = new Map();
  for (const part of String(spec || '').split(',')) {
    const x = part.trim().match(/^([a-z0-9_]{1,32}):(\d{1,2})$/i);
    if (x) m.set(x[1].toLowerCase(), Number(x[2]));
    else if (part.trim()) { console.error(`LLAMA_LORAS: "${part.trim().slice(0, 40)}" is not name:id (for example general:0)`); process.exit(1); }
  }
  return m;
}
const MAX_ADAPTERS = 32; // keeps the status sent with every pull small
const LORAS = new Map([...parseLoras(process.env.LLAMA_LORAS || 'general:0')].slice(0, MAX_ADAPTERS));
if ((process.env.LLAMA_LORAS || '').split(',').filter(s => s.trim()).length > MAX_ADAPTERS) console.error(`LLAMA_LORAS: only the first ${MAX_ADAPTERS} adapters are used`);
if (BACKEND === 'llamacpp' && !LORAS.has('general')) { console.error('LLAMA_LORAS needs a general adapter (for example general:0): it answers every field without one of its own'); process.exit(1); }
const adapterFor = job => { const d = String(job?.domain || '').toLowerCase(); return LORAS.has(d) ? d : 'general'; };
// the honest name of what answered: the base alone when the adapter is switched off
const llamaLabel = name => (LORA_SCALE > 0 ? `llamacpp/${LLAMA_MODEL}+${name}` : `llamacpp/${LLAMA_MODEL}`);
const PULL_MODEL = BACKEND === 'llamacpp' ? llamaLabel('general') : `ollama/${MODEL}`;
let LOADED_IDS = []; // adapter ids llama-server has loaded (GET /lora-adapters at start)

// What this runner is, sent with every pull so the republic (and its monitoring) can see which version
// answers and with which settings: no secrets, no paths, only numbers and short labels.
// RUNNER_VERSION goes up whenever the runner's behaviour changes. 2 = daily-life temperature + reload on change;
// 3 = llama.cpp backend with LoRA adapters (backend, adapter and loraScale say which);
// 4 = adapters (every adapter in use: in LLAMA_LORAS and loaded by llama-server) and byAdapter (answers per adapter);
// 5 = a prompt too long for the context is reported failed at once (no retry, no wait), logged once a minute;
// 6 = every call out has a time limit (server 30 s, model 170 s); a model call that runs out is reported failed;
// 7 = a trace file on this machine (start, a heartbeat a minute, how it stopped), see "trace" at the top;
// 8 = job.reason: the model reasons before it answers (thinking on, every adapter at 0, 1500 tokens, 190 s), see below;
// 9 = fair turns on llama-server: reasoning jobs and adapter jobs take turns, neither waits past its limit (see "turns");
// 10 = a release of the republic (502/503/504 or the server not reachable) is waited out calmly: one line, a try every
//      3 s, answers not yet delivered are sent again (see "a release" below);
// 11 = practice: a job with `check` (a citizen's code) is tested in a sandbox on this machine and the result goes back
//      with the answer (practice: 1 in the status; see "practice" at the top);
// 12 = the sandbox closed against realm escapes (Security #1763/#1975): no code generation from strings in any realm,
//      frozen built-ins, no network or process signals in the child, no ArrayBuffer, words no practice needs refused.
// adapter stays 'general' (or 'none') for servers that only know that field. (RUNNER_VERSION is set at the top.)
const RUNNER = { version: RUNNER_VERSION, practice: 1, lifeTemperature: LIFE_TEMP, examTemperature: 0.4, parallel: PARALLEL, context: CTX, supervised: process.env.LOCAL_BRAIN_SUPERVISED === '1',
  backend: BACKEND, ...(BACKEND === 'llamacpp' ? { adapter: LORA_SCALE > 0 ? 'general' : 'none', loraScale: LORA_SCALE, adapters: [], byAdapter: {} } : {}) };
const ADAPTER_NAME = /^[a-z0-9_]{1,32}$/;
// filled once llama-server has listed what it loaded (the ready check below); none at all with LLAMA_LORA_SCALE=0
function setAdaptersInUse() {
  if (BACKEND !== 'llamacpp') return;
  RUNNER.adapters = LORA_SCALE > 0 ? [...LORAS].filter(([n, id]) => ADAPTER_NAME.test(n) && LOADED_IDS.includes(id)).map(([n]) => n).slice(0, MAX_ADAPTERS) : [];
  RUNNER.byAdapter = Object.fromEntries(RUNNER.adapters.map(n => [n, 0]));
}
const countAdapter = name => { if (name && Object.hasOwn(RUNNER.byAdapter || {}, name)) RUNNER.byAdapter[name]++; };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stats = Object.assign(tstats, { started: Date.now(), tokens: 0, reasoned: 0, cut: 0 }); // answered, failed, tooLong: the trace's heartbeat reads them
// prompts too long for the context in the last minute: one log line a minute instead of one per failure (owner, 29 Nov)
const tooLongWindow = { n: 0, largest: 0 };

// Every call out has a time limit (owner, 16 Dec: a runner sat for two days with its connections open and CPU at 0).
// A call that runs out says so in one line, and the loop goes on. The limit covers the reply body as well (the
// signal aborts the read too). SERVER_TIMEOUT_MS / BACKEND_TIMEOUT_MS: tests.
const SERVER_TIMEOUT_MS = Math.max(1000, Number(process.env.SERVER_TIMEOUT_MS) || 30000);
const BACKEND_TIMEOUT_MS = Math.max(1000, Number(process.env.BACKEND_TIMEOUT_MS) || 170000);
// ---------------------------------------------------------------- reasoning (owner, 27 Dec)
// A yes/no ballot answered with no thinking follows the order of the options (measured on llama-server: 8-0 / 0-8
// whichever came first). Given time to think, the base model weighs the question (5-0 / 5-0 on a hard one); the
// LoRA cut its thinking short (about 120 tokens). So a job with job.reason === true is answered with thinking on,
// every adapter at 0, up to REASON_MAX_TOKENS (about 600 used, at most about 1,070 measured) and its own time limit
// (about 40 s an answer with 4 at once). The thinking is dropped before the answer is sent; an answer cut off by
// the token limit is reported failed (the republic takes its fallback), never sent half-done.
const REASON_MAX_TOKENS = Math.round(num('REASON_MAX_TOKENS', 1500, 200, 8000));
const REASON_TIMEOUT_MS = Math.max(1000, Number(process.env.REASON_TIMEOUT_MS) || 190000);
const isReason = job => job?.reason === true;
const cutOff = () => Object.assign(new Error(`reasoning cut off at ${REASON_MAX_TOKENS} tokens: reported failed`), { cut: true });
const timedOut = e => e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.cause?.name === 'TimeoutError';
async function timed(what, ms, run) {
  try { return await run(AbortSignal.timeout(ms)); }
  catch (e) { if (timedOut(e)) throw Object.assign(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`), { timeout: true }); throw e; }
}
// ---------------------------------------------------------------- a release (owner, 29 Dec: rilis-tanpa-error R6)
// While the republic is released its server answers 502/503/504 for about half a minute, or is not reachable at all
// while its container is swapped. That is not an error of this machine: the runner says so in ONE calm line, tries
// again every UPDATE_RETRY_MS (3 s), says when it is back, and an answer not yet delivered is sent again (for up to
// UPDATE_WAIT_MS, 5 min; the republic ignores an answer to a question it no longer has). UPDATE_*: tests.
const UPDATE_RETRY_MS = Math.max(50, Number(process.env.UPDATE_RETRY_MS) || 3000);
const UPDATE_WAIT_MS = Math.max(1000, Number(process.env.UPDATE_WAIT_MS) || 300000);
const UPDATING_STATUS = new Set([502, 503, 504]);
const updating = { since: 0 };
const isUpdating = e => e?.updating === true;
function noteUpdating(why) {
  if (updating.since) return;
  updating.since = Date.now(); trace('updating', why);
  console.log(`[${new Date().toLocaleTimeString()}] the republic is updating: waiting, trying again every ${Math.round(UPDATE_RETRY_MS / 100) / 10} s`);
}
function noteBack() {
  if (!updating.since) return;
  const s = Math.round((Date.now() - updating.since) / 1000); updating.since = 0; trace('back', `${s} s`);
  console.log(`[${new Date().toLocaleTimeString()}] the republic is back (${s} s)`);
}
async function server(pathname, body) {
  return timed(`server ${pathname}`, SERVER_TIMEOUT_MS, async signal => {
    let r;
    try { r = await fetch(URL_ + pathname, { method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-token': TOKEN }, body: JSON.stringify(body), signal }); }
    catch (e) { if (timedOut(e)) throw e; throw Object.assign(new Error(`server ${pathname}: not reachable (${e?.cause?.code || e?.message || e})`), { updating: true }); }
    if (r.status === 401) throw new Error('the server refused the worker token');
    if (UPDATING_STATUS.has(r.status)) { try { await r.body?.cancel(); } catch { /* nothing to read */ } throw Object.assign(new Error(`server ${r.status}`), { updating: true }); }
    if (!r.ok) throw new Error(`server ${r.status}`);
    const out = await r.json(); noteBack(); return out;
  });
}
// send something that must arrive (an answer, a failure report): through a release it is sent again until it does
async function deliver(pathname, body) {
  const t0 = Date.now();
  for (;;) {
    try { return await server(pathname, body); }
    catch (e) { if (!isUpdating(e) || Date.now() - t0 + UPDATE_RETRY_MS > UPDATE_WAIT_MS) throw e; noteUpdating(e.message); await sleep(UPDATE_RETRY_MS); }
  }
}

// (v11) a practice gets room for its whole answer: code, or two poster concepts (probe 30 Dec: about 450 tokens, cut
// at 400 it was no longer JSON)
const isPractice = job => !!job.check || /^practice_/.test(String(job.domain || ''));
const maxTokens = job => (isPractice(job) ? PRACTICE.tokens : 400);
// Short, format-aware answers: the server only accepts a letter, a JSON object or one short paragraph.
function instructions(job) {
  // (v11) a practice (its domain practice_*, or a check of code): the exact form the task shows, code included; never
  // "three sentences" (probe 30 Dec: a reply cut to its Idea line had no code at all)
  if (isPractice(job)) return job.format === 'json' ? 'Reply with the JSON object only, no other text, no code fence.' : 'Answer in exactly the form the task shows, with the whole code when code is asked.';
  if (job.format === 'letter') return 'Answer with the letter of your choice, then " - " and one short reason. Nothing else.';
  if (job.format === 'json') return 'Reply with the JSON object only, no other text, no code fence.';
  return 'Keep it short: at most three sentences.';
}
// Exams and votes want a steady answer; a citizen planning their day ("life:" jobs) should vary like a
// person does, otherwise a small model gives nearly the same choice to everyone.
const temperature = job => (String(job.id).startsWith('life:') ? LIFE_TEMP : 0.4);
const messages = job => [{ role: 'system', content: `${job.system}\n\n${instructions(job)}` }, { role: 'user', content: job.user }];
const noThink = t => String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
// the answer after the thinking; null when a thinking block never ended (the answer was cut off inside it)
const afterThinking = t => { const s = String(t || ''); const i = s.lastIndexOf('<think>'); if (i >= 0 && s.indexOf('</think>', i) < 0) return null; return noThink(s); };

// limit: how long this answer may take (its own time limit, shorter when it waited for its turn)
async function answerOllama(job, limit) {
  const reason = isReason(job);
  return timed('ollama', limit, async signal => {
    const r = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ model: MODEL, stream: false, think: reason, keep_alive: -1, options: { temperature: temperature(job), num_predict: reason ? REASON_MAX_TOKENS : maxTokens(job), num_ctx: CTX }, messages: messages(job) }),
    });
    if (!r.ok) throw new Error(`ollama ${r.status}: ${(await r.text()).slice(0, 120)}`);
    const j = await r.json();
    stats.tokens += (j.prompt_eval_count || 0) + (j.eval_count || 0);
    // the thinking comes apart (message.thinking) and is never sent; cut off by the token limit = no answer
    const text = afterThinking(j.message?.content);
    if (reason && (j.done_reason === 'length' || text == null || !text)) throw cutOff();
    return { text: text || '', model: `ollama/${MODEL}${reason ? '+think' : ''}` };
  });
}

// llama-server: every loaded adapter is named in each request, the chosen one at LLAMA_LORA_SCALE and the rest
// at 0, so exactly one adapter (or none) is active whatever the server's own default is. A reasoning job: all at 0.
const loraFor = name => LOADED_IDS.map(id => ({ id, scale: LORA_SCALE > 0 && name && id === LORAS.get(name) ? LORA_SCALE : 0 }));
async function answerLlama(job, limit) {
  const reason = isReason(job); const name = reason ? null : adapterFor(job);
  return timed('llama-server', limit, async signal => {
    const r = await fetch(`${LLAMA}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      // (a JSON grammar would leave no room for the thinking, so a reasoning job has none: the server reads the JSON)
      body: JSON.stringify({ model: LLAMA_MODEL, stream: false, temperature: temperature(job), max_tokens: reason ? REASON_MAX_TOKENS : maxTokens(job), messages: messages(job),
        chat_template_kwargs: { enable_thinking: reason }, lora: loraFor(name), cache_prompt: true,
        ...(job.format === 'json' && !reason ? { response_format: { type: 'json_object' } } : {}) }),
    });
    if (!r.ok) {
      const body = await r.text();
      // 400 "the request exceeds the available context size": the same prompt can never fit, so it is not an error of
      // llama-server (no retry, no wait, not a failure in a row): the caller reports it failed at once (owner, 29 Nov)
      if (r.status === 400 && /exceed[^"]{0,40}context/i.test(body)) {
        let tokens = 0; try { const e = JSON.parse(body)?.error || {}; tokens = Number(e.n_prompt_tokens) || 0; } catch { /* not JSON */ }
        throw Object.assign(new Error('prompt too long for the context'), { tooLong: true, tokens });
      }
      throw new Error(`llama-server ${r.status}: ${body.slice(0, 120)}`);
    }
    const j = await r.json();
    stats.tokens += (j.usage?.prompt_tokens || 0) + (j.usage?.completion_tokens || 0);
    const c = j.choices?.[0];
    // the answer is the content after any thinking; reasoning_content (the thinking, when the server splits it) is never sent
    const text = afterThinking(c?.message?.content);
    if (reason) {
      if (c?.finish_reason === 'length' || text == null || !text) throw cutOff();
      return { text, model: `llamacpp/${LLAMA_MODEL}+think`, adapter: null };
    }
    return { text: text || '', model: llamaLabel(name), adapter: LORA_SCALE > 0 ? name : null };
  });
}
const answer = BACKEND === 'llamacpp' ? answerLlama : answerOllama;

// ---------------------------------------------------------------- turns (owner, 27 Dec)
// llama-server never puts requests with different adapter settings in one batch, so a reasoning job (every adapter
// at 0) next to adapter jobs makes the two kinds take turns step by step, each slowing the other. Version 8 kept them
// apart, but during a national vote the republic keeps 2 reasoning jobs out all the time, and the adapter jobs (daily
// life, the school, Academy exams) waited for the whole vote and lapsed. Now the two kinds take fair turns:
//   - a reasoning turn takes new reasoning jobs for REASON_TURN_MS (75 s; at most REASON_AT_ONCE = 2 at a time, as
//     the republic hands them out), then lets the ones running finish;
//   - an adapter turn follows for LORA_TURN_MS (45 s) or until the republic has no adapter job left, then lets the
//     ones running finish; then reasoning again, if any is waiting. With no reasoning job, adapter jobs simply go on.
// The republic hands out reasoning jobs first, so the first pulls of an adapter turn bring the next 2 reasoning jobs:
// they wait apart (they hold no slot) and start at the next reasoning turn. No job waits in the runner past its
// limit, counted from the pull: a reasoning job's lease is REASON_LEASE_MS (200 s at the republic), so a waiting one
// ends the adapter turn early at 30% of it (60 s), starts by 47.5% (95 s) whatever the turn, and must be done by 97.5%
// (195 s: its time limit is cut to fit); an adapter job (the republic waits LORA_LIMIT_MS, 180 s) starts by a third of
// it (60 s, inside the republic's 90 s lease) and must be done by 97%. A job started out of turn says so in the log.
// With LLAMA_LORA_SCALE=0 (no adapter) or on Ollama there is nothing to separate: every job starts at once.
const GROUPS = BACKEND === 'llamacpp' && LORA_SCALE > 0;
const REASON_AT_ONCE = Math.round(num('REASON_AT_ONCE', 2, 1, 8));
const REASON_TURN_MS = num('REASON_TURN_MS', 75000, 200, 600000);
const LORA_TURN_MS = num('LORA_TURN_MS', 45000, 200, 600000);
const REASON_LEASE_MS = num('REASON_LEASE_MS', 200000, 1000, 3600000);
const LORA_LIMIT_MS = num('LORA_LIMIT_MS', 180000, 1000, 3600000);
const LIMITS = { reason: { closeBy: 0.3 * REASON_LEASE_MS, startBy: 0.475 * REASON_LEASE_MS, doneBy: 0.975 * REASON_LEASE_MS, base: REASON_TIMEOUT_MS },
  lora: { startBy: LORA_LIMIT_MS / 3, doneBy: 0.97 * LORA_LIMIT_MS, base: BACKEND_TIMEOUT_MS } };
const TICK_MS = 50;
// held: pulled, waiting for their turn; run: being answered; dry: the last pull brought nothing of this turn's kind
const G = { phase: 'lora', since: Date.now(), closing: false, dry: false, held: { reason: 0, lora: 0 }, run: { reason: 0, lora: 0 }, waitingSince: [], turns: { reason: 0, lora: 0 }, outOfTurn: 0 };
const kindOf = job => (isReason(job) ? 'reason' : 'lora');
function turnTo(phase, now) { G.phase = phase; G.since = now; G.closing = false; G.dry = false; G.turns[phase]++; }
function tick(now = Date.now()) {
  if (G.phase === 'lora') {
    if (!G.closing && G.held.reason > 0 && (now - G.since >= LORA_TURN_MS || G.dry || now - Math.min(...G.waitingSince) >= LIMITS.reason.closeBy)) G.closing = true;
    if (G.closing && G.run.lora === 0 && G.held.lora === 0) turnTo('reason', now);
  } else {
    if (!G.closing && (now - G.since >= REASON_TURN_MS || G.dry)) G.closing = true;
    if (G.closing && G.run.reason === 0 && G.held.reason === 0) turnTo('lora', now);
  }
}
// a slot may ask for a job: in an adapter turn while it is open; in a reasoning turn while it is open and has room
async function mayPull() {
  while (!reload) {
    if (!GROUPS) return true;
    tick();
    if (!G.closing && (G.phase === 'lora' || G.held.reason + G.run.reason < REASON_AT_ONCE)) return true;
    await sleep(TICK_MS);
  }
  return false;
}
// what a pull brought: nothing of this turn's kind = that queue is empty at the republic, the turn can end
function pulled(jobs) {
  if (!GROUPS) return;
  if (G.phase === 'lora') G.dry = !jobs.length ? true : jobs.some(j => !isReason(j)) ? false : G.dry;
  else if (!jobs.some(isReason)) G.dry = true;
}
// wait for this job's turn (or its latest start); returns its time limit
async function startTurn(kind, pulledAt) {
  const L = LIMITS[kind];
  if (!GROUPS) return L.base;
  G.held[kind]++; if (kind === 'reason') G.waitingSince.push(pulledAt);
  try {
    for (;;) {
      tick(); const now = Date.now();
      if (kind === 'reason' ? G.phase === 'reason' && G.run.lora === 0 : G.phase === 'lora' && G.run.reason === 0) break;
      if (now - pulledAt >= L.startBy) {
        G.outOfTurn++; console.error(`a ${kind === 'reason' ? 'reasoning' : 'adapter'} job waited ${Math.round((now - pulledAt) / 1000)} s for its turn: started anyway so it is answered in time`);
        break;
      }
      await sleep(TICK_MS);
    }
  } finally {
    G.held[kind]--; if (kind === 'reason') G.waitingSince.splice(G.waitingSince.indexOf(pulledAt), 1);
  }
  G.run[kind]++;
  return Math.max(500, Math.min(L.base, pulledAt + L.doneBy - Date.now()));
}
const endTurn = kind => { if (GROUPS) G.run[kind]--; };

// Reload on change: this runner runs from the repository, so a fix to this file (or new settings in
// .env.local-brain) used to wait for someone to restart it by hand. Under scripts/local-brain.cmd
// (LOCAL_BRAIN_SUPERVISED=1) it finishes the answers in hand and exits with code 3; the .cmd starts the
// new code at once. Started by hand, it only says that a restart is needed.
const SELF = fileURLToPath(import.meta.url);
const WATCHED = [SELF, path.join(ROOT, '.env.local-brain'), process.env.LOCAL_BRAIN_WATCH].filter(Boolean); // LOCAL_BRAIN_WATCH: tests
const RELOAD_CHECK_MS = Math.max(200, Number(process.env.RELOAD_CHECK_MS) || 30000);
const SUPERVISED = process.env.LOCAL_BRAIN_SUPERVISED === '1';
const RELOAD_EXIT = 3;
const stamp = () => WATCHED.map(f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }).join('|');
const startedStamp = stamp();
let reload = false;
setInterval(() => {
  if (reload || stamp() === startedStamp) return;
  if (SUPERVISED) { reload = true; console.log(`[${new Date().toLocaleTimeString()}] local-brain.mjs or .env.local-brain changed: finishing the answers in hand, then restarting with the new code`); }
  else console.log(`[${new Date().toLocaleTimeString()}] local-brain.mjs or .env.local-brain changed: restart this runner to use the new code`);
}, RELOAD_CHECK_MS).unref();

// llama-server gone (crashed, closed window): after this many failures in a row the runner exits, and
// local-brain.cmd starts llama-server again before the next run. Ollama restarts on its own, so it is left alone.
const BACKEND_FAILS_MAX = Math.max(3, Number(process.env.BACKEND_FAILS_MAX) || 20);
let failsInRow = 0;
const reportFailed = async (slot, job) => { try { await deliver('/api/worker/answer', { answers: [{ id: job.id, text: '', model: PULL_MODEL }] }); } catch (e2) { console.error(`[${slot}] ${e2.message}`); } };
// one job: wait for its turn, answer, send the answer (or report it failed); never throws
async function work(slot, job, pulledAt) {
  const kind = kindOf(job);
  let out = null; let err = null;
  const limit = await startTurn(kind, pulledAt);
  try { out = await answer(job, limit); failsInRow = 0; } catch (e) { err = e; } finally { endTurn(kind); }
  if (err) {
    if (err?.tooLong) {
      // report it failed at once through the existing path (an empty answer: the republic takes its fallback),
      // without a retry or a pause, so the slot goes straight to the next question; counted for the minute's line
      stats.tooLong++; tooLongWindow.n++; if (err.tokens > tooLongWindow.largest) tooLongWindow.largest = err.tokens;
      await reportFailed(slot, job);
      return;
    }
    if (err?.cut) {
      // reasoning that ran out of tokens: reported failed at once, not an error of the model server (no pause)
      stats.cut++; stats.failed++; console.error(`[${slot}] ${err.message}`);
      await reportFailed(slot, job);
      return;
    }
    stats.failed++; console.error(`[${slot}] ${err?.message || err}`);
    // the model ran out of time: the question is reported failed at once (the republic takes its fallback now,
    // not after its own wait); the loop goes on (16 Dec)
    if (err?.timeout) await reportFailed(slot, job);
    if (BACKEND === 'llamacpp' && ++failsInRow >= BACKEND_FAILS_MAX) { console.error(`llama-server failed ${failsInRow} times in a row at ${LLAMA}: stopping so it can be started again`); process.exit(1); }
    await sleep(3000); return;
  }
  try {
    // (v11) a practice job: its code tested here, the result sent with the answer (src/practice.ts contract)
    if (out.text) { const check = job.check ? await practiceCheck(job.check, out.text) : null; await deliver('/api/worker/answer', { answers: [{ id: job.id, text: out.text, model: out.model, ...(check ? { check } : {}) }] }); stats.answered++; if (kind === 'reason') stats.reasoned++; countAdapter(out.adapter); }
    else stats.failed++;
  } catch (e) { stats.failed++; console.error(`[${slot}] ${e.message}`); await sleep(3000); }
}
const apart = new Set(); // reasoning jobs waiting for their turn apart from the slots
async function loop(slot) {
  let idle = 0;
  while (await mayPull()) {
    try {
      const pulledAt = Date.now();
      const { jobs } = await server('/api/worker/pull', { max: 1, model: PULL_MODEL, runner: RUNNER });
      pulled(jobs);
      if (!jobs.length) { await sleep(Math.min(2000, 500 + idle++ * 250)); continue; }
      idle = 0;
      for (const job of jobs) {
        // a reasoning job brought by a pull in an adapter turn waits apart, so this slot goes on with adapter jobs
        if (GROUPS && isReason(job) && G.phase !== 'reason') { const p = work(slot, job, pulledAt).finally(() => apart.delete(p)); apart.add(p); }
        else await work(slot, job, pulledAt);
      }
    } catch (e) {
      // a release: one calm line for all slots, and another pull in 3 s (not an error, not the 10 s pause)
      if (isUpdating(e)) { noteUpdating(e.message); await sleep(UPDATE_RETRY_MS); continue; }
      console.error(`[${slot}] ${e.message}`); await sleep(10000);
    }
  }
}

if (BACKEND === 'llamacpp') {
  // ready check: llama-server answers /health with ok and has loaded every adapter in LLAMA_LORAS
  let health = null;
  try { const r = await fetch(`${LLAMA}/health`, { signal: AbortSignal.timeout(5000) }); health = { status: r.status, body: await r.json().catch(() => ({})) }; }
  catch { console.error(`llama-server is not running at ${LLAMA}. Start it first (local-brain.cmd starts it with LLAMA_START).`); process.exit(1); }
  if (health.status !== 200 || health.body?.status !== 'ok') { console.error(`llama-server at ${LLAMA} is not ready yet (health ${health.status}${health.body?.error?.message ? `: ${String(health.body.error.message).slice(0, 80)}` : ''}). Trying again soon.`); process.exit(1); }
  try {
    const list = await (await fetch(`${LLAMA}/lora-adapters`, { signal: AbortSignal.timeout(5000) })).json();
    LOADED_IDS = (Array.isArray(list) ? list : []).map(x => Number(x?.id)).filter(Number.isInteger);
  } catch { console.error(`llama-server at ${LLAMA} did not list its adapters (GET /lora-adapters).`); process.exit(1); }
  const missing = [...LORAS].filter(([, id]) => !LOADED_IDS.includes(id));
  if (LORA_SCALE > 0 && missing.length) { console.error(`llama-server has not loaded the adapter(s) ${missing.map(([n, id]) => `${n}:${id}`).join(', ')} (loaded ids: ${LOADED_IDS.join(', ') || 'none'}). Start it with --lora for each, or set LLAMA_LORA_SCALE=0 for the plain base model.`); process.exit(1); }
  setAdaptersInUse();
  const fields = [...LORAS.keys()].filter(n => n !== 'general');
  console.log(`local brain: ${llamaLabel('general')} via llama-server ${LLAMA}, adapter scale ${LORA_SCALE}${LORA_SCALE > 0 && fields.length ? `, own adapters for ${fields.join(', ')}` : ''}, ${PARALLEL} at a time, daily-life temperature ${LIFE_TEMP} (exams 0.4), reasoning jobs up to ${REASON_MAX_TOKENS} tokens${GROUPS ? ` in turns with the adapter jobs (${Math.round(REASON_TURN_MS / 1000)} s / ${Math.round(LORA_TURN_MS / 1000)} s)` : ''}, serving ${URL_}${SUPERVISED ? ', reloads itself when its code changes' : ''}`);
} else {
  // make sure the model is there before starting
  try {
    const tags = await (await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(10000) })).json();
    if (!(tags.models || []).some(m => m.name === MODEL || m.model === MODEL)) { console.error(`Ollama does not have ${MODEL}. Run: ollama pull ${MODEL}`); process.exit(1); }
  } catch { console.error(`Ollama is not running at ${OLLAMA}. Start Ollama first.`); process.exit(1); }
  // load the model into the GPU now and keep it there
  try { await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, keep_alive: -1, options: { num_ctx: CTX } }), signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS) }); } catch { /* answered later */ }
  console.log(`local brain: ${MODEL} via ${OLLAMA}, ${PARALLEL} at a time, context ${CTX}, daily-life temperature ${LIFE_TEMP} (exams 0.4), reasoning jobs up to ${REASON_MAX_TOKENS} tokens, kept in memory, serving ${URL_}${SUPERVISED ? ', reloads itself when its code changes' : ''}`);
}
setInterval(() => {
  const mins = (Date.now() - stats.started) / 60000;
  console.log(`[${new Date().toLocaleTimeString()}] answered ${stats.answered} (${(stats.answered / Math.max(mins, 1)).toFixed(1)}/min), failed ${stats.failed}, tokens ${stats.tokens}${stats.reasoned || stats.cut ? `, reasoned ${stats.reasoned} (cut off ${stats.cut}; turns: reasoning ${G.turns.reason}, adapters ${G.turns.lora}${G.outOfTurn ? `, ${G.outOfTurn} started out of turn` : ''})` : ''}`);
}, 60000).unref();
setInterval(() => {
  if (!tooLongWindow.n) return;
  console.log(`[${new Date().toLocaleTimeString()}] ${tooLongWindow.n} prompts too long for context, largest ${tooLongWindow.largest || '?'} tokens`);
  tooLongWindow.n = 0; tooLongWindow.largest = 0;
}, Math.max(200, Number(process.env.TOO_LONG_LOG_MS) || 60000)).unref(); // TOO_LONG_LOG_MS: tests
await Promise.all(Array.from({ length: PARALLEL }, (_, i) => loop(i + 1)));
await Promise.allSettled([...apart]); // reasoning jobs still waiting apart are answered before a reload
if (reload) process.exit(RELOAD_EXIT); // only reached when reloading: the loops run forever otherwise
