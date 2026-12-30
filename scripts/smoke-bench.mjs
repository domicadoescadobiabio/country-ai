// Smoke checks for the daily fixed exam (src/bench.ts): the frozen question file (325 questions, 28 fields, the same
// bytes as lora-lab's bench-fixed.jsonl), and the run itself with a stand-in runner: it waits for the quiet hours and
// for the local brain, never calls a paid API, asks at most BENCH_INFLIGHT questions at a time at the lowest priority
// with the field as the adapter, scores the answers, keeps the history (120 days) and writes it on the ledger.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) { pass++; console.log(`  ok   ${name}`); } else { fail++; console.log(`  FAIL ${name} ${detail}`); } };

// --- the frozen questions in the repository
const FROZEN = path.join(ROOT, 'db', 'bench.jsonl'), SOURCE = path.resolve(ROOT, '..', 'lora-lab', 'bench', 'bench-fixed.jsonl');
let frozen = null; try { frozen = fs.readFileSync(FROZEN, 'utf8'); } catch { frozen = null; }
const items = frozen ? frozen.split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l)) : [];
check('db/bench.jsonl holds the 325 frozen questions of 28 fields, each {id, q, key A-D, domain}, ids unique', items.length === 325 && new Set(items.map(x => x.id)).size === 325 && new Set(items.map(x => x.domain)).size === 28
  && items.every(x => typeof x.q === 'string' && x.q.length > 10 && /^[A-D]$/.test(x.key) && typeof x.domain === 'string'), frozen ? JSON.stringify({ n: items.length, domains: new Set(items.map(x => x.domain)).size }) : 'db/bench.jsonl is missing (copy lora-lab/bench/bench-fixed.jsonl there unchanged)');
if (fs.existsSync(SOURCE)) check('db/bench.jsonl is byte for byte lora-lab/bench/bench-fixed.jsonl (nothing changed)', frozen != null && fs.readFileSync(SOURCE).equals(fs.readFileSync(FROZEN)));

// --- the run, on a small file of its own (30 questions, 3 fields) and a stand-in runner
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'country-bench-'));
const FIX = path.join(DIR, 'bench.jsonl');
const QS = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, q: `Question ${i}: pick the right letter. A) a B) b C) c D) d`, key: 'ABCD'[i % 4], domain: ['math', 'law', 'history'][i % 3] }));
fs.writeFileSync(FIX, QS.map(x => JSON.stringify(x)).join('\n') + '\n');
process.env.BENCH_FILE = FIX; process.env.BENCH_INFLIGHT = '8'; process.env.BENCH_HOUR = '3';
const brains = await import('../src/brains.ts');
const bench = await import('../src/bench.ts');

const DAY = 86400000;
let paid = 0; const ledger = [];
const S = { day: 1, foundedAt: Date.now() - 4 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] } }; // 04:00 republic time
const ctx = { S, cfg: { dayMs: DAY }, llm: { enabled: true, askDetailed: async () => { paid++; return { text: 'A', cost: 0.01 }; }, json: () => null }, record: (kind, by, data) => ledger.push({ kind, by, data }) };
const RUNNER = { version: 4, backend: 'llamacpp', adapter: 'general', loraScale: 1, adapters: ['general', 'math', 'law'], byAdapter: { general: 1 } };
const byQid = id => QS.find(x => `bench:${S.day}:${x.id}` === id || id.endsWith(`:${x.id}`));

brains._resetLocal(); brains._setLocalOffline();
await bench.benchTick(ctx);
check('offline: the run waits for the local brain (nothing queued, no paid call)', bench.benchView(S).status === 'waiting for the local brain' && !S.bench.run && brains.localStatus().queued === 0 && paid === 0, JSON.stringify(bench.benchView(S)));
S.foundedAt = Date.now() - 1 * 3600000; brains.workerPull(0, 'qwen3:8b', RUNNER);
await bench.benchTick(ctx);
check('before the quiet hours (01:00 < 03:00) the run does not start', bench.benchView(S).status === 'waiting for the quiet hours' && !S.bench.run);
S.foundedAt = Date.now() - 4 * 3600000;

// the runner answers: right on even questions, wrong on odd ones
let maxOut = 0, domainsSeen = new Set(), rounds = 0, lowPriority = true;
const answer = jobs => { for (const j of jobs) { const q = byQid(j.id); if (!q) continue; domainsSeen.add(j.domain); const i = QS.indexOf(q); brains.workerAnswer(j.id, `${i % 2 === 0 ? q.key : q.key === 'A' ? 'B' : 'A'} - because`, 'qwen3:8b+' + (j.domain || 'general')); } };
while (!S.bench.history.length && rounds++ < 40) {
  await bench.benchTick(ctx);
  const st = brains.localStatus(); maxOut = Math.max(maxOut, st.queued); if (st.queued !== st.queuedTrain) lowPriority = false;
  answer(brains.workerPull(16, 'qwen3:8b', RUNNER));
}
const h = S.bench.history[0];
check('online in the quiet hours: all 30 questions are asked and scored (15 right = 50%), per field', h && h.total === 30 && h.right === 15 && h.score === 50 && Object.values(h.byDomain).reduce((n, d) => n + d[1], 0) === 30 && h.byDomain.math[1] === 10, JSON.stringify(h));
check('at most BENCH_INFLIGHT (8) questions out at a time, all at the lowest priority (behind exams, votes and daily life)', maxOut > 0 && maxOut <= 8 && lowPriority, JSON.stringify({ maxOut, lowPriority }));
check('each question carries its field, so the runner picks that field\'s adapter', ['math', 'law', 'history'].every(d => domainsSeen.has(d)), JSON.stringify([...domainsSeen]));
check('the run keeps the runner\'s adapters and model, and is on the ledger (bench)', h && h.adapters.join() === 'general,math,law' && /qwen3/.test(h.model) && ledger.some(l => l.kind === 'bench' && l.data.score === 50), JSON.stringify({ adapters: h?.adapters, model: h?.model, ledger: ledger.map(l => l.kind) }));
check('never a paid API: paid calls 0', paid === 0, String(paid));

await bench.benchTick(ctx);
check('once a republic day: the same day does not start again', S.bench.history.length === 1 && !S.bench.run && bench.benchView(S).status === 'done today');

// the next day: the brain goes offline in the middle; the run waits and goes on where it was
S.day = 2; await bench.benchTick(ctx); answer(brains.workerPull(4, 'qwen3:8b', RUNNER)); await bench.benchTick(ctx);
const mid = Object.keys(S.bench.run?.answers || {}).length;
brains._setLocalOffline(); await bench.benchTick(ctx);
check('offline in the middle of a run: it pauses and keeps what was answered', S.bench.run && bench.benchView(S).status === 'paused: the local brain is offline' && Object.keys(S.bench.run.answers).length === mid && mid > 0, JSON.stringify({ mid, status: bench.benchView(S).status }));
S.day = 3; rounds = 0; // past midnight: the run keeps the day it started
while (S.bench.history.length < 2 && rounds++ < 40) { answer(brains.workerPull(16, 'qwen3:8b', RUNNER)); await bench.benchTick(ctx); answer(brains.workerPull(16, 'qwen3:8b', RUNNER)); }
check('back online it finishes, keeping the day it started (2)', S.bench.history.length === 2 && S.bench.history[1].day === 2 && paid === 0, JSON.stringify(S.bench.history.map(x => x.day)));

// history: at most 120 days; the public view
S.bench.history = Array.from({ length: 125 }, (_, i) => ({ ...h, day: i + 1 }));
const v = bench.benchView(S);
check('GET /api/bench view: latest, history (at most 120), status, number of questions, the run in progress', v.latest && v.history.length === 120 && v.latest.day === 125 && v.questions === 30 && 'running' in v && 'status' in v, JSON.stringify({ n: v.history.length, latest: v.latest?.day }));
const sm = bench.benchSummary(S);
check('the live summary is small (latest score, status, run)', JSON.stringify(sm).length < 400 && sm.latest.day === 125, JSON.stringify(sm));
bench._resetBench(path.join(DIR, 'missing.jsonl')); S.bench.run = null; S.bench.lastDay = 0;
await bench.benchTick(ctx);
check('without a question file the bench says so and does nothing', bench.benchView(S).status === 'no questions file' && bench.benchView(S).questions === 0);

// --- the weekly practice exam (pelajaran-praktik P6): db/practice-bench.jsonl, 40 tasks; the baseline at once, then a
// week later in the quiet hours; at most 2 handed out a minute; code to a runner that tests code; judged by
// src/practice.ts; per kind in S.practice.bench; never a task or key in the state or the dataset
{
  const PFILE = path.join(ROOT, 'db', 'practice-bench.jsonl');
  const tasks = fs.readFileSync(PFILE, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
  const count = s => tasks.filter(t => t.subject === s).length;
  check('db/practice-bench.jsonl: 40 tasks (20 code, 8 math, 6 accounting, 6 design), ids unique, each code task with tests', tasks.length === 40 && count('code') === 20 && count('math') === 8 && count('accounting') === 6 && count('design') === 6
    && new Set(tasks.map(t => t.id)).size === 40 && tasks.filter(t => t.subject === 'code').every(t => t.check?.tests?.length > 0 || t.check?.mode === 'create'));
  bench._resetPracticeBench(PFILE);
  const PS = { day: 10, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] } }; // 01:00: before the quiet hours
  const pledger = []; let ppaid = 0;
  const pctx = { S: PS, cfg: { dayMs: DAY }, llm: { enabled: true, askDetailed: async () => { ppaid++; return { text: 'x', cost: 0.01 }; } }, record: (kind, by, data) => pledger.push({ kind, by, data }), trainExample: () => { throw new Error('the exam must never reach the dataset'); } };
  const OLD = { version: 10 }, V11 = { version: 11, practice: 1 };
  brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', OLD);
  await bench.practiceBenchTick(pctx);
  check('practice exam: with a runner that cannot test code it waits (nothing queued)', bench.practiceBenchStatus(PS).status === 'waiting for a runner that tests code' && !PS.practiceBench.run && brains.localStatus().queued === 0, JSON.stringify(bench.practiceBenchStatus(PS)));
  // the stand-in runner: right on every plain write task (its tests all pass), every math and accounting task; a
  // design and a 'two' task wrong. Code reports as the runner would send them.
  const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
  const reply = (t) => {
    if (t.subject === 'code') { const n = t.check.tests.length; const good = t.mode === 'write'; return { text: `Idea: do it\n\`\`\`js\nfunction ${t.check.fn}() { return 1; }\n\`\`\``, check: { v: 1, ok: good, runs: [{ pass: good ? n : 0, total: n, results: [] }], codes: ['function f() { return 1; }'] } }; }
    if (t.mode === 'number') return { text: JSON.stringify({ steps: 'add', answer: t.answer }) };
    if (t.mode === 'journal') return { text: JSON.stringify({ entries: t.entries }) };
    return { text: '{"bg":"#ffffff","shapes":[]}' };
  };
  const handedAt = []; let shift = 0; const realNow = Date.now; Date.now = () => realNow() + shift;
  let rounds2 = 0;
  try {
    brains.workerPull(0, 'qwen3:8b', V11);
    while (!(PS.practice?.bench || []).length && rounds2++ < 400) {
      await bench.practiceBenchTick(pctx);
      for (const j of brains.workerPull(16, 'qwen3:8b', V11)) {
        const id = j.id.split(':').pop(); const t = byId[id]; if (!t) continue;
        handedAt.push({ at: Date.now(), id, check: !!j.check, sub: t.subject });
        const r = reply(t); brains.workerAnswer(j.id, r.text, 'qwen3:8b', r.check);
      }
      await bench.practiceBenchTick(pctx);
      shift += 15000; brains.workerPull(0, 'qwen3:8b', V11);
    }
  } finally { Date.now = realNow; }
  const e = PS.practice?.bench?.[0];
  const writes = tasks.filter(t => t.subject === 'code' && t.mode === 'write').length;
  check('practice exam: the baseline runs at once (before the quiet hours, the first time), all 40 tasks, judged per kind by practice.ts (code = the write tasks that passed, math 8/8, accounting 6/6, design 0/6)',
    e && e.baseline === true && e.code.n === 20 && e.code.ok === writes && e.math.ok === 8 && e.math.n === 8 && e.accounting.ok === 6 && e.design.ok === 0 && e.design.n === 6 && e.all.n === 40 && e.day === 10 && /^\d{4}-\d\d-\d\d$/.test(e.date), JSON.stringify(e));
  const perMin = handedAt.map((h, i) => handedAt.filter(x => x.at > h.at - 60000 && x.at <= h.at).length);
  check('practice exam: slow (at most 2 handed out in any minute), every code task with its tests, the others without, all at the lowest priority',
    handedAt.length === 40 && Math.max(...perMin) <= 2 && handedAt.filter(h => h.sub === 'code').every(h => h.check) && handedAt.filter(h => h.sub !== 'code').every(h => !h.check), JSON.stringify({ n: handedAt.length, max: Math.max(...perMin) }));
  const sjson = JSON.stringify(PS);
  check('practice exam: no task, key or answer in the state (only ids and outcomes while running, numbers after); on the ledger (practice_bench); never a paid call, never the dataset',
    tasks.every(t => !sjson.includes(t.q.slice(0, 60))) && !sjson.includes('"tests"') && !sjson.includes('"entries"') && pledger.some(l => l.kind === 'practice_bench' && l.data.baseline === true && l.data.code.n === 20) && ppaid === 0,
    JSON.stringify({ ledger: pledger.map(l => l.kind), paid: ppaid }));
  await bench.practiceBenchTick(pctx);
  PS.day = 14; PS.foundedAt = Date.now() - 4 * 3600000; await bench.practiceBenchTick(pctx);
  const wait1 = bench.practiceBenchStatus(PS).status;
  PS.day = 17; PS.foundedAt = Date.now() - 1 * 3600000; await bench.practiceBenchTick(pctx);
  const wait2 = bench.practiceBenchStatus(PS).status;
  PS.foundedAt = Date.now() - 4 * 3600000; await bench.practiceBenchTick(pctx);
  check('practice exam: then once a week, in the quiet hours (day 14: not yet; day 17 at 01:00: waits; at 04:00: starts, not a baseline)',
    wait1 === 'waiting for next week' && wait2 === 'waiting for the quiet hours' && PS.practiceBench.run && PS.practiceBench.run.baseline === false && PS.practiceBench.run.day === 17, JSON.stringify({ wait1, wait2, run: PS.practiceBench.run }));
  const v = bench.practiceBenchStatus(PS);
  check('practice exam status: numbers only (status, last day, tasks, the run), never a task', v.tasks === 40 && v.running?.total === 40 && !JSON.stringify(v).includes('function') && JSON.stringify(v).length < 300, JSON.stringify(v));
  brains._resetLocal();
}

fs.rmSync(DIR, { recursive: true, force: true });
console.log(`\nsmoke:bench: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
