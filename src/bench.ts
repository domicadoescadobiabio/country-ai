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
// ask one task (or collect its answer): 'pending', 'retry' (the brain gave up, or the code was not tested) or the outcome
async function askPractice(ctx: Ctx, day: number, t: any) {
  const r: any = await think(ctx, PB_EXAMINEE, `pbench:${day}:${t.id}`, { system: PB_SYSTEM, user: t.q, kind: 'bench', format: taskFormat(t), paid: false, domain: `practice_${t.subject}`, distill: false,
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
  const byId = new Map(T.map(t => [t.id, t]));
  // a try the brain gave up on counts; a code task while the runner cannot test code does not (it waits for one)
  const gaveUp = (t: any) => { if (t.subject === 'code' && !runnerTestsCode()) return; run.tries[t.id] = (run.tries[t.id] || 0) + 1; if (run.tries[t.id] >= PB_TRIES) run.out[t.id] = 'fail'; };
  // collect what came back
  const still: string[] = [];
  for (const id of run.open) {
    const t = byId.get(id); if (!t) continue;
    const o = await askPractice(ctx, run.day, t);
    if (o === 'pending') { still.push(id); continue; }
    if (o === 'retry') { gaveUp(t); continue; }
    run.out[id] = o;
  }
  run.open = still;
  // hand out the next one: at most PRACTICE_BENCH_PER_MIN a minute, PB_INFLIGHT at a time; code only to a runner that tests it
  if (run.open.length < PB_INFLIGHT && now - (run.lastAskAt || 0) >= 60000 / PRACTICE_BENCH_PER_MIN) {
    const waiting = T.filter(t => !(t.id in run.out) && !run.open.includes(t.id) && (t.subject !== 'code' || runnerTestsCode()));
    const t = waiting[0];
    if (t) {
      run.lastAskAt = now;
      const o = await askPractice(ctx, run.day, t);
      if (o === 'pending') run.open.push(t.id);
      else if (o === 'retry') gaveUp(t);
      else run.out[t.id] = o;
    }
  }
  if (Object.keys(run.out).length < T.length) return { asked: Object.keys(run.out).length, total: T.length };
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
// the run in numbers (its status and progress), for /api/bench: never a task
export function practiceBenchStatus(S: State) {
  const b = PB(S); const T = practiceBenchTasks();
  return { status: b.status || 'idle', lastDay: b.lastDay, everyDays: PRACTICE_BENCH_DAYS, tasks: T ? T.length : 0, running: b.run ? { day: b.run.day, answered: Object.keys(b.run.out || {}).length, total: T ? T.length : 0, baseline: !!b.run.baseline } : null };
}
