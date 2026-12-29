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
import { loadDotEnv } from '../src/util.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(path.join(ROOT, '.env.local-brain'));
const RUNNER_VERSION = 10; // what each version changed: see RUNNER below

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
//      3 s, answers not yet delivered are sent again (see "a release" below).
// adapter stays 'general' (or 'none') for servers that only know that field. (RUNNER_VERSION is set at the top.)
const RUNNER = { version: RUNNER_VERSION, lifeTemperature: LIFE_TEMP, examTemperature: 0.4, parallel: PARALLEL, context: CTX, supervised: process.env.LOCAL_BRAIN_SUPERVISED === '1',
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

// Short, format-aware answers: the server only accepts a letter, a JSON object or one short paragraph.
function instructions(job) {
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
      body: JSON.stringify({ model: MODEL, stream: false, think: reason, keep_alive: -1, options: { temperature: temperature(job), num_predict: reason ? REASON_MAX_TOKENS : 400, num_ctx: CTX }, messages: messages(job) }),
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
      body: JSON.stringify({ model: LLAMA_MODEL, stream: false, temperature: temperature(job), max_tokens: reason ? REASON_MAX_TOKENS : 400, messages: messages(job),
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
    if (out.text) { await deliver('/api/worker/answer', { answers: [{ id: job.id, text: out.text, model: out.model }] }); stats.answered++; if (kind === 'reason') stats.reasoned++; countAdapter(out.adapter); }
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
