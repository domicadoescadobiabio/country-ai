// The daily fixed exam (owner, 16 Nov): the same 325 multiple-choice questions (28 fields, frozen in db/bench.jsonl,
// a byte-for-byte copy of lora-lab/bench/bench-fixed.jsonl: {id, q, key, domain} per line) are put to the local brain
// once a republic day, in the quiet hours (from BENCH_HOUR, default 03:00 republic time), so the owner can see whether
// the brain (and its LoRA adapters) gets better day by day. Each question goes through think(..., paid: false) like a
// citizen's school question: lowest priority (behind exams, votes and daily life), the runner picks the field's adapter
// from the domain. Never a paid API: while the local brain is offline the run simply waits. BENCH_INFLIGHT questions are
// out at a time. A question the brain gave up on (queue full, too slow) is asked again later; a run that crosses midnight
// keeps the day it started. S.bench.history keeps the last 120 runs; each finished run is on the ledger ('bench').
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { think, localOnline, localStatus, cleanCheckJob } from './brains.ts';
import { clamp } from './util.ts';
import { gradeTask, taskFormat, practiceOn, P as practiceState, SUBJECTS } from './practice.ts';
import type { Ctx, State } from './types.ts';

const envNum = (k: string, d: number, lo: number, hi: number) => { const v = Number(process.env[k]); return process.env[k] != null && process.env[k] !== '' && Number.isFinite(v) ? clamp(v, lo, hi) : d; };
export const BENCH_HOUR = envNum('BENCH_HOUR', 3, 0, 23);
export const BENCH_INFLIGHT = Math.round(envNum('BENCH_INFLIGHT', 8, 1, 64));
const KEEP = 120;
export const benchFile = () => process.env.BENCH_FILE || fileURLToPath(new URL('../db/bench.jsonl', import.meta.url));

// the questions, read once: only well-formed lines ({id, q, key A-D, domain}); null when the file is missing
let QUESTIONS: { id: string; q: string; key: string; domain: string }[] | null | undefined;
export function benchQuestions() {
  if (QUESTIONS !== undefined) return QUESTIONS;
  try {
    const out = [];
    for (const line of fs.readFileSync(benchFile(), 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const x = JSON.parse(line);
      if (x && typeof x.id === 'string' && typeof x.q === 'string' && /^[A-D]$/.test(x.key) && typeof x.domain === 'string') out.push({ id: x.id, q: x.q, key: x.key, domain: x.domain });
    }
    QUESTIONS = out.length ? out : null;
  } catch { QUESTIONS = null; }
  return QUESTIONS;
}
export const _resetBench = (file?: string) => { QUESTIONS = undefined; if (file) process.env.BENCH_FILE = file; }; // tests

export function B(S: State) {
  const b = ((S as any).bench ||= {});
  b.history ||= []; b.run ??= null; b.lastDay ??= 0;
  return b;
}
// the republic's hour now (0-24), on the clock of the day (the anchor follows the local wall clock, see util.ts)
const hourNow = (S: State, dayMs: number) => ((((Date.now() - (S.foundedAt || Date.now())) % dayMs) + dayMs) % dayMs) / dayMs * 24;
// who sits the exam: nobody's own brain, no office, no wallet; only an id for the local queue
const EXAMINEE: any = { id: 'bench', name: 'Republic bench', office: null, status: 'free', brain: null, training: [], quals: {}, traits: {} };
const SYSTEM = 'You are taking a fixed multiple-choice test. Answer with the letter of the right option first.';

// one step (every tick of the republic): start the day's run in the quiet hours, hand out and collect answers
export async function benchTick(ctx: Ctx) {
  const { S } = ctx; const b = B(S); const Q = benchQuestions();
  if (!Q) { b.status = 'no questions file'; return null; }
  if (!b.run) {
    if (b.lastDay >= S.day) { b.status = 'done today'; return null; }
    if (hourNow(S, ctx.cfg?.dayMs || 86400000) < BENCH_HOUR) { b.status = 'waiting for the quiet hours'; return null; }
    if (!localOnline()) { b.status = 'waiting for the local brain'; return null; }
    b.run = { day: S.day, startedAt: Date.now(), next: 0, open: [], answers: {}, model: null };
  }
  const run = b.run;
  if (!localOnline()) { b.status = 'paused: the local brain is offline'; return null; }
  b.status = 'running';
  // collect what came back; a question the brain gave up on goes back to be asked again
  const still = [];
  for (const i of run.open) {
    const item = Q[i];
    const r: any = await think(ctx, EXAMINEE, `bench:${run.day}:${item.id}`, { system: SYSTEM, user: item.q, kind: 'bench', format: 'letter', paid: false, domain: item.domain });
    if (r?.pending) { still.push(i); continue; }
    if (!r?.text) { run.retry = [...(run.retry || []), i]; continue; }
    const m = String(r.text).match(/^\W*([A-D])\b/i);
    run.answers[item.id] = m ? m[1].toUpperCase() : '?';
    if (r.engine && !run.model) run.model = String(r.engine).replace(/^local:/, '').slice(0, 60);
  }
  run.open = still;
  // hand out more, up to BENCH_INFLIGHT at a time
  while (run.open.length < BENCH_INFLIGHT) {
    let i: number;
    if (run.next < Q.length) i = run.next++;
    else if (run.retry?.length) i = run.retry.shift();
    else break;
    const item = Q[i];
    const r: any = await think(ctx, EXAMINEE, `bench:${run.day}:${item.id}`, { system: SYSTEM, user: item.q, kind: 'bench', format: 'letter', paid: false, domain: item.domain });
    if (r?.pending) run.open.push(i);
    else if (r?.text) { const m = String(r.text).match(/^\W*([A-D])\b/i); run.answers[item.id] = m ? m[1].toUpperCase() : '?'; }
    else { (run.retry ||= []).push(i); break; } // the queue has no room now: try again next tick
  }
  if (Object.keys(run.answers).length < Q.length) return { asked: Object.keys(run.answers).length, total: Q.length };
  // the run is complete: score it
  const byDomain: Record<string, [number, number]> = {}; let right = 0;
  for (const item of Q) { const ok = run.answers[item.id] === item.key; if (ok) right++; const d = (byDomain[item.domain] ||= [0, 0]); if (ok) d[0]++; d[1]++; }
  const rn: any = localStatus().runner || {};
  const entry = { day: run.day, date: new Date().toISOString().slice(0, 10), score: Math.round(right / Q.length * 1000) / 10, right, total: Q.length, byDomain,
    adapters: Array.isArray(rn.adapters) ? rn.adapters.slice(0, 32) : rn.adapter ? [rn.adapter] : [], model: run.model || localStatus().model || null, minutes: Math.round((Date.now() - run.startedAt) / 6000) / 10 };
  b.history.push(entry); if (b.history.length > KEEP) b.history.splice(0, b.history.length - KEEP);
  b.lastDay = run.day; b.run = null; b.status = 'done today';
  ctx.record?.('bench', 'state', { day: entry.day, score: entry.score, right, total: entry.total, model: entry.model, adapters: entry.adapters });
  return entry;
}
// GET /api/bench and the live stream
export function benchView(S: State, n = 120) {
  const b = B(S); const Q = benchQuestions();
  const history = b.history.slice(-clamp(Math.round(Number(n) || KEEP), 1, KEEP));
  return { latest: history.at(-1) || null, history, status: b.status || 'idle', questions: Q ? Q.length : 0,
    running: b.run ? { day: b.run.day, answered: Object.keys(b.run.answers).length, total: Q ? Q.length : 0 } : null };
}
export function benchSummary(S: State) {
  const v = benchView(S, 1);
  return { latest: v.latest ? { day: v.latest.day, score: v.latest.score, total: v.latest.total } : null, status: v.status, running: v.running };
}

// ---------------------------------------------------------------- the weekly practice exam (pelajaran-praktik P6)
// 40 fixed tasks (db/practice-bench.jsonl: 20 code, 8 math, 6 accounting, 6 design, from families never taught) put
// to the local brain once a week in the quiet hours, and once at once after the first release that has them (the
// baseline, before anyone has learnt from practice). Slowly: at most PRACTICE_BENCH_PER_MIN (2) handed out a minute, at
// most 2 out at a time, lowest priority like the daily exam (behind daily life, Academy exams and votes). Code tasks go
// with their tests to a runner that tests code (practice >= 1; the server never runs code) and wait for one; each
// answer is judged by src/practice.ts's own checkers. A task the brain gave up on is asked again (at most 3 times, then
// it counts as failed). The result per kind (code, math, accounting, design: right / asked) with its day and date goes
// to S.practice.bench (/api/state.school.practice.bench) and the ledger; the tasks and their keys are never in the
// state, an API or the training set (brains.ts saveExample refuses their words).
export const PRACTICE_BENCH_DAYS = Math.round(envNum('PRACTICE_BENCH_DAYS', 7, 1, 60));
export const PRACTICE_BENCH_PER_MIN = envNum('PRACTICE_BENCH_PER_MIN', 2, 0.1, 2);
const PB_INFLIGHT = 2, PB_TRIES = 3, PB_KEEP = 60;
export const practiceBenchFile = () => process.env.PRACTICE_BENCH_FILE || fileURLToPath(new URL('../db/practice-bench.jsonl', import.meta.url));
let PTASKS: any[] | null | undefined;
// the tasks, read once: only well-formed ones (a code task needs valid tests, a number an answer, a journal its
// entries, a design its texts); null when the file is missing or holds none
export function practiceBenchTasks() {
  if (PTASKS !== undefined) return PTASKS;
  try {
    const out: any[] = [];
    for (const line of fs.readFileSync(practiceBenchFile(), 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let x: any; try { x = JSON.parse(line); } catch { continue; }
      if (!x || typeof x.id !== 'string' || !/^[a-z0-9_-]{1,20}$/i.test(x.id) || !(SUBJECTS as readonly string[]).includes(x.subject) || typeof x.q !== 'string' || x.q.length < 10) continue;
      if (x.subject === 'code' && !(x.check && cleanCheckJob(x.check))) continue;
      if (x.mode === 'number' && !Number.isFinite(Number(x.answer))) continue;
      if (x.mode === 'journal' && !Array.isArray(x.entries)) continue;
      if (x.subject === 'design' && !Array.isArray(x.texts)) continue;
      out.push(x);
    }
    PTASKS = out.length ? out : null;
  } catch { PTASKS = null; }
  return PTASKS;
}
export const _resetPracticeBench = (file?: string) => { PTASKS = undefined; if (file) process.env.PRACTICE_BENCH_FILE = file; }; // tests
// the run's own record (ids and outcomes only: never a task, a key or an answer's text)
export function PB(S: State) {
  const b = ((S as any).practiceBench ||= {});
  b.run ??= null; b.lastDay ??= null; b.runs ??= 0;
  return b;
}
const PB_EXAMINEE: any = { id: 'pbench', name: 'Republic practice exam', office: null, status: 'free', brain: null, training: [], quals: {}, traits: {} };
const PB_SYSTEM = 'You are taking a fixed practice test. Think for yourself and answer exactly in the format asked.';
const runnerTestsCode = () => Number(localStatus().runner?.practice) >= 1;
// (31 Dec) the correction of the design part, made once: todo when an exam ran (or was running) before the fix
function practiceFix(S: State) {
  const b = PB(S);
  if (!b.fix || b.fix.v !== 1) b.fix = { v: 1, day: S.day, todo: b.lastDay != null || !!b.run, done: false };
  return b.fix;
}
// ask one task (or collect its answer): 'pending', 'retry' (the brain gave up, or the code was not tested) or the outcome
async function askPractice(ctx: Ctx, day: number, t: any, fix = false) {
  const r: any = await think(ctx, PB_EXAMINEE, `pbench:${day}:${t.id}${fix ? ':fix' : ''}`, { system: PB_SYSTEM, user: t.q, kind: 'bench', format: taskFormat(t), paid: false, domain: `practice_${t.subject}`, distill: false,
    ...(t.subject === 'code' && t.check ? { check: t.check } : {}) } as any);
  if (r?.pending) return 'pending';
  if (!r?.text) return 'retry';
  let g: any; try { g = gradeTask(t, String(r.text), r.check || null); } catch { g = { ok: false }; }
  if (t.subject === 'code' && g?.untested) return 'retry';
  return g?.ok ? 'ok' : 'fail';
}
export async function practiceBenchTick(ctx: Ctx) {
  const { S } = ctx; const b = PB(S);
  if (!practiceOn()) { b.status = 'practice is off'; return null; }
  const T = practiceBenchTasks(); if (!T) { b.status = 'no practice exam file'; return null; }
  const now = Date.now();
  // (31 Dec) the design part of the last exam before the fix is asked again ONCE (its answers were cut at 900
  // characters); code (whole up to 4,000 with its check), math and accounting are not
  const fix = practiceFix(S);
  if (!b.run && fix.todo && !fix.done && b.lastDay != null && T.some(t => t.subject === 'design') && localOnline()) {
    b.run = { day: S.day, startedAt: now, baseline: false, correction: 'design', next: 0, open: [], out: {}, tries: {}, lastAskAt: 0 };
  }
  if (!b.run) {
    // the first run (the baseline) at once; then once every PRACTICE_BENCH_DAYS days, in the quiet hours
    const first = b.lastDay == null;
    if (!first && S.day - b.lastDay < PRACTICE_BENCH_DAYS) { b.status = 'waiting for next week'; return null; }
    if (!first && hourNow(S, ctx.cfg?.dayMs || 86400000) < BENCH_HOUR) { b.status = 'waiting for the quiet hours'; return null; }
    if (!localOnline()) { b.status = 'waiting for the local brain'; return null; }
    if (!runnerTestsCode()) { b.status = 'waiting for a runner that tests code'; return null; }
    b.run = { day: S.day, startedAt: now, baseline: first, next: 0, open: [], out: {}, tries: {}, lastAskAt: 0 };
  }
  const run = b.run;
  if (!localOnline()) { b.status = 'paused: the local brain is offline'; return null; }
  b.status = 'running';
  const fixing = run.correction === 'design';
  const TT = fixing ? T.filter(t => t.subject === 'design') : T;
  const byId = new Map(TT.map(t => [t.id, t]));
  // a try the brain gave up on counts; a code task while the runner cannot test code does not (it waits for one)
  const gaveUp = (t: any) => { if (t.subject === 'code' && !runnerTestsCode()) return; run.tries[t.id] = (run.tries[t.id] || 0) + 1; if (run.tries[t.id] >= PB_TRIES) run.out[t.id] = 'fail'; };
  // collect what came back
  const still: string[] = [];
  for (const id of run.open) {
    const t = byId.get(id); if (!t) continue;
    const o = await askPractice(ctx, run.day, t, fixing);
    if (o === 'pending') { still.push(id); continue; }
    if (o === 'retry') { gaveUp(t); continue; }
    run.out[id] = o;
  }
  run.open = still;
  // hand out the next one: at most PRACTICE_BENCH_PER_MIN a minute, PB_INFLIGHT at a time; code only to a runner that tests it
  if (mayAsk(S, now)) {
    const waiting = TT.filter(t => !(t.id in run.out) && !run.open.includes(t.id) && (t.subject !== 'code' || runnerTestsCode()));
    const t = waiting[0];
    if (t) {
      noteAsked(S, now);
      const o = await askPractice(ctx, run.day, t, fixing);
      if (o === 'pending') run.open.push(t.id);
      else if (o === 'retry') gaveUp(t);
      else run.out[t.id] = o;
    }
  }
  if (TT.some(t => !(t.id in run.out))) return { asked: TT.filter(t => t.id in run.out).length, total: TT.length };
  if (fixing) {
    // the correction is complete: its design result takes the old one's place in the last exam's entry (the other
    // kinds as they were, the total again), the old numbers kept beside it; the ledger keeps the old line and gets a
    // new practice_bench line marked as a correction, with the reason. The weekly turn is not moved
    const design = { ok: TT.filter(t => run.out[t.id] === 'ok').length, n: TT.length };
    const ps = practiceState(S); const oldDay = b.lastDay;
    let i = -1; for (let k = ps.bench.length - 1; k >= 0; k--) if (ps.bench[k]?.day === oldDay) { i = k; break; }
    let fixed: any = null;
    if (i >= 0) {
      const e: any = ps.bench[i]; const was = e.design ? { ok: Number(e.design.ok) || 0, n: Number(e.design.n) || 0 } : null;
      e.design = design;
      e.all = { ok: SUBJECTS.reduce((n, s) => n + (Number(e[s]?.ok) || 0), 0), n: SUBJECTS.reduce((n, s) => n + (Number(e[s]?.n) || 0), 0) };
      e.corrected = { design: { day: run.day, was } }; fixed = e;
    }
    fix.done = true; fix.doneDay = run.day; b.run = null; b.status = 'done';
    ctx.record?.('practice_bench', 'state', { day: run.day, design, correction: true, replaces: oldDay ?? null, reason: FIX_REASON, model: localStatus().model || null });
    return { correction: 'design', design, entry: fixed };
  }
  // the run is complete: right / asked per kind
  const kinds: any = {}; for (const s of SUBJECTS) kinds[s] = { ok: 0, n: 0 };
  for (const t of T) { const k = kinds[t.subject]; k.n++; if (run.out[t.id] === 'ok') k.ok++; }
  const all = { ok: SUBJECTS.reduce((n, s) => n + kinds[s].ok, 0), n: T.length };
  const entry = { day: run.day, date: new Date().toISOString().slice(0, 10), ...kinds, all, ...(run.baseline ? { baseline: true } : {}), model: localStatus().model || null, minutes: Math.round((now - run.startedAt) / 6000) / 10 };
  const ps = practiceState(S); ps.bench.push(entry); if (ps.bench.length > PB_KEEP) ps.bench.splice(0, ps.bench.length - PB_KEEP);
  b.lastDay = run.day; b.runs++; b.run = null; b.status = 'done';
  ctx.record?.('practice_bench', 'state', { day: entry.day, code: kinds.code, math: kinds.math, accounting: kinds.accounting, design: kinds.design, all, baseline: !!run.baseline, model: entry.model });
  return entry;
}
// The two practice exams (this one and the trade exam below) share one pace: at most PRACTICE_BENCH_PER_MIN handed out a
// minute and PB_INFLIGHT out at a time, in all (kept in the state: a restart keeps the pace)
function openTotal(S: State) { return (PB(S).run?.open?.length || 0) + (TB(S).run?.open?.length || 0); }
function mayAsk(S: State, now: number) { const b = PB(S); return openTotal(S) < PB_INFLIGHT && now - (Number(b.lastAskAt) || 0) >= 60000 / PRACTICE_BENCH_PER_MIN; }
function noteAsked(S: State, now: number) { PB(S).lastAskAt = now; }

// ---------------------------------------------------------------- the trade exam (pelajaran-profesi, stage 1)
// Ten fixed tasks a trade (president, military, police, designer) from db/trade-bench.jsonl, read through src/trades.ts
// (the People box: tradeBenchTasks(), gradeTrade()), which is loaded lazily: while it is missing or unfinished nothing
// here breaks, the exam just waits (status 'waiting for the trades module', tried again each minute). Each trade's
// first exam (its baseline) runs before that trade's lessons begin (the school asks tradeBenchReady), at any hour; then
// once every TRADE_BENCH_DAYS (7) days in the quiet hours. One trade at a time, its tasks at the shared pace above, the
// lowest priority, local brain only, a code task with its tests to a runner that tests code. Judged by gradeTrade; the
// clean cases (the right answer is "no attack / the code is safe / not enough evidence") are counted apart: ok, n and
// clean { ok, n } go to S.practice.tr.by[<trade>].bench (trades.ts TR: practiceView's trades[].bench) and the ledger
// ('trade_bench').
// The run keeps only ids and outcomes in the state, so a restart in the middle goes on where it was; the tasks, their
// keys and the answers are never in the state, an API, a lesson's prompt or the training set (brains.ts saveExample
// refuses their words).
// The 54 trades (pelajaran-profesi stage 1's four, and profesi-50.md's fifty: the binding ids) in their groups. Only
// these ids are ever examined or shown; the tasks, titles and graders come from src/trades.ts
export const TRADE_GROUPS: Record<string, string[]> = {
  core: ['president', 'military', 'police', 'designer'],
  digital: ['crypto_auditor', 'software_developer', 'code_reviewer', 'tester', 'sysadmin', 'data_cleaner', 'gpu_mechanic', 'firefighter', 'security_guard'],
  health: ['doctor', 'nurse', 'psychologist', 'pharmacist'],
  law: ['lawyer', 'notary', 'tax_officer', 'diplomat', 'urban_planner'],
  money: ['accountant', 'bank_teller', 'financial_auditor', 'economist', 'actuary', 'market_trader', 'shopkeeper'],
  knowledge: ['reporter', 'news_editor', 'translator', 'teacher', 'librarian', 'researcher', 'statistician', 'support_agent'],
  creative: ['architect', 'street_musician', 'poet', 'web_designer', 'game_designer', 'animator'],
  build: ['builder', 'electrician', 'mechanic', 'factory_worker', 'farmer', 'chef', 'courier_bot', 'train_driver', 'air_traffic_controller', 'recruiter', 'project_manager'],
};
export const TRADE_IDS: string[] = Object.values(TRADE_GROUPS).flat();
export const TRADE_GROUP_OF: Record<string, string> = Object.fromEntries(Object.entries(TRADE_GROUPS).flatMap(([g, ids]) => ids.map(id => [id, g])));
export const TRADE_BENCH_DAYS = Math.round(envNum('TRADE_BENCH_DAYS', 7, 1, 60));
// about 8 trades started a day in turn (54 trades: each about once a week); the first exams too
export const TRADE_BENCH_PER_DAY = Math.round(envNum('TRADE_BENCH_PER_DAY', 8, 1, 54));
// a trade's title: the trades module's own (TRADE_TITLE), else its id in words
export const tradeTitle = (id: string) => { const t = TRM?.TRADE_TITLE?.[id]; return typeof t === 'string' && t.trim() ? t.trim().slice(0, 40) : String(id).split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ').replace(/\bGpu\b/, 'GPU').replace(/\bBot\b/, 'bot'); };
export const tradesOn = () => String(process.env.TRADES ?? 'on').trim().toLowerCase() !== 'off';
let TRM: any; let TRM_AT = 0; let TTASKS: any[] | null = null;
async function tradesModule() {
  if (TRM) return TRM;
  if (TRM === null && Date.now() - TRM_AT < 60000) return null;
  TRM_AT = Date.now(); TTASKS = null;
  try { const m: any = await import('./trades.ts'); TRM = typeof m?.tradeBenchTasks === 'function' && typeof m?.gradeTrade === 'function' ? m : null; } catch { TRM = null; }
  return TRM;
}
export const _setTradesModule = (m: any) => { TRM = m === undefined ? undefined : m; TRM_AT = Date.now(); TTASKS = null; }; // tests
// the module's tasks, checked once: an id, a known trade, a question; a code task's tests in the contract's shape
function tradeTasks(m: any) {
  if (TTASKS) return TTASKS;
  let raw: any[] = []; try { const r = m.tradeBenchTasks(); raw = Array.isArray(r) ? r : []; } catch { raw = []; }
  const out = raw.filter(t => t && typeof t.id === 'string' && /^[a-z0-9_-]{1,24}$/i.test(t.id) && (TRADE_IDS as readonly string[]).includes(t.trade) && typeof t.q === 'string' && t.q.length >= 10
    && (t.check == null || !!cleanCheckJob(t.check)));
  TTASKS = out.length ? out : null; return TTASKS;
}
export function TB(S: State) {
  const b = ((S as any).tradeBench ||= {});
  b.run ??= null; b.last ||= {}; b.runs ??= 0;
  if (!b.today || b.today.day !== S.day) b.today = { day: S.day, started: 0 };
  return b;
}
// a trade's first exam is done (or trades are off): its lessons may begin
export const tradeBenchReady = (S: State, id: string) => !tradesOn() || Number.isInteger(TB(S).last?.[id]);
const TB_EXAMINEE: any = { id: 'tbench', name: 'Republic trade exam', office: null, status: 'free', brain: null, training: [], quals: {}, traits: {} };
const TB_SYSTEM = 'You are taking a fixed exam of your trade. Think for yourself and answer exactly in the format asked.';
// (31 Dec) Until the fix of 31 Dec every answer of these exams was cut at 900 characters (brains.ts workerAnswer; a
// practice_* answer is now kept whole up to PRACTICE_TEXT_MAX). A trade whose exam tasks can answer longer than that (a
// drawing, an animation, a floor plan, a page, a melody, a journal, a report of 400+ characters) and that was examined
// before the fix (or was being examined) is examined again ONCE: a correction, before any other exam, at any hour, not
// counted in the day's TRADE_BENCH_PER_DAY. Its result takes the old one's place in the view; the ledger keeps the old
// line and gets a new trade_bench line marked correction: true with the reason. Kept in S.tradeBench.fix (made once,
// the trades to correct and those done): a restart goes on, a finished correction never runs again. TRADES=off: none.
export const FIX_REASON = 'answers were cut at 900 characters before the fix of 31 Dec';
export const longTask = (t: any) => t?.mode === 'draw' || ['draw', 'melody', 'journal'].includes(t?.engine) || (t?.engine === 'write' && (Number(t?.key?.max) || 400) >= 400);
export const longTrades = (T: any[]) => TRADE_IDS.filter(id => T.some(t => t.trade === id && longTask(t)));
function tradeFix(S: State, T: any[]) {
  const b = TB(S);
  if (!b.fix || b.fix.v !== 1) b.fix = { v: 1, day: S.day, todo: longTrades(T).filter(id => Number.isInteger(b.last[id]) || b.run?.trade === id), done: [] };
  return b.fix;
}
async function askTrade(ctx: Ctx, m: any, day: number, t: any, fix = false) {
  const fmt = t.format === 'json' || t.format === 'text' ? t.format : (() => { try { return typeof m.taskFormat === 'function' ? m.taskFormat(t) : 'text'; } catch { return 'text'; } })();
  const r: any = await think(ctx, TB_EXAMINEE, `tbench:${day}:${t.id}${fix ? ':fix' : ''}`, { system: TB_SYSTEM, user: t.q, kind: 'bench', format: fmt === 'json' ? 'json' : 'text', paid: false, domain: `practice_${t.trade}`, distill: false,
    ...(t.check ? { check: t.check } : {}) } as any);
  if (r?.pending) return 'pending';
  if (!r?.text) return 'retry';
  let g: any; try { g = m.gradeTrade(t, String(r.text), r.check || null); } catch { g = { ok: false }; }
  if (t.check && g?.untested) return 'retry';
  return g?.ok ? 'ok' : 'fail';
}
export async function tradeBenchTick(ctx: Ctx) {
  const { S } = ctx; const b = TB(S);
  if (!tradesOn()) { b.status = 'trades are off'; return null; }
  const m = await tradesModule(); if (!m) { b.status = 'waiting for the trades module'; return null; }
  const T = tradeTasks(m); if (!T) { b.status = 'no trade exam tasks'; return null; }
  const now = Date.now();
  const fix = tradeFix(S, T);
  if (!b.run) {
    const has = (id: string) => T.some(t => t.trade === id);
    const needsCode = (id: string) => T.some(t => t.trade === id && t.check);
    // (31 Dec) first the corrections, once each, at any hour, outside the day's count of TRADE_BENCH_PER_DAY
    const fixNext = fix.todo.find((id: string) => !fix.done.includes(id) && has(id) && Number.isInteger(b.last[id]) && (!needsCode(id) || runnerTestsCode()));
    if (fixNext && localOnline()) { b.run = { trade: fixNext, day: S.day, startedAt: now, baseline: false, correction: true, open: [], out: {}, tries: {} }; }
  }
  if (!b.run) {
    // the next trade due, in turn: a trade without a first exam (any hour, in the fixed order of TRADE_IDS), else the one
    // whose last exam is oldest and at least TRADE_BENCH_DAYS old (quiet hours); at most TRADE_BENCH_PER_DAY started a day
    if (b.today.started >= TRADE_BENCH_PER_DAY) { b.status = 'done for today'; return null; }
    const quiet = hourNow(S, ctx.cfg?.dayMs || 86400000) >= BENCH_HOUR;
    const has = (id: string) => T.some(t => t.trade === id);
    const needsCode = (id: string) => T.some(t => t.trade === id && t.check);
    const order = (id: string) => TRADE_IDS.indexOf(id);
    const due = TRADE_IDS.filter(has).map(id => ({ id, last: b.last[id] })).filter(x => !Number.isInteger(x.last) || (S.day - x.last >= TRADE_BENCH_DAYS && quiet))
      .filter(x => !needsCode(x.id) || runnerTestsCode())
      .sort((x, y) => (Number.isInteger(x.last) ? 1 : 0) - (Number.isInteger(y.last) ? 1 : 0) || (Number(x.last) || 0) - (Number(y.last) || 0) || order(x.id) - order(y.id));
    // (a trade without a first exam is held back only by its code tasks: it starts at any hour)
    if (!due.length) { b.status = TRADE_IDS.filter(has).some(id => !Number.isInteger(b.last[id])) ? 'waiting for a runner that tests code' : 'waiting for next week'; return null; }
    if (!localOnline()) { b.status = 'waiting for the local brain'; return null; }
    const pick = due[0];
    b.run = { trade: pick.id, day: S.day, startedAt: now, baseline: !Number.isInteger(pick.last), open: [], out: {}, tries: {} };
    b.today.started++;
  }
  const run = b.run;
  if (!localOnline()) { b.status = 'paused: the local brain is offline'; return null; }
  b.status = 'running';
  const mine = T.filter(t => t.trade === run.trade);
  const byId = new Map(mine.map(t => [t.id, t]));
  const gaveUp = (t: any) => { if (t.check && !runnerTestsCode()) return; run.tries[t.id] = (run.tries[t.id] || 0) + 1; if (run.tries[t.id] >= PB_TRIES) run.out[t.id] = 'fail'; };
  // collect what came back (after a restart the open ones are asked again under the same id)
  const still: string[] = [];
  for (const id of run.open) {
    const t = byId.get(id); if (!t) continue;
    const o = await askTrade(ctx, m, run.day, t, !!run.correction);
    if (o === 'pending') { still.push(id); continue; }
    if (o === 'retry') { gaveUp(t); continue; }
    run.out[id] = o;
  }
  run.open = still;
  if (mayAsk(S, now)) {
    const t = mine.find(x => !(x.id in run.out) && !run.open.includes(x.id) && (!x.check || runnerTestsCode()));
    if (t) {
      noteAsked(S, now);
      const o = await askTrade(ctx, m, run.day, t, !!run.correction);
      if (o === 'pending') run.open.push(t.id); else if (o === 'retry') gaveUp(t); else run.out[t.id] = o;
    }
  }
  if (mine.some(t => !(t.id in run.out))) return { trade: run.trade, asked: Object.keys(run.out).length, total: mine.length };
  // the trade's exam is complete: right / asked, and the clean cases apart
  const ok = mine.filter(t => run.out[t.id] === 'ok').length;
  const clean = mine.filter(t => t.clean === true);
  const entry = { day: run.day, date: new Date().toISOString().slice(0, 10), ok, n: mine.length, clean: { ok: clean.filter(t => run.out[t.id] === 'ok').length, n: clean.length },
    ...(run.baseline ? { baseline: true } : {}), model: localStatus().model || null, minutes: Math.round((now - run.startedAt) / 6000) / 10 };
  if (run.correction) {
    // (31 Dec) a correction: its result takes the place of the exam it corrects in the view (a baseline stays the
    // baseline); the ledger keeps the old line and gets a new one marked as a correction, with the reason
    const oldDay = b.last[run.trade];
    let list: any[] | null = null;
    try { list = typeof m.TR === 'function' ? (m.TR(S).by[run.trade].bench ||= []) : null; } catch { list = null; }
    if (!list) { const ps: any = practiceState(S); const tr = (ps.tr ||= {}); tr.by ||= {}; const by = (tr.by[run.trade] ||= {}); list = (by.bench ||= []); }
    let i = -1; for (let k = list.length - 1; k >= 0; k--) if (list[k]?.day === oldDay) { i = k; break; }
    const old = i >= 0 ? list[i] : null;
    const fixed = { ...entry, ...(old?.baseline || run.baseline ? { baseline: true } : {}), correction: { of: oldDay ?? null, was: old ? { ok: Number(old.ok) || 0, n: Number(old.n) || 0 } : null } };
    if (i >= 0) list[i] = fixed; else { list.push(fixed); if (list.length > 20) list.splice(0, list.length - 20); }
    b.last[run.trade] = run.day; b.runs++;
    if (!fix.done.includes(run.trade)) fix.done.push(run.trade);
    ctx.record?.('trade_bench', 'state', { trade: run.trade, day: entry.day, ok, n: entry.n, clean: entry.clean, baseline: !!fixed.baseline, model: entry.model, correction: true, replaces: oldDay ?? null, reason: FIX_REASON });
    const done = run.trade; b.run = null; b.status = 'done';
    return { trade: done, ...fixed };
  }
  // kept where the trades' view reads it (src/trades.ts TR(S).by[<trade>].bench = S.practice.tr.by...); without that
  // function, at the same place by hand
  // (the trades module's own noteTradeBench when it has one: one way in, its own bound of 20)
  let stored = false;
  try { if (typeof m.noteTradeBench === 'function') { m.noteTradeBench(S, run.trade, entry); stored = true; } } catch { stored = false; }
  if (!stored) {
    let list: any[];
    try { list = typeof m.TR === 'function' ? (m.TR(S).by[run.trade].bench ||= []) : null; } catch { list = null; }
    if (!list) { const ps: any = practiceState(S); const tr = (ps.tr ||= {}); tr.by ||= {}; const by = (tr.by[run.trade] ||= {}); list = (by.bench ||= []); }
    list.push(entry); if (list.length > PB_KEEP) list.splice(0, list.length - PB_KEEP);
  }
  b.last[run.trade] = run.day; b.runs++;
  ctx.record?.('trade_bench', 'state', { trade: run.trade, day: entry.day, ok, n: entry.n, clean: entry.clean, baseline: !!run.baseline, model: entry.model });
  const done = run.trade; b.run = null; b.status = 'done';
  return { trade: done, ...entry };
}
// the trade exam in numbers, for /api/bench: never a task
export function tradeBenchStatus(S: State) {
  const b = TB(S);
  return { status: b.status || 'idle', everyDays: TRADE_BENCH_DAYS, perDay: TRADE_BENCH_PER_DAY, startedToday: b.today?.day === S.day ? b.today.started : 0, trades: TRADE_IDS.length,
    tasks: TTASKS ? TTASKS.length : 0, examined: Object.keys(b.last || {}).filter(id => TRADE_IDS.includes(id)).length, last: { ...b.last }, running: b.run ? { trade: b.run.trade, day: b.run.day, answered: Object.keys(b.run.out || {}).length, baseline: !!b.run.baseline, ...(b.run.correction ? { correction: true } : {}) } : null,
    fix: b.fix ? { todo: (b.fix.todo || []).filter((id: string) => TRADE_IDS.includes(id)), done: (b.fix.done || []).filter((id: string) => TRADE_IDS.includes(id)) } : null };
}

// the run in numbers (its status and progress), for /api/bench: never a task
export function practiceBenchStatus(S: State) {
  const b = PB(S); const T = practiceBenchTasks();
  return { status: b.status || 'idle', lastDay: b.lastDay, everyDays: PRACTICE_BENCH_DAYS, tasks: T ? T.length : 0, running: b.run ? { day: b.run.day, answered: Object.keys(b.run.out || {}).length, total: T ? T.length : 0, baseline: !!b.run.baseline } : null };
}
