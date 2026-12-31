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

// --- the trade exam (pelajaran-profesi stage 1): src/trades.ts is loaded lazily (missing or unfinished: it waits); 10
// tasks a trade; each trade's first exam at once (before its lessons: tradeBenchReady), then every 7 days in the quiet
// hours; one pace shared with the practice exam (2 a minute, 2 out, in all); ledger trade_bench with the clean cases
// apart; ids and outcomes only in the state, so a restart in the middle goes on; never a task in the state or the dataset
{
  const TRADES = ['president', 'military', 'police', 'designer'];
  const ttasks = TRADES.flatMap(tr => Array.from({ length: 10 }, (_, i) => ({ id: `${tr.slice(0, 3)}${i}`, trade: tr, q: `Fixed ${tr} exam task ${i}: mkx-trade-q-${tr}-${i} answer exactly.`,
    clean: (tr === 'military' || tr === 'police') && i < 4, ...(tr === 'military' && i === 9 ? { check: { v: 1, mode: 'fix', fn: 'guard', tests: [{ a: ['GET /'], w: true }, { a: ["' OR 1=1"], w: false }] } } : {}), key: `mkx-trade-key-${tr}-${i}` })));
  const graded = [];
  const fake = { tradeBenchTasks: () => ttasks, gradeTrade: (t, text, check) => { graded.push(t.id); if (t.check) return check ? { ok: check.runs?.[0]?.pass === t.check.tests.length } : { ok: false, untested: true }; return { ok: text === `RIGHT ${t.id}` }; } };
  const TS = { day: 20, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] } }; // 01:00 republic time
  const tledger = []; let tpaid = 0;
  const tctx = { S: TS, cfg: { dayMs: DAY }, llm: { enabled: true, askDetailed: async () => { tpaid++; return { text: 'x', cost: 0.01 }; } }, record: (kind, by, data) => tledger.push({ kind, by, data }) };
  const V11 = { version: 11, practice: 1 };
  brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
  bench._setTradesModule(null);
  await bench.tradeBenchTick(tctx);
  check('trade exam: while src/trades.ts is missing or unfinished it waits and breaks nothing (no job, no error)', bench.tradeBenchStatus(TS).status === 'waiting for the trades module' && brains.localStatus().queued === 0 && !TS.tradeBench.run && TRADES.every(id => !bench.tradeBenchReady(TS, id)),
    JSON.stringify(bench.tradeBenchStatus(TS)));
  bench._setTradesModule(fake);
  // the stand-in runner: right on every task, except the police's clean cases (it accuses: the clean count shows it);
  // the military patch task comes with its tests and passes them; practice exam tasks get a wrong answer
  const handed = []; let shift = 0; const realNow = Date.now; Date.now = () => realNow() + shift;
  const answerAll = () => { for (const j of brains.workerPull(16, 'qwen3:8b', V11)) {
    const id = j.id.split(':').pop(); handed.push({ at: Date.now(), kind: j.id.split(':')[0], id, check: !!j.check });
    if (j.id.startsWith('tbench:')) { const t = ttasks.find(x => x.id === id); const right = !(t.trade === 'police' && t.clean); brains.workerAnswer(j.id, right ? `RIGHT ${id}` : `WRONG ${id}`, 'qwen3:8b', t.check ? { v: 1, ok: true, runs: [{ pass: t.check.tests.length, total: t.check.tests.length, results: [] }], codes: [] } : undefined); }
    else brains.workerAnswer(j.id, '{"answer": -1}', 'qwen3:8b');
  } };
  let restarted = null, rounds3 = 0, firstDone = null;
  try {
    // the practice exam runs at the same time on this state (its own baseline): both share one pace
    while (rounds3++ < 800 && (TRADES.some(id => !bench.tradeBenchReady(TS, id)) || TS.practiceBench?.run || TS.practiceBench?.lastDay == null)) {
      await bench.practiceBenchTick(tctx); await bench.tradeBenchTick(tctx);
      // a restart in the middle of a trade's exam, with a task out at the runner: the state as saved and loaded, the local
      // queue empty (the task handed out is lost with the old process)
      if (!restarted && TS.tradeBench.run && Object.keys(TS.tradeBench.run.out).length >= 3 && TS.tradeBench.run.open.length) {
        const before = { trade: TS.tradeBench.run.trade, day: TS.tradeBench.run.day, out: Object.keys(TS.tradeBench.run.out).length, open: [...TS.tradeBench.run.open] };
        const saved = JSON.parse(JSON.stringify(TS)); for (const k of Object.keys(TS)) delete TS[k]; Object.assign(TS, saved);
        brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11); restarted = { ...before, at: Date.now() };
        await bench.practiceBenchTick(tctx); await bench.tradeBenchTick(tctx); // after the restart: the open one is asked again
      }
      answerAll();
      await bench.practiceBenchTick(tctx); await bench.tradeBenchTick(tctx);
      if (firstDone == null) { const ready = TRADES.filter(id => bench.tradeBenchReady(TS, id)); if (ready.length) firstDone = { ready, others: TRADES.filter(id => !ready.includes(id)) }; }
      shift += 15000; brains.workerPull(0, 'qwen3:8b', V11);
    }
  } finally { Date.now = realNow; }
  const e = id => TS.practice?.tr?.by?.[id]?.bench?.[0]; // where the trades' view reads it (trades.ts TR)
  const res = Object.fromEntries(TRADES.map(id => [id, TS.practice?.tr?.by?.[id]?.bench || []]));
  check('trade exam: each trade\'s first exam runs at once (01:00, before the quiet hours), one trade at a time, 10 tasks each; until it is done that trade\'s lessons wait (tradeBenchReady)',
    TRADES.every(id => e(id)?.n === 10 && e(id).baseline === true && e(id).day === 20) && firstDone && firstDone.ready.length === 1 && firstDone.others.length === 3, JSON.stringify({ firstDone, res: Object.fromEntries(TRADES.map(id => [id, e(id)])) }));
  check('trade exam: judged by gradeTrade with the clean cases apart (police accused every clean case: clean 0/4, all 6 others right; military 10/10 with its patch tested by the runner); ledger trade_bench with ok, n and clean',
    e('police')?.ok === 6 && e('police').clean.ok === 0 && e('police').clean.n === 4 && e('military')?.ok === 10 && e('military').clean.n === 4 && e('president')?.ok === 10 && e('designer')?.clean.n === 0
      && TRADES.every(id => tledger.some(l => l.kind === 'trade_bench' && l.data.trade === id && l.data.n === 10 && typeof l.data.ok === 'number' && l.data.clean && l.data.baseline === true))
      && handed.filter(h => h.kind === 'tbench' && h.id === 'mil9').every(h => h.check) && handed.filter(h => h.kind === 'tbench' && h.id !== 'mil9').every(h => !h.check), JSON.stringify({ police: e('police'), military: e('military'), ledger: tledger.filter(l => l.kind === 'trade_bench').map(l => l.data) }));
  const perMin = handed.map(h => handed.filter(x => x.at > h.at - 60000 && x.at <= h.at).length);
  check('trade exam: one pace with the practice exam, at most 2 handed out in any minute in all (both exams ran together here)',
    handed.some(h => h.kind === 'pbench') && handed.some(h => h.kind === 'tbench') && Math.max(...perMin) <= 2 && tpaid === 0, JSON.stringify({ n: handed.length, max: Math.max(...perMin), pbench: handed.filter(h => h.kind === 'pbench').length, tbench: handed.filter(h => h.kind === 'tbench').length }));
  const after = restarted && res[restarted.trade]?.[0];
  check('trade exam: a restart in the middle (the state saved and loaded, the local queue empty) goes on where it was: the same day, every task once in the result, the open ones asked again',
    restarted && after && after.day === restarted.day && after.n === 10 && restarted.out >= 3 && handed.some(h => h.kind === 'tbench' && h.id === restarted.open[0] && h.at >= restarted.at)
      && tledger.filter(l => l.kind === 'trade_bench' && l.data.trade === restarted.trade).length === 1,
    JSON.stringify({ restarted, after }));
  const tjson = JSON.stringify(TS);
  check('trade exam: no task, key or answer in the state (ids and outcomes only); the status in numbers',
    !tjson.includes('mkx-trade-q') && !tjson.includes('mkx-trade-key') && !tjson.includes('RIGHT ') && JSON.stringify(bench.tradeBenchStatus(TS)).length < 300 && !JSON.stringify(bench.tradeBenchStatus(TS)).includes('mkx'),
    JSON.stringify(bench.tradeBenchStatus(TS)));
  // a week later: in the quiet hours only, not a baseline
  TS.day = 27; TS.foundedAt = Date.now() - 1 * 3600000; await bench.tradeBenchTick(tctx);
  const wait1 = bench.tradeBenchStatus(TS).status;
  TS.foundedAt = Date.now() - 4 * 3600000; await bench.tradeBenchTick(tctx);
  check('trade exam: then every 7 days, in the quiet hours (day 27 at 01:00 waits; at 04:00 a trade starts again, not a baseline)',
    wait1 === 'waiting for next week' && TS.tradeBench.run && TS.tradeBench.run.baseline === false && TS.tradeBench.run.day === 27, JSON.stringify({ wait1, run: TS.tradeBench.run }));
  // the training export: the trade exam's questions are refused (db/trade-bench.jsonl, here a stand-in file)
  const TF = path.join(DIR, 'trade-bench.jsonl'); fs.writeFileSync(TF, ttasks.map(t => JSON.stringify({ id: t.id, trade: t.trade, q: t.q })).join('\n') + '\n');
  process.env.TRADE_BENCH_FILE = TF; brains._resetPracticeBenchQuestions();
  const kept = []; const dctx = { S: { day: 1 }, cfg: {}, trainExample: x => { kept.push(x); return kept.length; } };
  const s1 = brains.saveExample(dctx, { question: `You are X.\n${ttasks[12].q}`, teacher: 'RIGHT', purpose: 'practice:military', domain: 'practice_military', verified: 'tests', score: 1 });
  const s2 = brains.saveExample(dctx, { question: 'You are X.\nA different lesson of the military trade, never in the exam.', teacher: 'RIGHT', purpose: 'practice:military', domain: 'practice_military', verified: 'tests', score: 1 });
  const s3 = brains.saveExample(dctx, { question: 'You are X.\nanother', teacher: 'RIGHT', purpose: 'tbench', domain: 'practice_police', verified: 'tests', score: 1 });
  check('trade exam: its questions never reach the training set (by their words, and by the purpose); a trade lesson that passed its tests does (practice_<trade>)', s1 === false && s2 === true && s3 === false && kept.length === 1 && kept[0].domain === 'practice_military', JSON.stringify({ s1, s2, s3 }));
  delete process.env.TRADE_BENCH_FILE; brains._resetPracticeBenchQuestions();
  process.env.TRADES = 'off'; const TO = { day: 30, foundedAt: Date.now(), citizens: [] }; await bench.tradeBenchTick({ ...tctx, S: TO });
  check('TRADES=off: no trade exam, and lessons need not wait for one', bench.tradeBenchStatus(TO).status === 'trades are off' && !TO.tradeBench.run && bench.tradeBenchReady(TO, 'police'));
  delete process.env.TRADES;
  // the real src/trades.ts (the People box): its 40 exam tasks all pass the checks here (10 a trade, at least 4 clean for
  // the military and the police) and the first trade's exam starts
  bench._setTradesModule(undefined); brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
  let real = null; try { real = await import('../src/trades.ts'); } catch { real = null; }
  if (real?.tradeBenchTasks) {
    const all = real.tradeBenchTasks(); const RS = { day: 40, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] } };
    await bench.tradeBenchTick({ ...tctx, S: RS });
    const st = bench.tradeBenchStatus(RS);
    const per = id => all.filter(t => t.trade === id); const cleanN = id => per(id).filter(t => t.clean).length;
    const ids = [...new Set(all.map(t => t.trade))];
    console.log(`  .. (31 Dec) trades whose exam answers can be over 900 characters (corrected once when examined before the fix): ${bench.longTrades(all).join(', ')}`);
    // (profesi-50: 10 tasks for the first four, 6 for every other trade; only the 54 ids; whatever the People box has so far)
    check(`trade exam with the real src/trades.ts: all ${all.length} tasks of its ${ids.length} trades accepted (10 for president, military, police, designer, 6 for the others, only the 54 ids; at least 4 clean for military and police), the first trade's exam starts`,
      st.tasks === all.length && ids.every(id => bench.TRADE_IDS.includes(id)) && ids.every(id => per(id).length === (TRADES.includes(id) ? 10 : 6))
        && cleanN('military') >= 4 && cleanN('police') >= 4 && RS.tradeBench.run && RS.tradeBench.run.baseline === true,
      JSON.stringify({ st: { ...st, last: undefined }, trades: ids.length, counts: Object.fromEntries(ids.map(id => [id, per(id).length])), clean: { military: cleanN('military'), police: cleanN('police') } }));
  } else console.log('  .. (src/trades.ts not loadable here: the check with the real module is skipped)');
  bench._setTradesModule(undefined); brains._resetLocal();
}

// --- profesi-50: 54 trades (the ids and groups of the design), 10 tasks for the first four and 6 for the rest; about 8
// trades started a republic day in turn, each about once a week; the same shared pace; one ledger line per trade; the
// day's count survives a restart
{
  check('profesi-50: the 54 trade ids in 8 groups (core 4, digital 9, health 4, law 5, money 7, knowledge 8, creative 6, build 11), each once',
    bench.TRADE_IDS.length === 54 && new Set(bench.TRADE_IDS).size === 54 && Object.entries({ core: 4, digital: 9, health: 4, law: 5, money: 7, knowledge: 8, creative: 6, build: 11 }).every(([g, n]) => bench.TRADE_GROUPS[g]?.length === n)
      && ['crypto_auditor', 'air_traffic_controller', 'animator', 'street_musician', 'tax_officer'].every(id => bench.TRADE_IDS.includes(id)), JSON.stringify(Object.fromEntries(Object.entries(bench.TRADE_GROUPS).map(([g, l]) => [g, l.length]))));
  const core = ['president', 'military', 'police', 'designer'];
  const tasks = bench.TRADE_IDS.flatMap(tr => Array.from({ length: core.includes(tr) ? 10 : 6 }, (_, i) => ({ id: `${tr.replace(/_/g, '').slice(0, 14)}${i}`, trade: tr, q: `Fixed ${tr} exam task ${i}: mkx-q54-${tr}-${i} answer exactly.`, clean: i % 2 === 0, format: 'json' })))
    .concat([{ id: 'stranger0', trade: 'astronaut', q: 'A task of a trade that is not one of the 54, never asked.', format: 'json' }]);
  const fake = { tradeBenchTasks: () => tasks, gradeTrade: (t, text) => ({ ok: text === `RIGHT ${t.id}` }), TRADE_TITLE: { crypto_auditor: 'Crypto auditor' } };
  bench._setTradesModule(fake);
  const S5 = { day: 100, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] } };
  const led = []; const c5 = { S: S5, cfg: { dayMs: DAY }, llm: { enabled: false }, record: (kind, by, data) => led.push({ kind, by, data }) };
  const V11 = { version: 11, practice: 1 };
  brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
  let shift = 0; const realNow = Date.now; Date.now = () => realNow() + shift;
  const startedByDay = {}, handed = []; let restartAt = null, stranger = false;
  try {
    for (let day = 100; day < 108; day++) {
      S5.day = day; S5.foundedAt = Date.now() - 1 * 3600000; // 01:00 each day: first exams start at any hour
      for (let i = 0; i < 260; i++) {
        await bench.tradeBenchTick(c5);
        for (const j of brains.workerPull(16, 'qwen3:8b', V11)) { const id = j.id.split(':').pop(); if (id === 'stranger0') stranger = true; handed.push({ at: Date.now(), id }); brains.workerAnswer(j.id, `RIGHT ${id}`, 'qwen3:8b'); }
        await bench.tradeBenchTick(c5);
        // a restart on the second day with some trades already started: the state saved and loaded, the queue empty
        if (day === 101 && !restartAt && S5.tradeBench.today.started >= 3) { const saved = JSON.parse(JSON.stringify(S5)); for (const k of Object.keys(S5)) delete S5[k]; Object.assign(S5, saved); brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11); restartAt = { day, started: S5.tradeBench.today.started }; }
        shift += 15000; brains.workerPull(0, 'qwen3:8b', V11);
        if (S5.tradeBench.status === 'done for today') break;
      }
      startedByDay[day] = S5.tradeBench.today.started;
    }
  } finally { Date.now = realNow; }
  const examined = Object.keys(S5.tradeBench.last);
  const lines = led.filter(l => l.kind === 'trade_bench');
  check('profesi-50: about 8 trades started a day in turn (never more), in the fixed order; after 7 days all 54 had their first exam, each once',
    Object.values(startedByDay).every(n => n <= 8) && startedByDay[100] === 8 && examined.length === 54 && lines.length === 54 && new Set(lines.map(l => l.data.trade)).size === 54
      && lines.slice(0, 8).map(l => l.data.trade).join() === bench.TRADE_IDS.slice(0, 8).join() && lines.every(l => l.data.baseline === true), JSON.stringify({ startedByDay, examined: examined.length, lines: lines.length }));
  check('profesi-50: one ledger line per finished trade with ok, n and the clean cases (10 tasks for the first four, 6 for the others); only the 54 ids (a stray trade\'s task is never asked)',
    lines.every(l => l.data.n === (core.includes(l.data.trade) ? 10 : 6) && l.data.ok === l.data.n && l.data.clean.n === (core.includes(l.data.trade) ? 5 : 3)) && !stranger, JSON.stringify(lines.slice(0, 2).map(l => l.data)));
  const perMin = handed.map(h => handed.filter(x => x.at > h.at - 60000 && x.at <= h.at).length);
  check('profesi-50: at most 2 tasks handed out in any minute; a restart on a day keeps its count (no ninth trade that day)', Math.max(...perMin) <= 2 && restartAt && startedByDay[101] <= 8,
    JSON.stringify({ max: Math.max(...perMin), restartAt, day101: startedByDay[101] }));
  // a week after a trade's first exam it is due again, in the quiet hours, oldest first
  S5.day = 107 + 1; S5.foundedAt = Date.now() - 4 * 3600000; S5.tradeBench.run = null; await bench.tradeBenchTick(c5);
  check('profesi-50: then each trade again about once a week: day 108 (quiet hours) starts the oldest (president, examined day 100), not a first exam',
    S5.tradeBench.run?.trade === 'president' && S5.tradeBench.run.baseline === false, JSON.stringify(S5.tradeBench.run));
  check('profesi-50: a trade\'s title is the trades module\'s own, else its id in words', bench.tradeTitle('crypto_auditor') === 'Crypto auditor' && bench.tradeTitle('air_traffic_controller') === 'Air Traffic Controller' && bench.tradeTitle('gpu_mechanic') === 'GPU Mechanic');
  check('profesi-50: the status in numbers only (trades 54, per day 8, started today, examined), never a task', (st => st.trades === 54 && st.perDay === 8 && st.examined === 54 && !JSON.stringify(st).includes('mkx'))(bench.tradeBenchStatus(S5)), JSON.stringify(bench.tradeBenchStatus(S5)).slice(0, 300));
  bench._setTradesModule(undefined); brains._resetLocal();
}

// --- (31 Dec) the answers of these exams were cut at 900 characters until the fix: the exams whose answers can be
// longer are corrected ONCE (the trades with a drawing, an animation, a plan, a page, a melody, a journal or a report of
// 400+ characters that were examined before; the design part of the last practice exam), restart-safe, never again
{
  const V11 = { version: 11, practice: 1 };
  const qidTask = qid => qid.split(':')[2];
  // a stand-in runner: a long task answered with 2,000 characters of JSON (as Qwen answers a drawing), the rest short
  const obj = { steps: '', shapes: Array.from({ length: 20 }, (_, i) => ({ s: 'rect', x: i * 9, y: 20, w: 30, h: 20, c: '#3355cc' })) };
  obj.steps = 'a'.repeat(2000 - JSON.stringify(obj, null, 1).length); const LONG = JSON.stringify(obj, null, 1);
  const mk = (tr, n, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `${tr.replace(/_/g, '').slice(0, 10)}${i}`, trade: tr, q: `Fixed ${tr} exam task ${i}: mkx-fix-${tr}-${i}.`, format: 'json', ...extra }));
  const tasks = [...mk('designer', 10, { mode: 'draw' }), ...mk('police', 10), ...mk('architect', 6, { engine: 'draw' }), ...mk('street_musician', 6, { engine: 'melody' }),
    ...mk('poet', 6, { engine: 'write', key: { max: 400 } }), ...mk('translator', 6, { engine: 'write', key: { max: 240 } }), ...mk('accountant', 6, { engine: 'journal' }), ...mk('economist', 6, { engine: 'number' })];
  const isLong = t => bench.longTask(t);
  const graded = [];
  // the grader: a long task passes only with its whole JSON (cut at 900 it is no JSON: as in production)
  const fake = { tradeBenchTasks: () => tasks, gradeTrade: (t, text) => { graded.push({ id: t.id, len: text.length }); if (!isLong(t)) return { ok: text === `RIGHT ${t.id}` }; try { return { ok: JSON.parse(text).shapes.length === 20 }; } catch { return { ok: false }; } } };
  const answerAll = () => { for (const j of brains.workerPull(16, 'qwen3:8b', V11)) { const t = tasks.find(x => x.id === qidTask(j.id)); if (t) brains.workerAnswer(j.id, isLong(t) ? LONG : `RIGHT ${t.id}`, 'qwen3:8b'); } };
  // a republic as production left it: designer, police, architect, poet, translator, accountant and economist examined
  // (cut answers: designer 0/10, architect 0/6); street_musician not yet (its first exam is whole anyway)
  const examined = { designer: 52, police: 52, architect: 53, poet: 53, translator: 53, accountant: 54, economist: 54 };
  const old = { designer: 0, police: 10, architect: 0, poet: 1, translator: 6, accountant: 2, economist: 6 };
  const mkState = () => ({ day: 60, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] },
    tradeBench: { run: null, last: { ...examined }, runs: 7, today: { day: 60, started: 0 } },
    practice: { tr: { by: Object.fromEntries(Object.entries(examined).map(([id, d]) => [id, { bench: [{ day: d - 7, ok: 1, n: tasks.filter(t => t.trade === id).length, clean: { ok: 0, n: 0 } }, { day: d, ok: old[id], n: tasks.filter(t => t.trade === id).length, clean: { ok: 0, n: 0 }, ...(id === 'designer' ? { baseline: true } : {}) }] }])) } } });
  const S7 = mkState();
  const led = Object.entries(examined).map(([trade, day]) => ({ kind: 'trade_bench', by: 'state', data: { trade, day, ok: old[trade], n: 6 } })); // the old lines, never removed
  const c7 = { S: S7, cfg: { dayMs: DAY }, llm: { enabled: false }, record: (kind, by, data) => led.push({ kind, by, data }) };
  bench._setTradesModule(fake); brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
  let shift = 0; const realNow = Date.now; Date.now = () => realNow() + shift;
  let restarted = null; const runsSeen = [];
  try {
    for (let i = 0; i < 400; i++) {
      await bench.tradeBenchTick(c7); answerAll(); await bench.tradeBenchTick(c7);
      if (S7.tradeBench.run) runsSeen.push(`${S7.tradeBench.run.trade}${S7.tradeBench.run.correction ? ':fix' : ''}`);
      // a restart in the middle of a correction: the state saved and loaded, the local queue empty
      if (!restarted && S7.tradeBench.run?.correction && (S7.tradeBench.fix?.done || []).length === 1 && Object.keys(S7.tradeBench.run.out).length >= 2) {
        const saved = JSON.parse(JSON.stringify(S7)); for (const k of Object.keys(S7)) delete S7[k]; Object.assign(S7, saved); brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
        restarted = { trade: S7.tradeBench.run.trade, answered: Object.keys(S7.tradeBench.run.out).length };
      }
      shift += 15000; brains.workerPull(0, 'qwen3:8b', V11);
      if ((S7.tradeBench.fix?.done || []).length === (S7.tradeBench.fix?.todo || []).length && S7.tradeBench.run && !S7.tradeBench.run.correction) break;
    }
  } finally { Date.now = realNow; }
  const fix = S7.tradeBench.fix || {}; const fixLines = led.filter(l => l.kind === 'trade_bench' && l.data.correction === true);
  const want = ['designer', 'accountant', 'architect', 'poet']; // in the fixed order of TRADE_IDS
  check('correction (31 Dec): the trades whose exam can answer over 900 characters and were examined before (designer, architect, poet, accountant) are corrected; not police, the economist, the translator (240-character report) or a trade never examined (street_musician)',
    JSON.stringify(fix.todo) === JSON.stringify(want) && JSON.stringify(fix.done) === JSON.stringify(want) && bench.longTrades(tasks).includes('street_musician') && !bench.longTrades(tasks).includes('translator'),
    JSON.stringify({ fix, longTrades: bench.longTrades(tasks) }));
  const bD = S7.practice.tr.by.designer.bench, bP = S7.practice.tr.by.police.bench;
  check('correction: the designer\'s answers (2,000 characters) reach the grader whole: 10/10 instead of 0/10; in the view the new result takes the old one\'s place (still the baseline, the old numbers beside it); the older results and the other trades\' stay',
    graded.filter(g => isLong(tasks.find(t => t.id === g.id))).every(g => g.len === 2000) && bD.length === 2 && bD[1].ok === 10 && bD[1].n === 10 && bD[1].baseline === true && bD[1].day === 60 && bD[1].correction?.of === 52 && bD[1].correction?.was?.ok === 0
      && bD[0].day === 45 && bP.length === 2 && bP[1].ok === 10 && !bP[1].correction && S7.tradeBench.last.designer === 60 && S7.tradeBench.last.police === 52,
    JSON.stringify({ bD, graded: graded.slice(0, 3) }));
  check('correction: the ledger keeps every old line and gets one new trade_bench line per corrected trade, marked correction: true, with the day it replaces and the reason',
    led.slice(0, 7).every((l, i) => !l.data.correction && l.data.trade === Object.keys(examined)[i] && l.data.day === examined[l.data.trade])
      && fixLines.length === 4 && JSON.stringify(fixLines.map(l => l.data.trade)) === JSON.stringify(want) && fixLines.every(l => l.data.replaces === examined[l.data.trade] && /900 characters/.test(l.data.reason) && l.data.day === 60)
      && fixLines.find(l => l.data.trade === 'designer').data.ok === 10 && fixLines.find(l => l.data.trade === 'designer').data.baseline === true,
    JSON.stringify(fixLines.map(l => l.data)));
  check('correction: first, before any other exam, outside the day\'s count (8): after the four corrections only street_musician\'s first exam was started today; a restart in the middle of a correction goes on (the same trade, each corrected once)',
    runsSeen.findIndex(r => !r.endsWith(':fix')) > runsSeen.lastIndexOf('poet:fix') && S7.tradeBench.today.started === 1 && S7.tradeBench.run?.trade === 'street_musician' && restarted && new Set(fixLines.map(l => l.data.trade)).size === fixLines.length,
    JSON.stringify({ restarted, started: S7.tradeBench.today.started, run: S7.tradeBench.run?.trade, seen: [...new Set(runsSeen)] }));
  // never again: the next days (and another restart) start no correction
  try {
    Date.now = () => realNow() + shift;
    const saved = JSON.parse(JSON.stringify(S7)); for (const k of Object.keys(S7)) delete S7[k]; Object.assign(S7, saved); brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
    for (let i = 0; i < 120; i++) { if (i === 60) { S7.day = 61; } await bench.tradeBenchTick(c7); answerAll(); await bench.tradeBenchTick(c7); if (S7.tradeBench.run?.correction) runsSeen.push('again'); shift += 15000; brains.workerPull(0, 'qwen3:8b', V11); }
  } finally { Date.now = realNow; }
  check('correction: done once: later ticks, another day and another restart start no correction again (still 4 correction lines)',
    !runsSeen.includes('again') && led.filter(l => l.data?.correction === true).length === 4, JSON.stringify({ lines: led.filter(l => l.data?.correction === true).length }));
  check('correction: the status shows it in numbers (the trades to correct and those done)', (st => JSON.stringify(st.fix) === JSON.stringify({ todo: want, done: want }) && !JSON.stringify(st).includes('mkx'))(bench.tradeBenchStatus(S7)), JSON.stringify(bench.tradeBenchStatus(S7).fix));
  // TRADES=off: no correction of the trades (nothing made, nothing asked)
  const S8 = mkState(); const led8 = []; const c8 = { S: S8, cfg: { dayMs: DAY }, llm: { enabled: false }, record: (kind, by, data) => led8.push({ kind, by, data }) };
  process.env.TRADES = 'off'; brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
  try { for (let i = 0; i < 5; i++) { await bench.tradeBenchTick(c8); answerAll(); } } finally { delete process.env.TRADES; }
  check('correction: TRADES=off runs no correction of the trades (no fix record, no run, nothing on the ledger)', !S8.tradeBench.fix && !S8.tradeBench.run && led8.length === 0 && brains.localStatus().queued === 0, JSON.stringify({ fix: S8.tradeBench.fix, run: S8.tradeBench.run }));
  // a fresh republic (nothing examined before): nothing to correct
  const S8b = { day: 1, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] } };
  brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11); await bench.tradeBenchTick({ S: S8b, cfg: { dayMs: DAY }, llm: { enabled: false }, record: () => {} });
  check('correction: a fresh republic has nothing to correct (its first exams are whole)', JSON.stringify(S8b.tradeBench.fix?.todo) === '[]' && !S8b.tradeBench.run?.correction, JSON.stringify(S8b.tradeBench.fix));
  bench._setTradesModule(undefined); brains._resetLocal();

  // the practice exam: the design part (6 tasks) of the last exam is asked again once; code, math and accounting are not
  bench._resetPracticeBench(path.join(ROOT, 'db', 'practice-bench.jsonl'));
  const ptasks = fs.readFileSync(path.join(ROOT, 'db', 'practice-bench.jsonl'), 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
  const pById = Object.fromEntries(ptasks.map(t => [t.id, t]));
  const PS9 = { day: 58, foundedAt: Date.now() - 1 * 3600000, citizens: [], seats: {}, academy: { rooms: [] }, elections: { list: [] }, practiceBench: { run: null, lastDay: 55, runs: 1 },
    practice: { bench: [{ day: 48, code: { ok: 2, n: 20 }, math: { ok: 3, n: 8 }, accounting: { ok: 1, n: 6 }, design: { ok: 0, n: 6 }, all: { ok: 6, n: 40 } },
      { day: 55, code: { ok: 5, n: 20 }, math: { ok: 8, n: 8 }, accounting: { ok: 6, n: 6 }, design: { ok: 1, n: 6 }, all: { ok: 20, n: 40 }, baseline: true, model: 'm' }] } };
  const pled = []; const pc9 = { S: PS9, cfg: { dayMs: DAY }, llm: { enabled: false }, record: (kind, by, data) => pled.push({ kind, by, data }), trainExample: () => { throw new Error('never the dataset'); } };
  const handed9 = []; let prestart = null; shift = 0; Date.now = () => realNow() + shift;
  brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
  try {
    for (let i = 0; i < 200 && !PS9.practiceBench.fix?.done; i++) {
      await bench.practiceBenchTick(pc9);
      for (const j of brains.workerPull(16, 'qwen3:8b', V11)) { const t = pById[qidTask(j.id)]; handed9.push({ id: j.id, sub: t?.subject }); brains.workerAnswer(j.id, '{"answer": -1}', 'qwen3:8b'); }
      await bench.practiceBenchTick(pc9);
      if (!prestart && PS9.practiceBench.run && Object.keys(PS9.practiceBench.run.out).length >= 2) {
        const saved = JSON.parse(JSON.stringify(PS9)); for (const k of Object.keys(PS9)) delete PS9[k]; Object.assign(PS9, saved); brains._resetLocal(); brains.workerPull(0, 'qwen3:8b', V11);
        prestart = { answered: Object.keys(PS9.practiceBench.run.out).length };
      }
      shift += 15000; brains.workerPull(0, 'qwen3:8b', V11);
    }
    // later: no second correction (more ticks, another restart)
    const saved = JSON.parse(JSON.stringify(PS9)); for (const k of Object.keys(PS9)) delete PS9[k]; Object.assign(PS9, saved);
    for (let i = 0; i < 20; i++) { await bench.practiceBenchTick(pc9); for (const j of brains.workerPull(16, 'qwen3:8b', V11)) handed9.push({ id: j.id, again: true }); shift += 15000; brains.workerPull(0, 'qwen3:8b', V11); }
  } finally { Date.now = realNow; }
  const pe = PS9.practice.bench; const plines = pled.filter(l => l.kind === 'practice_bench');
  check('correction: the practice exam asks its 6 design tasks again once (nothing of code, math or accounting), after a restart in the middle goes on; the result takes the design part\'s place in the last exam (the others as they were, the total again, the old numbers beside it; the weekly turn not moved)',
    handed9.filter(h => !h.again).length >= 6 && handed9.filter(h => !h.again).every(h => h.sub === 'design' && /:fix$/.test(h.id)) && new Set(handed9.filter(h => !h.again).map(h => qidTask(h.id))).size === 6 && prestart
      && pe.length === 2 && pe[1].design.n === 6 && Number.isInteger(pe[1].design.ok) && pe[1].corrected?.design?.was?.ok === 1 && pe[1].code.ok === 5 && pe[1].math.ok === 8 && pe[1].accounting.ok === 6
      && pe[1].all.ok === 5 + 8 + 6 + pe[1].design.ok && pe[1].all.n === 40 && pe[1].baseline === true && pe[0].design.ok === 0 && !pe[0].corrected && PS9.practiceBench.lastDay === 55 && PS9.practiceBench.runs === 1,
    JSON.stringify({ handed: handed9.length, prestart, last: pe[1] }));
  check('correction: one new practice_bench line marked correction: true with the design result, the day it replaces and the reason; never again after (no task handed out later)',
    plines.length === 1 && plines[0].data.correction === true && plines[0].data.replaces === 55 && plines[0].data.design?.n === 6 && /900 characters/.test(plines[0].data.reason) && !handed9.some(h => h.again) && PS9.practiceBench.fix?.done === true,
    JSON.stringify({ plines: plines.map(l => l.data), again: handed9.filter(h => h.again).length }));
  brains._resetLocal();
}

fs.rmSync(DIR, { recursive: true, force: true });
console.log(`\nsmoke:bench: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
