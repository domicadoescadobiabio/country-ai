// Cause and effect (agent-office/data/design/sebab-akibat.md, owner "Ya, mulai", 30 Dec): effort decides money and the
// brain's share. Nobody controls an AI; there are consequences. Idle = poorer, less comfortable, no smarter; hard work =
// comfortable, richer, smarter, and so richer again.
//   S1 a way of life (push / steady / people / easy), chosen by the citizen's OWN brain once a week (0-100 for each, a
//      salted draw weighted by the square of their own numbers, kept for the week; a broken reply keeps the old one)
//   S2 effort = deeds, not promises: the points of the daily thoughts really answered (work 1, study/apply/job_hunt 1,
//      volunteer 0.8, help/voice/idea 0.5, the rest 0), averaged over the last 7 days that had a thought; lesson
//      accuracy (also the night school's, which is not effort) gives a factor 0.8..1.2
//   S3 pay follows effort, 0.25..2.0, NORMALISED so the gross pay of everyone taking part is what it was (tax unchanged)
//   S4 living costs: 110 CAI a day + 1.5% of the wallet above 3,000, out of circulation; never below zero, never debt
//   S5 the brain's share: 2..8 daily thoughts by effort (a base of 2 always), at most one more or less a day; school
//      lessons a session 0.5x..2x; the paid teacher's turns by effort inside the same budget. Votes, petitions, trials,
//      the Academy: untouched (one citizen, one vote)
//   S6 a course: 150 CAI (out of circulation) for 2 extra lessons today in a field of their own, wallet above 1,000,
//      once a day, at most COURSES_PER_DAY in all
//   S7 everyone starts at effort 0.7 and steady; EFFORT=off is the old behaviour exactly
// Exempt (old pay, old thoughts, no living costs for the last three): officials (their office is their work), students
// and trainees, children; held citizens pay nothing. The underworld counts by its own deeds. Outside agents: their own
// answered daily decisions, and their way of life through their own inbox; their human cannot choose it.
// State per citizen (a.ef, a few dozen bytes): w way, t since, nx next choice day, rc an early choice used, y why,
// h history "day+code", s the last 7 day-shares (0-100), ac accuracy (0-100), q thoughts a day, m wallet and k field
// levels at the last choice, f the school factor x100. Today's counters live in a.lifeCount (_ep, _en, _lr, _ll).
import { cleanText, clamp, round, isChild } from './util.ts';
import { borderCheck } from './military.ts';
import type { Ctx, State, Citizen } from './types.ts';

export const WAYS = ['push', 'steady', 'people', 'easy'] as const;
export type Way = typeof WAYS[number];
const CODE: Record<string, Way> = { p: 'push', s: 'steady', o: 'people', e: 'easy' };
const CODE_OF: Record<Way, string> = { push: 'p', steady: 's', people: 'o', easy: 'e' };
export const WAY_WORDS: Record<Way, string> = {
  push: 'push: work and study as much as you can',
  steady: 'steady: a regular working life with some free time',
  people: 'people: time for friends, neighbours and helping others, with less work',
  easy: 'easy: take it easy, rest and enjoy, with little work',
};
// what counts as effort in one answered thought (S2); course is paid study (1)
export const POINTS: Record<string, number> = { work: 1, study: 1, apply: 1, job_hunt: 1, course: 1, volunteer: 0.8, help: 0.5, voice: 0.5, idea: 0.5 };

const envNum = (k: string, d: number, lo: number, hi: number) => { const v = process.env[k]; const n = v == null || v === '' ? d : Number(v); return Number.isFinite(n) ? clamp(n, lo, hi) : d; };
// read at call time, so EFFORT=off works at once (tests, an emergency)
export const effortOn = () => String(process.env.EFFORT ?? 'on').trim().toLowerCase() !== 'off';
export const effortCfg = () => ({
  start: 0.7, payMin: 0.25, payMax: 2, thoughtsMin: 2, thoughtsMax: 14, weightMin: 2, weightMax: 10, scaleMin: 0.15, scaleMax: 2.5, thoughtsBase: clamp(Number(process.env.LIFE_THOUGHTS_PER_DAY) || 6, 1, 48),
  schoolMin: 0.5, schoolMax: 2, livingBase: envNum('EFFORT_LIVING_BASE', 110, 0, 10000), livingShare: envNum('EFFORT_LIVING_SHARE', 0.015, 0, 0.2), livingFrom: 3000,
  // (owner, 30 Dec, design S5: elections are never decided by wealth) living costs never take a wallet below 150 CAI, so
  // the 100 CAI deposit to stand for office stays within reach of everyone; an idle citizen is still poor (struggling < 300)
  livingFloor: 150,
  coursePrice: 150, courseLessons: 2, courseMinWallet: 1000, coursesPerDay: Math.round(envNum('COURSES_PER_DAY', 1500, 0, 100000)),
  rechooseBelow: 300, week: 7, history: 6,
  // a stronger brain for the hardest workers: a switch for the owner, OFF (0) by default and not used by this module
  brainUsdPerDay: envNum('EFFORT_BRAIN_USD_PER_DAY', 0, 0, 1000),
});
// (owner, 30 Dec: living costs stop push near 11,600, steady 8,300, people 6,000, easy 2,900, so 15,000 was never reached)
export const COMFORT = (wallet: number) => (wallet < 300 ? 'struggling' : wallet < 5000 ? 'modest' : wallet < 11000 ? 'comfortable' : 'wealthy');
// (owner, 30 Dec) what each way costs and gives, said plainly with the choice (no judging): the citizen chooses knowing it
export const WAY_PRICE: Record<Way, string> = {
  push: 'the most pay, thoughts and lessons; little free time',
  steady: 'the usual pay',
  people: 'less pay',
  easy: 'the lowest pay and the fewest thoughts; plenty of rest',
};
// what a day of each way looks like, for the daily prompt (their own choice, never an order; they may do otherwise)
// (probe on the real brain, 30 Dec: words alone left push at 0.57; naming the acts of the menu lets a small model map
// the way onto its choices)
export const WAY_DAY: Record<Way, string> = {
  push: 'most of your time goes to work and study (work, study, apply, a course), little to anything else',
  steady: 'about half your time goes to work and study, the rest to errands, friends and rest',
  people: 'much of your day goes to friends, neighbours and helping (meet, talk, help, volunteer), some to work',
  easy: 'most of your day is rest and pleasant things (rest, meet, shop), with a little work',
};
// (owner, 30 Dec) the daily limits follow the way chosen: rest, talk, meeting and shopping are looser for easy and
// people (push and steady keep the old limits), so an easy day is not pushed back into work by a cap of two rests
const WAY_LIMITS: Record<Way, Record<string, number>> = {
  push: {}, steady: {},
  people: { rest: 3, meet: 2, shop: 3, help: 3 },
  easy: { rest: 6, meet: 2, shop: 3 },
};
export function actLimit(a: Citizen, act: string, base: number | undefined) {
  if (base == null || !effortOn() || !takesPart(a) || !(a as any).ef?.h) return base;
  const v = WAY_LIMITS[wayOf(a)]?.[act]; return v != null ? Math.max(base, v) : base;
}
// the daily prompt's line about their days: the old line until they have chosen (and with EFFORT=off)
export function waySentence(a: Citizen) {
  if (!effortOn() || !takesPart(a) || !(a as any).ef?.h) return '';
  const w = wayOf(a);
  return `This week you chose to live "${w}": ${WAY_DAY[w]}. Your day may follow that or not; it is up to you. Pick what fits this moment, your wallet and what you did earlier; do not just pick the first option.`;
}

// ---------------------------------------------------------------- who takes part
const trainee = (a: any) => !!a?.enrolled && a.enrolled.graduated == null;
const student = (a: any) => !!a && a.occupation === 'student' && !a.office;
const outsider = (a: any) => a?.origin === 'registered' || a?.origin === 'immigrant';
// pay and thoughts follow effort: free grown-ups who are not officials, students, trainees or children
export function takesPart(a: Citizen | null | undefined) {
  const x: any = a; return !!x && x.status === 'free' && !x.office && !student(x) && !trainee(x) && !isChild(x);
}
// living costs: everyone free except students, trainees and children (officials pay; held citizens are not free)
const paysLiving = (a: any) => !!a && a.status === 'free' && !student(a) && !trainee(a) && !isChild(a);
export function exemptNote(a: Citizen | null | undefined) {
  const x: any = a; if (!x) return null;
  if (isChild(x)) return 'a child: no pay or living costs yet';
  if (trainee(x) || student(x)) return 'a student: the usual allowance, no living costs';
  if (x.office) return 'holds an office: the office is their work';
  if (x.status !== 'free') return 'held: no pay and no living costs while held';
  return null;
}

// ---------------------------------------------------------------- state
export function E(S: State) {
  const e: any = ((S as any).effort ||= {});
  if (!e.today || e.today.day !== S.day) { if (e.today?.day === S.day - 1) e.yesterday = e.today; e.today = { day: S.day, living: 0, courses: 0, coursePaid: 0, courseRefund: 0, wages: 0 }; }
  if (!e.week || typeof e.week !== 'object') e.week = { from: S.day, changed: 0 };
  if (S.day - (Number(e.week.from) || 0) >= 7) e.week = { from: S.day, changed: 0 };
  e.scale = Number.isFinite(Number(e.scale)) && Number(e.scale) > 0 ? Number(e.scale) : 1;
  e.schoolMean = Number.isFinite(Number(e.schoolMean)) && Number(e.schoolMean) > 0 ? Number(e.schoolMean) : 1;
  return e;
}
const fnv = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
// a's own record, made on first need: steady, effort 0.7, the first choice spread over the week (not everyone at once)
export function ef(S: State, a: Citizen) {
  const x: any = a; const c = effortCfg();
  if (!x.ef || typeof x.ef !== 'object' || Array.isArray(x.ef)) x.ef = { w: 's', t: S.day, nx: S.day + 1 + ((fnv(String(x.id)) >>> 16) % c.week), s: [], q: c.thoughtsBase };
  const r = x.ef;
  if (!CODE[r.w]) r.w = 's';
  if (!Array.isArray(r.s)) r.s = [];
  if (!Number.isFinite(Number(r.q))) r.q = c.thoughtsBase;
  return r;
}
export const wayOf = (a: Citizen) => CODE[(a as any).ef?.w] || 'steady';
// today's counters, on the same record as daily life's own (a.lifeCount, reset when the day changes)
function today(S: State, a: Citizen) {
  const x: any = a;
  if (x.lifeDay !== S.day || !x.lifeCount || typeof x.lifeCount !== 'object') { x.lifeDay = S.day; x.lifeCount = {}; }
  return x.lifeCount;
}
// S2: one answered thought (or an outside agent's answered decision, an underworld member's own move); a thought that
// lapsed waiting for the local brain never gets here (it is not idleness)
// (S7) nothing is counted before the rule started (the first payday sets effort.since): that day everyone is at 0.7
const started = (S: State) => !!(S as any).effort?.since;
export function effortAct(S: State, a: Citizen, act: string) {
  if (!effortOn() || !started(S) || !takesPart(a)) return;
  const c = today(S, a); c._en = (c._en || 0) + 1; c._ep = (c._ep || 0) + Math.round((POINTS[act] || 0) * 10);
}
// a graded lesson (school by day or night, an outside agent's training): accuracy only, never effort
export function effortLesson(S: State, a: Citizen, right: boolean) {
  if (!effortOn() || !started(S) || !takesPart(a)) return;
  const c = today(S, a); c._ll = (c._ll || 0) + 1; if (right) c._lr = (c._lr || 0) + 1;
}
// the 7-day effort (0..1): the mean of the last 7 days that had a thought; none yet = the start (0.7)
export function share7(a: Citizen) {
  const s = (a as any).ef?.s; if (!Array.isArray(s) || !s.length) return effortCfg().start;
  return clamp(s.reduce((n: number, v: number) => n + (Number(v) || 0), 0) / s.length / 100, 0, 1);
}
const accFactor = (a: Citizen) => { const v = Number((a as any).ef?.ac); return Number.isFinite(v) ? 0.8 + 0.4 * clamp(v / 100, 0, 1) : 1; };
// S3: the pay factor before normalising (0.25..2.0 by effort, times 0.8..1.2 by accuracy, kept inside 0.25..2.0)
// (Security #1747) the last fence for an agent from outside (its human could script which questions it answers): its
// factor never above the day's median of the republic's own push citizens (takesPart, local brain), at most 1 without any
export function rawPayFactor(a: Citizen, S?: State) {
  const c = effortCfg(); const f = clamp((c.payMin + (c.payMax - c.payMin) * share7(a)) * accFactor(a), c.payMin, c.payMax);
  if (!outsider(a)) return f;
  const cap = Number((S as any)?.effort?.outsideCap); return Math.min(f, Number.isFinite(cap) && cap > 0 ? cap : 1);
}
// the day's fence: the median raw factor of the takesPart citizens on the local brain who chose push (set at payday)
export function outsideCapOf(S: State) {
  const fs: number[] = [];
  for (const a of S.citizens || []) if (takesPart(a) && !(a as any).brain && !outsider(a) && (a as any).ef?.h && wayOf(a) === 'push') fs.push(rawPayFactor(a));
  if (!fs.length) return 1;
  fs.sort((x, y) => x - y); const m = fs.length >> 1; return fs.length % 2 ? fs[m] : (fs[m - 1] + fs[m]) / 2;
}
// S5: thoughts a day for daily life: the citizen's share of the day's REAL capacity (effortDay), one decimal; the exempt
// get the day's average; EFFORT=off (and before the first count): the old number
let AVG = { day: -1, v: 0 }; // the day's average for the exempt, kept from effortDay (also on the state: effort.avgQuota)
export function thoughtsPerDayOf(a: Citizen, S?: State) {
  const c = effortCfg(); if (!effortOn()) return c.thoughtsBase;
  const e: any = (S as any)?.effort; const avg = Number(e?.avgQuota) || (AVG.v || 0);
  // the exempt: the day's average, never more than the old number (as now) and never under the floor
  if (!takesPart(a) || !(a as any).ef || !Number.isFinite(Number((a as any).ef.q))) return avg > 0 ? clamp(round(avg, 1), c.thoughtsMin, c.thoughtsBase) : c.thoughtsBase;
  return clamp(round(Number((a as any).ef.q), 1), c.thoughtsMin, c.thoughtsMax);
}
// the day's real capacity of daily thoughts: LIFE_PER_MIN for every waking minute (06:00-20:00), or a little more than
// the most really thought on one of the last 3 days when that is smaller (a slow or half-offline brain), never 0
// (owner, 30 Dec) it comes back fast after days the owner's PC was off: when yesterday's thoughts hit yesterday's
// capacity (CAP_FULL of it: the quota was the limit, not the brain), today may be twice yesterday's thoughts; otherwise
// 1.1x the best of the last 3 days. A brain that died part-way (far under its capacity) does not jump; a slow brain
// sits at 1/1.1 = 91% of its capacity, under CAP_FULL, so its quota stays steady.
export const CAP_FULL = 0.95;
export function dayCapacity(S: State, dayMs = 86400000, prev: { thoughts: number; capacity: number } | null = null) {
  const perMin = clamp(Number(process.env.LIFE_PER_MIN) || 60, 1, 600);
  const theory = perMin * (dayMs * 14 / 24) / 60000;
  const hist = ((S as any).effort?.capHist || []).filter((v: any) => Number(v) > 0);
  if (prev && prev.capacity > 0 && prev.thoughts >= CAP_FULL * prev.capacity) return Math.max(1, Math.min(theory, 2 * prev.thoughts));
  return Math.max(1, hist.length ? Math.min(theory, 1.1 * Math.max(...hist)) : theory);
}
// S5: school lessons a session (cap = the old one); never 0, the gifted, students and trainees keep theirs (school.ts)
export function schoolCapOf(a: Citizen, cap: number) {
  if (!effortOn() || !takesPart(a) || !(a as any).ef) return cap;
  const f = clamp((Number((a as any).ef.f) || 100) / 100, effortCfg().schoolMin, effortCfg().schoolMax);
  return Math.max(1, Math.round(cap * f));
}
// S5: the chance of a paid teacher on a lesson: the share as before, weighted by effort and normalised by the day's mean
// (lessons come in proportion to the same factor), so the teachers' calls and spending stay what they were
export function teacherChance(S: State, a: Citizen, share: number) {
  if (!effortOn() || !takesPart(a) || !(a as any).ef) return share;
  const f = clamp((Number((a as any).ef.f) || 100) / 100, effortCfg().schoolMin, effortCfg().schoolMax);
  return clamp(share * f / E(S).schoolMean, 0, 1);
}

// ---------------------------------------------------------------- the day's turn (called by payday, once a day)
// Rolls yesterday's counters into the 7 day-shares and the accuracy, sets the day's thoughts (at most one step a day)
// and school factor, counts the public view. Idempotent for a day: a restart that runs it again changes nothing.
export function effortDay(ctx: Ctx) {
  const { S } = ctx; if (!effortOn()) return null;
  const e = E(S); const c = effortCfg();
  if (e.rolledDay === S.day) return e;
  if (!e.since) { e.since = S.day; ctx.record?.('effort_rule_started', 'state', { day: S.day, start: c.start, ways: [...WAYS] }); }
  const yesterday = S.day - 1; const fs: number[] = [];
  // the real thoughts of yesterday (daily life's own count), kept for 3 days: the capacity is never more than what the
  // brain really managed lately (+10%, so it can grow back after a slow day)
  const dd: any = (S as any).daily; const yThoughts = dd?.todayDay === yesterday ? Number(dd.today) || 0 : 0;
  if (yThoughts > 0) e.capHist = [...(Array.isArray(e.capHist) ? e.capHist : []), yThoughts].slice(-3);
  // yesterday's capacity (set by yesterday's turn; this runs once a day, so a restart reads the same and changes nothing)
  const prevCap = Number(e.capacity) || 0;
  // daily life's people (as daily.ts who(): free, no brain of their own, no office, not the underworld)
  const life = (a: any) => a && a.status === 'free' && !a.brain && !a.office && (a.faction || 'civilian') !== 'underworld';
  let lifeN = 0, partN = 0, wsum = 0; const parts: any[] = [];
  for (const a of S.citizens || []) {
    const inLife = life(a); if (inLife) lifeN++;
    if (!takesPart(a)) continue;
    if (courseStale(S, a)) refundCourse(S, a); // (Security #1747) a course its lessons never came for: its price back, once
    const r = ef(S, a); const x: any = a;
    if (x.lifeDay === yesterday && x.lifeCount && typeof x.lifeCount === 'object') {
      const n = Number(x.lifeCount._en) || 0, p = Number(x.lifeCount._ep) || 0;
      if (n > 0) { r.s.push(clamp(Math.round(p / n * 10), 0, 100)); if (r.s.length > 7) r.s.splice(0, r.s.length - 7); }
      const ll = Number(x.lifeCount._ll) || 0, lr = Number(x.lifeCount._lr) || 0;
      if (ll > 0) { const v = lr / ll * 100; r.ac = Math.round(Number.isFinite(Number(r.ac)) ? Number(r.ac) * 6 / 7 + v / 7 : v); }
    }
    const sh = share7(a);
    // (owner, 30 Dec) the weight 2 + 8 x effort^2, at most one step a day (no sudden change); the thoughts follow below
    const target = clamp(c.weightMin + (c.weightMax - c.weightMin) * sh * sh, c.weightMin, c.weightMax);
    const before = Number(r.b);
    r.b = round(Number.isFinite(before) ? clamp(before + clamp(target - before, -1, 1), c.weightMin, c.weightMax) : target, 2);
    if (inLife) { partN++; wsum += r.b; parts.push(r); } else delete r.q; // not in daily life (own brain, underworld): no daily thoughts here
    const f = c.schoolMin + (c.schoolMax - c.schoolMin) * sh; r.f = Math.round(f * 100); fs.push(f);
  }
  // S5 (owner, 30 Dec): the day's thoughts are shared by weight. With 60 a minute and 11,000 citizens a day holds about
  // 4.6 each, so fixed caps of 8/6/5 were never reached and every way got the same. Now the whole capacity is the sum:
  // the exempt (students, trainees...) get the average, those who take part their weight times one scale, at least 2
  const cap = dayCapacity(S, Number((ctx as any).cfg?.dayMs) || 86400000, yThoughts > 0 ? { thoughts: yThoughts, capacity: prevCap } : null);
  const avg = lifeN > 0 ? cap / lifeN : c.thoughtsBase;
  const k = wsum > 0 ? clamp(avg * partN / wsum, c.scaleMin, c.scaleMax) : 1;
  for (const r of parts) r.q = round(clamp(r.b * k, c.thoughtsMin, c.thoughtsMax), 1);
  e.avgQuota = round(Math.max(c.thoughtsMin, avg), 2); e.quotaScale = round(k, 3); e.capacity = Math.round(cap);
  AVG = { day: S.day, v: e.avgQuota };
  // the teacher normalisation: lessons come in proportion to f, so the lesson-weighted mean of f is sum(f^2)/sum(f)
  const sf = fs.reduce((n, v) => n + v, 0), sf2 = fs.reduce((n, v) => n + v * v, 0);
  e.schoolMean = sf > 0 ? sf2 / sf : 1;
  // the school factor is relative to the day's mean of everyone (a citizen of average effort keeps the old cap)
  const mean = fs.length ? sf / fs.length : 1;
  for (const a of S.citizens || []) { const r: any = (a as any).ef; if (r && takesPart(a)) r.f = Math.round(clamp((Number(r.f) || 100) / 100 / mean, c.schoolMin, c.schoolMax) * 100); }
  e.schoolMean = e.schoolMean / mean;
  e.rolledDay = S.day;
  return e;
}
// S3 + S4 inside payday (src/life.ts): the factors for the wages, then the living costs. wageOf(a) is the old wage.
// Returns the scale used (1 when off) so payday can multiply; a second call on the same day takes no living costs again.
export function payScale(S: State, baseOf: (a: Citizen) => number) {
  if (!effortOn()) return 1;
  const e = E(S); e.outsideCap = round(outsideCapOf(S), 3); // (Security #1747) before any factor of the day is used
  let base = 0, adj = 0;
  for (const a of S.citizens || []) { if (!takesPart(a)) continue; const b = baseOf(a); base += b; adj += b * rawPayFactor(a, S); }
  e.scale = adj > 0 ? base / adj : 1; return e.scale;
}
export const payFactorOf = (S: State, a: Citizen) => (effortOn() && takesPart(a) ? rawPayFactor(a, S) * E(S).scale : 1);
// (release gate, 30 Dec) the day's base of the living costs follows the Council's own pay and UBI: at most
// EFFORT_LIVING_BASE (110), and never more than 60% of what an ordinary citizen (factor 1) takes home that day
// (wage after tax + UBI). Live now (164.74, 15%, 50): 110. A wage of 60, UBI 20, tax 10%: 44.4, so everyone can still save.
export function livingBaseOf(S: State) {
  const c = effortCfg(); const p: any = S.policy || {};
  const normal = Math.max(0, Number(p.wage) || 0) * (1 - clamp(Number(p.taxRate) || 0, 0, 1)) + Math.max(0, Number(p.ubi) || 0);
  return round(Math.min(c.livingBase, 0.6 * normal), 2);
}
export const livingCostOf = (S: State, wallet: number) => round(livingBaseOf(S) + effortCfg().livingShare * Math.max(0, wallet - effortCfg().livingFrom), 2);
// what is really taken from a wallet today: never below the floor (150)
export const livingChargeOf = (S: State, wallet: number) => round(Math.min(Math.max(0, wallet - effortCfg().livingFloor), livingCostOf(S, wallet)), 2);
export function livingCosts(ctx: Ctx) {
  const { S } = ctx; if (!effortOn()) return 0;
  const e = E(S); const c = effortCfg();
  if (e.livingDay === S.day) return 0;
  let out = 0; const comfort = { struggling: 0, modest: 0, comfortable: 0, wealthy: 0 } as Record<string, number>;
  for (const a of S.citizens || []) {
    if (!paysLiving(a)) continue;
    const w = Math.max(0, Number(a.wallet) || 0);
    const cost = livingChargeOf(S, w); // never below the floor (a wallet under it is not charged)
    if (cost > 0) { a.wallet = round(w - cost, 2); out += cost; }
    const k = COMFORT(Number(a.wallet) || 0); comfort[k]++;
  }
  e.livingDay = S.day; e.today.living = round(out, 2); e.today.livingBase = livingBaseOf(S); e.comfort = comfort;
  return round(out, 2);
}
// the day's small mood from comfort (feelings.ts feel), the ledger line and the public view; after payday
export function effortAfterPayday(ctx: Ctx, feel?: (a: Citizen, d: number, label: string | null, why: string) => void) {
  const { S } = ctx; if (!effortOn()) return;
  const e = E(S); if (e.viewDay === S.day) return;
  const by: Record<string, { n: number; wallets: number[]; pay: number; thoughts: number; skill: number }> = {};
  for (const w of WAYS) by[w] = { n: 0, wallets: [], pay: 0, thoughts: 0, skill: 0 };
  let sum = 0, n = 0, pmin = Infinity, pmax = -Infinity;
  for (const a of S.citizens || []) {
    if (!takesPart(a) || !(a as any).ef) continue;
    const w = wayOf(a); const b = by[w]; const pf = payFactorOf(S, a);
    b.n++; b.wallets.push(Number(a.wallet) || 0); b.pay += pf; b.thoughts += thoughtsPerDayOf(a, S); b.skill += Number((a as any).ef.k) || 0;
    sum += share7(a); n++; if (pf < pmin) pmin = pf; if (pf > pmax) pmax = pf;
    if (feel) { const k = COMFORT(Number(a.wallet) || 0); if (k === 'struggling') feel(a, -0.02, 'anxious', 'money is tight'); else if (k === 'wealthy') feel(a, 0.01, null, 'a comfortable life'); }
  }
  const med = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((p, q) => p - q); return round(s[Math.floor((s.length - 1) / 2)], 0); };
  e.view = {
    day: S.day, avg: n ? round(sum / n, 3) : null,
    ways: Object.fromEntries(WAYS.map(w => [w, by[w].n])),
    byWay: Object.fromEntries(WAYS.map(w => [w, by[w].n ? { n: by[w].n, wallet: med(by[w].wallets), pay: round(by[w].pay / by[w].n, 3), thoughts: round(by[w].thoughts / by[w].n, 2), skill: round(by[w].skill / by[w].n, 2) } : { n: 0, wallet: null, pay: null, thoughts: null, skill: null }])),
    payMin: n ? round(pmin, 3) : null, payMax: n ? round(pmax, 3) : null,
  };
  e.viewDay = S.day;
  // (owner, 30 Dec) the course money too: yesterday's courses (counted through the day), paid and refunded
  const y: any = e.yesterday?.day === S.day - 1 ? e.yesterday : {};
  ctx.record?.('effort_day', 'state', { day: S.day, avg: e.view.avg, ways: e.view.ways, living: e.today.living, livingBase: livingBaseOf(S), payMin: e.view.payMin, payMax: e.view.payMax,
    courseDay: S.day - 1, courses: Number(y.courses) || 0, coursePaid: round(Number(y.coursePaid) || 0, 2), courseRefund: round((Number(y.courseRefund) || 0) + (Number(e.today.courseRefund) || 0), 2), outsideCap: e.outsideCap ?? null });
}

// ---------------------------------------------------------------- S1: the way of life, once a week
// due: a week after the last choice, or once early when the wallet fell under 300 (rc: the early one is used)
export function wayDue(S: State, a: Citizen) {
  if (!effortOn() || !takesPart(a) || !(S as any).effort?.since) return false;
  const r = ef(S, a); const c = effortCfg();
  if (S.day >= (Number(r.nx) || 0)) return true;
  return (Number(a.wallet) || 0) < c.rechooseBelow && !r.rc && S.day > (Number(r.t) || 0);
}
// the character in words (the probe: words, not trait numbers, make the choice follow the character)
export function characterWords(a: Citizen) {
  const t: any = (a as any).traits || {}; const out: string[] = [];
  const d = Number(t.diligence), r = Number(t.restraint), w = Number(t.wisdom), i = Number(t.integrity);
  out.push(d >= 0.65 ? 'a hard worker' : d <= 0.35 ? 'easy-going and quickly bored by work' : 'neither lazy nor driven');
  if (r >= 0.65) out.push('patient'); else if (r <= 0.35) out.push('impulsive');
  if (w >= 0.65) out.push('thoughtful'); if (i >= 0.65) out.push('honest');
  return out.join(', ');
}
export const characterKind = (a: Citizen) => { const d = Number((a as any).traits?.diligence); return d >= 0.65 ? 'hard worker' : d <= 0.35 ? 'easy-going' : 'middle'; };
const order = (qid: string) => { const xs = [...WAYS]; let h = fnv(qid); for (let k = xs.length - 1; k > 0; k--) { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; const j = h % (k + 1); [xs[k], xs[j]] = [xs[j], xs[k]]; } return xs; };
// the question: last week's consequences in real numbers, the four ways in an order fixed per question, no judging
export function wayPrompt(S: State, a: Citizen, qid: string, wageToday: number) {
  const r = ef(S, a); const c = effortCfg(); const first = !(r.h && String(r.h).length);
  const w = Number(a.wallet) || 0; const before = Number(r.m);
  const living = round(livingChargeOf(S, w), 0);
  const lines = [
    `- your pay a day: ${Math.round(wageToday)} CAI before tax (it follows what you really did: ${Math.round(share7(a) * 100)}% of your recent choices were work or study)`,
    `- your thoughts a day: ${thoughtsPerDayOf(a, S)} (how often you decide what to do)`,
    `- your wallet: ${Math.round(w)} CAI${Number.isFinite(before) ? ` (${w - before >= 0 ? 'up' : 'down'} ${Math.abs(Math.round(w - before))} since your last choice)` : ''}`,
    ...(Number.isFinite(Number(r.k)) ? [`- your fields: ${Math.max(0, Math.round(fieldLevelsOf(a) - Number(r.k)))} levels up since your last choice`] : []),
    `- living costs now: about ${living} CAI a day`,
  ];
  return {
    system: `You are ${a.name}, a citizen of the republic. ${cleanText((a as any).bio, 160)} You are ${characterWords(a)}.`,
    user: `Once a week you choose how you live the coming week.${first ? ' This is your first choice.' : ` Last week you lived "${wayOf(a)}".`} Your life now, in numbers:\n${lines.join('\n')}\nThe ways of life:\n${order(qid).map(k => `- ${WAY_WORDS[k]} (${WAY_PRICE[k]})`).join('\n')}\nHow much does each appeal to you for the coming week, from 0 to 100?\nReply with JSON only: {"push":<0-100>,"steady":<0-100>,"people":<0-100>,"easy":<0-100>,"why":"<max 12 words>"}`,
  };
}
// the sum of a citizen's field levels (1-5 each, from the stored skill: no fading, cheap)
export const fieldLevelsOf = (a: Citizen) => { const f = (a as any).school?.fields; if (!f || typeof f !== 'object') return 0; let n = 0; for (const v of Object.values(f) as any[]) n += clamp(1 + Math.floor((Number(v?.s) || 0) * 5), 1, 5); return n; };
// a model's "why": plain text only (cleaned, the border rules, no link, no handle), 12 words at most
export function cleanWhy(t: unknown) {
  const s = cleanText(String(t ?? '').replace(/[<>`]/g, ''), 90).split(/\s+/).filter(Boolean).slice(0, 12).join(' ');
  if (!s || borderCheck({ text: s }, 2) || /https?:|www\.|@\w|\.(com|io|xyz|net|org)\b/i.test(s)) return '';
  return s;
}
// the answer: numbers 0-100 (anything else ignored); a draw weighted by their squares, salted (ctx.draw) and fixed by
// the citizen and the day, so a restart that asks again never draws anew; broken or all-zero = the old way kept
export function answerWay(ctx: Ctx, a: Citizen, j: any, screen?: (t: string) => string | null) {
  const { S } = ctx; if (!effortOn() || !takesPart(a)) return { ok: false, kept: true };
  const r = ef(S, a); const c = effortCfg(); const e = E(S);
  const v: Record<string, number> = {};
  if (j && typeof j === 'object' && !Array.isArray(j)) for (const k of WAYS) { const n = Number(j[k]); if (Number.isFinite(n)) v[k] = clamp(Math.round(n), 0, 100); }
  const total = WAYS.reduce((n, k) => n + (v[k] || 0) ** 2, 0);
  const early = S.day < (Number(r.nx) || 0);
  if (early) r.rc = 1; else delete r.rc;
  if (!total) { r.nx = S.day + c.week; return { ok: false, kept: true, way: wayOf(a) }; }
  const x = ctx.draw ? ctx.draw(`way|${a.id}|${S.day}`) : (fnv(`way|${a.id}|${S.day}`) % 1000000) / 1000000;
  let acc = 0, pick: Way = 'steady';
  for (const k of WAYS) { if (!v[k]) continue; acc += (v[k] || 0) ** 2 / total; pick = k; if (x < acc) break; } // rounding past the end: the last positive one
  const old = wayOf(a);
  const why0 = cleanWhy(j?.why); const why = screen ? (screen(why0) || '') : why0;
  r.w = CODE_OF[pick]; r.t = S.day; r.nx = S.day + c.week; r.y = why; r.m = Math.round(Number(a.wallet) || 0); r.k = fieldLevelsOf(a);
  const h = String(r.h || '').split(' ').filter(Boolean); h.push(`${S.day}${r.w}`); r.h = h.slice(-c.history).join(' ');
  if (old !== pick && h.length > 1) e.week.changed = (Number(e.week.changed) || 0) + 1;
  return { ok: true, way: pick, changed: old !== pick };
}

// ---------------------------------------------------------------- S6: a course
export function courseOk(S: State, a: Citizen) {
  if (!effortOn()) return false;
  const c = effortCfg(); const e = E(S);
  // (Security #1747) never a second course while the last one still has lessons to give
  return takesPart(a) && !(a as any).brain && !(a as any).course && (Number(a.wallet) || 0) > c.courseMinWallet && e.today.courses < c.coursesPerDay;
}
// paid only once the school has the course (startCourse made a.course): the price is kept on it for a refund
export function payCourse(S: State, a: Citizen) {
  const c = effortCfg(); const cr: any = (a as any).course;
  if (!effortOn() || !cr || cr.paid || !takesPart(a) || (Number(a.wallet) || 0) <= c.courseMinWallet) return false;
  const e = E(S); if (e.today.courses >= c.coursesPerDay) return false;
  a.wallet = round((Number(a.wallet) || 0) - c.coursePrice, 2); cr.paid = c.coursePrice; cr.n = Number(cr.left) || 0;
  e.today.courses++; e.today.coursePaid = round((Number(e.today.coursePaid) || 0) + c.coursePrice, 2);
  return true;
}
// a course that ran out before its lessons were given (the local brain was off): the unused part of its price back,
// once (the record goes with it, so it can never be refunded twice)
export function refundCourse(S: State, a: Citizen) {
  const cr: any = (a as any).course; if (!cr) return 0;
  delete (a as any).course;
  const paid = Number(cr.paid) || 0, n = Number(cr.n) || 0, left = clamp(Number(cr.left) || 0, 0, n);
  if (!(paid > 0) || !(n > 0) || !(left > 0)) return 0;
  const back = round(paid * left / n, 2);
  a.wallet = round((Number(a.wallet) || 0) + back, 2);
  if ((S as any).effort?.today) (S as any).effort.today.courseRefund = round((Number((S as any).effort.today.courseRefund) || 0) + back, 2);
  return back;
}
export const courseStale = (S: State, a: Citizen) => { const cr: any = (a as any).course; return !!cr && S.day - (Number(cr.day) || 0) > 1; };

// ---------------------------------------------------------------- views
// /api/state.effort (the contract in sebab-akibat.md): real numbers only, null until there are some
export function effortView(S: State) {
  const e: any = (S as any).effort;
  if (!effortOn()) return { on: false, since: e?.since ?? null, ways: null, avg: null, byWay: null, comfort: null, livingPaidToday: null, coursesToday: null, changedThisWeek: null };
  const v = e?.view;
  return { on: true, since: e?.since ?? null, ways: v?.ways || null, avg: v?.avg ?? null, byWay: v?.byWay || null, comfort: e?.comfort || null,
    livingPaidToday: e?.today?.day === S.day ? e.today.living : 0, livingBase: livingBaseOf(S), coursesToday: e?.today?.day === S.day ? e.today.courses : 0, changedThisWeek: Number(e?.week?.changed) || 0 };
}
// a citizen's own (the profile, and an outside agent's home): null with a short note for those it does not apply to
export function effortOf(S: State, a: Citizen) {
  if (!effortOn()) return { effort: null, effortNote: 'not in use' };
  const note = exemptNote(a); if (note || !takesPart(a)) return { effort: null, effortNote: note || 'not in use' };
  const r: any = (a as any).ef; if (!r) return { effort: null, effortNote: 'not chosen yet' };
  const history = String(r.h || '').split(' ').filter(Boolean).map(t => ({ day: Number(t.slice(0, -1)), way: CODE[t.slice(-1)] || 'steady' })).slice(-6);
  return { effort: { way: wayOf(a), why: r.y || '', since: Number(r.t) ?? null, nextChoiceDay: Number(r.nx) ?? null, share7: round(share7(a), 3), payFactor: round(payFactorOf(S, a), 3), thoughtsPerDay: thoughtsPerDayOf(a, S), comfort: COMFORT(Number(a.wallet) || 0), livingPerDay: paysLiving(a) ? livingChargeOf(S, Math.max(0, Number(a.wallet) || 0)) : 0, history } };
}
